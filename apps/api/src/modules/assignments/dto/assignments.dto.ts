import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsDateString,
  IsEnum,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { SubmissionMode, SubmissionStatus } from '@smart-lms/shared';
import { UnmetPrerequisiteDto } from '../../curriculum/dto/curriculum.dto';

export class AutogradeTeacherFileDto {
  @ApiProperty({ example: 'test.js' })
  @IsString()
  @MinLength(1)
  @MaxLength(255)
  path!: string;

  @ApiProperty({ example: 'const assert = require("node:assert/strict");' })
  @IsString()
  @MaxLength(500_000)
  content!: string;
}

export class AutogradeConfigDto {
  @ApiPropertyOptional({ type: [String], example: ['node', 'test.js'] })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  testCommand?: string[];

  @ApiPropertyOptional({ example: 30, minimum: 1, maximum: 120, default: 30 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(120)
  timeoutSec?: number;

  @ApiPropertyOptional({ type: () => [AutogradeTeacherFileDto] })
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => AutogradeTeacherFileDto)
  teacherTestFiles?: AutogradeTeacherFileDto[];
}

export class CreateAssignmentDto {
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  moduleId?: string;

  @ApiProperty({ example: 'Project 1: Raft Log Replication', maxLength: 200 })
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  title!: string;

  @ApiProperty({ example: '## Instructions\nImplement leader election and log replication.' })
  @IsString()
  @MinLength(1)
  instructionsMarkdown!: string;

  @ApiProperty({ enum: Object.values(SubmissionMode) })
  @IsEnum(SubmissionMode)
  submissionMode!: SubmissionMode;

  @ApiPropertyOptional({ default: false })
  @IsOptional()
  @IsBoolean()
  isGroupAssignment?: boolean;

