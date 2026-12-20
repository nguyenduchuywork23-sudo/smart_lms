import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsEnum,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import {
  AutogradeStatus,
  SubmissionMode,
  SubmissionStatus,
} from '@smart-lms/shared';
import { GradeRecordResponseDto } from '../../curriculum/dto/curriculum.dto';
import { RubricResponseDto } from '../../assignments/dto/assignments.dto';
import { InlineAnnotationResponseDto } from '../../grading/dto/grading.dto';

export class SaveSubmissionDraftDto {
  @ApiProperty({
    example: '## Draft Solution\nLeader election state transitions...',
    maxLength: 200000,
  })
  @IsString()
  @MaxLength(200_000)
  richTextMarkdown!: string;

  @ApiPropertyOptional({ type: 'object', additionalProperties: true })
  @IsOptional()
  @IsObject()
  metadata?: Record<string, unknown>;
}

export class DraftSavedResponseDto {
  @ApiProperty({ format: 'uuid' })
  submissionId!: string;

  @ApiProperty({ format: 'uuid' })
  assignmentId!: string;

  @ApiProperty({ enum: Object.values(SubmissionStatus) })
  status!: SubmissionStatus;

  @ApiProperty({ example: 0 })
  latestAttemptNumber!: number;

  @ApiProperty({ type: 'object', additionalProperties: true })
  draftContentJson!: Record<string, unknown>;

  @ApiProperty({ format: 'date-time' })
  draftUpdatedAt!: string;
}

export class SubmitTextAttemptDto {
  @ApiProperty({
    example: '# Final Essay\nDetailed analysis of Raft log replication safety invariants.',
    maxLength: 200000,
  })
  @IsString()
  @MinLength(1)
  @MaxLength(200_000)
  richTextContent!: string;
}

export class SubmitFileAttemptDto {
  @ApiProperty({
    example: '11111111-1111-4111-8111-111111111111/submission/asgn-id/uuid-report.pdf',
    maxLength: 512,
  })
  @IsString()
  @MinLength(3)
  @MaxLength(512)
  minioKey!: string;

  @ApiPropertyOptional({ example: 'report.pdf', maxLength: 255 })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(255)
  fileName?: string;

  @ApiPropertyOptional({ example: 'application/pdf', maxLength: 128 })
  @IsOptional()
  @IsString()
  @MinLength(3)
  @MaxLength(128)
  mimeType?: string;

  @ApiPropertyOptional({ example: 524288, minimum: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  fileSize?: number;

  @ApiProperty({
    example: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
  })
  @IsString()
  @Matches(/^[0-9a-fA-F]{64}$/, {
    message: 'sha256 must be a valid 64-character hex SHA-256 digest',
  })
  sha256!: string;

  @ApiPropertyOptional({
    enum: [SubmissionMode.FILE_UPLOAD, SubmissionMode.MEDIA_RECORD],
    default: SubmissionMode.FILE_UPLOAD,
  })
  @IsOptional()
  @IsEnum([SubmissionMode.FILE_UPLOAD, SubmissionMode.MEDIA_RECORD])
  mode?: 'FILE_UPLOAD' | 'MEDIA_RECORD';
}

export class SubmissionAttemptDetailDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ format: 'uuid' })
  submissionId!: string;

  @ApiProperty({ example: 1 })
  attemptNumber!: number;

  @ApiProperty({ enum: Object.values(SubmissionMode) })
  mode!: SubmissionMode;

  @ApiPropertyOptional({ nullable: true })
  richTextContent!: string | null;

  @ApiPropertyOptional({ nullable: true })
  minioKey!: string | null;

  @ApiPropertyOptional({ nullable: true })
  downloadUrl!: string | null;

  @ApiPropertyOptional({ nullable: true })
  fileName!: string | null;

  @ApiPropertyOptional({ nullable: true })
  mimeType!: string | null;

  @ApiPropertyOptional({ nullable: true })
  fileSize!: number | null;

  @ApiPropertyOptional({ nullable: true })
  sha256!: string | null;

  @ApiProperty()
  checksumVerified!: boolean;

  @ApiPropertyOptional({ nullable: true })
  giteaCommitSha!: string | null;

  @ApiPropertyOptional({ nullable: true })
  giteaBranch!: string | null;

  @ApiProperty({ enum: Object.values(AutogradeStatus) })
  autogradeStatus!: AutogradeStatus;

  @ApiPropertyOptional({ nullable: true })
  autogradeScore!: number | null;

  @ApiPropertyOptional({ type: 'object', additionalProperties: true, nullable: true })
  autogradeLogJson!: Record<string, unknown> | null;

  @ApiProperty()
  isLate!: boolean;

  @ApiProperty()
  lateDurationMinutes!: number;

  @ApiProperty()
  latePenalty!: number;

  @ApiProperty({ format: 'date-time' })
  submittedAt!: string;

  @ApiProperty({ type: () => [InlineAnnotationResponseDto] })
  annotations!: InlineAnnotationResponseDto[];
}

export class ReceivedAnonymizedPeerReviewDto {
  @ApiProperty({ example: 'Reviewer #8C4E' })
  anonymousAlias!: string;

  @ApiPropertyOptional({ nullable: true })
  totalScore!: number | null;

  @ApiPropertyOptional({ nullable: true })
  feedbackMarkdown!: string | null;

  @ApiPropertyOptional({ type: 'array', items: { type: 'object' }, nullable: true })
  rubricScoresJson!: Array<Record<string, unknown>> | null;

