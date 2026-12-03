-- CreateEnum
CREATE TYPE "GlobalRole" AS ENUM ('SYSADMIN', 'ADMIN', 'TEACHER', 'STUDENT');

-- CreateEnum
CREATE TYPE "UserStatus" AS ENUM ('ACTIVE', 'LOCKED', 'SUSPENDED', 'PENDING_ACTIVATION');

-- CreateEnum
CREATE TYPE "OAuthProvider" AS ENUM ('GOOGLE', 'GITEA', 'OIDC');

-- CreateEnum
CREATE TYPE "SettingCategory" AS ENUM ('STORAGE', 'GITEA', 'OAUTH', 'SMTP', 'SECURITY', 'MAINTENANCE', 'ACADEMIC_DEFAULT');

-- CreateEnum
CREATE TYPE "TermStatus" AS ENUM ('UPCOMING', 'ACTIVE', 'CLOSED', 'ARCHIVED');

-- CreateEnum
CREATE TYPE "SectionStatus" AS ENUM ('DRAFT', 'OPEN', 'IN_PROGRESS', 'GRADING_LOCKED', 'ARCHIVED');

-- CreateEnum
CREATE TYPE "SectionRole" AS ENUM ('TEACHER', 'TA', 'STUDENT');

-- CreateEnum
CREATE TYPE "EnrollmentStatus" AS ENUM ('ACTIVE', 'DROPPED', 'COMPLETED', 'SUSPENDED');

-- CreateEnum
CREATE TYPE "LessonType" AS ENUM ('VIDEO', 'DOCUMENT_PDF', 'MARKDOWN', 'QUIZ');

-- CreateEnum
CREATE TYPE "UnlockTargetType" AS ENUM ('MODULE', 'LESSON', 'ASSIGNMENT');

-- CreateEnum
CREATE TYPE "LogicOperator" AS ENUM ('AND', 'OR');

-- CreateEnum
CREATE TYPE "SubmissionMode" AS ENUM ('RICH_TEXT', 'FILE_UPLOAD', 'MEDIA_RECORD', 'GITEA_REPO');

-- CreateEnum
CREATE TYPE "SubmissionStatus" AS ENUM ('DRAFT', 'PROVISIONED', 'SUBMITTED', 'LATE_SUBMITTED', 'GRADING', 'GRADED', 'APPEALED');

-- CreateEnum
CREATE TYPE "AutogradeStatus" AS ENUM ('NOT_APPLICABLE', 'QUEUED', 'RUNNING', 'PASSED', 'FAILED', 'SYSTEM_ERROR');

-- CreateEnum
CREATE TYPE "AnnotationTargetType" AS ENUM ('PDF_REGION', 'CODE_LINE', 'TEXT_RANGE');

-- CreateEnum
CREATE TYPE "PeerReviewStatus" AS ENUM ('ASSIGNED', 'SUBMITTED', 'EXPIRED', 'FLAGGED');

-- CreateEnum
CREATE TYPE "CompletionStatus" AS ENUM ('NOT_STARTED', 'IN_PROGRESS', 'COMPLETED');

-- CreateEnum
CREATE TYPE "IntegrityEventType" AS ENUM ('TAB_BLUR', 'VISIBILITY_HIDDEN', 'FULLSCREEN_EXIT', 'CLIPBOARD_ATTEMPT', 'WEBCAM_SNAPSHOT', 'WEBCAM_MISSING', 'IP_CHANGE');

-- CreateEnum
CREATE TYPE "RiskSeverity" AS ENUM ('LOW', 'MEDIUM', 'HIGH', 'CRITICAL');

-- CreateEnum
CREATE TYPE "TicketType" AS ENUM ('DEADLINE_EXTENSION', 'GRADE_APPEAL', 'LEAVE_EXCESS_OVERRIDE');

-- CreateEnum
CREATE TYPE "TicketStatus" AS ENUM ('PENDING_TEACHER', 'ESCALATED_ADMIN', 'APPROVED', 'REJECTED', 'CANCELLED');

