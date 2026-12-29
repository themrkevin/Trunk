import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { eq, inArray, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/postgres-js';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { extractionResultSchema } from '@trunk/contracts';
import type { Database } from '#core/db/client';
import { extractionJobs, raceSessions } from '#core/db/schema';
import { createDrizzleRaceSessionStore } from './drizzle-race-session-store.js';
import type { RaceSessionStore } from '../types/race-session-store.js';

const databaseUrl = process.env.TEST_DATABASE_URL;
const migrationDirectory = fileURLToPath(new URL('../../../../../db/migrations', import.meta.url));
const fixtureUrl = new URL('../../../../../shared/fixtures/extraction-payload.sample.json', import.meta.url);

describe.skipIf(databaseUrl === undefined)('Drizzle race session store (Postgres)', () => {
  let database: Database;
  let store: RaceSessionStore;
  const testUserIds: string[] = [];

  const createTestUser = (): string => {
    const userId = `integration-${randomUUID()}`;
    testUserIds.push(userId);
    return userId;
  };

  const createSession = async (userId: string, contentHash = randomBytes(32).toString('hex')) => {
    const result = await store.createProcessingSession({
      userId,
      contentHash,
      blobKey: `u/${userId}/races/${randomUUID()}.race`,
    });
    if (!result.ok) throw new Error(`Failed to create session: ${result.error.message}`);
    return result.data;
  };

  const createJob = async (session: Awaited<ReturnType<typeof createSession>>) => {
    const result = await store.createJob(session.id, session.userId, session.contentHash);
    if (!result.ok) throw new Error(`Failed to create job: ${result.error.message}`);
    return result.data;
  };

  beforeAll(async () => {
    if (databaseUrl === undefined) throw new Error('TEST_DATABASE_URL is required');
    const databaseName = decodeURIComponent(new URL(databaseUrl).pathname.slice(1));
    if (!databaseName.endsWith('_test')) {
      throw new Error('TEST_DATABASE_URL must point to a dedicated database ending in _test');
    }
    database = drizzle(postgres(databaseUrl, { max: 1, connect_timeout: 3 }));
    await migrate(database, { migrationsFolder: migrationDirectory });
    store = createDrizzleRaceSessionStore(database);
  });

  afterAll(async () => {
    if (database !== undefined) {
      try {
        if (testUserIds.length > 0) {
          await database.delete(raceSessions).where(inArray(raceSessions.userId, testUserIds));
        }
      } finally {
        await database.$client.end();
      }
    }
  });

  it('enforces deduplication per user, not across users', async () => {
    const firstUser = createTestUser();
    const secondUser = createTestUser();
    const session = await createSession(firstUser);
    const duplicate = await store.createProcessingSession({
      userId: firstUser,
      contentHash: session.contentHash,
      blobKey: `u/${firstUser}/races/${randomUUID()}.race`,
    });
    const otherUser = await createSession(secondUser, session.contentHash);

    expect(duplicate.ok).toBe(false);
    expect(otherUser.userId).toBe(secondUser);
    expect(otherUser.contentHash).toBe(session.contentHash);
    expect((await store.findByContentHash(firstUser, session.contentHash))).toMatchObject({
      ok: true, data: { id: session.id },
    });
    expect((await store.findByContentHash(secondUser, session.contentHash))).toMatchObject({
      ok: true, data: { id: otherUser.id },
    });
  });

  it('round-trips full evidence JSONB and completes both records', async () => {
    const fixture: unknown = JSON.parse(readFileSync(fixtureUrl, 'utf8'));
    const result = extractionResultSchema.parse(fixture);
    if (result.status !== 'completed') throw new Error('Expected completed extraction fixture');
    const session = await createSession(createTestUser());
    const job = await createJob(session);

    expect((await store.completeExtraction(job.id, result.payload)).ok).toBe(true);
    const storedSession = await store.findByContentHash(session.userId, session.contentHash);
    const storedJob = await store.findJobById(job.id);
    expect(storedSession).toMatchObject({ ok: true, data: { status: 'completed', evidence: result.payload.evidence } });
    expect(storedJob).toMatchObject({ ok: true, data: { status: 'completed' } });
    if (!storedSession.ok || storedSession.data === null) throw new Error('Expected completed session');
    expect(storedSession.data.conditions).toEqual(result.payload.conditions);
    expect(storedSession.data.stats).toEqual(result.payload.stats);
    expect(storedSession.data.evidence).toEqual(result.payload.evidence);
    expect(storedSession.data.extractionVersion).toBe(result.payload.extractionVersion);
    expect(storedSession.data.extractedAt).toBeInstanceOf(Date);
  });

  it('fails both records and leaves existing records unchanged when a job is missing', async () => {
    const fixture: unknown = JSON.parse(readFileSync(fixtureUrl, 'utf8'));
    const result = extractionResultSchema.parse(fixture);
    if (result.status !== 'completed') throw new Error('Expected completed extraction fixture');
    const session = await createSession(createTestUser());
    const job = await createJob(session);

    const missingJobId = randomUUID();
    expect((await store.completeExtraction(missingJobId, result.payload)).ok).toBe(false);
    expect((await store.failExtraction(missingJobId, 'FAILED', 'missing job')).ok).toBe(false);
    expect(await store.findByContentHash(session.userId, session.contentHash)).toMatchObject({
      ok: true, data: { status: 'processing', evidence: null, error: null },
    });
    expect(await store.findJobById(job.id)).toMatchObject({ ok: true, data: { status: 'pending', error: null } });

    expect((await store.failExtraction(job.id, 'EXTRACTION_FAILED', 'invalid frame')).ok).toBe(true);
    expect(await store.findByContentHash(session.userId, session.contentHash)).toMatchObject({
      ok: true, data: { status: 'failed', error: 'EXTRACTION_FAILED: invalid frame' },
    });
    expect(await store.findJobById(job.id)).toMatchObject({
      ok: true, data: { status: 'failed', error: 'EXTRACTION_FAILED: invalid frame' },
    });
  });

  it('rolls back the session update when the job update fails', async () => {
    const fixture: unknown = JSON.parse(readFileSync(fixtureUrl, 'utf8'));
    const result = extractionResultSchema.parse(fixture);
    if (result.status !== 'completed') throw new Error('Expected completed extraction fixture');
    const session = await createSession(createTestUser());
    const job = await createJob(session);
    const suffix = randomUUID().replaceAll('-', '');
    const functionName = sql.identifier(`test_reject_job_${suffix}`);
    const triggerName = sql.identifier(`test_reject_job_${suffix}`);

    try {
      await database.execute(sql`SELECT set_config('trunk.integration_test_job', ${job.id}, false)`);
      await database.execute(sql`
        CREATE FUNCTION ${functionName}() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
          RAISE EXCEPTION 'intentional test failure';
        END;
        $$
      `);
      await database.execute(sql`
        CREATE TRIGGER ${triggerName} BEFORE UPDATE ON extraction_jobs
        FOR EACH ROW WHEN (OLD.id::text = current_setting('trunk.integration_test_job', true))
        EXECUTE FUNCTION ${functionName}()
      `);

      expect((await store.completeExtraction(job.id, result.payload)).ok).toBe(false);
      expect((await store.failExtraction(job.id, 'EXTRACTION_FAILED', 'test failure')).ok).toBe(false);
      expect(await store.findByContentHash(session.userId, session.contentHash)).toMatchObject({
        ok: true, data: { status: 'processing', evidence: null, error: null, extractedAt: null },
      });
      expect(await store.findJobById(job.id)).toMatchObject({
        ok: true, data: { status: 'pending', error: null },
      });
    } finally {
      await database.execute(sql`DROP TRIGGER IF EXISTS ${triggerName} ON extraction_jobs`);
      await database.execute(sql`DROP FUNCTION IF EXISTS ${functionName}()`);
      await database.execute(sql`SELECT set_config('trunk.integration_test_job', '', false)`);
    }
  });

  it('returns the newest pending or processing job and excludes terminal jobs', async () => {
    const session = await createSession(createTestUser());
    const oldest = await createJob(session);
    const newest = await createJob(session);
    const terminal = await createJob(session);
    await database.update(extractionJobs).set({ createdAt: new Date('2020-01-01T00:00:00Z') }).where(eq(extractionJobs.id, oldest.id));
    await database.update(extractionJobs).set({ createdAt: new Date('2020-01-02T00:00:00Z'), status: 'processing' }).where(eq(extractionJobs.id, newest.id));
    await database.update(extractionJobs).set({ createdAt: new Date('2020-01-03T00:00:00Z'), status: 'completed' }).where(eq(extractionJobs.id, terminal.id));

    expect(await store.findActiveJob(session.userId, session.contentHash)).toMatchObject({ ok: true, data: { id: newest.id } });
    await database.update(extractionJobs).set({ status: 'failed' }).where(eq(extractionJobs.id, newest.id));
    expect(await store.findActiveJob(session.userId, session.contentHash)).toMatchObject({ ok: true, data: { id: oldest.id } });
    await database.update(extractionJobs).set({ status: 'completed' }).where(eq(extractionJobs.id, oldest.id));
    expect(await store.findActiveJob(session.userId, session.contentHash)).toEqual({ ok: true, data: null });
    expect(await store.findActiveJob('other-user', session.contentHash)).toEqual({ ok: true, data: null });
  });
});