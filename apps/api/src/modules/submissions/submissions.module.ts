import { Module } from '@nestjs/common';
import { GiteaModule } from '../gitea';
import { StorageCoreModule } from '../storage/storage-core.module';
import { GiteaWebhooksController } from './gitea-webhooks.controller';
import { SubmissionsController } from './submissions.controller';
import { SubmissionsService } from './submissions.service';

@Module({
  imports: [StorageCoreModule, GiteaModule],
  controllers: [SubmissionsController, GiteaWebhooksController],
  providers: [SubmissionsService],
  exports: [SubmissionsService],
})
export class SubmissionsModule {}
