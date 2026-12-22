import { z } from 'zod';
import {
  AutogradeStatus,
  LessonType,
  LogicOperator,
  SectionRole,
  SectionStatus,
  SubmissionMode,
  SubmissionStatus,
  TicketStatus,
  TicketType,
  UnlockTargetType,
} from '../enums';

// ============================================================================
// 1. Canonical BullMQ Queue Registry & Names
// ============================================================================

export const LMS_QUEUE_NAMES = {
  GITEA_AUTOGRADE: 'gitea-autograde',
  SUBMISSION_INTEGRITY: 'submission-integrity',
  CURRICULUM_UNLOCK: 'curriculum-unlock',
  TELEMETRY_ROLLUP: 'telemetry-rollup',
  ACADEMIC_WORKFLOWS: 'academic-workflows',
} as const;

export type LmsQueueName = (typeof LMS_QUEUE_NAMES)[keyof typeof LMS_QUEUE_NAMES];

export const LMS_ALL_QUEUE_NAMES: readonly LmsQueueName[] = [
  LMS_QUEUE_NAMES.GITEA_AUTOGRADE,
  LMS_QUEUE_NAMES.SUBMISSION_INTEGRITY,
  LMS_QUEUE_NAMES.CURRICULUM_UNLOCK,
  LMS_QUEUE_NAMES.TELEMETRY_ROLLUP,
  LMS_QUEUE_NAMES.ACADEMIC_WORKFLOWS,
] as const;

export const LmsQueueNameSchema = z.enum([
  LMS_QUEUE_NAMES.GITEA_AUTOGRADE,
  LMS_QUEUE_NAMES.SUBMISSION_INTEGRITY,
  LMS_QUEUE_NAMES.CURRICULUM_UNLOCK,
  LMS_QUEUE_NAMES.TELEMETRY_ROLLUP,
  LMS_QUEUE_NAMES.ACADEMIC_WORKFLOWS,
]);

// ============================================================================
// 2. BullMQ Job Payloads & Result Schemas (All 5 Canonical Queues)
// ============================================================================

export const AutogradeTeacherFileOverlaySchema = z.object({
  path: z
    .string()
    .min(1)
    .max(255)
    .refine((val) => !val.includes('..') && !val.startsWith('/') && !val.startsWith('\\'), {
      message: 'Overlay file path must be relative without path traversal',
    }),
  content: z.string().max(500_000),
});
export type AutogradeTeacherFileOverlay = z.infer<typeof AutogradeTeacherFileOverlaySchema>;

export const AutogradeConfigSchema = z.object({
  testCommand: z.array(z.string().min(1)).min(1).optional(),
  timeoutSec: z.number().int().min(1).max(120).default(30),
  teacherTestFiles: z.array(AutogradeTeacherFileOverlaySchema).max(25).optional(),
});
export type AutogradeConfig = z.infer<typeof AutogradeConfigSchema>;

// --- 2.1 gitea-autograde ---
export const GiteaAutogradeJobPayloadSchema = z.object({
  submissionId: z.string().uuid(),
  attemptId: z.string().uuid(),
  assignmentId: z.string().uuid(),
  sectionId: z.string().uuid(),
  studentId: z.string().uuid(),
  repoOwner: z.string().min(1).max(100),
  repoName: z.string().min(1).max(150),
  cloneUrl: z.string().url(),
  commitSha: z.string().regex(/^[0-9a-fA-F]{7,64}$/, 'Invalid Git commit SHA'),
  branch: z.string().min(1).max(100).default('main'),
  testCommand: z.array(z.string().min(1)).min(1).optional(),
  teacherTestFiles: z.array(AutogradeTeacherFileOverlaySchema).optional(),
  timeoutSec: z.number().int().min(1).max(120).default(30),
  maxScore: z.number().min(0).default(100),
  latePenaltyPercent: z.number().min(0).max(100).default(0),
});
export type GiteaAutogradeJobPayload = z.infer<typeof GiteaAutogradeJobPayloadSchema>;

