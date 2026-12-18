import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsArray,
  IsBoolean,
  IsDateString,
  IsEnum,
  IsInt,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import {
  CompletionStatus,
  LessonType,
  LogicOperator,
  SectionRole,
  SectionStatus,
  TicketStatus,
  TicketType,
  UnlockTargetType,
} from '@smart-lms/shared';
import { RubricScoreBreakdownItemDto } from '../../grading/dto/grading.dto';

export class EnrolledCourseInfoDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ example: 'CS301' })
  code!: string;

  @ApiProperty({ example: 'Distributed Systems & Cloud Computing' })
  title!: string;

  @ApiProperty({ example: 3 })
  credits!: number;

  @ApiProperty({ example: 'CS' })
  departmentCode!: string;

  @ApiProperty({ example: 'Computer Science' })
  departmentName!: string;
}

export class EnrolledTermInfoDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ example: '2026-FALL' })
  code!: string;

  @ApiProperty({ example: 'Fall Semester 2026' })
  name!: string;

  @ApiProperty({ example: true })
  isCurrent!: boolean;
}

export class EnrolledSectionResponseDto {
  @ApiProperty({ format: 'uuid' })
  sectionId!: string;

  @ApiProperty({ example: 'CS301-01' })
  sectionCode!: string;

  @ApiProperty({ enum: Object.values(SectionStatus) })
  sectionStatus!: SectionStatus;

  @ApiProperty({ enum: Object.values(SectionRole) })
  sectionRole!: SectionRole;

  @ApiProperty({ example: 92.5 })
  attendanceRate!: number;

  @ApiPropertyOptional({ nullable: true, example: 88.0 })
  finalScore!: number | null;

  @ApiPropertyOptional({ nullable: true, example: 'A-' })
  letterGrade!: string | null;

  @ApiProperty({ example: 60 })
  capacity!: number;

  @ApiPropertyOptional({ nullable: true, example: '2026f-cs301-01' })
  giteaOrgName!: string | null;

  @ApiProperty({ example: 4 })
  moduleCount!: number;

  @ApiProperty({ example: 3 })
  assignmentCount!: number;

  @ApiProperty({ type: () => EnrolledCourseInfoDto })
  course!: EnrolledCourseInfoDto;

  @ApiProperty({ type: () => EnrolledTermInfoDto })
  term!: EnrolledTermInfoDto;
}

export class UnmetPrerequisiteDto {
  @ApiPropertyOptional({ format: 'uuid', nullable: true })
  ruleId!: string | null;

  @ApiProperty({ enum: Object.values(LogicOperator) })
  ruleOperator!: LogicOperator;

  @ApiProperty({ format: 'uuid' })
  sourceLessonId!: string;

  @ApiPropertyOptional({ nullable: true })
  sourceLessonTitle!: string | null;

  @ApiPropertyOptional({ nullable: true })
  requiredWatchPercent!: number | null;

  @ApiProperty()
  currentWatchPercent!: number;

  @ApiPropertyOptional({ nullable: true })
  requiredQuizScore!: number | null;

  @ApiPropertyOptional({ nullable: true })
  currentQuizScore!: number | null;
}

