import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Put,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiParam,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { Response } from 'express';
import { GlobalRole } from '@smart-lms/shared';
import {
  ApiErrorResponseDto,
  AuthenticatedRequest,
  AuthenticatedUser,
  CurrentUser,
  Roles,
} from '../../common';
import {
  AuditLogExportQueryDto,
  AuditLogQueryDto,
  BackupJobStatusResponseDto,
  BackupTriggerResponseDto,
  BullQueueStatsItemDto,
  InfrastructureOverviewResponseDto,
  MaintenanceModeResponseDto,
  PaginatedAuditLogsResponseDto,
  RetryQueueJobResponseDto,
  SystemSettingItemDto,
  SystemSettingQueryDto,
  ToggleMaintenanceModeRequestDto,
  UpdateSystemSettingRequestDto,
} from './dto/sysadmin.dto';
import { QueueMonitorService } from './queue-monitor.service';
import { SysAdminSettingsService } from './sysadmin-settings.service';
import { SysAdminService } from './sysadmin.service';

function extractMeta(req: AuthenticatedRequest): {
  ipAddress: string | null;
  userAgent: string | null;
} {
  const forwarded = req.headers['x-forwarded-for'];
  const ipAddress =
    (typeof forwarded === 'string' ? forwarded.split(',')[0]?.trim() : undefined) ??
    req.ip ??
    null;
  const userAgent =
    typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : null;
  return { ipAddress, userAgent };
}

@ApiTags('SysAdmin')
@ApiBearerAuth('access-token')
@Roles(GlobalRole.SYSADMIN)
@Controller('sysadmin')
export class SysAdminController {
  constructor(
    private readonly settingsService: SysAdminSettingsService,
    private readonly queueMonitorService: QueueMonitorService,
    private readonly sysAdminService: SysAdminService,
  ) {}

  @Get('settings')
  @ApiOperation({
    summary: 'List dynamic runtime SystemSetting configs with secrets masked ("********abcd")',
  })
  @ApiResponse({ status: 200, type: [SystemSettingItemDto] })
  @ApiResponse({ status: 403, type: ApiErrorResponseDto })
  async listSettings(
    @Query() query: SystemSettingQueryDto,
  ): Promise<SystemSettingItemDto[]> {
    return this.settingsService.listSettings(query.category);
  }

  @Put('settings/:key')
  @ApiOperation({
    summary: 'Update a runtime SystemSetting and capture before/after immutable AuditLog',
  })
  @ApiParam({ name: 'key', example: 'storage.maxUploadSizeMb' })
  @ApiResponse({ status: 200, type: SystemSettingItemDto })
  @ApiResponse({ status: 400, type: ApiErrorResponseDto })
  async updateSetting(
    @Param('key') key: string,
    @Body() dto: UpdateSystemSettingRequestDto,
    @CurrentUser() actor: AuthenticatedUser,
    @Req() req: AuthenticatedRequest,
  ): Promise<SystemSettingItemDto> {
    return this.settingsService.updateSetting(key, dto, actor, extractMeta(req));
  }

  @Post('maintenance')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Toggle global Emergency Maintenance Mode across PostgreSQL and Redis',
  })
  @ApiResponse({ status: 200, type: MaintenanceModeResponseDto })
  async toggleMaintenance(
    @Body() dto: ToggleMaintenanceModeRequestDto,
    @CurrentUser() actor: AuthenticatedUser,
    @Req() req: AuthenticatedRequest,
  ): Promise<MaintenanceModeResponseDto> {
    return this.settingsService.toggleMaintenanceMode(dto, actor, extractMeta(req));
  }

  @Get('infrastructure/overview')
  @ApiOperation({
    summary: 'Inspect PostgreSQL, Redis memory, MinIO 4-bucket stats, and Gitea health',
  })
  @ApiResponse({ status: 200, type: InfrastructureOverviewResponseDto })
  async getInfrastructureOverview(): Promise<InfrastructureOverviewResponseDto> {
    return this.sysAdminService.getInfrastructureOverview();
  }

  @Get('queues')
  @ApiOperation({
    summary: 'List live BullMQ 5-queue depths and failed job stack excerpts',
  })
  @ApiResponse({ status: 200, type: [BullQueueStatsItemDto] })
  async listQueues(): Promise<BullQueueStatsItemDto[]> {
    return this.queueMonitorService.listAllQueueTelemetry();
  }

  @Post('queues/:queueName/jobs/:jobId/retry')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Retry a failed BullMQ job and record SYSADMIN_QUEUE_JOB_RETRY AuditLog',
  })
  @ApiParam({ name: 'queueName', example: 'gitea-autograde' })
  @ApiParam({ name: 'jobId', example: '1' })
  @ApiResponse({ status: 200, type: RetryQueueJobResponseDto })
  @ApiResponse({ status: 404, type: ApiErrorResponseDto })
  async retryQueueJob(
    @Param('queueName') queueName: string,
    @Param('jobId') jobId: string,
    @CurrentUser() actor: AuthenticatedUser,
    @Req() req: AuthenticatedRequest,
  ): Promise<RetryQueueJobResponseDto> {
    return this.queueMonitorService.retryFailedJob(
      queueName,
      jobId,
      actor,
      extractMeta(req),
    );
  }

  @Post('backups/trigger')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Enqueue async logical configuration & catalog metadata backup snapshot onto academic-workflows Worker',
  })
  @ApiResponse({ status: 200, type: BackupTriggerResponseDto })
  @ApiResponse({ status: 503, type: ApiErrorResponseDto })
  async triggerBackup(
    @CurrentUser() actor: AuthenticatedUser,
    @Req() req: AuthenticatedRequest,
  ): Promise<BackupTriggerResponseDto> {
    return this.sysAdminService.triggerMetadataBackup(actor, extractMeta(req));
  }

  @Get('backups/:jobId')
  @ApiOperation({
    summary: 'Inspect async metadata backup snapshot BullMQ job status and artifact details',
  })
  @ApiParam({ name: 'jobId', example: 'backup-snapshot-11111111-1111-4111-8111-111111111111' })
  @ApiResponse({ status: 200, type: BackupJobStatusResponseDto })
  @ApiResponse({ status: 404, type: ApiErrorResponseDto })
  async getBackupStatus(
    @Param('jobId') jobId: string,
  ): Promise<BackupJobStatusResponseDto> {
    return this.sysAdminService.getBackupJobStatus(jobId);
  }

  @Get('audit-logs')
  @ApiOperation({
    summary: 'Query immutable AuditLog records with multi-field forensics filtering',
  })
  @ApiResponse({ status: 200, type: PaginatedAuditLogsResponseDto })
  async queryAuditLogs(
    @Query() query: AuditLogQueryDto,
  ): Promise<PaginatedAuditLogsResponseDto> {
    return this.sysAdminService.queryAuditLogs(query);
  }

  @Get('audit-logs/export')
  @ApiOperation({
    summary: 'Export filtered immutable AuditLog records as CSV or JSON',
  })
  @ApiResponse({ status: 200, description: 'CSV or JSON compliance export stream' })
  async exportAuditLogs(
    @Query() query: AuditLogExportQueryDto,
    @Res() res: Response,
  ): Promise<void> {
    const exported = await this.sysAdminService.exportAuditLogs(query);
    if (exported.format === 'csv') {
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader(
        'Content-Disposition',
        'attachment; filename="smart-lms-audit-logs.csv"',
      );
      res.status(HttpStatus.OK).send(exported.content);
      return;
    }

    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      'attachment; filename="smart-lms-audit-logs.json"',
    );
    res.status(HttpStatus.OK).send(exported.content);
  }
}
