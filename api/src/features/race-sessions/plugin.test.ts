import { describe, expect, it } from 'vitest';
import type { Authenticator } from '#core/auth';
import type { TrunkConfig } from '#core/config';
import { buildApp } from '#app';
import { createInMemoryJobQueue } from './in-memory-job-queue.js';
import { createFakeBlobStore } from './stores/fake-blob-store.js';
import { createInMemoryRaceSessionStore } from './stores/in-memory-race-session-store.js';
import { createRaceSessionService } from './service.js';
import type { CompleteExtractionInput } from './types/race-session-store.js';

const config: TrunkConfig = {
  port: 3000,
  host: '127.0.0.1',
  geminiApiKey: 'test-only-key',
  geminiModel: 'test-model',
  credentialLifetimeMinutes: 30,
  newSessionLifetimeMinutes: 1,
  authenticationRequired: false,
  s3: {
    region: 'us-east-2',
    bucket: 'test-bucket',
    accessKey: '',
    secretKey: '',
  },
};

const userId = 'user-1';
const blobKey = `u/${userId}/races/session.race`;
const payload: CompleteExtractionInput = {
  extractionVersion: 1,
  fileSizeBytes: 15,
  frameCount: 1,
  sampleRateHz: 60,
  durationSeconds: 1 / 60,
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
    speed: { minimum: null, maximum: null },
    peakAccelerationEvent: null,
    peakLateralCentripetalEvent: null,
    invalidPacketCount: 0,
    sequenceGapCount: 0,
  },
  evidence: [],
};

const authenticator: Authenticator = {
  authenticate(header) {
    if (header === 'Bearer other') {
      return { ok: true, data: { id: 'other-user' } };
    }
    return header === 'Bearer test'
      ? { ok: true, data: { id: userId } }
      : { ok: false, error: { code: 'UNAUTHENTICATED', message: 'Authentication is required.' } };
  },
};

const createHarness = (queue = createInMemoryJobQueue()) => {
  const blobStore = createFakeBlobStore({ [blobKey]: new TextEncoder().encode('fake race bytes') });
  const sessionStore = createInMemoryRaceSessionStore();
  const service = createRaceSessionService(blobStore, sessionStore, queue);
  const app = buildApp(config, { authenticator, raceSessionService: service });
  return { app, service, sessionStore, queue };
};

