import { randomUUID } from 'node:crypto';
import { extractionResultSchema } from '@trunk/contracts';
import type { ExtractionResult } from '@trunk/contracts';
import { z } from 'zod';
import type { RaceSessionStore } from './types/race-session-store.js';

export const EXTRACTION_RESULTS_STREAM = 'extraction-results';
export const API_RESULT_CONSUMER_GROUP = 'api-result-consumers';

const BLOCK_MILLISECONDS = 500;
const CLAIM_IDLE_MILLISECONDS = 30_000;
const RETRY_DELAY_MILLISECONDS = 1_000;
const BATCH_SIZE = 10;

export type RedisResultCommands = {
  readonly call: (command: string, ...args: (string | number)[]) => Promise<unknown>;
  readonly disconnect?: () => void;
};

export type ExtractionResultConsumerOptions = {
  readonly redis: RedisResultCommands;
  readonly store: RaceSessionStore;
  readonly onError: (message: string, error: unknown) => void;
  readonly consumerName?: string;
};

export type ExtractionResultConsumer = {
  readonly start: () => Promise<void>;
  readonly close: () => Promise<void>;
};

type StreamEntry = {
  readonly id: string;
  readonly fields: readonly string[];
};

const isArray = (value: unknown): value is unknown[] => Array.isArray(value);

const parseEntries = (value: unknown): StreamEntry[] => {
  if (!isArray(value)) return [];

  return value.flatMap((entry): StreamEntry[] => {
    if (!isArray(entry) || typeof entry[0] !== 'string') return [];
    const fields = isArray(entry[1]) ? entry[1] : [];
    if (!fields.every((field): field is string => typeof field === 'string')) return [];
    return [{ id: entry[0], fields }];
  });
};

const parseFieldMap = (fields: readonly string[]): Record<string, string> | null => {
  if (fields.length % 2 !== 0) return null;
  const result: Record<string, string> = {};
  for (let index = 0; index < fields.length; index += 2) {
    const key = fields[index];
    const value = fields[index + 1];
    if (key === undefined || value === undefined) return null;
    result[key] = value;
  }
  return result;
};

const parseJson = (value: string | undefined): unknown => {
  if (value === undefined) return undefined;
  return JSON.parse(value) as unknown;
};

const parseResult = (fields: Record<string, string>): ExtractionResult | null => {
  try {
    const candidate: Record<string, unknown> = {
      schemaVersion: Number(fields.schemaVersion),
      jobId: fields.jobId,
      status: fields.status,
    };
    if (fields.payload !== undefined) candidate.payload = parseJson(fields.payload);
    if (fields.error !== undefined) candidate.error = parseJson(fields.error);
    const parsed = extractionResultSchema.safeParse(candidate);
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
};

const getJobId = (fields: Record<string, string>): string | null => {
  const parsed = z.uuid().safeParse(fields.jobId);
  return parsed.success ? parsed.data : null;
};

const wait = async (milliseconds: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, milliseconds));

export const createExtractionResultConsumer = (
  options: ExtractionResultConsumerOptions,
): ExtractionResultConsumer => {
  const consumerName = options.consumerName ?? `api-${randomUUID()}`;
  let stopped = true;
  let loop: Promise<void> | undefined;
  let pendingCursor = '0-0';

  const acknowledge = async (entryId: string): Promise<void> => {
    await options.redis.call('XACK', EXTRACTION_RESULTS_STREAM, API_RESULT_CONSUMER_GROUP, entryId);
  };

  const failJob = async (jobId: string, code: string, message: string): Promise<void> => {
    const result = await options.store.failExtraction(jobId, code, message);
    if (!result.ok) throw new Error(result.error.message);
  };

  const processEntry = async (entry: StreamEntry): Promise<void> => {
    const fields = parseFieldMap(entry.fields);
    if (fields === null) {
      options.onError(`Malformed extraction result fields at ${entry.id}; acknowledging poison message.`, new Error('Invalid field list'));
      await acknowledge(entry.id);
      return;
    }

    const parsed = parseResult(fields);
    if (parsed === null) {
      const jobId = getJobId(fields);
      if (jobId !== null) {
        const job = await options.store.findJobById(jobId);
        if (!job.ok) throw new Error(job.error.message);
        if (job.data !== null) {
          await failJob(jobId, 'INVALID_RESULT', 'Worker result did not match the extraction-result contract.');
        } else {
          options.onError(`Invalid extraction result references unknown job ${jobId}.`, new Error('Job not found'));
        }
      }
      options.onError(`Invalid extraction result at ${entry.id}; acknowledging poison message.`, new Error('Contract validation failed'));
      await acknowledge(entry.id);
      return;
    }

    const job = await options.store.findJobById(parsed.jobId);
    if (!job.ok) throw new Error(job.error.message);
    if (job.data === null) {
      options.onError(`Extraction result references unknown job ${parsed.jobId}.`, new Error('Job not found'));
      await acknowledge(entry.id);
      return;
    }

    if (parsed.status === 'completed') {
      const completed = await options.store.completeExtraction(parsed.jobId, parsed.payload);
      if (!completed.ok) throw new Error(completed.error.message);
    } else {
      await failJob(parsed.jobId, parsed.error.code, parsed.error.message);
    }

    await acknowledge(entry.id);
  };

  const processEntries = async (entries: readonly StreamEntry[]): Promise<void> => {
    for (const entry of entries) {
      await processEntry(entry);
    }
  };

  const claimPending = async (): Promise<StreamEntry[]> => {
    const response = await options.redis.call(
      'XAUTOCLAIM',
      EXTRACTION_RESULTS_STREAM,
      API_RESULT_CONSUMER_GROUP,
      consumerName,
      CLAIM_IDLE_MILLISECONDS,
      pendingCursor,
      'COUNT',
      BATCH_SIZE,
    );
    if (!isArray(response)) return [];
    if (typeof response[0] === 'string') pendingCursor = response[0];
    return parseEntries(response[1]);
  };

  const readNew = async (): Promise<StreamEntry[]> => {
    const response = await options.redis.call(
      'XREADGROUP',
      'GROUP',
      API_RESULT_CONSUMER_GROUP,
      consumerName,
      'COUNT',
      BATCH_SIZE,
      'BLOCK',
      BLOCK_MILLISECONDS,
      'STREAMS',
      EXTRACTION_RESULTS_STREAM,
      '>',
    );
    if (!isArray(response)) return [];
    return response.flatMap((stream) => isArray(stream) ? parseEntries(stream[1]) : []);
  };

  const run = async (): Promise<void> => {
    while (!stopped) {
      try {
        await processEntries(await claimPending());
        await processEntries(await readNew());
      } catch (error: unknown) {
        if (stopped) break;
        options.onError('Extraction result consumer iteration failed; pending messages will be retried.', error);
        await wait(RETRY_DELAY_MILLISECONDS);
      }
    }
  };

  return {
    async start(): Promise<void> {
      if (loop !== undefined) return;
      try {
        await options.redis.call(
          'XGROUP',
          'CREATE',
          EXTRACTION_RESULTS_STREAM,
          API_RESULT_CONSUMER_GROUP,
          '0',
          'MKSTREAM',
        );
      } catch (error: unknown) {
        if (!(error instanceof Error) || !error.message.includes('BUSYGROUP')) throw error;
      }
      stopped = false;
      loop = run();
    },
    async close(): Promise<void> {
      stopped = true;
      options.redis.disconnect?.();
      await loop;
      loop = undefined;
    },
  };
};