export const GiteaAutogradeJobResultSchema = z.object({
  attemptId: z.string().uuid(),
  autogradeStatus: z.nativeEnum(AutogradeStatus),
  autogradeScore: z.number().min(0),
  finalScore: z.number().min(0),
  exitCode: z.number().int().nullable(),
  timedOut: z.boolean(),
  durationMs: z.number().int().min(0),
  stdoutExcerpt: z.string(),
  stderrExcerpt: z.string(),
});
export type GiteaAutogradeJobResult = z.infer<typeof GiteaAutogradeJobResultSchema>;

// --- 2.2 submission-integrity ---
export const SubmissionIntegrityJobPayloadSchema = z.object({
  attemptId: z.string().uuid(),
  submissionId: z.string().uuid(),
  bucket: z.string().min(1).max(128),
  minioKey: z.string().min(1).max(512),
  expectedSha256: z.string().regex(/^[0-9a-fA-F]{64}$/, 'Expected 64-char hex SHA-256'),
  declaredMimeType: z.string().min(1).max(128),
  declaredFileSize: z.number().int().min(1),
});
export type SubmissionIntegrityJobPayload = z.infer<typeof SubmissionIntegrityJobPayloadSchema>;

export const SubmissionIntegrityJobResultSchema = z.object({
  attemptId: z.string().uuid(),
  checksumVerified: z.boolean(),
  computedSha256: z.string(),
  magicMimeMatched: z.boolean(),
  actualByteSize: z.number().int().min(0),
  failureReason: z.string().optional(),
});
export type SubmissionIntegrityJobResult = z.infer<typeof SubmissionIntegrityJobResultSchema>;

// --- 2.3 curriculum-unlock ---
export const CurriculumUnlockTriggerReason = {
  HEARTBEAT_THRESHOLD: 'HEARTBEAT_THRESHOLD',
  QUIZ_PASSED: 'QUIZ_PASSED',
  RULE_UPDATED: 'RULE_UPDATED',
  MANUAL_SYNC: 'MANUAL_SYNC',
} as const;
export type CurriculumUnlockTriggerReason =
  (typeof CurriculumUnlockTriggerReason)[keyof typeof CurriculumUnlockTriggerReason];

export const CurriculumUnlockJobPayloadSchema = z.object({
  sectionId: z.string().uuid(),
  studentId: z.string().uuid(),
  triggerLessonId: z.string().uuid().optional(),
  triggerReason: z.enum([
    CurriculumUnlockTriggerReason.HEARTBEAT_THRESHOLD,
    CurriculumUnlockTriggerReason.QUIZ_PASSED,
    CurriculumUnlockTriggerReason.RULE_UPDATED,
    CurriculumUnlockTriggerReason.MANUAL_SYNC,
  ]),
});
export type CurriculumUnlockJobPayload = z.infer<typeof CurriculumUnlockJobPayloadSchema>;

export const CurriculumUnlockJobResultSchema = z.object({
  sectionId: z.string().uuid(),
  studentId: z.string().uuid(),
  unlockedModuleIds: z.array(z.string().uuid()),
  unlockedLessonIds: z.array(z.string().uuid()),
  unlockedAssignmentIds: z.array(z.string().uuid()),
  attendanceRate: z.number().min(0).max(100),
});
export type CurriculumUnlockJobResult = z.infer<typeof CurriculumUnlockJobResultSchema>;

// --- 2.4 telemetry-rollup ---
export const TelemetryRollupMode = {
  SECTION_SWEEP: 'SECTION_SWEEP',
  STUDENT_SYNC: 'STUDENT_SYNC',
  GLOBAL_SCHEDULED: 'GLOBAL_SCHEDULED',
} as const;
export type TelemetryRollupMode = (typeof TelemetryRollupMode)[keyof typeof TelemetryRollupMode];

export const TelemetryRollupJobPayloadSchema = z.object({
  mode: z.enum([
    TelemetryRollupMode.SECTION_SWEEP,
    TelemetryRollupMode.STUDENT_SYNC,
    TelemetryRollupMode.GLOBAL_SCHEDULED,
  ]),
  sectionId: z.string().uuid().optional(),
  studentId: z.string().uuid().optional(),
  triggeredAtIso: z.string().datetime(),
});
export type TelemetryRollupJobPayload = z.infer<typeof TelemetryRollupJobPayloadSchema>;

