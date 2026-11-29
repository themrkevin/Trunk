import { describe, expect, it } from 'vitest';
import { createRedisStreamsJobQueue, EXTRACTION_JOB_STREAM } from './redis-streams-job-queue.js';

const message = {
  jobId: 'job-1',
  contentHash: 'a'.repeat(64),
  blobKey: 'u/user-1/races/session.race',
  schemaVersion: 1 as const,
};

describe('Redis Streams job queue', () => {
  it('publishes the extraction message and returns the stream entry id', async () => {
    const calls: string[][] = [];
    const queue = createRedisStreamsJobQueue({
      async xadd(...args) {
        calls.push(args);
        return '1710000000000-0';
      },
    });

    await expect(queue.enqueue(message)).resolves.toEqual({ ok: true, data: '1710000000000-0' });
    expect(calls).toEqual([[
      EXTRACTION_JOB_STREAM,
      '*',
      'jobId', 'job-1',
      'contentHash', 'a'.repeat(64),
      'blobKey', 'u/user-1/races/session.race',
      'schemaVersion', '1',
    ]]);
  });

  it('maps Redis errors and missing entry ids to queue errors', async () => {
    const failed = createRedisStreamsJobQueue({
      async xadd() {
        throw new Error('connection refused');
      },
    });
    const missingId = createRedisStreamsJobQueue({
      async xadd() {
        return null;
      },
    });

    await expect(failed.enqueue(message)).resolves.toEqual({
      ok: false,
      error: { code: 'QUEUE_UNAVAILABLE', message: 'connection refused' },
    });
    await expect(missingId.enqueue(message)).resolves.toEqual({
      ok: false,
      error: { code: 'QUEUE_UNAVAILABLE', message: 'Redis did not return a stream entry id.' },
    });
  });
});