import { Queue } from 'bullmq';
import { LmsQueueName } from '@smart-lms/shared';
import {
  ALL_QUEUE_NAMES,
  BUSINESS_QUEUE_NAMES,
  buildBullRedisConnectionOptions,
  resolveBullPrefix,
} from './queues.constants';

type CliMode =
  | 'status'
  | 'pause'
  | 'pause-all'
  | 'resume'
  | 'resume-all'
  | 'resume-business'
  | 'remove-job'
  | 'clean-completed';

interface ParsedCliArgs {
  readonly mode: CliMode;
  readonly queueName?: LmsQueueName;
  readonly jobId?: string;
  readonly olderThanMs?: number;
  readonly confirmed: boolean;
}

function isValidQueueName(raw: string): raw is LmsQueueName {
  return (ALL_QUEUE_NAMES as readonly string[]).includes(raw);
}

function parseCliArgs(argv: readonly string[]): ParsedCliArgs {
  let mode: CliMode = 'status';
  let queueName: LmsQueueName | undefined;
  let jobId: string | undefined;
  let olderThanMs: number | undefined;
  let confirmed = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--status') {
      mode = 'status';
    } else if (arg === '--pause') {
      mode = 'pause';
    } else if (arg === '--pause-all') {
      mode = 'pause-all';
    } else if (arg === '--resume') {
      mode = 'resume';
    } else if (arg === '--resume-all') {
      mode = 'resume-all';
    } else if (arg === '--resume-business') {
      mode = 'resume-business';
    } else if (arg === '--remove-job') {
      mode = 'remove-job';
    } else if (arg === '--clean-completed') {
      mode = 'clean-completed';
    } else if (arg === '--confirm') {
      confirmed = true;
    } else if (arg === '--queue') {
      const next = argv[++i];
      if (!next || !isValidQueueName(next)) {
        throw new Error(
          `Invalid or missing --queue value '${next ?? ''}'. Expected one of: ${ALL_QUEUE_NAMES.join(', ')}`,
        );
      }
      queueName = next;
    } else if (arg === '--job-id') {
      const next = argv[++i];
      if (!next || !next.trim()) {
        throw new Error('--job-id requires a non-empty BullMQ job ID');
      }
      jobId = next.trim();
    } else if (arg === '--older-than-ms') {
      const next = argv[++i];
      if (!next || !/^\d+$/.test(next)) {
        throw new Error('--older-than-ms requires a non-negative integer');
      }
      olderThanMs = Number.parseInt(next, 10);
    } else if (arg === '--drain-waiting') {
      throw new Error(
        'Bulk queue draining (--drain-waiting) is disabled to protect student submissions. Use --pause --queue <name> or --remove-job --queue <name> --job-id <id> --confirm instead.',
      );
    } else if (arg === '-h' || arg === '--help') {
      console.log(
        [
          'Usage: node dist/queues/inspect-queues.cli.js [options]',
          '  --status                                        Read-only status of all 5 queues via BullMQ API',
          '  --pause --queue <name>                          Pause one queue via queue.pause()',
          '  --pause-all                                     Pause all 5 queues via queue.pause()',
          '  --resume --queue <name>                         Resume one queue via queue.resume()',
          '  --resume-business                               Resume 4 business queues (keeps gitea-autograde paused)',
          '  --resume-all                                    Resume all 5 queues via queue.resume()',
          '  --remove-job --queue <name> --job-id <id> --confirm',
          '                                                  Remove one specific stale job via job.remove()',
          '  --clean-completed --queue <name> [--older-than-ms <ms>]',
          '                                                  Clean completed metadata only via queue.clean()',
        ].join('\n'),
      );
      process.exit(0);
    } else {
      throw new Error(`Unknown option '${arg}'`);
    }
  }

  if ((mode === 'pause' || mode === 'resume' || mode === 'remove-job' || mode === 'clean-completed') && !queueName) {
    throw new Error(`Mode --${mode} requires --queue <name>`);
  }
  if (mode === 'remove-job') {
    if (!jobId) {
      throw new Error('--remove-job requires --job-id <id>');
    }
    if (!confirmed) {
      throw new Error('--remove-job requires explicit --confirm flag');
    }
  }

  return { mode, queueName, jobId, olderThanMs, confirmed };
}

function createBullQueue(name: LmsQueueName): Queue {
  return new Queue(name, {
    prefix: resolveBullPrefix(),
    connection: buildBullRedisConnectionOptions(),
  });
}

function formatTs(ts: number | undefined): string {
  if (typeof ts !== 'number' || !Number.isFinite(ts) || ts <= 0) {
    return 'none';
  }
  return new Date(ts).toISOString().replace(/\.\d{3}Z$/, 'Z');
}

