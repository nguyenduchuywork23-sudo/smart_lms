import { JobsOptions, RedisOptions } from 'bullmq';
import {
  LMS_ALL_QUEUE_NAMES,
  LMS_QUEUE_NAMES,
  LmsQueueName,
} from '@smart-lms/shared';

export const LMS_BULLMQ_CONFIG_KEY = 'lms-bullmq';

export const QUEUE_NAMES = LMS_QUEUE_NAMES;
export const ALL_QUEUE_NAMES: readonly LmsQueueName[] = LMS_ALL_QUEUE_NAMES;
export type QueueName = LmsQueueName;

export const QUEUE_CONCURRENCY: Readonly<Record<LmsQueueName, number>> = {
  [LMS_QUEUE_NAMES.GITEA_AUTOGRADE]: 4,
  [LMS_QUEUE_NAMES.SUBMISSION_INTEGRITY]: 8,
  [LMS_QUEUE_NAMES.CURRICULUM_UNLOCK]: 10,
  [LMS_QUEUE_NAMES.TELEMETRY_ROLLUP]: 2,
  [LMS_QUEUE_NAMES.ACADEMIC_WORKFLOWS]: 4,
};

export const QUEUE_DEFAULT_JOB_OPTIONS: Readonly<Record<LmsQueueName, JobsOptions>> = {
  [LMS_QUEUE_NAMES.GITEA_AUTOGRADE]: {
    attempts: 2,
    backoff: {
      type: 'exponential',
      delay: 2000,
    },
    removeOnComplete: { count: 200 },
    removeOnFail: { count: 500 },
  },
  [LMS_QUEUE_NAMES.SUBMISSION_INTEGRITY]: {
    attempts: 3,
    backoff: {
      type: 'exponential',
      delay: 1500,
    },
    removeOnComplete: { count: 500 },
    removeOnFail: { count: 500 },
  },
  [LMS_QUEUE_NAMES.CURRICULUM_UNLOCK]: {
    attempts: 3,
    backoff: {
      type: 'exponential',
      delay: 1000,
    },
    removeOnComplete: { count: 500 },
    removeOnFail: { count: 300 },
  },
  [LMS_QUEUE_NAMES.TELEMETRY_ROLLUP]: {
    attempts: 2,
    backoff: {
      type: 'fixed',
      delay: 3000,
    },
    removeOnComplete: { count: 100 },
    removeOnFail: { count: 200 },
  },
  [LMS_QUEUE_NAMES.ACADEMIC_WORKFLOWS]: {
    attempts: 3,
    backoff: {
      type: 'exponential',
      delay: 2000,
    },
    removeOnComplete: { count: 200 },
    removeOnFail: { count: 500 },
  },
};

/**
 * Builds canonical Redis connection options for BullMQ (`db: 1` by default per ARCHITECTURE_SPEC.md).
 */
export function buildBullRedisConnectionOptions(): RedisOptions {
  const host = process.env.REDIS_HOST ?? 'localhost';
  const port = Number.parseInt(process.env.REDIS_PORT ?? '6379', 10);
  const password = process.env.REDIS_PASSWORD || undefined;
  const queueDb = Number.parseInt(process.env.REDIS_QUEUE_DB ?? '1', 10);

  return {
    host,
    port: Number.isNaN(port) ? 6379 : port,
    password,
    db: Number.isNaN(queueDb) ? 1 : queueDb,
    maxRetriesPerRequest: null,
    enableReadyCheck: false,
  };
}

export function resolveBullPrefix(): string {
  return process.env.BULLMQ_PREFIX ?? 'bull';
}
