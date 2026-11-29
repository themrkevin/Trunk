import { Redis } from 'ioredis';
import type { TrunkConfig } from '#core/config';
import { createDatabase } from '#core/db/client';
import { createDrizzleRaceSessionStore } from './stores/drizzle-race-session-store.js';
import { createInMemoryRaceSessionStore } from './stores/in-memory-race-session-store.js';
import { s3BlobStoreFromConfig } from './stores/s3-blob-store.js';
import { createInMemoryJobQueue } from './in-memory-job-queue.js';
import { createRedisStreamsJobQueue } from './redis-streams-job-queue.js';
import { createRaceSessionService } from './service.js';
import type { RaceSessionService } from './service.js';
import { createExtractionResultConsumer } from './result-consumer.js';
import type { ExtractionResultConsumer } from './result-consumer.js';
import type { JobQueue } from './types/job-queue.js';
import type { BlobStore } from './types/blob-store.js';
import type { RaceSessionStore } from './types/race-session-store.js';

export type RaceSessionFeatureDependencies = {
  readonly raceSessionService?: RaceSessionService;
  readonly raceSessionStore?: RaceSessionStore;
  readonly blobStore?: BlobStore;
  readonly jobQueue?: JobQueue;
  readonly onError?: (message: string, error: unknown) => void;
};

export type RaceSessionFeature = {
  readonly service: RaceSessionService;
  readonly start: () => Promise<void>;
  readonly close: () => Promise<void>;
};

export const createRaceSessionFeature = (
  config: TrunkConfig,
  dependencies: RaceSessionFeatureDependencies = {},
): RaceSessionFeature => {
  if (dependencies.raceSessionService !== undefined) {
    return {
      service: dependencies.raceSessionService,
      start: async () => {},
      close: async () => {},
    };
  }

  const database = dependencies.raceSessionStore === undefined && config.databaseUrl !== undefined
    ? createDatabase(config.databaseUrl)
    : undefined;
  const redis = dependencies.jobQueue === undefined && config.redisUrl !== undefined
    ? new Redis(config.redisUrl)
    : undefined;
  const raceSessionStore = dependencies.raceSessionStore ?? (
    database === undefined ? createInMemoryRaceSessionStore() : createDrizzleRaceSessionStore(database)
  );
  const blobStore = dependencies.blobStore ?? s3BlobStoreFromConfig(config.s3);
  const jobQueue = dependencies.jobQueue ?? (
    redis === undefined ? createInMemoryJobQueue() : createRedisStreamsJobQueue(redis)
  );
  const resultRedis = redis?.duplicate();
  const resultConsumer: ExtractionResultConsumer | undefined = resultRedis === undefined
    ? undefined
    : createExtractionResultConsumer({
        redis: {
          async call(command, ...args) {
            return await resultRedis.call(command, ...args);
          },
          disconnect() {
            resultRedis.disconnect();
          },
        },
        store: raceSessionStore,
        onError: dependencies.onError ?? ((message, error) => console.error(message, error)),
      });

  return {
    service: createRaceSessionService(blobStore, raceSessionStore, jobQueue),
    async start(): Promise<void> {
      await resultConsumer?.start();
    },
    async close(): Promise<void> {
      await resultConsumer?.close();
      redis?.disconnect();
      await database?.$client.end();
    },
  };
};