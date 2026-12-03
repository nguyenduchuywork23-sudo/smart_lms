import { InjectQueue } from '@nestjs/bullmq';
import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { Queue } from 'bullmq';
import {
  AcademicWorkflowType,
  TelemetryRollupMode,
} from '@smart-lms/shared';
import { QUEUE_NAMES } from './queues.constants';

@Injectable()
export class WorkerSchedulerService implements OnModuleInit {
  private readonly logger = new Logger(WorkerSchedulerService.name);

  constructor(
    @InjectQueue(QUEUE_NAMES.TELEMETRY_ROLLUP)
    private readonly telemetryRollupQueue: Queue,
    @InjectQueue(QUEUE_NAMES.ACADEMIC_WORKFLOWS)
    private readonly academicWorkflowsQueue: Queue,
  ) {}

  async onModuleInit(): Promise<void> {
    if (process.env.ENABLE_WORKER_SCHEDULES === 'false') {
      return;
    }

    try {
      await this.telemetryRollupQueue.add(
        'scheduled-telemetry-rollup',
        {
          mode: TelemetryRollupMode.GLOBAL_SCHEDULED,
          triggeredAtIso: new Date().toISOString(),
        },
        {
          jobId: 'repeatable-telemetry-rollup-60s',
          repeat: { every: 60_000 },
        },
      );

      await this.academicWorkflowsQueue.add(
        'scheduled-at-risk-scan',
        {
          workflowType: AcademicWorkflowType.AT_RISK_SCAN,
          triggeredAtIso: new Date().toISOString(),
        },
        {
          jobId: 'repeatable-academic-workflows-at-risk-daily',
          repeat: { pattern: '0 2 * * *' },
        },
      );

      this.logger.log('Registered repeatable BullMQ telemetry-rollup (60s) and nightly at-risk schedules');
    } catch (err) {
      this.logger.warn(
        `Unable to register repeatable BullMQ schedules: ${err instanceof Error ? err.message : 'unknown error'}`,
      );
    }
  }
}