export const TelemetryRollupJobResultSchema = z.object({
  processedEnrollments: z.number().int().min(0),
  updatedAttendanceCount: z.number().int().min(0),
  durationMs: z.number().int().min(0),
});
export type TelemetryRollupJobResult = z.infer<typeof TelemetryRollupJobResultSchema>;

// --- 2.5 academic-workflows ---
export const AcademicWorkflowType = {
  PEER_REVIEW_DISPATCH: 'PEER_REVIEW_DISPATCH',
  AT_RISK_SCAN: 'AT_RISK_SCAN',
  DEADLINE_NUDGE: 'DEADLINE_NUDGE',
  SYSTEM_BACKUP_SNAPSHOT: 'SYSTEM_BACKUP_SNAPSHOT',
} as const;
export type AcademicWorkflowType = (typeof AcademicWorkflowType)[keyof typeof AcademicWorkflowType];

export const PeerReviewDispatchWorkflowSchema = z.object({
  workflowType: z.literal(AcademicWorkflowType.PEER_REVIEW_DISPATCH),
  sectionId: z.string().uuid(),
  assignmentId: z.string().uuid(),
  reviewsPerStudent: z.number().int().min(1).max(5).default(2),
});

export const AtRiskScanWorkflowSchema = z.object({
  workflowType: z.literal(AcademicWorkflowType.AT_RISK_SCAN),
  sectionId: z.string().uuid().optional(),
  triggeredAtIso: z.string().datetime(),
});

export const DeadlineNudgeWorkflowSchema = z.object({
  workflowType: z.literal(AcademicWorkflowType.DEADLINE_NUDGE),
  sectionId: z.string().uuid(),
  assignmentId: z.string().uuid(),
  hoursRemaining: z.number().int().min(1).max(168).default(24),
});

export const SystemBackupSnapshotWorkflowSchema = z.object({
  workflowType: z.literal(AcademicWorkflowType.SYSTEM_BACKUP_SNAPSHOT),
  backupId: z.string().uuid().optional(),
  requestedByUserId: z.string().uuid().optional(),
  targetBucket: z.string().min(1).max(128).optional(),
  targetObjectKey: z.string().min(1).max(512).optional(),
  triggeredAtIso: z.string().datetime(),
});

export const AcademicWorkflowJobPayloadSchema = z.discriminatedUnion('workflowType', [
  PeerReviewDispatchWorkflowSchema,
  AtRiskScanWorkflowSchema,
  DeadlineNudgeWorkflowSchema,
  SystemBackupSnapshotWorkflowSchema,
]);
export type AcademicWorkflowJobPayload = z.infer<typeof AcademicWorkflowJobPayloadSchema>;

export const AcademicWorkflowJobResultSchema = z.object({
  workflowType: z.enum([
    AcademicWorkflowType.PEER_REVIEW_DISPATCH,
    AcademicWorkflowType.AT_RISK_SCAN,
    AcademicWorkflowType.DEADLINE_NUDGE,
    AcademicWorkflowType.SYSTEM_BACKUP_SNAPSHOT,
  ]),
  processedCount: z.number().int().min(0),
  artifactKey: z.string().optional(),
  summary: z.string(),
});
export type AcademicWorkflowJobResult = z.infer<typeof AcademicWorkflowJobResultSchema>;

// ============================================================================
// 3. Storage & MinIO Pre-Signed URL Schemas
// ============================================================================

export const StorageUploadContext = {
  CURRICULUM: 'CURRICULUM',
  SUBMISSION: 'SUBMISSION',
  TICKET: 'TICKET',
  TICKET_EVIDENCE: 'TICKET_EVIDENCE',
  PROCTORING: 'PROCTORING',
  PROCTORING_SNAPSHOT: 'PROCTORING_SNAPSHOT',
} as const;
export type StorageUploadContext = (typeof StorageUploadContext)[keyof typeof StorageUploadContext];

