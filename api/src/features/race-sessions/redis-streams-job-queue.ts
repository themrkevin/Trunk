import { err, ok } from '#core/types/result';
import type { Result } from '#core/types/result';
import type { ExtractionJobMessage, JobQueue, JobQueueError } from './types/job-queue.js';

export const EXTRACTION_JOB_STREAM = 'race-extraction-jobs';

export type RedisStreamPublisher = {
  readonly xadd: (key: string, ...args: string[]) => Promise<string | null>;
};

export const createRedisStreamsJobQueue = (redis: RedisStreamPublisher): JobQueue => ({
  async enqueue(message: ExtractionJobMessage): Promise<Result<string, JobQueueError>> {
    try {
      const entryId = await redis.xadd(
        EXTRACTION_JOB_STREAM,
        '*',
        'jobId', message.jobId,
        'contentHash', message.contentHash,
        'blobKey', message.blobKey,
        'schemaVersion', String(message.schemaVersion),
      );
      if (entryId === null) {
        return err({ code: 'QUEUE_UNAVAILABLE', message: 'Redis did not return a stream entry id.' });
      }
      return ok(entryId);
    } catch (error: unknown) {
      return err({
        code: 'QUEUE_UNAVAILABLE',
        message: error instanceof Error ? error.message : String(error),
      });
    }
  },
});