export class UnlockConditionNodeDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  sourceLessonId!: string;

  @ApiPropertyOptional({ minimum: 0, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  @Max(100)
  minWatchPercent?: number;

  @ApiPropertyOptional({ minimum: 0, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  @Max(100)
  minQuizScore?: number;
}

export class CreateUnlockRuleDto {
  @ApiProperty({ enum: Object.values(UnlockTargetType) })
  @IsEnum(UnlockTargetType)
  targetType!: UnlockTargetType;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  targetModuleId?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  targetLessonId?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  targetAssignmentId?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  sourceLessonId?: string;

  @ApiPropertyOptional({ enum: Object.values(LogicOperator), default: LogicOperator.AND })
  @IsOptional()
  @IsEnum(LogicOperator)
  ruleOperator?: LogicOperator;

  @ApiPropertyOptional({ minimum: 0, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  @Max(100)
  minWatchPercent?: number;

  @ApiPropertyOptional({ minimum: 0, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  @Max(100)
  minQuizScore?: number;

  @ApiPropertyOptional({ type: () => [UnlockConditionNodeDto] })
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => UnlockConditionNodeDto)
  conditionsJson?: UnlockConditionNodeDto[];
}

export class UnlockRuleResponseDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ format: 'uuid' })
  sectionId!: string;

  @ApiProperty({ enum: Object.values(UnlockTargetType) })
  targetType!: UnlockTargetType;

  @ApiPropertyOptional({ format: 'uuid', nullable: true })
  targetModuleId!: string | null;

  @ApiPropertyOptional({ format: 'uuid', nullable: true })
  targetLessonId!: string | null;

  @ApiPropertyOptional({ format: 'uuid', nullable: true })
  targetAssignmentId!: string | null;

  @ApiPropertyOptional({ format: 'uuid', nullable: true })
  sourceLessonId!: string | null;

  @ApiProperty({ enum: Object.values(LogicOperator) })
  ruleOperator!: LogicOperator;

  @ApiPropertyOptional({ nullable: true })
  minWatchPercent!: number | null;

  @ApiPropertyOptional({ nullable: true })
  minQuizScore!: number | null;

  @ApiPropertyOptional({ type: () => [UnlockConditionNodeDto], nullable: true })
  conditionsJson!: UnlockConditionNodeDto[] | null;

  @ApiProperty({ format: 'date-time' })
  createdAt!: string;
}

export class DeleteUnlockRuleResponseDto {
  @ApiProperty({ example: true })
  deleted!: boolean;

  @ApiProperty({ format: 'uuid' })
  ruleId!: string;
}

export class CurriculumLessonNodeDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ format: 'uuid' })
  moduleId!: string;

  @ApiProperty({ example: 'Lecture 1: Consensus Protocols' })
  title!: string;

  @ApiProperty({ enum: Object.values(LessonType) })
  type!: LessonType;

  @ApiProperty({ example: 0 })
  orderIndex!: number;

  @ApiProperty({ example: true })
  isPublished!: boolean;

  @ApiProperty({ example: true })
  isUnlocked!: boolean;

  @ApiProperty({ example: 85 })
  requiredWatchPercent!: number;

  @ApiPropertyOptional({ nullable: true, example: 70 })
  minPassScore!: number | null;

  @ApiPropertyOptional({ nullable: true, example: 600 })
  mediaDurationSec!: number | null;

  @ApiPropertyOptional({ nullable: true })
  minioObjectKey!: string | null;

  @ApiPropertyOptional({ nullable: true, example: 0 })
  watchedPercent!: number | null;

  @ApiPropertyOptional({ nullable: true })
  bestQuizScore!: number | null;

  @ApiPropertyOptional({ nullable: true })
  attendanceCredited!: boolean | null;

  @ApiProperty({ type: () => [UnmetPrerequisiteDto] })
  unmetPrerequisites!: UnmetPrerequisiteDto[];

  @ApiPropertyOptional({
    nullable: true,
    description: 'Quiz schema with correctOptionIds scrubbed for STUDENT viewers',
  })
  quizSchemaJson!: Record<string, unknown> | null;
}

export class CurriculumModuleNodeDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ format: 'uuid' })
  sectionId!: string;

  @ApiProperty({ example: 'Module 1: Foundations' })
  title!: string;

  @ApiPropertyOptional({ nullable: true })
  description!: string | null;

  @ApiProperty({ example: 0 })
  orderIndex!: number;

  @ApiProperty({ example: true })
  isPublished!: boolean;

  @ApiProperty({ example: true })
  isUnlocked!: boolean;

  @ApiProperty({ type: () => [UnmetPrerequisiteDto] })
  unmetPrerequisites!: UnmetPrerequisiteDto[];

  @ApiProperty({ type: () => [CurriculumLessonNodeDto] })
  lessons!: CurriculumLessonNodeDto[];
}

export class CurriculumTreeResponseDto {
  @ApiProperty({ format: 'uuid' })
  sectionId!: string;

  @ApiProperty({ example: 'CS301-01' })
  sectionCode!: string;

  @ApiProperty({ enum: Object.values(SectionStatus) })
  sectionStatus!: SectionStatus;

  @ApiProperty({ enum: Object.values(SectionRole) })
  viewerSectionRole!: SectionRole;

  @ApiProperty({ example: 'CS301' })
  courseCode!: string;

  @ApiProperty({ example: 'Distributed Systems' })
  courseTitle!: string;

  @ApiProperty({ type: () => [CurriculumModuleNodeDto] })
  modules!: CurriculumModuleNodeDto[];

  @ApiProperty({ type: () => [UnlockRuleResponseDto] })
  unlockRules!: UnlockRuleResponseDto[];
}

export class LessonTelemetryProgressDto {
  @ApiProperty({ example: 120 })
  watchedSeconds!: number;

