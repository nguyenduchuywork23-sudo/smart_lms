import { Module } from '@nestjs/common';
import { QueuesModule } from '../queues';
import { AssignmentsModule } from './assignments';
import { CurriculumModule } from './curriculum';
import { GiteaModule } from './gitea';
import { GradingModule } from './grading';
import { IntegrityModule } from './integrity';
import { PeerReviewModule } from './peer-review';
import { StorageModule } from './storage';
import { SubmissionsModule } from './submissions';
import { TelemetryModule } from './telemetry';
import { ThreadsModule } from './threads';
import { TicketsModule } from './tickets';

/**
 * Mandatory Constraint #2: Single Barrel Module for ALL LMS Domain & Async Queue Modules.
 * Imported once by `AppModule` so `@sec-core-api` never needs to edit `lms-domain.module.ts`
 * and `@lms-workflow` never touches `app.module.ts`.
 */
@Module({
  imports: [
    QueuesModule,
    StorageModule,
    GiteaModule,
    CurriculumModule,
    TelemetryModule,
    AssignmentsModule,
    SubmissionsModule,
    GradingModule,
    PeerReviewModule,
    TicketsModule,
    ThreadsModule,
    IntegrityModule,
  ],
  exports: [
    QueuesModule,
    StorageModule,
    GiteaModule,
    CurriculumModule,
    TelemetryModule,
    AssignmentsModule,
    SubmissionsModule,
    GradingModule,
    PeerReviewModule,
    TicketsModule,
    ThreadsModule,
    IntegrityModule,
  ],
})
export class LmsDomainModule {}
