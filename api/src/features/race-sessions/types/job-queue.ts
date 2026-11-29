import type { Result } from '#core/types/result';

export type ExtractionJobMessage = {
  readonly jobId: string;
  readonly contentHash: string;
  readonly blobKey: string;
  readonly schemaVersion: 1;
};

export type JobQueueError = {
  readonly code: 'QUEUE_UNAVAILABLE';
  readonly message: string;
};

export type JobQueue = {
  readonly enqueue: (message: ExtractionJobMessage) => Promise<Result<string, JobQueueError>>;
};