-- CreateTable
CREATE TABLE "User" (
    "id" UUID NOT NULL,
    "email" VARCHAR(255) NOT NULL,
    "passwordHash" VARCHAR(255),
    "fullName" VARCHAR(150) NOT NULL,
    "institutionalCode" VARCHAR(64),
    "giteaUsername" VARCHAR(100),
    "giteaUserId" INTEGER,
    "role" "GlobalRole" NOT NULL,
    "status" "UserStatus" NOT NULL DEFAULT 'ACTIVE',
    "totpEnabled" BOOLEAN NOT NULL DEFAULT false,
    "lastLoginAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "User_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OAuthAccount" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "provider" "OAuthProvider" NOT NULL,
    "providerAccountId" VARCHAR(255) NOT NULL,
    "providerEmail" VARCHAR(255),
    "accessTokenEnc" TEXT,
    "refreshTokenEnc" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "OAuthAccount_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RefreshTokenSession" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "tokenFamilyId" UUID NOT NULL,
    "tokenHash" VARCHAR(128) NOT NULL,
    "deviceInfo" VARCHAR(255),
    "ipAddress" VARCHAR(64),
    "userAgent" VARCHAR(512),
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "revokedAt" TIMESTAMP(3),
    "revokeReason" VARCHAR(100),
    "replacedBySessionId" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RefreshTokenSession_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TotpSecret" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "encryptedSecret" TEXT NOT NULL,
    "iv" VARCHAR(64) NOT NULL,
    "authTag" VARCHAR(64) NOT NULL,
    "recoveryCodesHash" TEXT[],
    "verifiedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TotpSecret_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AuditLog" (
    "id" UUID NOT NULL,
    "actorId" UUID,
    "actorRole" "GlobalRole" NOT NULL,
    "action" VARCHAR(120) NOT NULL,
    "targetEntity" VARCHAR(80) NOT NULL,
    "targetId" VARCHAR(120),
    "beforeJson" JSONB,
    "afterJson" JSONB,
    "ipAddress" VARCHAR(64),
    "userAgent" VARCHAR(512),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AuditLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SystemSetting" (
    "key" VARCHAR(100) NOT NULL,
    "category" "SettingCategory" NOT NULL,
    "valueJson" JSONB NOT NULL,
    "isSecret" BOOLEAN NOT NULL DEFAULT false,
    "description" VARCHAR(500),
    "updatedById" UUID,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SystemSetting_pkey" PRIMARY KEY ("key")
);

-- CreateTable
CREATE TABLE "AcademicTerm" (
    "id" UUID NOT NULL,
    "code" VARCHAR(32) NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "startDate" TIMESTAMP(3) NOT NULL,
    "endDate" TIMESTAMP(3) NOT NULL,
    "isCurrent" BOOLEAN NOT NULL DEFAULT false,
    "status" "TermStatus" NOT NULL DEFAULT 'UPCOMING',
    "gradingPolicyJson" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AcademicTerm_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Department" (
    "id" UUID NOT NULL,
    "code" VARCHAR(32) NOT NULL,
    "name" VARCHAR(150) NOT NULL,
    "description" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Department_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Course" (
    "id" UUID NOT NULL,
    "departmentId" UUID NOT NULL,
    "code" VARCHAR(32) NOT NULL,
    "title" VARCHAR(200) NOT NULL,
    "credits" INTEGER NOT NULL DEFAULT 3,
    "description" TEXT,
    "defaultGradingScaleJson" JSONB,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Course_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CourseSection" (
    "id" UUID NOT NULL,
    "courseId" UUID NOT NULL,
    "termId" UUID NOT NULL,
    "sectionCode" VARCHAR(50) NOT NULL,
    "capacity" INTEGER NOT NULL DEFAULT 60,
    "giteaOrgName" VARCHAR(100),
    "latePolicyJson" JSONB,
    "atRiskThresholdDays" INTEGER NOT NULL DEFAULT 7,
    "status" "SectionStatus" NOT NULL DEFAULT 'DRAFT',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CourseSection_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CourseEnrollment" (
    "id" UUID NOT NULL,
    "sectionId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "sectionRole" "SectionRole" NOT NULL,
    "enrollmentStatus" "EnrollmentStatus" NOT NULL DEFAULT 'ACTIVE',
    "attendanceRate" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "finalScore" DOUBLE PRECISION,
    "letterGrade" VARCHAR(8),
    "enrolledAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CourseEnrollment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Module" (
    "id" UUID NOT NULL,
    "sectionId" UUID NOT NULL,
    "title" VARCHAR(200) NOT NULL,
    "description" TEXT,
    "orderIndex" INTEGER NOT NULL,
    "isPublished" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Module_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Lesson" (
    "id" UUID NOT NULL,
    "moduleId" UUID NOT NULL,
    "title" VARCHAR(200) NOT NULL,
    "type" "LessonType" NOT NULL,
    "contentMarkdown" TEXT,
    "minioObjectKey" VARCHAR(512),
    "mediaDurationSec" INTEGER,
    "quizSchemaJson" JSONB,
    "minPassScore" DOUBLE PRECISION,
    "requiredWatchPercent" DOUBLE PRECISION NOT NULL DEFAULT 85,
    "orderIndex" INTEGER NOT NULL,
    "isPublished" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Lesson_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "UnlockRule" (
    "id" UUID NOT NULL,
    "sectionId" UUID NOT NULL,
    "targetType" "UnlockTargetType" NOT NULL,
    "targetModuleId" UUID,
    "targetLessonId" UUID,
    "targetAssignmentId" UUID,
    "sourceLessonId" UUID,
    "ruleOperator" "LogicOperator" NOT NULL DEFAULT 'AND',
    "minWatchPercent" DOUBLE PRECISION,
    "minQuizScore" DOUBLE PRECISION,
    "conditionsJson" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "UnlockRule_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Assignment" (
    "id" UUID NOT NULL,
    "sectionId" UUID NOT NULL,
    "moduleId" UUID,
    "title" VARCHAR(200) NOT NULL,
    "instructionsMarkdown" TEXT NOT NULL,
    "submissionMode" "SubmissionMode" NOT NULL,
    "isGroupAssignment" BOOLEAN NOT NULL DEFAULT false,
    "maxScore" DOUBLE PRECISION NOT NULL DEFAULT 100,
    "weightPercent" DOUBLE PRECISION NOT NULL DEFAULT 10,
    "availableFrom" TIMESTAMP(3) NOT NULL,
    "dueDate" TIMESTAMP(3) NOT NULL,
    "hardCutOffDate" TIMESTAMP(3) NOT NULL,
    "latePenaltyPerDayPercent" DOUBLE PRECISION NOT NULL DEFAULT 10,
    "maxLatePenaltyPercent" DOUBLE PRECISION NOT NULL DEFAULT 50,
    "maxAttempts" INTEGER NOT NULL DEFAULT 5,
    "allowedMimeTypes" TEXT[],
    "maxFileSizeMb" INTEGER NOT NULL DEFAULT 50,
    "giteaTemplateOwner" VARCHAR(100),
    "giteaTemplateRepo" VARCHAR(100),
    "autogradeConfigJson" JSONB,
    "peerReviewEnabled" BOOLEAN NOT NULL DEFAULT false,
    "peerReviewsPerStudent" INTEGER NOT NULL DEFAULT 2,
    "peerReviewDueAt" TIMESTAMP(3),
    "proctoringEnabled" BOOLEAN NOT NULL DEFAULT false,
    "isPublished" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Assignment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Rubric" (
    "id" UUID NOT NULL,
    "assignmentId" UUID NOT NULL,
    "title" VARCHAR(200) NOT NULL,
    "totalPoints" DOUBLE PRECISION NOT NULL,
    "isLocked" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Rubric_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RubricCriterion" (
    "id" UUID NOT NULL,
    "rubricId" UUID NOT NULL,
    "title" VARCHAR(200) NOT NULL,
    "description" TEXT,
    "maxPoints" DOUBLE PRECISION NOT NULL,
    "orderIndex" INTEGER NOT NULL,
    "levelsJson" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RubricCriterion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Submission" (
    "id" UUID NOT NULL,
    "assignmentId" UUID NOT NULL,
    "studentId" UUID NOT NULL,
    "groupCode" VARCHAR(64),
    "giteaRepoOwner" VARCHAR(100),
    "giteaRepoName" VARCHAR(150),
    "giteaCloneUrl" VARCHAR(512),
    "giteaWebhookSecret" VARCHAR(128),
    "draftContentJson" JSONB,
    "draftUpdatedAt" TIMESTAMP(3),
    "latestAttemptNumber" INTEGER NOT NULL DEFAULT 0,
    "effectiveDueDate" TIMESTAMP(3),
    "status" "SubmissionStatus" NOT NULL DEFAULT 'DRAFT',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Submission_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SubmissionAttempt" (
    "id" UUID NOT NULL,
    "submissionId" UUID NOT NULL,
    "attemptNumber" INTEGER NOT NULL,
    "mode" "SubmissionMode" NOT NULL,
    "richTextContent" TEXT,
    "minioKey" VARCHAR(512),
    "fileName" VARCHAR(255),
    "mimeType" VARCHAR(128),
    "fileSize" INTEGER,
    "sha256" VARCHAR(64),
    "checksumVerified" BOOLEAN NOT NULL DEFAULT false,
    "giteaCommitSha" VARCHAR(64),
    "giteaBranch" VARCHAR(100),
    "autogradeStatus" "AutogradeStatus" NOT NULL DEFAULT 'NOT_APPLICABLE',
    "autogradeScore" DOUBLE PRECISION,
    "autogradeLogJson" JSONB,
    "isLate" BOOLEAN NOT NULL DEFAULT false,
    "lateDurationMinutes" INTEGER NOT NULL DEFAULT 0,
    "latePenalty" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "submittedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SubmissionAttempt_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "InlineAnnotation" (
    "id" UUID NOT NULL,
    "attemptId" UUID NOT NULL,
    "authorId" UUID NOT NULL,
    "targetType" "AnnotationTargetType" NOT NULL,
    "filePath" VARCHAR(255),
    "pageNumber" INTEGER,
    "lineStart" INTEGER,
    "lineEnd" INTEGER,
    "boundingBoxJson" JSONB,
    "commentText" TEXT NOT NULL,
    "isResolved" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "InlineAnnotation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "GradeRecord" (
    "id" UUID NOT NULL,
    "submissionId" UUID NOT NULL,
    "attemptId" UUID NOT NULL,
    "graderId" UUID,
    "rubricBreakdownJson" JSONB,
    "rawScore" DOUBLE PRECISION NOT NULL,
    "latePenaltyApplied" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "peerReviewScoreAvg" DOUBLE PRECISION,
    "finalScore" DOUBLE PRECISION NOT NULL,
    "feedbackMarkdown" TEXT,
    "isPublished" BOOLEAN NOT NULL DEFAULT false,
    "gradedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "GradeRecord_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PeerReviewAssignment" (
    "id" UUID NOT NULL,
    "assignmentId" UUID NOT NULL,
    "submissionId" UUID NOT NULL,
    "reviewerStudentId" UUID NOT NULL,
    "anonymousAlias" VARCHAR(32) NOT NULL,
    "rubricScoresJson" JSONB,
    "totalScore" DOUBLE PRECISION,
    "feedbackMarkdown" TEXT,
    "status" "PeerReviewStatus" NOT NULL DEFAULT 'ASSIGNED',
    "assignedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "submittedAt" TIMESTAMP(3),

    CONSTRAINT "PeerReviewAssignment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LearningTelemetry" (
    "id" UUID NOT NULL,
    "studentId" UUID NOT NULL,
    "sectionId" UUID NOT NULL,
    "lessonId" UUID NOT NULL,
    "watchedSeconds" INTEGER NOT NULL DEFAULT 0,
    "maxPositionSec" INTEGER NOT NULL DEFAULT 0,
    "watchPercent" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "watchedRangesJson" JSONB,
    "heartbeatCount" INTEGER NOT NULL DEFAULT 0,
    "quizAttemptsCount" INTEGER NOT NULL DEFAULT 0,
    "bestQuizScore" DOUBLE PRECISION,
    "completionStatus" "CompletionStatus" NOT NULL DEFAULT 'NOT_STARTED',
    "attendanceCredited" BOOLEAN NOT NULL DEFAULT false,
    "completedAt" TIMESTAMP(3),
    "lastHeartbeatAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "LearningTelemetry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ExamIntegrityLog" (
    "id" UUID NOT NULL,
    "studentId" UUID NOT NULL,
    "sectionId" UUID NOT NULL,
    "lessonId" UUID,
    "assignmentId" UUID,
    "sessionToken" VARCHAR(128) NOT NULL,
    "eventType" "IntegrityEventType" NOT NULL,
    "tabSwitchCount" INTEGER NOT NULL DEFAULT 0,
    "snapshotMinioKey" VARCHAR(512),
    "snapshotSha256" VARCHAR(64),
    "metadataJson" JSONB,
    "ipAddress" VARCHAR(64),
    "userAgent" VARCHAR(512),
    "severity" "RiskSeverity" NOT NULL DEFAULT 'LOW',
    "occurredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ExamIntegrityLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ContextualThread" (
    "id" UUID NOT NULL,
    "sectionId" UUID NOT NULL,
    "lessonId" UUID,
    "assignmentId" UUID,
    "parentId" UUID,
    "authorId" UUID NOT NULL,
    "title" VARCHAR(255),
    "bodyMarkdown" TEXT NOT NULL,
    "isInstructorEndorsed" BOOLEAN NOT NULL DEFAULT false,
    "isResolved" BOOLEAN NOT NULL DEFAULT false,
    "isPinned" BOOLEAN NOT NULL DEFAULT false,
    "upvotesCount" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ContextualThread_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AcademicTicket" (
    "id" UUID NOT NULL,
    "ticketCode" VARCHAR(32) NOT NULL,
    "sectionId" UUID NOT NULL,
    "studentId" UUID NOT NULL,
    "assignmentId" UUID,
    "gradeRecordId" UUID,
    "type" "TicketType" NOT NULL,
    "status" "TicketStatus" NOT NULL DEFAULT 'PENDING_TEACHER',
    "reasonMarkdown" TEXT NOT NULL,
    "requestedDueDate" TIMESTAMP(3),
    "evidenceMinioKey" VARCHAR(512),
    "evidenceSha256" VARCHAR(64),
    "evidenceMimeType" VARCHAR(128),
    "teacherReviewerId" UUID,
    "adminReviewerId" UUID,
    "resolutionNote" TEXT,
    "previousScore" DOUBLE PRECISION,
    "adjustedScore" DOUBLE PRECISION,
    "resolvedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AcademicTicket_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "User_email_key" ON "User"("email");

-- CreateIndex
CREATE UNIQUE INDEX "User_institutionalCode_key" ON "User"("institutionalCode");

-- CreateIndex
CREATE UNIQUE INDEX "User_giteaUsername_key" ON "User"("giteaUsername");

-- CreateIndex
CREATE UNIQUE INDEX "User_giteaUserId_key" ON "User"("giteaUserId");

-- CreateIndex
CREATE INDEX "User_role_status_idx" ON "User"("role", "status");

-- CreateIndex
CREATE INDEX "User_institutionalCode_idx" ON "User"("institutionalCode");

-- CreateIndex
CREATE INDEX "OAuthAccount_userId_idx" ON "OAuthAccount"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "OAuthAccount_provider_providerAccountId_key" ON "OAuthAccount"("provider", "providerAccountId");

-- CreateIndex
CREATE UNIQUE INDEX "RefreshTokenSession_tokenHash_key" ON "RefreshTokenSession"("tokenHash");

-- CreateIndex
CREATE INDEX "RefreshTokenSession_userId_revokedAt_idx" ON "RefreshTokenSession"("userId", "revokedAt");

-- CreateIndex
CREATE INDEX "RefreshTokenSession_tokenFamilyId_idx" ON "RefreshTokenSession"("tokenFamilyId");

-- CreateIndex
CREATE INDEX "RefreshTokenSession_expiresAt_idx" ON "RefreshTokenSession"("expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "TotpSecret_userId_key" ON "TotpSecret"("userId");

-- CreateIndex
CREATE INDEX "AuditLog_actorId_createdAt_idx" ON "AuditLog"("actorId", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "AuditLog_targetEntity_targetId_createdAt_idx" ON "AuditLog"("targetEntity", "targetId", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "AuditLog_action_createdAt_idx" ON "AuditLog"("action", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "AuditLog_createdAt_idx" ON "AuditLog"("createdAt" DESC);

-- CreateIndex
CREATE INDEX "SystemSetting_category_idx" ON "SystemSetting"("category");

-- CreateIndex
CREATE UNIQUE INDEX "AcademicTerm_code_key" ON "AcademicTerm"("code");

-- CreateIndex
CREATE INDEX "AcademicTerm_isCurrent_status_idx" ON "AcademicTerm"("isCurrent", "status");

-- CreateIndex
CREATE UNIQUE INDEX "Department_code_key" ON "Department"("code");

-- CreateIndex
CREATE UNIQUE INDEX "Course_code_key" ON "Course"("code");

-- CreateIndex
CREATE INDEX "Course_departmentId_isActive_idx" ON "Course"("departmentId", "isActive");

-- CreateIndex
CREATE UNIQUE INDEX "CourseSection_giteaOrgName_key" ON "CourseSection"("giteaOrgName");

-- CreateIndex
CREATE INDEX "CourseSection_termId_status_idx" ON "CourseSection"("termId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "CourseSection_courseId_termId_sectionCode_key" ON "CourseSection"("courseId", "termId", "sectionCode");

-- CreateIndex
CREATE INDEX "CourseEnrollment_userId_enrollmentStatus_idx" ON "CourseEnrollment"("userId", "enrollmentStatus");

-- CreateIndex
CREATE INDEX "CourseEnrollment_sectionId_sectionRole_enrollmentStatus_idx" ON "CourseEnrollment"("sectionId", "sectionRole", "enrollmentStatus");

-- CreateIndex
CREATE UNIQUE INDEX "CourseEnrollment_sectionId_userId_key" ON "CourseEnrollment"("sectionId", "userId");

-- CreateIndex
CREATE INDEX "Module_sectionId_orderIndex_idx" ON "Module"("sectionId", "orderIndex");

-- CreateIndex
CREATE INDEX "Lesson_moduleId_orderIndex_idx" ON "Lesson"("moduleId", "orderIndex");

-- CreateIndex
CREATE INDEX "UnlockRule_sectionId_targetType_idx" ON "UnlockRule"("sectionId", "targetType");

-- CreateIndex
CREATE INDEX "UnlockRule_sourceLessonId_idx" ON "UnlockRule"("sourceLessonId");

-- CreateIndex
CREATE INDEX "Assignment_sectionId_dueDate_idx" ON "Assignment"("sectionId", "dueDate");

-- CreateIndex
CREATE INDEX "Assignment_hardCutOffDate_peerReviewEnabled_idx" ON "Assignment"("hardCutOffDate", "peerReviewEnabled");

-- CreateIndex
CREATE UNIQUE INDEX "Rubric_assignmentId_key" ON "Rubric"("assignmentId");

-- CreateIndex
CREATE INDEX "RubricCriterion_rubricId_orderIndex_idx" ON "RubricCriterion"("rubricId", "orderIndex");

-- CreateIndex
CREATE INDEX "Submission_giteaRepoOwner_giteaRepoName_idx" ON "Submission"("giteaRepoOwner", "giteaRepoName");

-- CreateIndex
CREATE INDEX "Submission_assignmentId_status_idx" ON "Submission"("assignmentId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "Submission_assignmentId_studentId_key" ON "Submission"("assignmentId", "studentId");

-- CreateIndex
CREATE INDEX "SubmissionAttempt_giteaCommitSha_idx" ON "SubmissionAttempt"("giteaCommitSha");

-- CreateIndex
CREATE INDEX "SubmissionAttempt_submissionId_submittedAt_idx" ON "SubmissionAttempt"("submissionId", "submittedAt" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "SubmissionAttempt_submissionId_attemptNumber_key" ON "SubmissionAttempt"("submissionId", "attemptNumber");

-- CreateIndex
CREATE INDEX "InlineAnnotation_attemptId_idx" ON "InlineAnnotation"("attemptId");

-- CreateIndex
CREATE UNIQUE INDEX "GradeRecord_submissionId_key" ON "GradeRecord"("submissionId");

-- CreateIndex
CREATE INDEX "GradeRecord_graderId_idx" ON "GradeRecord"("graderId");

-- CreateIndex
CREATE INDEX "PeerReviewAssignment_assignmentId_reviewerStudentId_status_idx" ON "PeerReviewAssignment"("assignmentId", "reviewerStudentId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "PeerReviewAssignment_submissionId_reviewerStudentId_key" ON "PeerReviewAssignment"("submissionId", "reviewerStudentId");

-- CreateIndex
CREATE INDEX "LearningTelemetry_sectionId_studentId_attendanceCredited_idx" ON "LearningTelemetry"("sectionId", "studentId", "attendanceCredited");

-- CreateIndex
CREATE INDEX "LearningTelemetry_sectionId_lastHeartbeatAt_idx" ON "LearningTelemetry"("sectionId", "lastHeartbeatAt");

-- CreateIndex
CREATE UNIQUE INDEX "LearningTelemetry_studentId_lessonId_key" ON "LearningTelemetry"("studentId", "lessonId");

-- CreateIndex
CREATE INDEX "ExamIntegrityLog_sectionId_studentId_occurredAt_idx" ON "ExamIntegrityLog"("sectionId", "studentId", "occurredAt" DESC);

-- CreateIndex
CREATE INDEX "ExamIntegrityLog_assignmentId_severity_idx" ON "ExamIntegrityLog"("assignmentId", "severity");

-- CreateIndex
CREATE INDEX "ExamIntegrityLog_lessonId_severity_idx" ON "ExamIntegrityLog"("lessonId", "severity");

-- CreateIndex
CREATE INDEX "ContextualThread_sectionId_lessonId_createdAt_idx" ON "ContextualThread"("sectionId", "lessonId", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "ContextualThread_sectionId_assignmentId_createdAt_idx" ON "ContextualThread"("sectionId", "assignmentId", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "ContextualThread_parentId_idx" ON "ContextualThread"("parentId");

-- CreateIndex
CREATE UNIQUE INDEX "AcademicTicket_ticketCode_key" ON "AcademicTicket"("ticketCode");

-- CreateIndex
CREATE INDEX "AcademicTicket_sectionId_status_type_idx" ON "AcademicTicket"("sectionId", "status", "type");

-- CreateIndex
CREATE INDEX "AcademicTicket_studentId_createdAt_idx" ON "AcademicTicket"("studentId", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "AcademicTicket_status_type_idx" ON "AcademicTicket"("status", "type");

-- AddForeignKey
ALTER TABLE "OAuthAccount" ADD CONSTRAINT "OAuthAccount_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RefreshTokenSession" ADD CONSTRAINT "RefreshTokenSession_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TotpSecret" ADD CONSTRAINT "TotpSecret_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AuditLog" ADD CONSTRAINT "AuditLog_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SystemSetting" ADD CONSTRAINT "SystemSetting_updatedById_fkey" FOREIGN KEY ("updatedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Course" ADD CONSTRAINT "Course_departmentId_fkey" FOREIGN KEY ("departmentId") REFERENCES "Department"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CourseSection" ADD CONSTRAINT "CourseSection_courseId_fkey" FOREIGN KEY ("courseId") REFERENCES "Course"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CourseSection" ADD CONSTRAINT "CourseSection_termId_fkey" FOREIGN KEY ("termId") REFERENCES "AcademicTerm"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CourseEnrollment" ADD CONSTRAINT "CourseEnrollment_sectionId_fkey" FOREIGN KEY ("sectionId") REFERENCES "CourseSection"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CourseEnrollment" ADD CONSTRAINT "CourseEnrollment_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Module" ADD CONSTRAINT "Module_sectionId_fkey" FOREIGN KEY ("sectionId") REFERENCES "CourseSection"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Lesson" ADD CONSTRAINT "Lesson_moduleId_fkey" FOREIGN KEY ("moduleId") REFERENCES "Module"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UnlockRule" ADD CONSTRAINT "UnlockRule_sectionId_fkey" FOREIGN KEY ("sectionId") REFERENCES "CourseSection"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UnlockRule" ADD CONSTRAINT "UnlockRule_targetModuleId_fkey" FOREIGN KEY ("targetModuleId") REFERENCES "Module"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UnlockRule" ADD CONSTRAINT "UnlockRule_targetLessonId_fkey" FOREIGN KEY ("targetLessonId") REFERENCES "Lesson"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UnlockRule" ADD CONSTRAINT "UnlockRule_targetAssignmentId_fkey" FOREIGN KEY ("targetAssignmentId") REFERENCES "Assignment"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UnlockRule" ADD CONSTRAINT "UnlockRule_sourceLessonId_fkey" FOREIGN KEY ("sourceLessonId") REFERENCES "Lesson"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Assignment" ADD CONSTRAINT "Assignment_sectionId_fkey" FOREIGN KEY ("sectionId") REFERENCES "CourseSection"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Assignment" ADD CONSTRAINT "Assignment_moduleId_fkey" FOREIGN KEY ("moduleId") REFERENCES "Module"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Rubric" ADD CONSTRAINT "Rubric_assignmentId_fkey" FOREIGN KEY ("assignmentId") REFERENCES "Assignment"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RubricCriterion" ADD CONSTRAINT "RubricCriterion_rubricId_fkey" FOREIGN KEY ("rubricId") REFERENCES "Rubric"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Submission" ADD CONSTRAINT "Submission_assignmentId_fkey" FOREIGN KEY ("assignmentId") REFERENCES "Assignment"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Submission" ADD CONSTRAINT "Submission_studentId_fkey" FOREIGN KEY ("studentId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SubmissionAttempt" ADD CONSTRAINT "SubmissionAttempt_submissionId_fkey" FOREIGN KEY ("submissionId") REFERENCES "Submission"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InlineAnnotation" ADD CONSTRAINT "InlineAnnotation_attemptId_fkey" FOREIGN KEY ("attemptId") REFERENCES "SubmissionAttempt"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "InlineAnnotation" ADD CONSTRAINT "InlineAnnotation_authorId_fkey" FOREIGN KEY ("authorId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GradeRecord" ADD CONSTRAINT "GradeRecord_submissionId_fkey" FOREIGN KEY ("submissionId") REFERENCES "Submission"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GradeRecord" ADD CONSTRAINT "GradeRecord_attemptId_fkey" FOREIGN KEY ("attemptId") REFERENCES "SubmissionAttempt"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "GradeRecord" ADD CONSTRAINT "GradeRecord_graderId_fkey" FOREIGN KEY ("graderId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PeerReviewAssignment" ADD CONSTRAINT "PeerReviewAssignment_assignmentId_fkey" FOREIGN KEY ("assignmentId") REFERENCES "Assignment"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PeerReviewAssignment" ADD CONSTRAINT "PeerReviewAssignment_submissionId_fkey" FOREIGN KEY ("submissionId") REFERENCES "Submission"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PeerReviewAssignment" ADD CONSTRAINT "PeerReviewAssignment_reviewerStudentId_fkey" FOREIGN KEY ("reviewerStudentId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LearningTelemetry" ADD CONSTRAINT "LearningTelemetry_studentId_fkey" FOREIGN KEY ("studentId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LearningTelemetry" ADD CONSTRAINT "LearningTelemetry_sectionId_fkey" FOREIGN KEY ("sectionId") REFERENCES "CourseSection"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LearningTelemetry" ADD CONSTRAINT "LearningTelemetry_lessonId_fkey" FOREIGN KEY ("lessonId") REFERENCES "Lesson"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ExamIntegrityLog" ADD CONSTRAINT "ExamIntegrityLog_studentId_fkey" FOREIGN KEY ("studentId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ExamIntegrityLog" ADD CONSTRAINT "ExamIntegrityLog_sectionId_fkey" FOREIGN KEY ("sectionId") REFERENCES "CourseSection"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ExamIntegrityLog" ADD CONSTRAINT "ExamIntegrityLog_lessonId_fkey" FOREIGN KEY ("lessonId") REFERENCES "Lesson"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ExamIntegrityLog" ADD CONSTRAINT "ExamIntegrityLog_assignmentId_fkey" FOREIGN KEY ("assignmentId") REFERENCES "Assignment"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ContextualThread" ADD CONSTRAINT "ContextualThread_sectionId_fkey" FOREIGN KEY ("sectionId") REFERENCES "CourseSection"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ContextualThread" ADD CONSTRAINT "ContextualThread_lessonId_fkey" FOREIGN KEY ("lessonId") REFERENCES "Lesson"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ContextualThread" ADD CONSTRAINT "ContextualThread_assignmentId_fkey" FOREIGN KEY ("assignmentId") REFERENCES "Assignment"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ContextualThread" ADD CONSTRAINT "ContextualThread_parentId_fkey" FOREIGN KEY ("parentId") REFERENCES "ContextualThread"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ContextualThread" ADD CONSTRAINT "ContextualThread_authorId_fkey" FOREIGN KEY ("authorId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AcademicTicket" ADD CONSTRAINT "AcademicTicket_sectionId_fkey" FOREIGN KEY ("sectionId") REFERENCES "CourseSection"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AcademicTicket" ADD CONSTRAINT "AcademicTicket_studentId_fkey" FOREIGN KEY ("studentId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AcademicTicket" ADD CONSTRAINT "AcademicTicket_assignmentId_fkey" FOREIGN KEY ("assignmentId") REFERENCES "Assignment"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AcademicTicket" ADD CONSTRAINT "AcademicTicket_gradeRecordId_fkey" FOREIGN KEY ("gradeRecordId") REFERENCES "GradeRecord"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AcademicTicket" ADD CONSTRAINT "AcademicTicket_teacherReviewerId_fkey" FOREIGN KEY ("teacherReviewerId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AcademicTicket" ADD CONSTRAINT "AcademicTicket_adminReviewerId_fkey" FOREIGN KEY ("adminReviewerId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- ============================================================================
-- Database-Level Immutability Enforcement (US-002 / Architecture Section 4.3)
-- ============================================================================

CREATE OR REPLACE FUNCTION prevent_audit_log_mutation_fn()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'AuditLog records are strictly immutable'
    USING ERRCODE = '55000';
END;
$$;

CREATE TRIGGER prevent_audit_log_mutation
BEFORE UPDATE OR DELETE ON "AuditLog"
FOR EACH ROW
EXECUTE FUNCTION prevent_audit_log_mutation_fn();

CREATE OR REPLACE FUNCTION prevent_submission_attempt_overwrite_fn()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'SubmissionAttempt immutable fields cannot be modified or deleted'
    USING ERRCODE = '55000';
END;
$$;

CREATE TRIGGER prevent_submission_attempt_overwrite
BEFORE DELETE OR UPDATE OF
  "submissionId",
  "attemptNumber",
  "mode",
  "richTextContent",
  "minioKey",
  "fileName",
  "mimeType",
  "fileSize",
  "sha256",
  "giteaCommitSha",
  "giteaBranch",
  "isLate",
  "lateDurationMinutes",
  "latePenalty",
  "submittedAt"
ON "SubmissionAttempt"
FOR EACH ROW
EXECUTE FUNCTION prevent_submission_attempt_overwrite_fn();
