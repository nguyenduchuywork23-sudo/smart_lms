import { Module } from '@nestjs/common';
import { GiteaModule } from '../modules/gitea/gitea.module';
import { StorageCoreModule } from '../modules/storage/storage-core.module';
import { AcademicWorkflowsProcessor } from './processors/academic-workflows.processor';
import { CurriculumUnlockProcessor } from './processors/curriculum-unlock.processor';
import { GiteaAutogradeProcessor } from './processors/gitea-autograde.processor';
import { SubmissionIntegrityProcessor } from './processors/submission-integrity.processor';
import { TelemetryRollupProcessor } from './processors/telemetry-rollup.processor';
import { QueuesModule } from './queues.module';
import { WorkerSchedulerService } from './worker-scheduler.service';

@Module({
  imports: [QueuesModule, StorageCoreModule, GiteaModule],
  providers: [
    GiteaAutogradeProcessor,
    SubmissionIntegrityProcessor,
    CurriculumUnlockProcessor,
    TelemetryRollupProcessor,
    AcademicWorkflowsProcessor,
    WorkerSchedulerService,
  ],
  exports: [QueuesModule],
})
export class QueuesWorkerModule {}
