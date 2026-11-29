import { describe, expect, it } from 'vitest';
import type { Authenticator } from '#core/auth';
import type { TrunkConfig } from '#core/config';
import { buildApp } from '#app';
import { createInMemoryJobQueue } from './in-memory-job-queue.js';
import { createFakeBlobStore } from './stores/fake-blob-store.js';
import { createInMemoryRaceSessionStore } from './stores/in-memory-race-session-store.js';
import { createRaceSessionService } from './service.js';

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

const authenticator: Authenticator = {
  authenticate(header) {
    return header === 'Bearer test'
      ? { ok: true, data: { id: userId } }
      : { ok: false, error: { code: 'UNAUTHENTICATED', message: 'Authentication is required.' } };
  },
};

const createHarness = () => {
  const blobStore = createFakeBlobStore({ [blobKey]: new TextEncoder().encode('fake race bytes') });
  const sessionStore = createInMemoryRaceSessionStore();
  const queue = createInMemoryJobQueue();
  const service = createRaceSessionService(blobStore, sessionStore, queue);
  const app = buildApp(config, { authenticator, raceSessionService: service });
  return { app, service };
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
});