export const LMS_MINIO_BUCKETS = {
  CURRICULUM: 'lms-curriculum',
  SUBMISSIONS: 'lms-submissions',
  TICKETS: 'lms-tickets',
  PROCTORING: 'lms-proctoring',
} as const;
export type LmsMinioBucket = (typeof LMS_MINIO_BUCKETS)[keyof typeof LMS_MINIO_BUCKETS];

export const PresignUploadRequestSchema = z.object({
  context: z.enum([
    StorageUploadContext.CURRICULUM,
    StorageUploadContext.SUBMISSION,
    StorageUploadContext.TICKET,
    StorageUploadContext.TICKET_EVIDENCE,
    StorageUploadContext.PROCTORING,
    StorageUploadContext.PROCTORING_SNAPSHOT,
  ]),
  sectionId: z.string().uuid(),
  targetId: z.string().uuid().optional(),
  fileName: z
    .string()
    .min(1)
    .max(255)
    .refine((val) => !val.includes('..') && !val.includes('/') && !val.includes('\\'), {
      message: 'File name must not contain path traversal characters',
    }),
  mimeType: z.string().min(3).max(128),
  fileSize: z.number().int().positive(),
  sha256: z.string().regex(/^[0-9a-fA-F]{64}$/, 'Must be a valid 64-char hex SHA-256 digest'),
});
export type PresignUploadRequest = z.infer<typeof PresignUploadRequestSchema>;

export const PresignDownloadQuerySchema = z.object({
  bucket: z.enum([
    LMS_MINIO_BUCKETS.CURRICULUM,
    LMS_MINIO_BUCKETS.SUBMISSIONS,
    LMS_MINIO_BUCKETS.TICKETS,
    LMS_MINIO_BUCKETS.PROCTORING,
  ]),
  objectKey: z
    .string()
    .min(3)
    .max(512)
    .refine((val) => !val.includes('..') && !val.startsWith('/'), {
      message: 'Invalid object key',
    }),
});
export type PresignDownloadQuery = z.infer<typeof PresignDownloadQuerySchema>;

// ============================================================================
// 4. Curriculum, Unlock DAG & Telemetry Schemas (EPIC 5)
// ============================================================================

export const EnrolledSectionItemSchema = z.object({
  sectionId: z.string().uuid(),
  sectionCode: z.string(),
  sectionStatus: z.nativeEnum(SectionStatus),
  sectionRole: z.nativeEnum(SectionRole),
  attendanceRate: z.number(),
  finalScore: z.number().nullable(),
  letterGrade: z.string().nullable(),
  capacity: z.number().int(),
  giteaOrgName: z.string().nullable(),
  course: z.object({
    id: z.string().uuid(),
    code: z.string(),
    title: z.string(),
    credits: z.number().int(),
    departmentCode: z.string(),
    departmentName: z.string(),
  }),
  term: z.object({
    id: z.string().uuid(),
    code: z.string(),
    name: z.string(),
    isCurrent: z.boolean(),
  }),
});
export type EnrolledSectionItem = z.infer<typeof EnrolledSectionItemSchema>;

export const CreateModuleSchema = z.object({
  title: z.string().min(1).max(200),
  description: z.string().max(5000).optional(),
  orderIndex: z.number().int().min(0).default(0),
  isPublished: z.boolean().default(false),
});
export type CreateModuleInput = z.infer<typeof CreateModuleSchema>;

export const UpdateModuleSchema = CreateModuleSchema.partial();
export type UpdateModuleInput = z.infer<typeof UpdateModuleSchema>;

export const QuizQuestionOptionSchema = z.object({
  id: z.string().min(1).max(64),
  text: z.string().min(1).max(2000),
});

export const QuizQuestionSchema = z.object({
  id: z.string().min(1).max(64),
  prompt: z.string().min(1).max(4000),
  points: z.number().positive().default(1),
  options: z.array(QuizQuestionOptionSchema).min(2),
  correctOptionIds: z.array(z.string().min(1)).min(1).optional(),
});

export const QuizSchemaPayload = z.object({
  timeLimitSec: z.number().int().positive().optional(),
  proctoringEnabled: z.boolean().default(false),
  questions: z.array(QuizQuestionSchema).min(1),
});
export type QuizSchemaPayloadType = z.infer<typeof QuizSchemaPayload>;