async function runCli(): Promise<void> {
  const args = parseCliArgs(process.argv.slice(2));
  const queueMap = new Map<LmsQueueName, Queue>();
  for (const qName of ALL_QUEUE_NAMES) {
    queueMap.set(qName, createBullQueue(qName));
  }

  try {
    if (args.mode === 'pause' && args.queueName) {
      await queueMap.get(args.queueName)!.pause();
      console.log(`[smartlms-queues] Paused queue '${args.queueName}' via BullMQ API.`);
    } else if (args.mode === 'pause-all') {
      for (const qName of ALL_QUEUE_NAMES) {
        await queueMap.get(qName)!.pause();
      }
      console.log('[smartlms-queues] Paused all 5 queues via BullMQ API.');
    } else if (args.mode === 'resume' && args.queueName) {
      await queueMap.get(args.queueName)!.resume();
      console.log(`[smartlms-queues] Resumed queue '${args.queueName}' via BullMQ API.`);
    } else if (args.mode === 'resume-business') {
      for (const qName of BUSINESS_QUEUE_NAMES) {
        await queueMap.get(qName)!.resume();
      }
      console.log(
        '[smartlms-queues] Resumed 4 business queues via BullMQ API (gitea-autograde left untouched/paused).',
      );
    } else if (args.mode === 'resume-all') {
      for (const qName of ALL_QUEUE_NAMES) {
        await queueMap.get(qName)!.resume();
      }
      console.log('[smartlms-queues] Resumed all 5 queues via BullMQ API.');
    } else if (args.mode === 'remove-job' && args.queueName && args.jobId) {
      const queue = queueMap.get(args.queueName)!;
      const job = await queue.getJob(args.jobId);
      if (!job) {
        throw new Error(`Job '${args.jobId}' was not found in queue '${args.queueName}'.`);
      }
      await job.remove();
      console.log(
        `[smartlms-queues] Removed single job '${args.jobId}' from '${args.queueName}' via BullMQ job.remove().`,
      );
    } else if (args.mode === 'clean-completed' && args.queueName) {
      const graceMs = args.olderThanMs ?? 86_400_000;
      const removed = await queueMap.get(args.queueName)!.clean(graceMs, 1000, 'completed');
      console.log(
        `[smartlms-queues] Cleaned ${removed.length} completed job metadata record(s) from '${args.queueName}' (grace=${graceMs}ms).`,
      );
    }

    const prefix = resolveBullPrefix();
    const db = process.env.REDIS_QUEUE_DB ?? '1';
    console.log(`=== Smart LMS BullMQ Queue Snapshot (API=BullMQ, Redis DB=${db}, prefix=${prefix}) ===`);
    console.log(
      `${'QUEUE'.padEnd(23)} ${'PAUSED'.padEnd(8)} ${'WAIT'.padEnd(7)} ${'ACTIVE'.padEnd(7)} ${'DELAYED'.padEnd(8)} ${'FAILED'.padEnd(7)} ${'COMPLETED'.padEnd(10)} ${'REPEAT'.padEnd(8)} OLDEST_WAITING`,
    );

    let totalWait = 0;
    let totalActive = 0;
    let totalDelayed = 0;
    let totalFailed = 0;

    for (const qName of ALL_QUEUE_NAMES) {
      const q = queueMap.get(qName)!;
      const [counts, paused, repeatables, waitingSample] = await Promise.all([
        q.getJobCounts('wait', 'paused', 'prioritized', 'active', 'delayed', 'failed', 'completed'),
        q.isPaused(),
        q.getRepeatableJobs(),
        q.getJobs(['wait', 'paused'], 0, 0, true),
      ]);

      const waitCount =
        (counts.wait ?? 0) + (counts.paused ?? 0) + (counts.prioritized ?? 0);
      const activeCount = counts.active ?? 0;
      const delayedCount = counts.delayed ?? 0;
      const failedCount = counts.failed ?? 0;
      const completedCount = counts.completed ?? 0;
      const oldestTs = waitingSample[0]?.timestamp;

      totalWait += waitCount;
      totalActive += activeCount;
      totalDelayed += delayedCount;
      totalFailed += failedCount;

      console.log(
        `${qName.padEnd(23)} ${(paused ? 'yes' : 'no').padEnd(8)} ${String(waitCount).padEnd(7)} ${String(activeCount).padEnd(7)} ${String(delayedCount).padEnd(8)} ${String(failedCount).padEnd(7)} ${String(completedCount).padEnd(10)} ${String(repeatables.length).padEnd(8)} ${formatTs(oldestTs)}`,
      );
    }

    console.log(
      '---------------------------------------------------------------------------------------------------------------',
    );
    console.log(
      `TOTALS: wait=${totalWait} | active=${totalActive} | delayed=${totalDelayed} | failed=${totalFailed}`,
    );
  } finally {
    await Promise.allSettled(Array.from(queueMap.values()).map((q) => q.close()));
  }
}

void runCli().catch((err: unknown) => {
  console.error(
    `[smartlms-queues] ERROR: ${err instanceof Error ? err.message : String(err)}`,
  );
  process.exit(1);
});
