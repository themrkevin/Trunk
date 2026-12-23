import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { createInMemoryJobQueue } from './in-memory-job-queue.js';
import { createFakeBlobStore } from './stores/fake-blob-store.js';
import { createInMemoryRaceSessionStore } from './stores/in-memory-race-session-store.js';
import { createRaceSessionService } from './service.js';

const user = { id: 'user-1' };
const blobKey = 'u/user-1/races/session.race';
const bytes = new TextEncoder().encode('synthetic race file bytes');
const contentHash = createHash('sha256').update(bytes).digest('hex');

const makeService = (queue = createInMemoryJobQueue()) => {
  const blobStore = createFakeBlobStore({ [blobKey]: bytes });
  const sessionStore = createInMemoryRaceSessionStore();
  return {
    blobStore,
    sessionStore,
    queue,
    service: createRaceSessionService(blobStore, sessionStore, queue),
  };
};

describe('race session service', () => {
  it('creates a session and enqueues extraction for a new blob', async () => {
    const { service, queue, sessionStore } = makeService();

    const result = await service.resolve(user, blobKey);

    expect(result).toMatchObject({ ok: true, data: { kind: 'accepted' } });
    if (!result.ok || result.data.kind !== 'accepted') throw new Error('expected accepted result');
    expect(queue.messages).toEqual([{
      jobId: result.data.jobId,
      contentHash,
      blobKey,
      schemaVersion: 1,
    }]);
    expect(sessionStore.sessions.size).toBe(1);
    expect(sessionStore.jobs.get(result.data.jobId)?.status).toBe('processing');
  });

  it('rejects keys outside the authenticated user prefix before accessing storage', async () => {
    const { service, blobStore } = makeService();

    const result = await service.resolve(user, 'u/other-user/races/session.race');

    expect(result).toEqual({
      ok: false,
      error: { code: 'INVALID_REQUEST', message: 'blob key is outside the authenticated user\'s race prefix.' },
    });
    expect(blobStore.objects.size).toBe(1);
  });

  it('returns a completed session without enqueueing duplicate work', async () => {
    const { service, queue, sessionStore } = makeService();
    const created = await sessionStore.createProcessingSession({
      userId: user.id,
      contentHash,
      blobKey,
    });
    if (!created.ok) throw new Error('failed to seed session');
    const completed = { ...created.data, status: 'completed' as const, extractionVersion: 1 };
    sessionStore.sessions.set(completed.id, completed);

    const result = await service.resolve(user, blobKey);

    expect(result).toEqual({ ok: true, data: { kind: 'completed', session: completed } });
    expect(queue.messages).toEqual([]);
  });

  it('lazily reprocesses an outdated completed session', async () => {
    const { service, queue, sessionStore } = makeService();
    const created = await sessionStore.createProcessingSession({
      userId: user.id,
      contentHash,
      blobKey,
    });
    if (!created.ok) throw new Error('failed to seed session');
    sessionStore.sessions.set(created.data.id, {
      ...created.data,
      status: 'completed',
      extractionVersion: 0,
      evidence: [],
    });

    const result = await service.resolve(user, blobKey);

    expect(result).toMatchObject({ ok: true, data: { kind: 'accepted' } });
    expect(queue.messages).toHaveLength(1);
    expect(sessionStore.sessions.get(created.data.id)).toMatchObject({
      status: 'processing',
      extractionVersion: 0,
      evidence: [],
    });
  });

  it('lazily reprocesses an unversioned completed session', async () => {
    const { service, queue, sessionStore } = makeService();
    const created = await sessionStore.createProcessingSession({
      userId: user.id,
      contentHash,
      blobKey,
    });
    if (!created.ok) throw new Error('failed to seed session');
    sessionStore.sessions.set(created.data.id, {
      ...created.data,
      status: 'completed',
      extractionVersion: null,
    });

    const result = await service.resolve(user, blobKey);

    expect(result).toMatchObject({ ok: true, data: { kind: 'accepted' } });
    expect(queue.messages).toHaveLength(1);
  });

  it('returns the active job instead of enqueueing duplicate work', async () => {
    const { service, queue, sessionStore } = makeService();
    const created = await sessionStore.createProcessingSession({ userId: user.id, contentHash, blobKey });
    if (!created.ok) throw new Error('failed to seed session');
    const job = await sessionStore.createJob(created.data.id, user.id, contentHash);
    if (!job.ok) throw new Error('failed to seed job');

    const result = await service.resolve(user, blobKey);

    expect(result).toEqual({ ok: true, data: { kind: 'accepted', jobId: job.data.id } });
    expect(queue.messages).toEqual([]);
  });

  it('re-enqueues a failed session as a new extraction attempt', async () => {
    const { service, queue, sessionStore } = makeService();
    const created = await sessionStore.createProcessingSession({ userId: user.id, contentHash, blobKey });
    if (!created.ok) throw new Error('failed to seed session');
    const previousJob = await sessionStore.createJob(created.data.id, user.id, contentHash);
    if (!previousJob.ok) throw new Error('failed to seed job');
    await sessionStore.failExtraction(previousJob.data.id, 'EXTRACTION_FAILED', 'retry me');

    const result = await service.resolve(user, blobKey);

    expect(result).toMatchObject({ ok: true, data: { kind: 'accepted' } });
    expect(queue.messages).toHaveLength(1);
    expect(sessionStore.jobs.size).toBe(2);
  });

  it('marks the session and job failed when enqueueing fails', async () => {
    const queue = createInMemoryJobQueue({
      enqueueError: { code: 'QUEUE_UNAVAILABLE', message: 'Redis is unavailable.' },
    });
    const { service, sessionStore } = makeService(queue);

    const result = await service.resolve(user, blobKey);

    expect(result).toEqual({
      ok: false,
      error: { code: 'ENQUEUE_FAILED', message: 'Redis is unavailable.' },
    });
    expect([...sessionStore.sessions.values()][0]?.status).toBe('failed');
    expect([...sessionStore.jobs.values()][0]?.status).toBe('failed');
  });
});