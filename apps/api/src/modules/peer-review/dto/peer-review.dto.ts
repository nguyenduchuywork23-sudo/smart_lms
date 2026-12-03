import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsArray,
  IsInt,
  IsNumber,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { PeerReviewStatus, SubmissionMode } from '@smart-lms/shared';
import { RubricResponseDto } from '../../assignments/dto/assignments.dto';
import { RubricScoreBreakdownItemDto } from '../../grading/dto/grading.dto';

export class DispatchPeerReviewsRequestDto {
  @ApiPropertyOptional({ minimum: 1, maximum: 5, example: 2 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(5)
  reviewsPerStudent?: number;
}

export class DispatchPeerReviewsResponseDto {
  @ApiProperty({ format: 'uuid' })
  assignmentId!: string;

  @ApiProperty({ example: 4 })
  eligibleSubmissionsCount!: number;

  @ApiProperty({ example: 8 })
  createdAssignmentsCount!: number;

  @ApiProperty({ example: 8 })
  totalActiveAssignmentsCount!: number;
}

export class RedactedPeerSubmissionArtifactDto {
  @ApiProperty({ example: 'Peer Submission #1' })
  anonymousSubmissionLabel!: string;

  @ApiProperty({ enum: Object.values(SubmissionMode) })
  mode!: SubmissionMode;

  @ApiPropertyOptional({ nullable: true })
  richTextContent!: string | null;

  @ApiPropertyOptional({ nullable: true })
  fileName!: string | null;

  @ApiPropertyOptional({ nullable: true })
  mimeType!: string | null;

  @ApiPropertyOptional({ nullable: true })
  fileSize!: number | null;

  @ApiPropertyOptional({ nullable: true })
  downloadUrl!: string | null;

  @ApiProperty({ format: 'date-time' })
  submittedAt!: string;
}

export class AssignedPeerReviewItemDto {
  @ApiProperty({ format: 'uuid' })
  peerReviewId!: string;

  @ApiProperty({ format: 'uuid' })
  assignmentId!: string;

  @ApiProperty({ example: 'Reviewer #8C4E' })
  myAnonymousAlias!: string;

  @ApiProperty({ enum: Object.values(PeerReviewStatus) })
  status!: PeerReviewStatus;

  @ApiProperty({ format: 'date-time' })
  assignedAt!: string;

  @ApiPropertyOptional({ format: 'date-time', nullable: true })
  submittedAt!: string | null;

  @ApiPropertyOptional({ nullable: true })
  totalScore!: number | null;

  @ApiPropertyOptional({ nullable: true })
  feedbackMarkdown!: string | null;

  @ApiPropertyOptional({ type: () => [RubricScoreBreakdownItemDto], nullable: true })
  rubricScoresJson!: RubricScoreBreakdownItemDto[] | null;

  @ApiPropertyOptional({ type: () => RubricResponseDto, nullable: true })
  rubric!: RubricResponseDto | null;

  @ApiPropertyOptional({ type: () => RedactedPeerSubmissionArtifactDto, nullable: true })
  artifact!: RedactedPeerSubmissionArtifactDto | null;
}

export class SubmitPeerReviewDto {
  @ApiPropertyOptional({ type: () => [RubricScoreBreakdownItemDto] })
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => RubricScoreBreakdownItemDto)
  rubricScores?: RubricScoreBreakdownItemDto[];

  @ApiPropertyOptional({ example: 88, minimum: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  totalScore?: number;

  @ApiProperty({ example: 'Clear consensus invariants and strong error handling.', maxLength: 20000 })
  @IsString()
  @MinLength(3)
  @MaxLength(20000)
  feedbackMarkdown!: string;
}

export class SubmitPeerReviewResponseDto {
  @ApiProperty({ format: 'uuid' })
  peerReviewId!: string;

  @ApiProperty({ enum: Object.values(PeerReviewStatus) })
  status!: PeerReviewStatus;

  @ApiProperty()
  anonymousAlias!: string;

  @ApiProperty()
  totalScore!: number;

  @ApiProperty()
  feedbackMarkdown!: string;

  @ApiProperty({ format: 'date-time' })
  submittedAt!: string;
}
