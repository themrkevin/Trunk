import { describe, expect, it } from 'vitest';
import { createInMemoryJobQueue } from './in-memory-job-queue.js';
import type { ExtractionJobMessage } from './types/job-queue.js';

const message: ExtractionJobMessage = {
  jobId: 'job-1',
  contentHash: 'a'.repeat(64),
  blobKey: 'u/user-1/races/session.race',
  schemaVersion: 1,
};

describe('in-memory job queue', () => {
  it('records messages and returns deterministic entry ids', async () => {
    const queue = createInMemoryJobQueue();

    await expect(queue.enqueue(message)).resolves.toEqual({ ok: true, data: 'memory-1' });
    await expect(queue.enqueue(message)).resolves.toEqual({ ok: true, data: 'memory-2' });
    expect(queue.messages).toEqual([message, message]);
  });

  it('returns a configured enqueue error without recording the message', async () => {
    const error = { code: 'QUEUE_UNAVAILABLE' as const, message: 'Redis is unavailable.' };
    const queue = createInMemoryJobQueue({ enqueueError: error });

    await expect(queue.enqueue(message)).resolves.toEqual({ ok: false, error });
    expect(queue.messages).toEqual([]);
  });
});