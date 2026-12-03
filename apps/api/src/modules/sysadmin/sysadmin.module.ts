import { Module } from '@nestjs/common';
import { QueueMonitorService } from './queue-monitor.service';
import { SysAdminSettingsService } from './sysadmin-settings.service';
import { SysAdminController } from './sysadmin.controller';
import { SysAdminService } from './sysadmin.service';

@Module({
  controllers: [SysAdminController],
  providers: [SysAdminSettingsService, QueueMonitorService, SysAdminService],
  exports: [SysAdminSettingsService, QueueMonitorService, SysAdminService],
})
export class SysAdminModule {}
