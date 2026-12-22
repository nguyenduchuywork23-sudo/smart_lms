import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { GlobalRole, JsonValue, SettingCategory } from '@smart-lms/shared';
import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsEnum,
  IsInt,
  IsISO8601,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

export class SystemSettingQueryDto {
  @ApiPropertyOptional({ enum: SettingCategory })
  @IsOptional()
  @IsEnum(SettingCategory)
  category?: SettingCategory;
}

export class UpdateSystemSettingRequestDto {
  @ApiProperty({
    type: 'object',
    additionalProperties: true,
    example: { maxMb: 100 },
    description: 'JSON configuration payload validated against category rules',
  })
  @IsObject()
  valueJson: Record<string, JsonValue>;

  @ApiPropertyOptional({ maxLength: 500 })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  description?: string;

  @ApiPropertyOptional({ example: false })
  @IsOptional()
  @IsBoolean()
  isSecret?: boolean;

  @ApiPropertyOptional({ enum: SettingCategory })
  @IsOptional()
  @IsEnum(SettingCategory)
  category?: SettingCategory;
}

export class SystemSettingItemDto {
  @ApiProperty({ example: 'storage.maxUploadSizeMb' })
  key: string;

  @ApiProperty({ enum: SettingCategory, example: SettingCategory.STORAGE })
  category: SettingCategory;

  @ApiProperty({ type: 'object', additionalProperties: true })
  valueJson: JsonValue;

  @ApiProperty({ example: false })
  isSecret: boolean;

  @ApiPropertyOptional({ nullable: true })
  description: string | null;

  @ApiPropertyOptional({ nullable: true, format: 'uuid' })
  updatedById: string | null;

  @ApiProperty({ example: '2026-12-02T09:00:00.000Z' })
  updatedAt: string;
}

export class ToggleMaintenanceModeRequestDto {
  @ApiProperty({ example: true })
  @IsBoolean()
  enabled: boolean;

  @ApiPropertyOptional({ nullable: true, example: 'Database security patching' })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string | null;

  @ApiPropertyOptional({ nullable: true, example: '2026-12-02T12:00:00.000Z' })
  @IsOptional()
  @IsISO8601()
  estimatedEndAt?: string | null;
}

export class MaintenanceModeResponseDto {
  @ApiProperty({ example: true })
  enabled: boolean;

  @ApiPropertyOptional({ nullable: true })
  reason: string | null;

  @ApiPropertyOptional({ nullable: true })
  estimatedEndAt: string | null;

  @ApiProperty({ example: '2026-12-02T09:00:00.000Z' })
  updatedAt: string;
}

export class MinioBucketStatDto {
  @ApiProperty({ example: 'lms-curriculum' })
  name: string;

  @ApiProperty({ example: true })
  exists: boolean;

  @ApiProperty({ example: 12 })
  objectCount: number;

  @ApiProperty({ example: 1048576 })
  totalBytes: number;
}

export class PostgresInfraStatDto {
  @ApiProperty({ example: true })
  healthy: boolean;

  @ApiProperty({ example: 2 })
  latencyMs: number;

  @ApiProperty({ example: 'PostgreSQL 16' })
  version: string;
}

export class RedisInfraStatDto {
  @ApiProperty({ example: true })
  healthy: boolean;

  @ApiProperty({ example: 1 })
  latencyMs: number;

  @ApiProperty({ example: '2.45M' })
  usedMemoryHuman: string;

  @ApiProperty({ example: 2569011 })
  usedMemoryBytes: number;

  @ApiProperty({ example: 8 })
  connectedClients: number;
}

export class MinioInfraStatDto {
  @ApiProperty({ example: true })
  healthy: boolean;

  @ApiProperty({ example: 'http://localhost:9000' })
  endpoint: string;

  @ApiProperty({ type: [MinioBucketStatDto] })
  buckets: MinioBucketStatDto[];
}

export class GiteaInfraStatDto {
  @ApiProperty({ example: true })
  healthy: boolean;

  @ApiProperty({ example: 'http://localhost:3002' })
  url: string;

  @ApiPropertyOptional({ nullable: true, example: '1.22.0' })
  version: string | null;
}

export class InfrastructureOverviewResponseDto {
  @ApiProperty({ enum: ['healthy', 'degraded'], example: 'healthy' })
  status: 'healthy' | 'degraded';

  @ApiProperty({ example: '2026-12-02T09:00:00.000Z' })
  checkedAt: string;

  @ApiProperty({ type: PostgresInfraStatDto })
  postgres: PostgresInfraStatDto;

  @ApiProperty({ type: RedisInfraStatDto })
  redis: RedisInfraStatDto;

  @ApiProperty({ type: MinioInfraStatDto })
  minio: MinioInfraStatDto;

  @ApiProperty({ type: GiteaInfraStatDto })
  gitea: GiteaInfraStatDto;

  @ApiProperty({ type: MaintenanceModeResponseDto })
  maintenance: {
    enabled: boolean;
    reason: string | null;
    estimatedEndAt: string | null;
  };
}

export class FailedJobExcerptDto {
  @ApiProperty({ example: 'job-123' })
  id: string;

  @ApiProperty({ example: 'autograde' })
  name: string;

  @ApiProperty({ example: 'Timeout exceeded' })
  failedReason: string;

  @ApiPropertyOptional({ nullable: true })
  stacktraceExcerpt: string | null;

  @ApiProperty({ example: 2 })
  attemptsMade: number;

  @ApiProperty({ example: 1764666000000 })
  timestamp: number;
}

export class BullQueueStatsItemDto {
  @ApiProperty({ example: 'gitea-autograde' })
  queueName: string;

  @ApiProperty({ example: 0 })
  waiting: number;

