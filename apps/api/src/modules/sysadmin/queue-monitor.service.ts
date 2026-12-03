import { Injectable, NotFoundException, OnModuleDestroy } from '@nestjs/common';
import { Queue } from 'bullmq';
import {
  CanonicalBullQueueName,
  CanonicalBullQueueNames,
  GlobalRole,
} from '@smart-lms/shared';
import { AuditService, AuthenticatedUser } from '../../common';
import { BullQueueStatsItemDto, RetryQueueJobResponseDto } from './dto/sysadmin.dto';

@Injectable()
export class QueueMonitorService implements OnModuleDestroy {
  private readonly queues = new Map<CanonicalBullQueueName, Queue>();

  constructor(private readonly auditService: AuditService) {}

  async onModuleDestroy(): Promise<void> {
    const closePromises: Array<Promise<void>> = [];
    for (const queue of this.queues.values()) {
      closePromises.push(queue.close());
    }
    await Promise.allSettled(closePromises);
    this.queues.clear();
  }

  isValidQueueName(rawName: string): rawName is CanonicalBullQueueName {
    return (CanonicalBullQueueNames as readonly string[]).includes(rawName);
  }

  getQueueInstance(queueName: CanonicalBullQueueName): Queue {
    const existing = this.queues.get(queueName);
    if (existing) {
      return existing;
    }

    const host = process.env.REDIS_HOST ?? 'localhost';
    const port = Number.parseInt(process.env.REDIS_PORT ?? '6379', 10);
    const password = process.env.REDIS_PASSWORD || undefined;
    const db = Number.parseInt(process.env.REDIS_QUEUE_DB ?? '1', 10);
    const prefix = process.env.BULLMQ_PREFIX ?? 'bull';

    const queue = new Queue(queueName, {
      prefix,
      connection: {
        host,
        port: Number.isNaN(port) ? 6379 : port,
        password,
        db: Number.isNaN(db) ? 1 : db,
        maxRetriesPerRequest: null,
        enableReadyCheck: false,
      },
    });

    this.queues.set(queueName, queue);
    return queue;
  }

  async listAllQueueTelemetry(): Promise<BullQueueStatsItemDto[]> {
    const results: BullQueueStatsItemDto[] = [];

    for (const queueName of CanonicalBullQueueNames) {
      const queue = this.getQueueInstance(queueName);
      const [counts, paused, failedJobsRaw] = await Promise.all([
        queue.getJobCounts('waiting', 'active', 'completed', 'failed', 'delayed'),
        queue.isPaused(),
        queue.getFailed(0, 19),
      ]);

      const failedJobs = failedJobsRaw.map((job) => ({
        id: String(job.id ?? ''),
        name: job.name,
        failedReason: job.failedReason ?? 'Unknown failure',
        stacktraceExcerpt:
          Array.isArray(job.stacktrace) && job.stacktrace.length > 0
            ? (job.stacktrace[0] ?? '').slice(0, 500)
            : null,
        attemptsMade: job.attemptsMade,
        timestamp: job.timestamp,
      }));

      results.push({
        queueName,
        waiting: counts.waiting ?? 0,
        active: counts.active ?? 0,
        completed: counts.completed ?? 0,
        failed: counts.failed ?? 0,
        delayed: counts.delayed ?? 0,
        paused,
        failedJobs,
      });
    }

    return results;
  }

  async retryFailedJob(
    rawQueueName: string,
    jobId: string,
    actor: AuthenticatedUser,
    meta: { ipAddress: string | null; userAgent: string | null },
  ): Promise<RetryQueueJobResponseDto> {
    if (!this.isValidQueueName(rawQueueName)) {
      throw new NotFoundException({
        errorCode: 'QUEUE_NOT_FOUND',
        message: `Unknown BullMQ queue '${rawQueueName}'`,
      });
    }

    const queue = this.getQueueInstance(rawQueueName);
    const job = await queue.getJob(jobId);

    if (!job) {
      throw new NotFoundException({
        errorCode: 'QUEUE_JOB_NOT_FOUND',
        message: `Job '${jobId}' was not found in queue '${rawQueueName}'`,
      });
    }

    await job.retry();

    await this.auditService.record({
      actorId: actor.sub,
      actorRole: GlobalRole.SYSADMIN,
      action: 'SYSADMIN_QUEUE_JOB_RETRY',
      targetEntity: 'BullQueueJob',
      targetId: `${rawQueueName}:${jobId}`,
      afterJson: {
        queueName: rawQueueName,
        jobId,
        jobName: job.name,
      },
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
    });

    return {
      retried: true,
      queueName: rawQueueName,
      jobId,
    };
  }
}
