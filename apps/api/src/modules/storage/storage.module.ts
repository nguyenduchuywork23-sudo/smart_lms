import { Module } from '@nestjs/common';
import { StorageCoreModule } from './storage-core.module';
import { StorageController } from './storage.controller';

@Module({
  imports: [StorageCoreModule],
  controllers: [StorageController],
  exports: [StorageCoreModule],
})
export class StorageModule {}
