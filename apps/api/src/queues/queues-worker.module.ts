import { DynamicModule, Module, Provider } from '@nestjs/common';
import { GiteaModule } from '../modules/gitea/gitea.module';
import { StorageCoreModule } from '../modules/storage/storage-core.module';
import { AcademicWorkflowsProcessor } from './processors/academic-workflows.processor';
import { CurriculumUnlockProcessor } from './processors/curriculum-unlock.processor';
import { GiteaAutogradeProcessor } from './processors/gitea-autograde.processor';
import { SubmissionIntegrityProcessor } from './processors/submission-integrity.processor';
import { TelemetryRollupProcessor } from './processors/telemetry-rollup.processor';
import { isGiteaAutogradeQueueEnabled } from './queues.constants';
import { QueuesModule } from './queues.module';
import { WorkerSchedulerService } from './worker-scheduler.service';

@Module({})
export class QueuesWorkerModule {
  /**
   * Registers the 4 trusted business BullMQ processors unconditionally, and registers
   * `GiteaAutogradeProcessor` ONLY when `isGiteaAutogradeQueueEnabled(env)` returns `true`.
   * This allows production to safely enable `submission-integrity`, `curriculum-unlock`,
   * `telemetry-rollup`, and `academic-workflows` while keeping `gitea-autograde` strictly off.
   */
  static register(env: NodeJS.ProcessEnv = process.env): DynamicModule {
    const providers: Provider[] = [
      SubmissionIntegrityProcessor,
      CurriculumUnlockProcessor,
      TelemetryRollupProcessor,
      AcademicWorkflowsProcessor,
      WorkerSchedulerService,
    ];

    if (isGiteaAutogradeQueueEnabled(env)) {
      providers.unshift(GiteaAutogradeProcessor);
    }

    return {
      module: QueuesWorkerModule,
      imports: [QueuesModule, StorageCoreModule, GiteaModule],
      providers,
      exports: [QueuesModule],
    };
  }
}
