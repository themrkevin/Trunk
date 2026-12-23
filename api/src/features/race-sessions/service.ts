import { createHash } from 'node:crypto';
import type { AuthenticatedSubject } from '#core/auth';
import { err, ok, type Result } from '#core/types/result';
import type { BlobStore, BlobStoreError } from './types/blob-store.js';
import { validateBlobKey } from './types/blob-store.js';
import type { ExtractionJobRecord, RaceSessionRecord, RaceSessionStore, RaceSessionStoreError } from './types/race-session-store.js';
import type { JobQueue } from './types/job-queue.js';

export const CURRENT_EXTRACTION_VERSION = 1;

export type ResolveRaceSessionError = {
  readonly code: 'INVALID_REQUEST' | 'BLOB_NOT_FOUND' | 'BLOB_UNAVAILABLE' | 'STORE_UNAVAILABLE' | 'ENQUEUE_FAILED';
  readonly message: string;
};

export type ResolveRaceSessionResult =
  | { readonly kind: 'completed'; readonly session: RaceSessionRecord }
  | { readonly kind: 'accepted'; readonly jobId: string };

export type RaceSessionJobStatus = {
  readonly jobId: string;
  readonly status: ExtractionJobRecord['status'];
  readonly contentHash: string;
  readonly error: string | null;
};

export type RaceSessionService = {
  readonly resolve: (
    subject: AuthenticatedSubject,
    blobKey: string,
  ) => Promise<Result<ResolveRaceSessionResult, ResolveRaceSessionError>>;
  readonly getJob: (
    subject: AuthenticatedSubject,
    jobId: string,
  ) => Promise<Result<RaceSessionJobStatus | null, ResolveRaceSessionError>>;
  readonly getSession: (
    subject: AuthenticatedSubject,
    raceSessionId: string,
  ) => Promise<Result<RaceSessionRecord | null, ResolveRaceSessionError>>;
};

const mapBlobError = (error: BlobStoreError): ResolveRaceSessionError => {
  if (error.code === 'NOT_FOUND') {
    return { code: 'BLOB_NOT_FOUND', message: 'Race session blob was not found.' };
  }
  if (error.code === 'INVALID_KEY') {
    return { code: 'INVALID_REQUEST', message: error.message };
  }
  return { code: 'BLOB_UNAVAILABLE', message: error.message };
};

const mapStoreError = (error: RaceSessionStoreError): ResolveRaceSessionError => ({
  code: 'STORE_UNAVAILABLE',
  message: error.message,
});

const hashStream = async (stream: NodeJS.ReadableStream): Promise<string> => {
  const hash = createHash('sha256');
  for await (const chunk of stream) {
    hash.update(chunk);
  }
  return hash.digest('hex');
};

export const createRaceSessionService = (
  blobStore: BlobStore,
  sessionStore: RaceSessionStore,
  jobQueue: JobQueue,
): RaceSessionService => ({
  async resolve(subject, blobKey): Promise<Result<ResolveRaceSessionResult, ResolveRaceSessionError>> {
    const validatedKey = validateBlobKey(blobKey);
    if (!validatedKey.ok) {
      return err({ code: 'INVALID_REQUEST', message: validatedKey.error.message });
    }

    if (!validatedKey.data.startsWith(`u/${subject.id}/races/`)) {
      return err({ code: 'INVALID_REQUEST', message: 'blob key is outside the authenticated user\'s race prefix.' });
    }

    const stat = await blobStore.stat(validatedKey.data);
    if (!stat.ok) {
      return err(mapBlobError(stat.error));
    }

    const opened = await blobStore.openRead(validatedKey.data);
    if (!opened.ok) {
      return err(mapBlobError(opened.error));
    }

    let contentHash: string;
    try {
      contentHash = await hashStream(opened.data);
    } catch (error: unknown) {
      return err({
        code: 'BLOB_UNAVAILABLE',
        message: error instanceof Error ? error.message : 'Unable to read race session blob.',
      });
    }

    const existing = await sessionStore.findByContentHash(subject.id, contentHash);
    if (!existing.ok) {
      return err(mapStoreError(existing.error));
    }

    if (
      existing.data?.status === 'completed'
      && existing.data.extractionVersion !== null
      && existing.data.extractionVersion >= CURRENT_EXTRACTION_VERSION
    ) {
      return ok({ kind: 'completed', session: existing.data });
    }

    const activeJob = await sessionStore.findActiveJob(subject.id, contentHash);
    if (!activeJob.ok) {
      return err(mapStoreError(activeJob.error));
    }
    if (activeJob.data !== null) {
      return ok({ kind: 'accepted', jobId: activeJob.data.id });
    }

    let session = existing.data;
    if (session === null) {
      const created = await sessionStore.createProcessingSession({
        userId: subject.id,
        contentHash,
        blobKey: validatedKey.data,
        fileSizeBytes: stat.data.sizeBytes,
      });
      if (!created.ok) {
        return err(mapStoreError(created.error));
      }
      session = created.data;
    }

    const createdJob = existing.data?.status === 'completed' || existing.data?.status === 'failed'
      ? await sessionStore.startReprocessing(session.id, subject.id, contentHash)
      : await sessionStore.createJob(session.id, subject.id, contentHash);
    if (!createdJob.ok) {
      return err(mapStoreError(createdJob.error));
    }

    const queued = await jobQueue.enqueue({
      jobId: createdJob.data.id,
      contentHash,
      blobKey: session.blobKey,
      schemaVersion: 1,
    });
    if (!queued.ok) {
      const failed = await sessionStore.failExtraction(createdJob.data.id, 'ENQUEUE_FAILED', queued.error.message);
      if (!failed.ok) {
        return err(mapStoreError(failed.error));
      }
      return err({ code: 'ENQUEUE_FAILED', message: queued.error.message });
    }

    const marked = await sessionStore.markJobEnqueued(createdJob.data.id, queued.data);
    if (!marked.ok) {
      return err(mapStoreError(marked.error));
    }

    return ok({ kind: 'accepted', jobId: createdJob.data.id });
  },

  async getJob(subject, jobId): Promise<Result<RaceSessionJobStatus | null, ResolveRaceSessionError>> {
    const result = await sessionStore.findJobById(jobId);
    if (!result.ok) {
      return err(mapStoreError(result.error));
    }
    if (result.data === null || result.data.userId !== subject.id) {
      return ok(null);
    }
    return ok({
      jobId: result.data.id,
      status: result.data.status,
      contentHash: result.data.contentHash,
      error: result.data.error,
    });
  },

  async getSession(subject, raceSessionId): Promise<Result<RaceSessionRecord | null, ResolveRaceSessionError>> {
    const result = await sessionStore.findById(subject.id, raceSessionId);
    if (!result.ok) {
      return err(mapStoreError(result.error));
    }
    return ok(result.data?.status === 'completed' ? result.data : null);
  },
});