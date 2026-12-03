import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsDateString,
  IsEnum,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { TicketStatus, TicketType } from '@smart-lms/shared';

export class CreateTicketDto {
  @ApiProperty({ enum: Object.values(TicketType) })
  @IsEnum(TicketType)
  type!: TicketType;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  assignmentId?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  gradeRecordId?: string;

  @ApiProperty({ example: 'Hospitalized with documented medical leave certificate.' })
  @IsString()
  @MinLength(5)
  @MaxLength(10000)
  reasonMarkdown!: string;

  @ApiPropertyOptional({ format: 'date-time' })
  @IsOptional()
  @IsDateString()
  requestedDueDate?: string;

  @ApiPropertyOptional({ maxLength: 512 })
  @IsOptional()
  @IsString()
  @MaxLength(512)
  evidenceMinioKey?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @Matches(/^[0-9a-fA-F]{64}$/)
  evidenceSha256?: string;

  @ApiPropertyOptional({ maxLength: 128 })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  evidenceMimeType?: string;
}

export class ReviewTicketDto {
  @ApiProperty({
    enum: [TicketStatus.APPROVED, TicketStatus.REJECTED, TicketStatus.ESCALATED_ADMIN],
  })
  @IsEnum([TicketStatus.APPROVED, TicketStatus.REJECTED, TicketStatus.ESCALATED_ADMIN])
  status!: 'APPROVED' | 'REJECTED' | 'ESCALATED_ADMIN';

  @ApiProperty({ example: 'Approved within 7-day term policy ceiling.' })
  @IsString()
  @MinLength(2)
  @MaxLength(5000)
  resolutionNote!: string;

  @ApiPropertyOptional({ minimum: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  adjustedScore?: number;
}

export class TicketItemResponseDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ example: 'TKT-2026-A1B2C3' })
  ticketCode!: string;

  @ApiProperty({ format: 'uuid' })
  sectionId!: string;

  @ApiProperty({ format: 'uuid' })
  studentId!: string;

  @ApiPropertyOptional({ nullable: true })
  studentName?: string | null;

  @ApiPropertyOptional({ nullable: true })
  studentEmail?: string | null;

  @ApiPropertyOptional({ format: 'uuid', nullable: true })
  assignmentId!: string | null;

  @ApiPropertyOptional({ nullable: true })
  assignmentTitle?: string | null;

  @ApiPropertyOptional({ format: 'uuid', nullable: true })
  gradeRecordId!: string | null;

  @ApiProperty({ enum: Object.values(TicketType) })
  type!: TicketType;

  @ApiProperty({ enum: Object.values(TicketStatus) })
  status!: TicketStatus;

  @ApiProperty()
  reasonMarkdown!: string;

  @ApiPropertyOptional({ format: 'date-time', nullable: true })
  requestedDueDate!: string | null;

  @ApiPropertyOptional({ nullable: true })
  evidenceMinioKey!: string | null;

  @ApiPropertyOptional({ nullable: true })
  evidenceSha256!: string | null;

  @ApiPropertyOptional({ nullable: true })
  evidenceMimeType!: string | null;

  @ApiPropertyOptional({ nullable: true })
  evidenceDownloadUrl?: string | null;

  @ApiPropertyOptional({ nullable: true })
  resolutionNote!: string | null;

  @ApiPropertyOptional({ nullable: true })
  previousScore!: number | null;

  @ApiPropertyOptional({ nullable: true })
  adjustedScore!: number | null;

  @ApiPropertyOptional({ format: 'date-time', nullable: true })
  resolvedAt!: string | null;

  @ApiProperty({ format: 'date-time' })
  createdAt!: string;
}