  @ApiPropertyOptional({ format: 'date-time', nullable: true })
  submittedAt!: string | null;
}

export class ProvisionGiteaWorkspaceRequestDto {
  @ApiPropertyOptional({
    description:
      'When true, mints or rotates a one-time scoped Gitea HTTPS Personal Access Token (write:repository, read:user) for git clone/push.',
    default: false,
  })
  @IsOptional()
  @IsBoolean()
  issueGitToken?: boolean;
}

export class ProvisionGiteaWorkspaceResponseDto {
  @ApiProperty({ format: 'uuid' })
  submissionId!: string;

  @ApiProperty({ example: '2026f-cs301-01' })
  repoOwner!: string;

  @ApiProperty({ example: 'project-1-stu-2026001' })
  repoName!: string;

  @ApiProperty({ example: 'http://localhost:3002/2026f-cs301-01/project-1-stu-2026001.git' })
  cloneUrl!: string;

  @ApiProperty({ example: 'ssh://git@localhost:2222/2026f-cs301-01/project-1-stu-2026001.git' })
  sshUrl!: string;

  @ApiProperty({ example: 'main' })
  branch!: string;

  @ApiProperty({ enum: Object.values(SubmissionStatus) })
  status!: SubmissionStatus;

  @ApiProperty({ example: 'stu-2026001' })
  giteaUsername!: string;

  @ApiPropertyOptional({
    nullable: true,
    description:
      'One-time scoped Gitea HTTPS Personal Access Token (write:repository, read:user). Returned only when Gitea account is newly auto-created or when issueGitToken=true; never stored by Smart LMS.',
  })
  gitHttpToken?: string | null;
}

export class GiteaWebhookPushDocDto {
  @ApiPropertyOptional({ example: 'refs/heads/main' })
  ref?: string;

  @ApiPropertyOptional({ example: '4b825dc642cb6eb9a060e54bf8d69288fbee4904' })
  after?: string;

  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: true,
    example: {
      name: 'project-1-stu-2026001',
      owner: { login: '2026f-cs301-01' },
    },
  })
  repository?: Record<string, unknown>;
}

export class GiteaWebhookAcceptedResponseDto {
  @ApiProperty({ example: true })
  queued!: boolean;

  @ApiPropertyOptional({ format: 'uuid', nullable: true })
  submissionId!: string | null;

  @ApiPropertyOptional({ format: 'uuid', nullable: true })
  attemptId!: string | null;

  @ApiPropertyOptional({ nullable: true })
  attemptNumber!: number | null;

  @ApiPropertyOptional({ nullable: true })
  ignoredReason?: string | null;
}

export class SubmissionListRowDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ format: 'uuid' })
  assignmentId!: string;

  @ApiProperty({ format: 'uuid' })
  studentId!: string;

  @ApiPropertyOptional({ nullable: true })
  studentName?: string;

  @ApiPropertyOptional({ nullable: true })
  studentEmail?: string;

  @ApiPropertyOptional({ nullable: true })
  institutionalCode?: string | null;

  @ApiProperty({ enum: Object.values(SubmissionStatus) })
  status!: SubmissionStatus;

  @ApiProperty()
  latestAttemptNumber!: number;

  @ApiPropertyOptional({ format: 'date-time', nullable: true })
  effectiveDueDate!: string | null;

  @ApiPropertyOptional({ nullable: true })
  giteaCloneUrl!: string | null;

  @ApiPropertyOptional({ nullable: true })
  giteaUsername?: string | null;

  @ApiPropertyOptional({ nullable: true })
  finalScore!: number | null;
}

export class FullSubmissionWorkspaceDto {
  @ApiPropertyOptional({ format: 'uuid', nullable: true })
  id!: string | null;

  @ApiProperty({ format: 'uuid' })
  assignmentId!: string;

  @ApiProperty({ format: 'uuid' })
  studentId!: string;

  @ApiProperty({ enum: Object.values(SubmissionStatus) })
  status!: SubmissionStatus;

  @ApiProperty()
  latestAttemptNumber!: number;

  @ApiProperty()
  maxAttempts!: number;

  @ApiPropertyOptional({ format: 'date-time', nullable: true })
  effectiveDueDate!: string | null;

  @ApiPropertyOptional({ type: 'object', additionalProperties: true, nullable: true })
  draftContentJson!: Record<string, unknown> | null;

  @ApiPropertyOptional({ format: 'date-time', nullable: true })
  draftUpdatedAt!: string | null;

  @ApiPropertyOptional({ nullable: true })
  giteaRepoOwner!: string | null;

  @ApiPropertyOptional({ nullable: true })
  giteaRepoName!: string | null;

  @ApiPropertyOptional({ nullable: true })
  giteaCloneUrl!: string | null;

  @ApiPropertyOptional({ nullable: true })
  giteaUsername?: string | null;

  @ApiPropertyOptional({ nullable: true })
  finalScore!: number | null;

  @ApiPropertyOptional({ type: () => GradeRecordResponseDto, nullable: true })
  gradeRecord!: GradeRecordResponseDto | null;

  @ApiPropertyOptional({ type: () => RubricResponseDto, nullable: true })
  rubric!: RubricResponseDto | null;

  @ApiProperty({ type: () => [SubmissionAttemptDetailDto] })
  attempts!: SubmissionAttemptDetailDto[];

  @ApiPropertyOptional({ type: () => [ReceivedAnonymizedPeerReviewDto] })
  receivedPeerReviews?: ReceivedAnonymizedPeerReviewDto[];
}