  @ApiProperty({ example: 135 })
  maxPositionSec!: number;

  @ApiProperty({ example: 40 })
  watchPercent!: number;

  @ApiPropertyOptional({ nullable: true, example: 85 })
  bestQuizScore!: number | null;

  @ApiProperty({ example: 1 })
  quizAttemptsCount!: number;

  @ApiProperty({ enum: Object.values(CompletionStatus) })
  completionStatus!: CompletionStatus;

  @ApiProperty({ example: false })
  attendanceCredited!: boolean;
}

export class UnlockedLessonContentResponseDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ format: 'uuid' })
  moduleId!: string;

  @ApiProperty({ format: 'uuid' })
  sectionId!: string;

  @ApiProperty()
  title!: string;

  @ApiProperty({ enum: Object.values(LessonType) })
  type!: LessonType;

  @ApiPropertyOptional({ nullable: true })
  contentMarkdown!: string | null;

  @ApiPropertyOptional({ nullable: true })
  minioObjectKey!: string | null;

  @ApiPropertyOptional({
    nullable: true,
    description: 'Short-lived pre-signed MinIO GET URL supporting HTTP Range streaming',
  })
  streamingUrl!: string | null;

  @ApiPropertyOptional({ format: 'date-time', nullable: true })
  streamingExpiresAt!: string | null;

  @ApiPropertyOptional({ nullable: true })
  mediaDurationSec!: number | null;

  @ApiProperty()
  requiredWatchPercent!: number;

  @ApiPropertyOptional({ nullable: true })
  minPassScore!: number | null;

  @ApiPropertyOptional({ nullable: true })
  quizSchemaJson!: Record<string, unknown> | null;

  @ApiPropertyOptional({ type: () => LessonTelemetryProgressDto, nullable: true })
  telemetry!: LessonTelemetryProgressDto | null;
}

export class CreateModuleDto {
  @ApiProperty({ example: 'Module 1: Distributed Consensus', maxLength: 200 })
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  title!: string;

  @ApiPropertyOptional({ maxLength: 5000 })
  @IsOptional()
  @IsString()
  @MaxLength(5000)
  description?: string;

  @ApiPropertyOptional({ example: 0, minimum: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  orderIndex?: number;

  @ApiPropertyOptional({ example: true })
  @IsOptional()
  @IsBoolean()
  isPublished?: boolean;
}

export class UpdateModuleDto {
  @ApiPropertyOptional({ maxLength: 200 })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  title?: string;

  @ApiPropertyOptional({ maxLength: 5000 })
  @IsOptional()
  @IsString()
  @MaxLength(5000)
  description?: string;

  @ApiPropertyOptional({ minimum: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  orderIndex?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  isPublished?: boolean;
}

export class ModuleResponseDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ format: 'uuid' })
  sectionId!: string;

  @ApiProperty()
  title!: string;

  @ApiPropertyOptional({ nullable: true })
  description!: string | null;

  @ApiProperty()
  orderIndex!: number;

  @ApiProperty()
  isPublished!: boolean;

  @ApiProperty({ format: 'date-time' })
  createdAt!: string;
}

export class CreateLessonDto {
  @ApiProperty({ example: 'Lesson 1: Raft Overview', maxLength: 200 })
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  title!: string;

  @ApiProperty({ enum: Object.values(LessonType) })
  @IsEnum(LessonType)
  type!: LessonType;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  contentMarkdown?: string;

  @ApiPropertyOptional({ maxLength: 512 })
  @IsOptional()
  @IsString()
  @MaxLength(512)
  minioObjectKey?: string;

