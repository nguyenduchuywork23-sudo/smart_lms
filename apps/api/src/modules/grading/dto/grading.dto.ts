import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsArray,
  IsBoolean,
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
import { AnnotationTargetType } from '@smart-lms/shared';

export class BoundingBoxDto {
  @ApiProperty({ example: 0.12, minimum: 0, maximum: 1 })
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  @Max(1)
  x!: number;

  @ApiProperty({ example: 0.25, minimum: 0, maximum: 1 })
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  @Max(1)
  y!: number;

  @ApiProperty({ example: 0.4, minimum: 0, maximum: 1 })
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  @Max(1)
  width!: number;

  @ApiProperty({ example: 0.08, minimum: 0, maximum: 1 })
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  @Max(1)
  height!: number;
}

export class CreateInlineAnnotationDto {
  @ApiProperty({ enum: Object.values(AnnotationTargetType) })
  @IsEnum(AnnotationTargetType)
  targetType!: AnnotationTargetType;

  @ApiPropertyOptional({ example: 'src/raft.ts', maxLength: 255 })
  @IsOptional()
  @IsString()
  @MaxLength(255)
  filePath?: string;

  @ApiPropertyOptional({ example: 2, minimum: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  pageNumber?: number;

  @ApiPropertyOptional({ example: 14, minimum: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  lineStart?: number;

  @ApiPropertyOptional({ example: 22, minimum: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  lineEnd?: number;

  @ApiPropertyOptional({ type: () => BoundingBoxDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => BoundingBoxDto)
  boundingBoxJson?: BoundingBoxDto;

  @ApiProperty({ example: 'Term check must precede log consistency append.', maxLength: 10000 })
  @IsString()
  @MinLength(1)
  @MaxLength(10000)
  commentText!: string;
}

export class UpdateInlineAnnotationDto {
  @ApiPropertyOptional({ maxLength: 10000 })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(10000)
  commentText?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  isResolved?: boolean;
}

export class InlineAnnotationResponseDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ format: 'uuid' })
  attemptId!: string;

  @ApiProperty({ format: 'uuid' })
  authorId!: string;

  @ApiPropertyOptional({ nullable: true })
  authorName?: string | null;

  @ApiProperty({ enum: Object.values(AnnotationTargetType) })
  targetType!: AnnotationTargetType;

  @ApiPropertyOptional({ nullable: true })
  filePath!: string | null;

  @ApiPropertyOptional({ nullable: true })
  pageNumber!: number | null;

  @ApiPropertyOptional({ nullable: true })
  lineStart!: number | null;

  @ApiPropertyOptional({ nullable: true })
  lineEnd!: number | null;

  @ApiPropertyOptional({ type: () => BoundingBoxDto, nullable: true })
  boundingBoxJson!: BoundingBoxDto | null;

  @ApiProperty()
  commentText!: string;

  @ApiProperty()
  isResolved!: boolean;

  @ApiProperty({ format: 'date-time' })
  createdAt!: string;

  @ApiProperty({ format: 'date-time' })
  updatedAt!: string;
}

export class DeleteInlineAnnotationResponseDto {
  @ApiProperty({ example: true })
  deleted!: boolean;

  @ApiProperty({ format: 'uuid' })
  annotationId!: string;
}

export class RubricScoreBreakdownItemDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  criterionId!: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @MaxLength(64)
  levelId?: string;

  @ApiProperty({ example: 35, minimum: 0 })
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  pointsAwarded!: number;

  @ApiPropertyOptional({ maxLength: 2000 })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  comment?: string;
}

export class SubmitRubricGradeDto {
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  attemptId?: string;

  @ApiPropertyOptional({ example: 92, minimum: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  rawScore?: number;

  @ApiPropertyOptional({ type: () => [RubricScoreBreakdownItemDto] })
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => RubricScoreBreakdownItemDto)
  rubricBreakdown?: RubricScoreBreakdownItemDto[];

  @ApiPropertyOptional({ type: () => [RubricScoreBreakdownItemDto] })
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => RubricScoreBreakdownItemDto)
  rubricBreakdownJson?: RubricScoreBreakdownItemDto[];

  @ApiPropertyOptional({ maxLength: 20000 })
  @IsOptional()
  @IsString()
  @MaxLength(20000)
  feedbackMarkdown?: string;

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  isPublished?: boolean;
}

export class DetailedGradeRecordResponseDto {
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

export class GradebookAssignmentColumnDto {
  @ApiProperty({ format: 'uuid' })
  assignmentId!: string;

  @ApiProperty()
  title!: string;

  @ApiProperty()
  maxScore!: number;

  @ApiProperty()
  weightPercent!: number;
}

export class GradebookStudentScoreCellDto {
  @ApiProperty({ format: 'uuid' })
  assignmentId!: string;

  @ApiPropertyOptional({ format: 'uuid', nullable: true })
  submissionId!: string | null;

  @ApiPropertyOptional({ nullable: true })
  status!: string | null;

  @ApiPropertyOptional({ nullable: true })
  rawScore!: number | null;

  @ApiPropertyOptional({ nullable: true })
  latePenaltyApplied!: number | null;

  @ApiPropertyOptional({ nullable: true })
  peerReviewScoreAvg!: number | null;

  @ApiPropertyOptional({ nullable: true })
  finalScore!: number | null;

  @ApiProperty()
  isPublished!: boolean;
}

export class GradebookStudentRowDto {
  @ApiProperty({ format: 'uuid' })
  studentId!: string;

  @ApiProperty()
  fullName!: string;

  @ApiProperty()
  email!: string;

  @ApiPropertyOptional({ nullable: true })
  institutionalCode!: string | null;

  @ApiProperty()
  attendanceRate!: number;

  @ApiPropertyOptional({ nullable: true })
  courseFinalScore!: number | null;

  @ApiPropertyOptional({ nullable: true })
  letterGrade!: string | null;

  @ApiProperty({ type: () => [GradebookStudentScoreCellDto] })
  grades!: GradebookStudentScoreCellDto[];
}

export class SectionGradebookResponseDto {
  @ApiProperty({ format: 'uuid' })
  sectionId!: string;

  @ApiProperty()
  sectionCode!: string;

  @ApiProperty({ type: () => [GradebookAssignmentColumnDto] })
  assignments!: GradebookAssignmentColumnDto[];

  @ApiProperty({ type: () => [GradebookStudentRowDto] })
  rows!: GradebookStudentRowDto[];

  @ApiPropertyOptional({ nullable: true })
  csv?: string | null;
}