describe('race sessions plugin', () => {
  it('requires authentication and validates resolve request bodies', async () => {
    const { app } = createHarness();
    try {
      const unauthenticated = await app.inject({
        method: 'POST',
        url: '/v1/race-sessions/resolve',
        payload: { blobKey },
      });
      const invalid = await app.inject({
        method: 'POST',
        url: '/v1/race-sessions/resolve',
        headers: { authorization: 'Bearer test' },
        payload: { wrong: 'value' },
      });

      expect(unauthenticated.statusCode).toBe(401);
      expect(invalid.statusCode).toBe(400);
    } finally {
      await app.close();
    }
  });

  it('accepts a new job, exposes its status, and hides jobs from other users', async () => {
    const { app, service } = createHarness();
    try {
      const accepted = await app.inject({
        method: 'POST',
        url: '/v1/race-sessions/resolve',
        headers: { authorization: 'Bearer test' },
        payload: { blobKey },
      });
      const acceptedBody = accepted.json<{ ok: boolean; data: { jobId: string; statusUrl: string } }>();
      const status = await app.inject({
        method: 'GET',
        url: acceptedBody.data.statusUrl,
        headers: { authorization: 'Bearer test' },
      });
      const hidden = await service.getJob({ id: 'other-user' }, acceptedBody.data.jobId);

      expect(accepted.statusCode).toBe(202);
      expect(acceptedBody.data.statusUrl).toBe(`/v1/race-sessions/jobs/${acceptedBody.data.jobId}`);
      expect(status.statusCode).toBe(200);
      expect(status.json()).toMatchObject({ ok: true, data: { status: 'processing' } });
      expect(hidden).toEqual({ ok: true, data: null });
    } finally {
      await app.close();
    }
  });

  it('returns not-found for missing blobs and rejects another user\'s prefix', async () => {
    const { app } = createHarness();
    try {
      const missing = await app.inject({
        method: 'POST',
        url: '/v1/race-sessions/resolve',
        headers: { authorization: 'Bearer test' },
        payload: { blobKey: `u/${userId}/races/missing.race` },
      });
      const wrongOwner = await app.inject({
        method: 'POST',
        url: '/v1/race-sessions/resolve',
        headers: { authorization: 'Bearer test' },
        payload: { blobKey: 'u/other-user/races/session.race' },
      });

      expect(missing.statusCode).toBe(404);
      expect(wrongOwner.statusCode).toBe(400);
    } finally {
      await app.close();
    }
  });

  it('serves completed sessions and deduplicates repeated resolve requests', async () => {
    const { app, sessionStore, queue } = createHarness();
    try {
      const accepted = await app.inject({
        method: 'POST', url: '/v1/race-sessions/resolve',
        headers: { authorization: 'Bearer test' }, payload: { blobKey },
      });
      expect(accepted.statusCode).toBe(202);
      const { jobId } = accepted.json<{ data: { jobId: string } }>().data;
      const job = await sessionStore.findJobById(jobId);
      if (!job.ok || job.data === null) throw new Error('expected created job');
      expect((await sessionStore.completeExtraction(jobId, payload)).ok).toBe(true);

      const completed = await app.inject({
        method: 'GET', url: `/v1/race-sessions/${job.data.raceSessionId}`,
        headers: { authorization: 'Bearer test' },
      });
      const repeated = await app.inject({
        method: 'POST', url: '/v1/race-sessions/resolve',
        headers: { authorization: 'Bearer test' }, payload: { blobKey },
      });
      const otherUser = await app.inject({
        method: 'GET', url: `/v1/race-sessions/${job.data.raceSessionId}`,
        headers: { authorization: 'Bearer other' },
      });
      expect(completed.statusCode).toBe(200);
      expect(completed.json()).toMatchObject({ ok: true, data: { status: 'completed', frameCount: 1 } });
      expect(repeated.statusCode).toBe(200);
      expect(repeated.json()).toMatchObject({ ok: true, data: { contentHash: job.data.contentHash } });
      expect(otherUser.statusCode).toBe(404);
      expect(otherUser.json()).toMatchObject({ ok: false, error: { code: 'SESSION_NOT_FOUND' } });
      expect(queue.messages).toHaveLength(1);
    } finally {
      await app.close();
    }
  });

  it('protects job and session reads by authenticated user', async () => {
    const { app } = createHarness();
    try {
      const accepted = await app.inject({
        method: 'POST', url: '/v1/race-sessions/resolve',
        headers: { authorization: 'Bearer test' }, payload: { blobKey },
      });
      const { statusUrl } = accepted.json<{ data: { statusUrl: string } }>().data;
      const unauthorized = await app.inject({ method: 'GET', url: statusUrl });
      const hidden = await app.inject({ method: 'GET', url: statusUrl, headers: { authorization: 'Bearer other' } });
      const missingJob = await app.inject({
        method: 'GET', url: '/v1/race-sessions/jobs/00000000-0000-4000-8000-000000000001',
        headers: { authorization: 'Bearer test' },
      });
      const missingSession = await app.inject({
        method: 'GET', url: `/v1/race-sessions/${'a'.repeat(64)}`,
        headers: { authorization: 'Bearer test' },
      });
      expect(unauthorized.statusCode).toBe(401);
      expect(hidden.statusCode).toBe(404);
      expect(hidden.json()).toMatchObject({ ok: false, error: { code: 'JOB_NOT_FOUND' } });
      expect(missingJob.statusCode).toBe(404);
      expect(missingSession.statusCode).toBe(404);
      expect(missingSession.json()).toMatchObject({ ok: false, error: { code: 'SESSION_NOT_FOUND' } });
    } finally {
      await app.close();
    }
  });

  it('returns 502 and records failure when the queue is unavailable', async () => {
    const queue = createInMemoryJobQueue({
      enqueueError: { code: 'QUEUE_UNAVAILABLE', message: 'Redis is unavailable.' },
    });
    const { app, sessionStore } = createHarness(queue);
    try {
      const response = await app.inject({
        method: 'POST', url: '/v1/race-sessions/resolve',
        headers: { authorization: 'Bearer test' }, payload: { blobKey },
      });
      expect(response.statusCode).toBe(502);
      expect(response.json()).toMatchObject({ ok: false, error: { code: 'ENQUEUE_FAILED' } });
      expect([...sessionStore.jobs.values()][0]?.status).toBe('failed');
      expect([...sessionStore.sessions.values()][0]?.status).toBe('failed');
    } finally {
      await app.close();
    }
  });
});