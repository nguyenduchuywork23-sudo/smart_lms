import { Module } from '@nestjs/common';
import { StorageCoreModule } from '../storage/storage-core.module';
import { PeerReviewController } from './peer-review.controller';
import { PeerReviewService } from './peer-review.service';

@Module({
  imports: [StorageCoreModule],
  controllers: [PeerReviewController],
  providers: [PeerReviewService],
  exports: [PeerReviewService],
})
export class PeerReviewModule {}
