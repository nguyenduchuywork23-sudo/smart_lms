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

export const BUSINESS_QUEUE_NAMES: readonly LmsQueueName[] = [
  LMS_QUEUE_NAMES.SUBMISSION_INTEGRITY,
  LMS_QUEUE_NAMES.CURRICULUM_UNLOCK,
  LMS_QUEUE_NAMES.TELEMETRY_ROLLUP,
  LMS_QUEUE_NAMES.ACADEMIC_WORKFLOWS,
];

export type AutogradeSandboxMode =
  | 'disabled'
  | 'isolated-container'
  | 'external-runner'
  | 'in-process-dev';

const VALID_SANDBOX_MODES: ReadonlySet<string> = new Set<AutogradeSandboxMode>([
  'disabled',
  'isolated-container',
  'external-runner',
  'in-process-dev',
]);

/**
 * Resolves the configured Auto-Grader execution boundary mode.
 * Defaults to `'disabled'` so untrusted student code is NEVER executed accidentally
 * inside the trusted Worker container holding database/Redis/MinIO/Gitea credentials.
 */
export function resolveAutogradeSandboxMode(
  env: NodeJS.ProcessEnv = process.env,
): AutogradeSandboxMode {
  const raw = (env.AUTOGRADE_SANDBOX_MODE ?? '').trim().toLowerCase();
  if (!raw) {
    return 'disabled';
  }
  if (!VALID_SANDBOX_MODES.has(raw)) {
    return 'disabled';
  }
  return raw as AutogradeSandboxMode;
}

/**
 * Determines whether the `gitea-autograde` BullMQ consumer is allowed to start.
 * Business queues (`submission-integrity`, `curriculum-unlock`, `telemetry-rollup`,
 * `academic-workflows`) run independently even when this returns `false`!
 *
 * Rules:
 *  - `ENABLE_GITEA_AUTOGRADE` MUST equal `'true'`.
 *  - `in-process-dev` is strictly forbidden in `NODE_ENV=production` and requires
 *    `ALLOW_IN_PROCESS_AUTOGRADE_SANDBOX=true`.
 *  - `external-runner` requires a non-empty `AUTOGRADE_RUNNER_URL`.
 *  - `isolated-container` requires `AUTOGRADE_RUNNER_SOCKET` or `AUTOGRADE_USE_ISOLATED_CLI=true`
 *    (explicitly opted in on a dedicated non-privileged sandbox host/runner).
 */
export function isGiteaAutogradeQueueEnabled(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  if (env.ENABLE_GITEA_AUTOGRADE !== 'true') {
    return false;
  }
  const mode = resolveAutogradeSandboxMode(env);
  if (mode === 'disabled') {
    return false;
  }
  if (mode === 'in-process-dev') {
    return (
      env.NODE_ENV !== 'production' &&
      env.ALLOW_IN_PROCESS_AUTOGRADE_SANDBOX === 'true'
    );
  }
  if (mode === 'external-runner') {
    return Boolean(env.AUTOGRADE_RUNNER_URL?.trim());
  }
  if (mode === 'isolated-container') {
    return Boolean(
      env.AUTOGRADE_USE_ISOLATED_CLI === 'true' ||
        env.AUTOGRADE_RUNNER_SOCKET?.trim(),
    );
  }
  return false;
}

export function resolveActiveQueueNames(
  env: NodeJS.ProcessEnv = process.env,
): readonly LmsQueueName[] {
  return isGiteaAutogradeQueueEnabled(env)
    ? ALL_QUEUE_NAMES
    : BUSINESS_QUEUE_NAMES;
}

export function resolveDisabledQueueNames(
  env: NodeJS.ProcessEnv = process.env,
): readonly LmsQueueName[] {
  return isGiteaAutogradeQueueEnabled(env)
    ? []
    : [LMS_QUEUE_NAMES.GITEA_AUTOGRADE];
}

const MAX_QUEUE_CONCURRENCY = 32;

function parsePositiveConcurrencyEnv(rawValue: string | undefined): number | undefined {
  if (!rawValue) {
    return undefined;
  }
  const trimmed = rawValue.trim();
  if (!/^[1-9]\d*$/.test(trimmed)) {
    return undefined;
  }
  const parsed = Number.parseInt(trimmed, 10);
  if (!Number.isInteger(parsed) || parsed < 1) {
    return undefined;
  }
  return Math.min(parsed, MAX_QUEUE_CONCURRENCY);
}

/**
 * Resolves `t3.small`-safe BullMQ worker concurrencies, supporting global
 * `WORKER_CONCURRENCY` and per-queue `WORKER_CONCURRENCY_*` overrides.
 */
export function resolveQueueConcurrency(
  env: NodeJS.ProcessEnv = process.env,
): Readonly<Record<LmsQueueName, number>> {
  const globalOverride = parsePositiveConcurrencyEnv(env.WORKER_CONCURRENCY);
  return {
    [LMS_QUEUE_NAMES.GITEA_AUTOGRADE]:
      parsePositiveConcurrencyEnv(env.WORKER_CONCURRENCY_AUTOGRADE) ??
      globalOverride ??
      1,
    [LMS_QUEUE_NAMES.SUBMISSION_INTEGRITY]:
      parsePositiveConcurrencyEnv(env.WORKER_CONCURRENCY_INTEGRITY) ??
      globalOverride ??
      2,
    [LMS_QUEUE_NAMES.CURRICULUM_UNLOCK]:
      parsePositiveConcurrencyEnv(env.WORKER_CONCURRENCY_UNLOCK) ??
      globalOverride ??
      2,
    [LMS_QUEUE_NAMES.TELEMETRY_ROLLUP]:
      parsePositiveConcurrencyEnv(env.WORKER_CONCURRENCY_TELEMETRY) ??
      globalOverride ??
      1,
    [LMS_QUEUE_NAMES.ACADEMIC_WORKFLOWS]:
      parsePositiveConcurrencyEnv(env.WORKER_CONCURRENCY_WORKFLOWS) ??
      globalOverride ??
      1,
  };
}

export const QUEUE_CONCURRENCY: Readonly<Record<LmsQueueName, number>> =
  resolveQueueConcurrency(process.env);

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
