// ============================================================================
// Canonical Smart LMS Shared Enums (21 Enums — 1:1 with Prisma Schema)
// ============================================================================

export const GlobalRole = {
  SYSADMIN: 'SYSADMIN',
  ADMIN: 'ADMIN',
  TEACHER: 'TEACHER',
  STUDENT: 'STUDENT',
} as const;
export type GlobalRole = (typeof GlobalRole)[keyof typeof GlobalRole];

export const UserStatus = {
  ACTIVE: 'ACTIVE',
  LOCKED: 'LOCKED',
  SUSPENDED: 'SUSPENDED',
  PENDING_ACTIVATION: 'PENDING_ACTIVATION',
} as const;
export type UserStatus = (typeof UserStatus)[keyof typeof UserStatus];

export const OAuthProvider = {
  GOOGLE: 'GOOGLE',
  GITEA: 'GITEA',
  OIDC: 'OIDC',
} as const;
export type OAuthProvider = (typeof OAuthProvider)[keyof typeof OAuthProvider];

export const SettingCategory = {
  STORAGE: 'STORAGE',
  GITEA: 'GITEA',
  OAUTH: 'OAUTH',
  SMTP: 'SMTP',
  SECURITY: 'SECURITY',
  MAINTENANCE: 'MAINTENANCE',
  ACADEMIC_DEFAULT: 'ACADEMIC_DEFAULT',
} as const;
export type SettingCategory = (typeof SettingCategory)[keyof typeof SettingCategory];

export const TermStatus = {
  UPCOMING: 'UPCOMING',
  ACTIVE: 'ACTIVE',
  CLOSED: 'CLOSED',
  ARCHIVED: 'ARCHIVED',
} as const;
export type TermStatus = (typeof TermStatus)[keyof typeof TermStatus];

export const SectionStatus = {
  DRAFT: 'DRAFT',
  OPEN: 'OPEN',
  IN_PROGRESS: 'IN_PROGRESS',
  GRADING_LOCKED: 'GRADING_LOCKED',
  ARCHIVED: 'ARCHIVED',
} as const;
export type SectionStatus = (typeof SectionStatus)[keyof typeof SectionStatus];

export const SectionRole = {
  TEACHER: 'TEACHER',
  TA: 'TA',
  STUDENT: 'STUDENT',
} as const;
export type SectionRole = (typeof SectionRole)[keyof typeof SectionRole];

export const EnrollmentStatus = {
  ACTIVE: 'ACTIVE',
  DROPPED: 'DROPPED',
  COMPLETED: 'COMPLETED',
  SUSPENDED: 'SUSPENDED',
} as const;
export type EnrollmentStatus = (typeof EnrollmentStatus)[keyof typeof EnrollmentStatus];

export const LessonType = {
  VIDEO: 'VIDEO',
  DOCUMENT_PDF: 'DOCUMENT_PDF',
  MARKDOWN: 'MARKDOWN',
  QUIZ: 'QUIZ',
} as const;
export type LessonType = (typeof LessonType)[keyof typeof LessonType];

export const UnlockTargetType = {
  MODULE: 'MODULE',
  LESSON: 'LESSON',
  ASSIGNMENT: 'ASSIGNMENT',
} as const;
export type UnlockTargetType = (typeof UnlockTargetType)[keyof typeof UnlockTargetType];

export const LogicOperator = {
  AND: 'AND',
  OR: 'OR',
} as const;
export type LogicOperator = (typeof LogicOperator)[keyof typeof LogicOperator];

export const SubmissionMode = {
  RICH_TEXT: 'RICH_TEXT',
  FILE_UPLOAD: 'FILE_UPLOAD',
  MEDIA_RECORD: 'MEDIA_RECORD',
  GITEA_REPO: 'GITEA_REPO',
} as const;
export type SubmissionMode = (typeof SubmissionMode)[keyof typeof SubmissionMode];

export const SubmissionStatus = {
  DRAFT: 'DRAFT',
  PROVISIONED: 'PROVISIONED',
  SUBMITTED: 'SUBMITTED',
  LATE_SUBMITTED: 'LATE_SUBMITTED',
  GRADING: 'GRADING',
  GRADED: 'GRADED',
  APPEALED: 'APPEALED',
} as const;
export type SubmissionStatus = (typeof SubmissionStatus)[keyof typeof SubmissionStatus];

export const AutogradeStatus = {
  NOT_APPLICABLE: 'NOT_APPLICABLE',
  QUEUED: 'QUEUED',
  RUNNING: 'RUNNING',
  PASSED: 'PASSED',
  FAILED: 'FAILED',
  SYSTEM_ERROR: 'SYSTEM_ERROR',
} as const;
export type AutogradeStatus = (typeof AutogradeStatus)[keyof typeof AutogradeStatus];

export const AnnotationTargetType = {
  PDF_REGION: 'PDF_REGION',
  CODE_LINE: 'CODE_LINE',
  TEXT_RANGE: 'TEXT_RANGE',
} as const;
export type AnnotationTargetType = (typeof AnnotationTargetType)[keyof typeof AnnotationTargetType];

export const PeerReviewStatus = {
  ASSIGNED: 'ASSIGNED',
  SUBMITTED: 'SUBMITTED',
  EXPIRED: 'EXPIRED',
  FLAGGED: 'FLAGGED',
} as const;
export type PeerReviewStatus = (typeof PeerReviewStatus)[keyof typeof PeerReviewStatus];

export const CompletionStatus = {
  NOT_STARTED: 'NOT_STARTED',
  IN_PROGRESS: 'IN_PROGRESS',
  COMPLETED: 'COMPLETED',
} as const;
export type CompletionStatus = (typeof CompletionStatus)[keyof typeof CompletionStatus];

export const IntegrityEventType = {
  TAB_BLUR: 'TAB_BLUR',
  VISIBILITY_HIDDEN: 'VISIBILITY_HIDDEN',
  FULLSCREEN_EXIT: 'FULLSCREEN_EXIT',
  CLIPBOARD_ATTEMPT: 'CLIPBOARD_ATTEMPT',
  WEBCAM_SNAPSHOT: 'WEBCAM_SNAPSHOT',
  WEBCAM_MISSING: 'WEBCAM_MISSING',
  IP_CHANGE: 'IP_CHANGE',
} as const;
export type IntegrityEventType = (typeof IntegrityEventType)[keyof typeof IntegrityEventType];

export const RiskSeverity = {
  LOW: 'LOW',
  MEDIUM: 'MEDIUM',
  HIGH: 'HIGH',
  CRITICAL: 'CRITICAL',
} as const;
export type RiskSeverity = (typeof RiskSeverity)[keyof typeof RiskSeverity];

export const TicketType = {
  DEADLINE_EXTENSION: 'DEADLINE_EXTENSION',
  GRADE_APPEAL: 'GRADE_APPEAL',
  LEAVE_EXCESS_OVERRIDE: 'LEAVE_EXCESS_OVERRIDE',
} as const;
export type TicketType = (typeof TicketType)[keyof typeof TicketType];

export const TicketStatus = {
  PENDING_TEACHER: 'PENDING_TEACHER',
  ESCALATED_ADMIN: 'ESCALATED_ADMIN',
  APPROVED: 'APPROVED',
  REJECTED: 'REJECTED',
  CANCELLED: 'CANCELLED',
} as const;
export type TicketStatus = (typeof TicketStatus)[keyof typeof TicketStatus];
