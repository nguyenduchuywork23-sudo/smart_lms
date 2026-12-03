import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMinSize,
  IsArray,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { CompletionStatus } from '@smart-lms/shared';

export class RecordHeartbeatDto {
  @ApiProperty({ example: 0, minimum: 0 })
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  startSec!: number;

  @ApiProperty({ example: 15, minimum: 0 })
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  endSec!: number;

  @ApiProperty({ example: 15, minimum: 0 })
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  currentPosSec!: number;

  @ApiPropertyOptional({ example: 1.0, minimum: 0.1, maximum: 2.0, default: 1.0 })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0.1)
  @Max(2.0)
  playbackRate?: number;
}

export class HeartbeatTelemetryResponseDto {
  @ApiProperty({ format: 'uuid' })
  lessonId!: string;

  @ApiProperty({ example: 45 })
  watchedSeconds!: number;

  @ApiProperty({ example: 45 })
  maxPositionSec!: number;

  @ApiProperty({ example: 7.5 })
  watchPercent!: number;

  @ApiProperty({ example: 3 })
  heartbeatCount!: number;

  @ApiProperty({ enum: Object.values(CompletionStatus) })
  completionStatus!: CompletionStatus;

  @ApiProperty({ example: false })
  attendanceCredited!: boolean;

  @ApiProperty({ example: 0 })
  sectionAttendanceRate!: number;
}

export class QuizAnswerItemDto {
  @ApiProperty({ example: 'q1' })
  @IsString()
  @MinLength(1)
  questionId!: string;

  @ApiProperty({ type: [String], example: ['opt-a'] })
  @IsArray()
  @IsString({ each: true })
  selectedOptionIds!: string[];
}

export class SubmitQuizAttemptDto {
  @ApiProperty({ type: () => [QuizAnswerItemDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ValidateNested({ each: true })
  @Type(() => QuizAnswerItemDto)
  answers!: QuizAnswerItemDto[];
}

export class QuizQuestionResultItemDto {
  @ApiProperty()
  questionId!: string;

  @ApiProperty()
  isCorrect!: boolean;

  @ApiProperty()
  pointsAwarded!: number;

  @ApiProperty()
  maxPoints!: number;
}

export class QuizAttemptResponseDto {
  @ApiProperty({ format: 'uuid' })
  lessonId!: string;

  @ApiProperty({ example: 90 })
  attemptScorePercent!: number;

  @ApiProperty({ example: 90 })
  bestQuizScore!: number;

  @ApiProperty({ example: true })
  passed!: boolean;

  @ApiPropertyOptional({ nullable: true, example: 80 })
  minPassScore!: number | null;

  @ApiProperty({ example: 1 })
  quizAttemptsCount!: number;

  @ApiProperty({ enum: Object.values(CompletionStatus) })
  completionStatus!: CompletionStatus;

  @ApiProperty({ example: true })
  attendanceCredited!: boolean;

  @ApiProperty({ example: 50 })
  sectionAttendanceRate!: number;

  @ApiProperty({ type: () => [QuizQuestionResultItemDto] })
  breakdown!: QuizQuestionResultItemDto[];
}

export class StudentModuleProgressDto {
  @ApiProperty({ format: 'uuid' })
  moduleId!: string;

  @ApiProperty()
  moduleTitle!: string;

  @ApiProperty()
  completedLessons!: number;

  @ApiProperty()
  totalLessons!: number;
}

export class StudentSectionAttendanceRowDto {
  @ApiProperty({ format: 'uuid' })
  studentId!: string;

  @ApiProperty()
  fullName!: string;

  @ApiProperty()
  email!: string;

  @ApiPropertyOptional({ nullable: true })
  institutionalCode!: string | null;

  @ApiProperty({ example: 85 })
  attendanceRate!: number;

  @ApiProperty({ example: 3 })
  creditedLessonsCount!: number;

  @ApiProperty({ example: 4 })
  totalPublishedLessons!: number;

  @ApiProperty({ example: 1420 })
  totalWatchedSeconds!: number;

  @ApiPropertyOptional({ format: 'date-time', nullable: true })
  lastActiveAt!: string | null;

  @ApiProperty({ example: false })
  atRisk!: boolean;

  @ApiProperty({ type: [String] })
  atRiskReasons!: string[];

  @ApiProperty({ type: () => [StudentModuleProgressDto] })
  moduleProgress!: StudentModuleProgressDto[];
}

export class SectionAttendanceMatrixResponseDto {
  @ApiProperty({ format: 'uuid' })
  sectionId!: string;

  @ApiProperty()
  sectionCode!: string;

  @ApiProperty()
  totalPublishedLessons!: number;

  @ApiProperty()
  atRiskCount!: number;

  @ApiProperty({ type: () => [StudentSectionAttendanceRowDto] })
  students!: StudentSectionAttendanceRowDto[];
}