export const CreateLessonSchema = z.object({
  title: z.string().min(1).max(200),
  type: z.nativeEnum(LessonType),
  contentMarkdown: z.string().max(100000).optional(),
  minioObjectKey: z.string().max(512).optional(),
  mediaDurationSec: z.number().int().positive().optional(),
  quizSchemaJson: QuizSchemaPayload.optional(),
  minPassScore: z.number().min(0).max(100).optional(),
  requiredWatchPercent: z.number().min(0).max(100).default(85),
  orderIndex: z.number().int().min(0).default(0),
  isPublished: z.boolean().default(false),
});
export type CreateLessonInput = z.infer<typeof CreateLessonSchema>;

export const UpdateLessonSchema = CreateLessonSchema.partial();
export type UpdateLessonInput = z.infer<typeof UpdateLessonSchema>;

export const UnlockConditionNodeSchema = z.object({
  sourceLessonId: z.string().uuid(),
  minWatchPercent: z.number().min(0).max(100).optional(),
  minQuizScore: z.number().min(0).max(100).optional(),
});
export type UnlockConditionNode = z.infer<typeof UnlockConditionNodeSchema>;

export const CreateUnlockRuleSchema = z.object({
  targetType: z.nativeEnum(UnlockTargetType),
  targetModuleId: z.string().uuid().optional(),
  targetLessonId: z.string().uuid().optional(),
  targetAssignmentId: z.string().uuid().optional(),
  sourceLessonId: z.string().uuid().optional(),
  ruleOperator: z.nativeEnum(LogicOperator).default(LogicOperator.AND),
  minWatchPercent: z.number().min(0).max(100).optional(),
  minQuizScore: z.number().min(0).max(100).optional(),
  conditionsJson: z.array(UnlockConditionNodeSchema).optional(),
});
export type CreateUnlockRuleInput = z.infer<typeof CreateUnlockRuleSchema>;

export const VideoHeartbeatRequestSchema = z.object({
  startSec: z.number().min(0),
  endSec: z.number().min(0),
  currentPosSec: z.number().min(0),
  playbackRate: z.number().positive().max(2.0).default(1.0),
});
export type VideoHeartbeatRequest = z.infer<typeof VideoHeartbeatRequestSchema>;

export const QuizAttemptAnswerItemSchema = z.object({
  questionId: z.string().min(1).max(64),
  selectedOptionIds: z.array(z.string().min(1).max(64)),
});
export type QuizAttemptAnswerItem = z.infer<typeof QuizAttemptAnswerItemSchema>;

export const QuizAttemptRequestSchema = z.object({
  answers: z.array(QuizAttemptAnswerItemSchema).min(1),
});
export type QuizAttemptRequest = z.infer<typeof QuizAttemptRequestSchema>;

// ============================================================================
// 5. Assignments, Rubrics, Multi-Modal Submissions & Tickets (EPIC 6 & 7)
// ============================================================================

export const CreateAssignmentSchema = z
  .object({
    moduleId: z.string().uuid().optional(),
    title: z.string().min(1).max(200),
    instructionsMarkdown: z.string().min(1),
    submissionMode: z.nativeEnum(SubmissionMode),
    isGroupAssignment: z.boolean().default(false),
    maxScore: z.number().positive().default(100),
    weightPercent: z.number().min(0).max(100).default(10),
    availableFrom: z.string().datetime(),
    dueDate: z.string().datetime(),
    hardCutOffDate: z.string().datetime(),
    latePenaltyPerDayPercent: z.number().min(0).max(100).default(10),
    maxLatePenaltyPercent: z.number().min(0).max(100).default(50),
    maxAttempts: z.number().int().min(1).max(50).default(5),
    allowedMimeTypes: z.array(z.string().min(3)).default(['application/pdf']),
    maxFileSizeMb: z.number().int().min(1).max(1024).default(50),
    giteaTemplateOwner: z.string().max(100).optional(),
    giteaTemplateRepo: z.string().max(100).optional(),
    autogradeConfigJson: AutogradeConfigSchema.optional(),
    peerReviewEnabled: z.boolean().default(false),
    peerReviewsPerStudent: z.number().int().min(1).max(5).default(2),
    peerReviewDueAt: z.string().datetime().optional(),
    proctoringEnabled: z.boolean().default(false),
    isPublished: z.boolean().default(false),
  })
  .refine((data) => new Date(data.availableFrom) < new Date(data.dueDate), {
    message: 'availableFrom must be strictly earlier than dueDate',
    path: ['availableFrom'],
  })
  .refine((data) => new Date(data.dueDate) <= new Date(data.hardCutOffDate), {
    message: 'dueDate must be earlier than or equal to hardCutOffDate',
    path: ['dueDate'],
  });