  @ApiProperty({ example: 0 })
  active: number;

  @ApiProperty({ example: 15 })
  completed: number;

  @ApiProperty({ example: 0 })
  failed: number;

  @ApiProperty({ example: 0 })
  delayed: number;

  @ApiProperty({ example: false })
  paused: boolean;

  @ApiProperty({ type: [FailedJobExcerptDto] })
  failedJobs: FailedJobExcerptDto[];
}

export class RetryQueueJobResponseDto {
  @ApiProperty({ example: true })
  retried: boolean;

  @ApiProperty({ example: 'gitea-autograde' })
  queueName: string;

  @ApiProperty({ example: 'job-123' })
  jobId: string;
}

export class BackupTriggerResponseDto {
  @ApiProperty({ example: true })
  triggered: boolean;

  @ApiProperty({ format: 'uuid' })
  backupId: string;

  @ApiProperty({ example: 'backup-snapshot-11111111-1111-4111-8111-111111111111' })
  jobId: string;

  @ApiProperty({ example: 'academic-workflows' })
  queueName: string;

  @ApiProperty({ enum: ['QUEUED', 'ACTIVE', 'COMPLETED', 'FAILED'], example: 'QUEUED' })
  status: 'QUEUED' | 'ACTIVE' | 'COMPLETED' | 'FAILED';

  @ApiProperty({ example: 'lms-curriculum' })
  bucket: string;

  @ApiProperty({ example: 'system-backups/metadata-snapshot-2026-12-02.json' })
  objectKey: string;

  @ApiProperty({ example: 0 })
  sizeBytes: number;

  @ApiProperty({ example: '2026-12-02T09:00:00.000Z' })
  createdAt: string;
}

export class BackupJobStatusResponseDto {
  @ApiProperty({ example: 'backup-snapshot-11111111-1111-4111-8111-111111111111' })
  jobId: string;

  @ApiProperty({ example: 'academic-workflows' })
  queueName: string;

  @ApiProperty({ enum: ['QUEUED', 'ACTIVE', 'COMPLETED', 'FAILED'], example: 'COMPLETED' })
  status: 'QUEUED' | 'ACTIVE' | 'COMPLETED' | 'FAILED';

  @ApiProperty({ example: 1 })
  attemptsMade: number;

  @ApiPropertyOptional({ nullable: true, example: 'lms-curriculum/system-backups/metadata-snapshot.json' })
  artifactKey: string | null;

  @ApiPropertyOptional({ nullable: true, example: 4096 })
  sizeBytes: number | null;

  @ApiPropertyOptional({ nullable: true })
  failedReason: string | null;

  @ApiPropertyOptional({ nullable: true })
  finishedAt: string | null;
}

export class AuditLogQueryDto {
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  actorId?: string;

  @ApiPropertyOptional({ enum: GlobalRole })
  @IsOptional()
  @IsEnum(GlobalRole)
  actorRole?: GlobalRole;

  @ApiPropertyOptional({ example: 'SYSADMIN_SETTING_UPDATED' })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  action?: string;

  @ApiPropertyOptional({ example: 'SystemSetting' })
  @IsOptional()
  @IsString()
  @MaxLength(80)
  targetEntity?: string;

  @ApiPropertyOptional({ example: 'storage.maxUploadSizeMb' })
  @IsOptional()
  @IsString()
  @MaxLength(120)
  targetId?: string;

  @ApiPropertyOptional({ example: '127.0.0.1' })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  ipAddress?: string;

  @ApiPropertyOptional({ example: '2026-01-01T00:00:00.000Z' })
  @IsOptional()
  @IsISO8601()
  from?: string;

  @ApiPropertyOptional({ example: '2026-12-31T23:59:59.000Z' })
  @IsOptional()
  @IsISO8601()
  to?: string;

  @ApiPropertyOptional({ default: 1, minimum: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number = 1;

  @ApiPropertyOptional({ default: 25, minimum: 1, maximum: 200 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  limit?: number = 25;
}

export class AuditLogExportQueryDto extends AuditLogQueryDto {
  @ApiPropertyOptional({ enum: ['csv', 'json'], default: 'json' })
  @IsOptional()
  @IsEnum(['csv', 'json'])
  format?: 'csv' | 'json' = 'json';
}

export class AuditLogItemDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiPropertyOptional({ nullable: true, format: 'uuid' })
  actorId: string | null;

  @ApiPropertyOptional({ nullable: true, example: 'sysadmin@lms.edu' })
  actorEmail: string | null;

  @ApiProperty({ enum: GlobalRole })
  actorRole: GlobalRole;

  @ApiProperty({ example: 'SYSADMIN_SETTING_UPDATED' })
  action: string;

  @ApiProperty({ example: 'SystemSetting' })
  targetEntity: string;

  @ApiPropertyOptional({ nullable: true })
  targetId: string | null;

  @ApiPropertyOptional({ nullable: true, type: 'object', additionalProperties: true })
  beforeJson: JsonValue;

  @ApiPropertyOptional({ nullable: true, type: 'object', additionalProperties: true })
  afterJson: JsonValue;

  @ApiPropertyOptional({ nullable: true })
  ipAddress: string | null;

  @ApiPropertyOptional({ nullable: true })
  userAgent: string | null;

  @ApiProperty({ example: '2026-12-02T09:00:00.000Z' })
  createdAt: string;
}

export class PaginatedAuditLogsResponseDto {
  @ApiProperty({ type: [AuditLogItemDto] })
  items: AuditLogItemDto[];

  @ApiProperty({ example: 42 })
  total: number;

  @ApiProperty({ example: 1 })
  page: number;

  @ApiProperty({ example: 25 })
  limit: number;

  @ApiProperty({ example: 2 })
  totalPages: number;
}
