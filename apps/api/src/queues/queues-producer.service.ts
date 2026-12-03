import { InjectQueue } from '@nestjs/bullmq';
import { Injectable, NotFoundException } from '@nestjs/common';
import { Job, JobsOptions, Queue } from 'bullmq';
import {
  AcademicWorkflowJobPayload,
  CurriculumUnlockJobPayload,
  GiteaAutogradeJobPayload,
  LmsQueueName,
  SubmissionIntegrityJobPayload,
  TelemetryRollupJobPayload,
} from '@smart-lms/shared';
import { ALL_QUEUE_NAMES, QUEUE_NAMES } from './queues.constants';

export interface QueueFailedJobExcerpt {
  readonly jobId: string;
  readonly name: string;
  readonly failedReason: string;
  readonly stackExcerpt: string;
  readonly attemptsMade: number;
  readonly timestamp: number;
}

export interface QueueMetricsSnapshot {
  readonly queueName: LmsQueueName;
  readonly waiting: number;
  readonly active: number;
  readonly completed: number;
  readonly failed: number;
  readonly delayed: number;
  readonly paused: boolean;
  readonly failedJobs: readonly QueueFailedJobExcerpt[];
}

@Injectable()
export class QueuesProducerService {
  private readonly queueMap: ReadonlyMap<LmsQueueName, Queue>;

  constructor(
    @InjectQueue(QUEUE_NAMES.GITEA_AUTOGRADE)
    private readonly giteaAutogradeQueue: Queue,
    @InjectQueue(QUEUE_NAMES.SUBMISSION_INTEGRITY)
    private readonly submissionIntegrityQueue: Queue,
    @InjectQueue(QUEUE_NAMES.CURRICULUM_UNLOCK)
    private readonly curriculumUnlockQueue: Queue,
    @InjectQueue(QUEUE_NAMES.TELEMETRY_ROLLUP)
    private readonly telemetryRollupQueue: Queue,
    @InjectQueue(QUEUE_NAMES.ACADEMIC_WORKFLOWS)
    private readonly academicWorkflowsQueue: Queue,
  ) {
    this.queueMap = new Map<LmsQueueName, Queue>([
      [QUEUE_NAMES.GITEA_AUTOGRADE, this.giteaAutogradeQueue],
      [QUEUE_NAMES.SUBMISSION_INTEGRITY, this.submissionIntegrityQueue],
      [QUEUE_NAMES.CURRICULUM_UNLOCK, this.curriculumUnlockQueue],
      [QUEUE_NAMES.TELEMETRY_ROLLUP, this.telemetryRollupQueue],
      [QUEUE_NAMES.ACADEMIC_WORKFLOWS, this.academicWorkflowsQueue],
    ]);
  }

  getQueue(queueName: string): Queue {
    const queue = this.queueMap.get(queueName as LmsQueueName);
    if (!queue) {
      throw new NotFoundException(`Unknown BullMQ queue: ${queueName}`);
    }
    return queue;
  }

  async enqueueGiteaAutograde(
    payload: GiteaAutogradeJobPayload,
    opts?: JobsOptions,
  ): Promise<Job<GiteaAutogradeJobPayload>> {
    const rawId =
      opts?.jobId ?? `autograde-${payload.submissionId}-${payload.commitSha}`;
    const jobId = String(rawId).replace(/:/g, '-');
    return this.giteaAutogradeQueue.add('autograde-commit', payload, {
      ...opts,
      jobId,
    });
  }

  async enqueueSubmissionIntegrity(
    payload: SubmissionIntegrityJobPayload,
    opts?: JobsOptions,
  ): Promise<Job<SubmissionIntegrityJobPayload>> {
    const rawId = opts?.jobId ?? `integrity-${payload.attemptId}`;
    const jobId = String(rawId).replace(/:/g, '-');
    return this.submissionIntegrityQueue.add('verify-object-checksum', payload, {
      ...opts,
      jobId,
    });
  }

  async enqueueCurriculumUnlock(
    payload: CurriculumUnlockJobPayload,
    opts?: JobsOptions,
  ): Promise<Job<CurriculumUnlockJobPayload>> {
    return this.curriculumUnlockQueue.add('evaluate-unlock-dag', payload, opts);
  }

  async enqueueTelemetryRollup(
    payload: TelemetryRollupJobPayload,
    opts?: JobsOptions,
  ): Promise<Job<TelemetryRollupJobPayload>> {
    return this.telemetryRollupQueue.add('rollup-telemetry', payload, opts);
  }

  async enqueueAcademicWorkflow(
    payload: AcademicWorkflowJobPayload,
    opts?: JobsOptions,
  ): Promise<Job<AcademicWorkflowJobPayload>> {
    return this.academicWorkflowsQueue.add(
      `workflow:${payload.workflowType.toLowerCase()}`,
      payload,
      opts,
    );
  }

  async inspectAllQueues(): Promise<QueueMetricsSnapshot[]> {
    const snapshots: QueueMetricsSnapshot[] = [];
    for (const queueName of ALL_QUEUE_NAMES) {
      const queue = this.getQueue(queueName);
      const [counts, paused, failedJobs] = await Promise.all([
        queue.getJobCounts('waiting', 'active', 'completed', 'failed', 'delayed'),
        queue.isPaused(),
        queue.getFailed(0, 9),
      ]);

      const formattedFailed: QueueFailedJobExcerpt[] = failedJobs.map((job) => ({
        jobId: String(job.id ?? ''),
        name: job.name,
        failedReason: job.failedReason ?? 'Unknown failure',
        stackExcerpt: (job.stacktrace?.[0] ?? '').slice(0, 500),
        attemptsMade: job.attemptsMade,
        timestamp: job.timestamp,
      }));

      snapshots.push({
        queueName,
        waiting: counts.waiting ?? 0,
        active: counts.active ?? 0,
        completed: counts.completed ?? 0,
        failed: counts.failed ?? 0,
        delayed: counts.delayed ?? 0,
        paused,
        failedJobs: formattedFailed,
      });
    }
    return snapshots;
  }

  async retryFailedJob(queueName: string, jobId: string): Promise<{ readonly retried: boolean }> {
    const queue = this.getQueue(queueName);
    const job = await queue.getJob(jobId);
    if (!job) {
      throw new NotFoundException(`Job ${jobId} not found in queue ${queueName}`);
    }
    await job.retry();
    return { retried: true };
  }
}
