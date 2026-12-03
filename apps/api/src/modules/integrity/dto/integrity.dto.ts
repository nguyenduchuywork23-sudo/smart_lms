import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsEnum,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { IntegrityEventType, RiskSeverity } from '@smart-lms/shared';

export class RecordIntegrityEventDto {
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  lessonId?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  assignmentId?: string;

  @ApiProperty({ example: 'sess-quiz1-9f8a7b6c', maxLength: 128 })
  @IsString()
  @MinLength(4)
  @MaxLength(128)
  sessionToken!: string;

  @ApiProperty({ enum: Object.values(IntegrityEventType) })
  @IsEnum(IntegrityEventType)
  eventType!: IntegrityEventType;

  @ApiPropertyOptional({ example: 1, minimum: 0, default: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  tabSwitchCount?: number;

  @ApiPropertyOptional({ maxLength: 512 })
  @IsOptional()
  @IsString()
  @MaxLength(512)
  snapshotMinioKey?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @Matches(/^[0-9a-fA-F]{64}$/)
  snapshotSha256?: string;

  @ApiPropertyOptional({ type: 'object', additionalProperties: true })
  @IsOptional()
  @IsObject()
  metadataJson?: Record<string, unknown>;
}

export class IntegrityEventRecordedResponseDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty()
  sessionToken!: string;

  @ApiProperty({ enum: Object.values(IntegrityEventType) })
  eventType!: IntegrityEventType;

  @ApiProperty()
  tabSwitchCount!: number;

  @ApiProperty({ enum: Object.values(RiskSeverity) })
  severity!: RiskSeverity;

  @ApiProperty({ format: 'date-time' })
  occurredAt!: string;
}

export class IntegrityReportsQueryDto {
  @ApiPropertyOptional({ enum: Object.values(RiskSeverity) })
  @IsOptional()
  @IsEnum(RiskSeverity)
  severity?: RiskSeverity;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  lessonId?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  assignmentId?: string;
}

export class IntegrityTimelineEventDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ enum: Object.values(IntegrityEventType) })
  eventType!: IntegrityEventType;

  @ApiProperty()
  tabSwitchCount!: number;

  @ApiProperty({ enum: Object.values(RiskSeverity) })
  severity!: RiskSeverity;

  @ApiPropertyOptional({ nullable: true })
  snapshotMinioKey!: string | null;

  @ApiPropertyOptional({ nullable: true })
  snapshotSha256!: string | null;

  @ApiPropertyOptional({
    nullable: true,
    description: 'Short-lived (300s TTL) pre-signed MinIO GET URL for webcam evidence thumbnail',
  })
  snapshotDownloadUrl!: string | null;

  @ApiPropertyOptional({ nullable: true })
  ipAddress!: string | null;

  @ApiProperty({ format: 'date-time' })
  occurredAt!: string;
}

export class IntegritySessionReportDto {
  @ApiProperty()
  sessionToken!: string;

  @ApiProperty({ format: 'uuid' })
  studentId!: string;

  @ApiProperty()
  studentName!: string;

  @ApiProperty()
  studentEmail!: string;

  @ApiPropertyOptional({ nullable: true })
  institutionalCode!: string | null;

  @ApiPropertyOptional({ format: 'uuid', nullable: true })
  lessonId!: string | null;

  @ApiPropertyOptional({ format: 'uuid', nullable: true })
  assignmentId!: string | null;

  @ApiProperty({ enum: Object.values(RiskSeverity) })
  peakSeverity!: RiskSeverity;

  @ApiProperty()
  maxTabSwitchCount!: number;

  @ApiProperty()
  eventCount!: number;

  @ApiProperty()
  snapshotCount!: number;

  @ApiProperty({ format: 'date-time' })
  startedAt!: string;

  @ApiProperty({ format: 'date-time' })
  lastEventAt!: string;

  @ApiProperty({ type: () => [IntegrityTimelineEventDto] })
  events!: IntegrityTimelineEventDto[];
}

export class IntegritySectionReportsResponseDto {
  @ApiProperty({ format: 'uuid' })
  sectionId!: string;

  @ApiProperty()
  totalSessions!: number;

  @ApiProperty()
  highOrCriticalCount!: number;

  @ApiProperty({ type: () => [IntegritySessionReportDto] })
  sessions!: IntegritySessionReportDto[];
}
