import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { createInMemoryRaceSessionStore } from './stores/in-memory-race-session-store.js';
import type { CompleteExtractionInput, RaceSessionStore } from './types/race-session-store.js';
import {
  API_RESULT_CONSUMER_GROUP,
  createExtractionResultConsumer,
  EXTRACTION_RESULTS_STREAM,
} from './result-consumer.js';

const payload: CompleteExtractionInput = {
  extractionVersion: 1,
  fileSizeBytes: 240,
  frameCount: 6,
  sampleRateHz: 60,
  durationSeconds: 0.1,
  carCode: null,
  lapFirst: null,
  lapLast: null,
  phases: ['driving'],
  conditions: {
    tireSurfaceTempC: { minimum: null, maximum: null },
    suspensionTravel: { minimum: null, maximum: null },
    surfaceTypes: [],
    waterTempC: { minimum: null, maximum: null },
  },
  stats: {
    speed: { minimum: 0, maximum: 0 },
    peakAccelerationEvent: null,
    peakLateralCentripetalEvent: null,
    invalidPacketCount: 0,
    sequenceGapCount: 0,
  },
  evidence: [],
};

const createHarness = (store: RaceSessionStore, fields: string[]) => {
  const calls: string[][] = [];
  let delivered = false;
  let markAcknowledged = () => {};
  const acknowledged = new Promise<void>((resolve) => {
    markAcknowledged = resolve;
  });
  const redis = {
    async call(command: string, ...args: (string | number)[]): Promise<unknown> {
      calls.push([command, ...args.map(String)]);
      if (command === 'XGROUP') return 'OK';
      if (command === 'XAUTOCLAIM') return ['0-0', [], []];
      if (command === 'XREADGROUP') {
        if (!delivered) {
          delivered = true;
          return [[EXTRACTION_RESULTS_STREAM, [['entry-1', fields]]]];
        }
        await new Promise((resolve) => setTimeout(resolve, 5));
        return null;
      }
      if (command === 'XACK') {
        markAcknowledged();
        return 1;
      }
      throw new Error(`unexpected Redis command: ${command}`);
    },
  };
  const errors: string[] = [];
  const consumer = createExtractionResultConsumer({
    redis,
    store,
    consumerName: 'api-test',
    onError(message) {
      errors.push(message);
    },
  });
  return { calls, acknowledged, consumer, errors };
};

const seedJob = async () => {
  const store = createInMemoryRaceSessionStore();
  const contentHash = 'a'.repeat(64);
  const session = await store.createProcessingSession({
    userId: 'user-1',
    contentHash,
    blobKey: 'u/user-1/races/session.race',
  });
  if (!session.ok) throw new Error('failed to create test session');
  const job = await store.createJob(session.data.id, 'user-1', contentHash);
  if (!job.ok) throw new Error('failed to create test job');
  return { store, job: job.data, session: session.data };
};

const resultFields = (jobId: string, status: 'completed' | 'failed', value: unknown): string[] => [
  'schemaVersion', '1',
  'jobId', jobId,
  'status', status,
  status === 'completed' ? 'payload' : 'error',
  JSON.stringify(value),
];

describe('extraction result consumer', () => {
  it('creates its consumer group and persists valid completed results before acknowledging', async () => {
    const { store, job, session } = await seedJob();
    const harness = createHarness(store, resultFields(job.id, 'completed', payload));

    await harness.consumer.start();
    await harness.acknowledged;
    await harness.consumer.close();

    expect(harness.calls[0]).toEqual([
      'XGROUP', 'CREATE', EXTRACTION_RESULTS_STREAM, API_RESULT_CONSUMER_GROUP, '0', 'MKSTREAM',
    ]);
    expect(store.sessions.get(session.id)?.status).toBe('completed');
    expect(store.sessions.get(session.id)?.frameCount).toBe(payload.frameCount);
    expect(store.jobs.get(job.id)?.status).toBe('completed');
    expect(harness.calls.at(-1)?.[0]).toBe('XACK');
  });

  it('persists worker-declared failures before acknowledging', async () => {
    const { store, job, session } = await seedJob();
    const error = { code: 'INVALID_RACE_FILE', message: 'Header is invalid.' };
    const harness = createHarness(store, resultFields(job.id, 'failed', error));

    await harness.consumer.start();
    await harness.acknowledged;
    await harness.consumer.close();

    expect(store.sessions.get(session.id)?.status).toBe('failed');
    expect(store.jobs.get(job.id)?.error).toContain('INVALID_RACE_FILE');
    expect(harness.calls.at(-1)?.[0]).toBe('XACK');
  });

  it('marks a malformed result failed and acknowledges it when its job id is valid', async () => {
    const { store, job, session } = await seedJob();
    const harness = createHarness(store, [
      'schemaVersion', '1',
      'jobId', job.id,
      'status', 'completed',
      'payload', '{invalid json',
    ]);

    await harness.consumer.start();
    await harness.acknowledged;
    await harness.consumer.close();

    expect(store.sessions.get(session.id)?.status).toBe('failed');
    expect(store.jobs.get(job.id)?.error).toContain('INVALID_RESULT');
    expect(harness.errors).toHaveLength(1);
  });

  it('does not acknowledge when persistence fails so the result remains retryable', async () => {
    const { store, job } = await seedJob();
    let markLookupFailed = () => {};
    const lookupFailed = new Promise<void>((resolve) => {
      markLookupFailed = resolve;
    });
    const failingStore: RaceSessionStore = {
      ...store,
      async findJobById() {
        markLookupFailed();
        return { ok: false, error: { code: 'STORE_UNAVAILABLE', message: 'database unavailable' } };
      },
    };
    const harness = createHarness(failingStore, resultFields(job.id, 'completed', payload));

    await harness.consumer.start();
    await lookupFailed;
    await harness.consumer.close();

    expect(harness.calls.some(([command]) => command === 'XACK')).toBe(false);
  });

  it('acknowledges poison messages that reference an unknown job', async () => {
    const store = createInMemoryRaceSessionStore();
    const harness = createHarness(store, [
      'schemaVersion', '1',
      'jobId', randomUUID(),
      'status', 'completed',
      'payload', '{}',
    ]);

    await harness.consumer.start();
    await harness.acknowledged;
    await harness.consumer.close();

    expect(harness.calls.at(-1)?.[0]).toBe('XACK');
    expect(harness.errors).toHaveLength(2);
  });
});