export type CreateAssignmentInput = z.infer<typeof CreateAssignmentSchema>;

export const RubricPerformanceLevelSchema = z.object({
  id: z.string().min(1).max(64),
  label: z.string().min(1).max(120),
  points: z.number().min(0),
  description: z.string().max(2000).default(''),
});
export type RubricPerformanceLevel = z.infer<typeof RubricPerformanceLevelSchema>;

export const RubricCriterionUpsertItemSchema = z.object({
  title: z.string().min(1).max(200),
  description: z.string().max(2000).optional(),
  maxPoints: z.number().positive(),
  orderIndex: z.number().int().min(0),
  levels: z.array(RubricPerformanceLevelSchema).min(1),
});
export type RubricCriterionUpsertItem = z.infer<typeof RubricCriterionUpsertItemSchema>;

export const UpsertRubricSchema = z.object({
  title: z.string().min(1).max(200),
  criteria: z.array(RubricCriterionUpsertItemSchema).min(1),
});
export type UpsertRubricInput = z.infer<typeof UpsertRubricSchema>;

export const SaveSubmissionDraftSchema = z.object({
  richTextMarkdown: z.string().max(200_000),
  metadata: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()])).optional(),
});
export type SaveSubmissionDraftInput = z.infer<typeof SaveSubmissionDraftSchema>;

export const SubmitTextAttemptSchema = z.object({
  richTextContent: z.string().min(1).max(200_000),
});
export type SubmitTextAttemptInput = z.infer<typeof SubmitTextAttemptSchema>;

export const SubmitFileAttemptSchema = z.object({
  minioKey: z
    .string()
    .min(3)
    .max(512)
    .refine((val) => !val.includes('..') && !val.startsWith('/'), {
      message: 'Invalid MinIO object key',
    }),
  fileName: z.string().min(1).max(255),
  mimeType: z.string().min(3).max(128),
  fileSize: z.number().int().positive(),
  sha256: z.string().regex(/^[0-9a-fA-F]{64}$/, 'Must be a valid 64-char hex SHA-256'),
  mode: z
    .enum([SubmissionMode.FILE_UPLOAD, SubmissionMode.MEDIA_RECORD])
    .default(SubmissionMode.FILE_UPLOAD),
});
export type SubmitFileAttemptInput = z.infer<typeof SubmitFileAttemptSchema>;

export const RubricScoreItemSchema = z.object({
  criterionId: z.string().uuid(),
  levelId: z.string().min(1).max(64),
  pointsAwarded: z.number().min(0),
  comment: z.string().max(2000).optional(),
});

export const SubmitGradeSchema = z.object({
  attemptId: z.string().uuid(),
  rawScore: z.number().min(0),
  rubricBreakdown: z.array(RubricScoreItemSchema).optional(),
  feedbackMarkdown: z.string().max(20000).optional(),
  isPublished: z.boolean().default(true),
});
export type SubmitGradeInput = z.infer<typeof SubmitGradeSchema>;

export const CreateAcademicTicketSchema = z.object({
  type: z.nativeEnum(TicketType),
  assignmentId: z.string().uuid().optional(),
  gradeRecordId: z.string().uuid().optional(),
  reasonMarkdown: z.string().min(5).max(10000),
  requestedDueDate: z.string().datetime().optional(),
  evidenceMinioKey: z.string().max(512).optional(),
  evidenceSha256: z.string().regex(/^[0-9a-fA-F]{64}$/).optional(),
  evidenceMimeType: z.string().max(128).optional(),
});
export type CreateAcademicTicketInput = z.infer<typeof CreateAcademicTicketSchema>;