  @ApiPropertyOptional({ default: 100, minimum: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(1)
  maxScore?: number;

  @ApiPropertyOptional({ default: 10, minimum: 0, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  @Max(100)
  weightPercent?: number;

  @ApiProperty({ format: 'date-time' })
  @IsDateString()
  availableFrom!: string;

  @ApiProperty({ format: 'date-time' })
  @IsDateString()
  dueDate!: string;

  @ApiProperty({ format: 'date-time' })
  @IsDateString()
  hardCutOffDate!: string;

  @ApiPropertyOptional({ default: 10, minimum: 0, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  @Max(100)
  latePenaltyPerDayPercent?: number;

  @ApiPropertyOptional({ default: 50, minimum: 0, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  @Max(100)
  maxLatePenaltyPercent?: number;

  @ApiPropertyOptional({ default: 5, minimum: 1, maximum: 50 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  maxAttempts?: number;

  @ApiPropertyOptional({ type: [String], default: ['application/pdf'] })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  allowedMimeTypes?: string[];

  @ApiPropertyOptional({ default: 50, minimum: 1, maximum: 1024 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(1024)
  maxFileSizeMb?: number;

  @ApiPropertyOptional({ example: 'lms-templates', maxLength: 100 })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  giteaTemplateOwner?: string;

  @ApiPropertyOptional({ example: 'cs301-starter', maxLength: 100 })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  giteaTemplateRepo?: string;

  @ApiPropertyOptional({ type: () => AutogradeConfigDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => AutogradeConfigDto)
  autogradeConfigJson?: AutogradeConfigDto;

  @ApiPropertyOptional({ default: false })
  @IsOptional()
  @IsBoolean()
  peerReviewEnabled?: boolean;

  @ApiPropertyOptional({ default: 2, minimum: 1, maximum: 5 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(5)
  peerReviewsPerStudent?: number;

  @ApiPropertyOptional({ format: 'date-time' })
  @IsOptional()
  @IsDateString()
  peerReviewDueAt?: string;

  @ApiPropertyOptional({ default: false })
  @IsOptional()
  @IsBoolean()
  proctoringEnabled?: boolean;

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  isPublished?: boolean;
}

export class UpdateAssignmentDto {
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  moduleId?: string;

  @ApiPropertyOptional({ maxLength: 200 })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  title?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MinLength(1)
  instructionsMarkdown?: string;

  @ApiPropertyOptional({ minimum: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(1)
  maxScore?: number;

  @ApiPropertyOptional({ minimum: 0, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  @Max(100)
  weightPercent?: number;

  @ApiPropertyOptional({ format: 'date-time' })
  @IsOptional()
  @IsDateString()
  availableFrom?: string;

  @ApiPropertyOptional({ format: 'date-time' })
  @IsOptional()
  @IsDateString()
  dueDate?: string;

  @ApiPropertyOptional({ format: 'date-time' })
  @IsOptional()
  @IsDateString()
  hardCutOffDate?: string;

  @ApiPropertyOptional({ minimum: 0, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  @Max(100)
  latePenaltyPerDayPercent?: number;

  @ApiPropertyOptional({ minimum: 0, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  @Max(100)
  maxLatePenaltyPercent?: number;

  @ApiPropertyOptional({ minimum: 1, maximum: 50 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  maxAttempts?: number;

  @ApiPropertyOptional({ type: [String] })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  allowedMimeTypes?: string[];

  @ApiPropertyOptional({ minimum: 1, maximum: 1024 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(1024)
  maxFileSizeMb?: number;

  @ApiPropertyOptional({ maxLength: 100 })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  giteaTemplateOwner?: string;

  @ApiPropertyOptional({ maxLength: 100 })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  giteaTemplateRepo?: string;

  @ApiPropertyOptional({ type: () => AutogradeConfigDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => AutogradeConfigDto)
  autogradeConfigJson?: AutogradeConfigDto;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  peerReviewEnabled?: boolean;

  @ApiPropertyOptional({ minimum: 1, maximum: 5 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(5)
  peerReviewsPerStudent?: number;

  @ApiPropertyOptional({ format: 'date-time' })
  @IsOptional()
  @IsDateString()
  peerReviewDueAt?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  proctoringEnabled?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  isPublished?: boolean;
}

export class RubricLevelDto {
  @ApiProperty({ example: 'lvl-exemplary' })
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  id!: string;

  @ApiProperty({ example: 'Exemplary' })
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  label!: string;

  @ApiProperty({ example: 40, minimum: 0 })
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  points!: number;

  @ApiPropertyOptional({ example: 'Complete, clean, edge-case resilient implementation.' })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  description?: string;
}

export class RubricCriterionInputDto {
  @ApiProperty({ example: 'Architecture & Design', maxLength: 200 })
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  title!: string;

  @ApiPropertyOptional({ maxLength: 2000 })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  description?: string;

  @ApiProperty({ example: 40, minimum: 0.1 })
  @Type(() => Number)
  @IsNumber()
  @Min(0.1)
  maxPoints!: number;

  @ApiProperty({ example: 0, minimum: 0 })
  @Type(() => Number)
  @IsInt()
  @Min(0)
  orderIndex!: number;

  @ApiProperty({ type: () => [RubricLevelDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => RubricLevelDto)
  levels!: RubricLevelDto[];
}

export class UpsertRubricDto {
  @ApiProperty({ example: 'Project 1 Evaluation Rubric', maxLength: 200 })
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  title!: string;

  @ApiProperty({ type: () => [RubricCriterionInputDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => RubricCriterionInputDto)
  criteria!: RubricCriterionInputDto[];
}

export class RubricCriterionResponseDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty()
  title!: string;

  @ApiPropertyOptional({ nullable: true })
  description!: string | null;

  @ApiProperty()
  maxPoints!: number;

  @ApiProperty()
  orderIndex!: number;

  @ApiProperty({ type: () => [RubricLevelDto] })
  levels!: RubricLevelDto[];
}

export class RubricResponseDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ format: 'uuid' })
  assignmentId!: string;

  @ApiProperty()
  title!: string;

  @ApiProperty()
  totalPoints!: number;

  @ApiProperty()
  isLocked!: boolean;

  @ApiProperty({ type: () => [RubricCriterionResponseDto] })
  criteria!: RubricCriterionResponseDto[];
}

export class AssignmentResponseDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ format: 'uuid' })
  sectionId!: string;

  @ApiPropertyOptional({ format: 'uuid', nullable: true })
  moduleId!: string | null;

  @ApiProperty()
  title!: string;

  @ApiProperty()
  instructionsMarkdown!: string;

  @ApiProperty({ enum: Object.values(SubmissionMode) })
  submissionMode!: SubmissionMode;

  @ApiProperty()
  isGroupAssignment!: boolean;

  @ApiProperty()
  maxScore!: number;

  @ApiProperty()
  weightPercent!: number;

  @ApiProperty({ format: 'date-time' })
  availableFrom!: string;

  @ApiProperty({ format: 'date-time' })
  dueDate!: string;

  @ApiProperty({ format: 'date-time' })
  hardCutOffDate!: string;

  @ApiPropertyOptional({ format: 'date-time', nullable: true })
  effectiveDueDate!: string | null;

  @ApiProperty()
  latePenaltyPerDayPercent!: number;

  @ApiProperty()
  maxLatePenaltyPercent!: number;

  @ApiProperty()
  maxAttempts!: number;

  @ApiProperty({ type: [String] })
  allowedMimeTypes!: string[];

  @ApiProperty()
  maxFileSizeMb!: number;

  @ApiPropertyOptional({ nullable: true })
  giteaTemplateOwner!: string | null;

  @ApiPropertyOptional({ nullable: true })
  giteaTemplateRepo!: string | null;

  @ApiProperty()
  peerReviewEnabled!: boolean;

  @ApiProperty()
  peerReviewsPerStudent!: number;

  @ApiPropertyOptional({ format: 'date-time', nullable: true })
  peerReviewDueAt!: string | null;

  @ApiProperty()
  proctoringEnabled!: boolean;

  @ApiProperty()
  isPublished!: boolean;

  @ApiProperty()
  isUnlocked!: boolean;

  @ApiProperty({ type: () => [UnmetPrerequisiteDto] })
  unmetPrerequisites!: UnmetPrerequisiteDto[];

  @ApiPropertyOptional({ enum: Object.values(SubmissionStatus), nullable: true })
  mySubmissionStatus!: SubmissionStatus | null;

  @ApiPropertyOptional({ type: () => RubricResponseDto, nullable: true })
  rubric!: RubricResponseDto | null;
}
