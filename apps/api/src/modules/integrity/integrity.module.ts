import { Module } from '@nestjs/common';
import { StorageCoreModule } from '../storage/storage-core.module';
import { IntegrityController } from './integrity.controller';
import { IntegrityService } from './integrity.service';

@Module({
  imports: [StorageCoreModule],
  controllers: [IntegrityController],
  providers: [IntegrityService],
  exports: [IntegrityService],
})
export class IntegrityModule {}