export const ReviewAcademicTicketSchema = z.object({
  status: z.enum([
    TicketStatus.APPROVED,
    TicketStatus.REJECTED,
    TicketStatus.ESCALATED_ADMIN,
  ]),
  resolutionNote: z.string().min(2).max(5000),
  adjustedScore: z.number().min(0).optional(),
});
export type ReviewAcademicTicketInput = z.infer<typeof ReviewAcademicTicketSchema>;

export const SubmissionSummaryStatusSchema = z.nativeEnum(SubmissionStatus);

// ============================================================================
// 6. EPIC 7 & EPIC 8 Schemas (Annotations, Peer Review, Threads, Integrity)
// ============================================================================

export const AnnotationBoundingBoxSchema = z.object({
  x: z.number().min(0).max(1),
  y: z.number().min(0).max(1),
  width: z.number().min(0).max(1),
  height: z.number().min(0).max(1),
});
export type AnnotationBoundingBox = z.infer<typeof AnnotationBoundingBoxSchema>;

export const CreateInlineAnnotationSchema = z.object({
  targetType: z.enum(['PDF_REGION', 'CODE_LINE', 'TEXT_RANGE']),
  filePath: z.string().max(255).optional(),
  pageNumber: z.number().int().min(1).optional(),
  lineStart: z.number().int().min(1).optional(),
  lineEnd: z.number().int().min(1).optional(),
  boundingBoxJson: AnnotationBoundingBoxSchema.optional(),
  commentText: z.string().min(1).max(10_000),
});
export type CreateInlineAnnotationInput = z.infer<typeof CreateInlineAnnotationSchema>;

export const UpdateInlineAnnotationSchema = z.object({
  commentText: z.string().min(1).max(10_000).optional(),
  isResolved: z.boolean().optional(),
});
export type UpdateInlineAnnotationInput = z.infer<typeof UpdateInlineAnnotationSchema>;

export const SubmitPeerReviewSchema = z.object({
  rubricScores: z.array(RubricScoreItemSchema).optional(),
  totalScore: z.number().min(0).optional(),
  feedbackMarkdown: z.string().min(3).max(20_000),
});
export type SubmitPeerReviewInput = z.infer<typeof SubmitPeerReviewSchema>;

export const CreateContextualThreadSchema = z.object({
  lessonId: z.string().uuid().optional(),
  assignmentId: z.string().uuid().optional(),
  parentId: z.string().uuid().optional(),
  title: z.string().min(2).max(255).optional(),
  bodyMarkdown: z.string().min(1).max(20_000),
});
export type CreateContextualThreadInput = z.infer<typeof CreateContextualThreadSchema>;

export const ModerateContextualThreadSchema = z.object({
  isInstructorEndorsed: z.boolean().optional(),
  isResolved: z.boolean().optional(),
  isPinned: z.boolean().optional(),
});
export type ModerateContextualThreadInput = z.infer<typeof ModerateContextualThreadSchema>;

export const RecordIntegrityEventSchema = z.object({
  lessonId: z.string().uuid().optional(),
  assignmentId: z.string().uuid().optional(),
  sessionToken: z.string().min(4).max(128),
  eventType: z.enum([
    'TAB_BLUR',
    'VISIBILITY_HIDDEN',
    'FULLSCREEN_EXIT',
    'CLIPBOARD_ATTEMPT',
    'WEBCAM_SNAPSHOT',
    'WEBCAM_MISSING',
    'IP_CHANGE',
  ]),
  tabSwitchCount: z.number().int().min(0).default(0),
  snapshotMinioKey: z.string().max(512).optional(),
  snapshotSha256: z.string().regex(/^[0-9a-fA-F]{64}$/).optional(),
  metadataJson: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()])).optional(),
});
export type RecordIntegrityEventInput = z.infer<typeof RecordIntegrityEventSchema>;