  @ApiPropertyOptional({ minimum: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  mediaDurationSec?: number;

  @ApiPropertyOptional({ type: 'object', additionalProperties: true })
  @IsOptional()
  @IsObject()
  quizSchemaJson?: Record<string, unknown>;

  @ApiPropertyOptional({ minimum: 0, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  @Max(100)
  minPassScore?: number;

  @ApiPropertyOptional({ minimum: 0, maximum: 100, default: 85 })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  @Max(100)
  requiredWatchPercent?: number;

  @ApiPropertyOptional({ minimum: 0, default: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  orderIndex?: number;

  @ApiPropertyOptional({ default: false })
  @IsOptional()
  @IsBoolean()
  isPublished?: boolean;
}

export class UpdateLessonDto {
  @ApiPropertyOptional({ maxLength: 200 })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(200)
  title?: string;

  @ApiPropertyOptional({ enum: Object.values(LessonType) })
  @IsOptional()
  @IsEnum(LessonType)
  type?: LessonType;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  contentMarkdown?: string;

  @ApiPropertyOptional({ maxLength: 512 })
  @IsOptional()
  @IsString()
  @MaxLength(512)
  minioObjectKey?: string;

  @ApiPropertyOptional({ minimum: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  mediaDurationSec?: number;

  @ApiPropertyOptional({ type: 'object', additionalProperties: true })
  @IsOptional()
  @IsObject()
  quizSchemaJson?: Record<string, unknown>;

  @ApiPropertyOptional({ minimum: 0, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  @Max(100)
  minPassScore?: number;

  @ApiPropertyOptional({ minimum: 0, maximum: 100 })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  @Max(100)
  requiredWatchPercent?: number;

  @ApiPropertyOptional({ minimum: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  orderIndex?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  isPublished?: boolean;
}

export class LessonResponseDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ format: 'uuid' })
  moduleId!: string;

  @ApiProperty()
  title!: string;

  @ApiProperty({ enum: Object.values(LessonType) })
  type!: LessonType;

  @ApiPropertyOptional({ nullable: true })
  contentMarkdown!: string | null;

  @ApiPropertyOptional({ nullable: true })
  minioObjectKey!: string | null;

  @ApiPropertyOptional({ nullable: true })
  mediaDurationSec!: number | null;

  @ApiPropertyOptional({ nullable: true })
  minPassScore!: number | null;

  @ApiProperty()
  requiredWatchPercent!: number;

  @ApiProperty()
  orderIndex!: number;

  @ApiProperty()
  isPublished!: boolean;
}

export class SubmitSectionGradeDto {
  @ApiPropertyOptional({
    format: 'uuid',
    description: 'Attempt UUID being graded (defaults to latest attempt when omitted)',
  })
  @IsOptional()
  @IsUUID()
  attemptId?: string;

  @ApiProperty({ example: 92, minimum: 0 })
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  rawScore!: number;

  @ApiPropertyOptional({ example: 'Well-structured consensus implementation.' })
  @IsOptional()
  @IsString()
  @MaxLength(20000)
  feedbackMarkdown?: string;

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  isPublished?: boolean;
}

export class GradeRecordResponseDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ format: 'uuid' })
  submissionId!: string;

  @ApiProperty({ format: 'uuid' })
  attemptId!: string;

  @ApiPropertyOptional({ format: 'uuid', nullable: true })
  graderId!: string | null;

  @ApiProperty()
  rawScore!: number;

  @ApiProperty()
  latePenaltyApplied!: number;

  @ApiPropertyOptional({ nullable: true })
  peerReviewScoreAvg!: number | null;

  @ApiProperty()
  finalScore!: number;

  @ApiPropertyOptional({ nullable: true })
  feedbackMarkdown!: string | null;

  @ApiPropertyOptional({ type: () => [RubricScoreBreakdownItemDto], nullable: true })
  rubricBreakdownJson!: RubricScoreBreakdownItemDto[] | null;

  @ApiProperty()
  isPublished!: boolean;

  @ApiProperty({ format: 'date-time' })
  gradedAt!: string;

  @ApiProperty({ format: 'date-time' })
  updatedAt!: string;
}

export class CreateSectionTicketDto {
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

export class ReviewSectionTicketDto {
  @ApiProperty({
    enum: [TicketStatus.APPROVED, TicketStatus.REJECTED, TicketStatus.ESCALATED_ADMIN],
  })
  @IsEnum([TicketStatus.APPROVED, TicketStatus.REJECTED, TicketStatus.ESCALATED_ADMIN])
  status!: 'APPROVED' | 'REJECTED' | 'ESCALATED_ADMIN';

  @ApiProperty({ example: 'Escalated to Admin because requested extension exceeds 7-day ceiling.' })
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

export class AcademicTicketResponseDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ example: 'TKT-2026-A1B2' })
  ticketCode!: string;

  @ApiProperty({ format: 'uuid' })
  sectionId!: string;

  @ApiProperty({ format: 'uuid' })
  studentId!: string;

  @ApiPropertyOptional({ format: 'uuid', nullable: true })
  assignmentId!: string | null;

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
  resolutionNote!: string | null;

  @ApiPropertyOptional({ nullable: true })
  previousScore!: number | null;

  @ApiPropertyOptional({ nullable: true })
  adjustedScore!: number | null;

  @ApiProperty({ format: 'date-time' })
  createdAt!: string;
}
