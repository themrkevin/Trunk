import { ok } from '#core/types/result';
import type { Result } from '#core/types/result';
import type { ExtractionJobMessage, JobQueue, JobQueueError } from './types/job-queue.js';

export type InMemoryJobQueueOptions = {
  readonly enqueueError?: JobQueueError;
};

export const createInMemoryJobQueue = (
  options: InMemoryJobQueueOptions = {},
): JobQueue & { readonly messages: ExtractionJobMessage[] } => {
  const messages: ExtractionJobMessage[] = [];

  return {
    messages,
    async enqueue(message): Promise<Result<string, JobQueueError>> {
      if (options.enqueueError !== undefined) {
        return { ok: false, error: options.enqueueError };
      }

      messages.push(message);
      return ok(`memory-${messages.length}`);
    },
  };
};