import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import * as crypto from 'crypto';
import {
  AnnotationTargetType,
  AutogradeConfigSchema,
  AutogradeStatus,
  LMS_MINIO_BUCKETS,
  PeerReviewStatus,
  SectionRole,
  SubmissionMode,
  SubmissionStatus,
} from '@smart-lms/shared';
import { RedisService } from '../../common';
import { PrismaService } from '../../prisma';
import { QueuesProducerService } from '../../queues';
import { RubricLevelDto, RubricResponseDto } from '../assignments/dto/assignments.dto';
import { GradeRecordResponseDto } from '../curriculum/dto/curriculum.dto';
import { assertStudentTargetUnlocked } from '../curriculum/unlock-dag.evaluator';
import { GiteaApiService } from '../gitea/gitea-api.service';
import {
  BoundingBoxDto,
  InlineAnnotationResponseDto,
  RubricScoreBreakdownItemDto,
} from '../grading/dto/grading.dto';
import { StorageService } from '../storage/storage.service';
import {
  DraftSavedResponseDto,
  FullSubmissionWorkspaceDto,
  GiteaWebhookAcceptedResponseDto,
  ProvisionGiteaWorkspaceRequestDto,
  ProvisionGiteaWorkspaceResponseDto,
  SaveSubmissionDraftDto,
  SubmissionAttemptDetailDto,
  SubmissionListRowDto,
  SubmitFileAttemptDto,
  SubmitTextAttemptDto,
} from './dto/submissions.dto';
import {
  calculateLateSubmissionPenalty,
  sanitizeAndHashRichText,
} from './late-penalty.calculator';

export function maskStudentSubmissionStatus(params: {
  readonly status: SubmissionStatus;
  readonly isGradePublished: boolean;
  readonly latestAttemptIsLate: boolean;
  readonly hasAttempts: boolean;
}): SubmissionStatus {
  if (!params.isGradePublished && params.status === SubmissionStatus.GRADED) {
    if (!params.hasAttempts) {
      return SubmissionStatus.DRAFT;
    }
    return params.latestAttemptIsLate
      ? SubmissionStatus.LATE_SUBMITTED
      : SubmissionStatus.SUBMITTED;
  }
  return params.status;
}

@Injectable()
export class SubmissionsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly redisService: RedisService,
    private readonly storageService: StorageService,
    private readonly giteaApi: GiteaApiService,
    private readonly queuesProducer: QueuesProducerService,
  ) {}

  async saveDraft(
    sectionId: string,
    assignmentId: string,
    studentId: string,
    dto: SaveSubmissionDraftDto,
  ): Promise<DraftSavedResponseDto> {
    const assignment = await this.loadPublishedAssignmentOrThrow(sectionId, assignmentId);

    await assertStudentTargetUnlocked(this.prisma, {
      sectionId,
      studentId,
      targetType: 'ASSIGNMENT',
      targetId: assignment.id,
      parentModuleId: assignment.moduleId,
    });

    const sanitized = sanitizeAndHashRichText(dto.richTextMarkdown);
    const now = new Date();
    const draftPayload: Prisma.InputJsonObject = {
      richTextMarkdown: sanitized.sanitizedContent,
      sha256Preview: sanitized.sha256,
      ...(dto.metadata ? { metadata: dto.metadata as Prisma.InputJsonObject } : {}),
    };

    const upserted = await this.prisma.submission.upsert({
      where: {
        assignmentId_studentId: {
          assignmentId,
          studentId,
        },
      },
      create: {
        assignmentId,
        studentId,
        draftContentJson: draftPayload,
        draftUpdatedAt: now,
        status: SubmissionStatus.DRAFT,
      },
      update: {
        draftContentJson: draftPayload,
        draftUpdatedAt: now,
      },
      include: {
        gradeRecord: { select: { isPublished: true } },
        attempts: {
          orderBy: { attemptNumber: 'desc' },
          take: 1,
          select: { isLate: true },
        },
      },
    });

    await this.redisService.set(`ctx:map:submissionId:${upserted.id}`, sectionId, 600);

    return {
      submissionId: upserted.id,
      assignmentId,
      status: maskStudentSubmissionStatus({
        status: upserted.status as SubmissionStatus,
        isGradePublished: Boolean(upserted.gradeRecord?.isPublished),
        latestAttemptIsLate: Boolean(upserted.attempts[0]?.isLate),
        hasAttempts: upserted.latestAttemptNumber > 0 || upserted.attempts.length > 0,
      }),
      latestAttemptNumber: upserted.latestAttemptNumber,
      draftContentJson: draftPayload as Record<string, unknown>,
      draftUpdatedAt: (upserted.draftUpdatedAt ?? now).toISOString(),
    };
  }

  async submitTextAttempt(
    sectionId: string,
    assignmentId: string,
    studentId: string,
    dto: SubmitTextAttemptDto,
  ): Promise<SubmissionAttemptDetailDto> {
    const assignment = await this.loadPublishedAssignmentOrThrow(sectionId, assignmentId);

    if (assignment.submissionMode !== SubmissionMode.RICH_TEXT) {
      throw new BadRequestException({
        errorCode: 'SUBMISSION_MODE_MISMATCH',
        message: `Assignment expects ${assignment.submissionMode} submissions, not RICH_TEXT`,
      });
    }

    await assertStudentTargetUnlocked(this.prisma, {
      sectionId,
      studentId,
      targetType: 'ASSIGNMENT',
      targetId: assignment.id,
      parentModuleId: assignment.moduleId,
    });

    const now = new Date();
    if (now < assignment.availableFrom) {
      throw new ForbiddenException({
        errorCode: 'ASSIGNMENT_NOT_YET_AVAILABLE',
        message: 'Assignment submission window has not opened yet',
      });
    }

    const existingSub = await this.prisma.submission.findUnique({
      where: {
        assignmentId_studentId: {
          assignmentId,
          studentId,
        },
      },
      select: {
        id: true,
        latestAttemptNumber: true,
        effectiveDueDate: true,
      },
    });

    const penaltyCalc = calculateLateSubmissionPenalty({
      submittedAt: now,
      dueDate: assignment.dueDate,
      hardCutOffDate: assignment.hardCutOffDate,
      effectiveDueDate: existingSub?.effectiveDueDate ?? null,
      latePenaltyPerDayPercent: assignment.latePenaltyPerDayPercent,
      maxLatePenaltyPercent: assignment.maxLatePenaltyPercent,
    });

    if (penaltyCalc.exceededHardCutoff) {
      throw new ForbiddenException({
        errorCode: 'SUBMISSION_HARD_CUTOFF_EXCEEDED',
        message: 'SUBMISSION_HARD_CUTOFF_EXCEEDED: Submission deadline and hard cutoff have passed',
      });
    }

    if ((existingSub?.latestAttemptNumber ?? 0) >= assignment.maxAttempts) {
      throw new ConflictException({
        errorCode: 'MAX_ATTEMPTS_REACHED',
        message: `MAX_ATTEMPTS_REACHED: Maximum ${assignment.maxAttempts} attempts reached for this assignment`,
      });
    }

    const { sanitizedContent, sha256 } = sanitizeAndHashRichText(dto.richTextContent);
    if (sanitizedContent.trim().length === 0) {
      throw new BadRequestException('Rich-text submission content cannot be empty after sanitization');
    }

    const { submission, attempt } = await this.prisma.$transaction(async (tx) => {
      const sub = await tx.submission.upsert({
        where: {
          assignmentId_studentId: {
            assignmentId,
            studentId,
          },
        },
        create: {
          assignmentId,
          studentId,
          latestAttemptNumber: 1,
          status: penaltyCalc.isLate
            ? SubmissionStatus.LATE_SUBMITTED
            : SubmissionStatus.SUBMITTED,
        },
        update: {
          latestAttemptNumber: { increment: 1 },
          status: penaltyCalc.isLate
            ? SubmissionStatus.LATE_SUBMITTED
            : SubmissionStatus.SUBMITTED,
        },
      });

      const createdAttempt = await tx.submissionAttempt.create({
        data: {
          submissionId: sub.id,
          attemptNumber: sub.latestAttemptNumber,
          mode: SubmissionMode.RICH_TEXT,
          richTextContent: sanitizedContent,
          fileSize: Buffer.byteLength(sanitizedContent, 'utf8'),
          mimeType: 'text/markdown',
          sha256,
          checksumVerified: true,
          autogradeStatus: AutogradeStatus.NOT_APPLICABLE,
          isLate: penaltyCalc.isLate,
          lateDurationMinutes: penaltyCalc.lateDurationMinutes,
          latePenalty: penaltyCalc.latePenaltyPercent,
          submittedAt: now,
        },
      });

      return { submission: sub, attempt: createdAttempt };
    });

    await Promise.all([
      this.redisService.set(`ctx:map:submissionId:${submission.id}`, sectionId, 600),
      this.redisService.set(`ctx:map:attemptId:${attempt.id}`, sectionId, 600),
    ]);

    return this.toAttemptDetailDto(attempt, null);
  }

  async submitFileAttempt(
    sectionId: string,
    assignmentId: string,
    studentId: string,
    dto: SubmitFileAttemptDto,
  ): Promise<SubmissionAttemptDetailDto> {
    const assignment = await this.loadPublishedAssignmentOrThrow(sectionId, assignmentId);

    if (
      assignment.submissionMode !== SubmissionMode.FILE_UPLOAD &&
      assignment.submissionMode !== SubmissionMode.MEDIA_RECORD
    ) {
      throw new BadRequestException({
        errorCode: 'SUBMISSION_MODE_MISMATCH',
        message: `Assignment expects ${assignment.submissionMode} submissions`,
      });
    }

    if (!dto.minioKey.startsWith(`${sectionId}/`)) {
      throw new ForbiddenException({
        errorCode: 'INVALID_SUBMISSION_OBJECT_SCOPE',
        message: 'Uploaded MinIO object key does not belong to this course section',
      });
    }

    await assertStudentTargetUnlocked(this.prisma, {
      sectionId,
      studentId,
      targetType: 'ASSIGNMENT',
      targetId: assignment.id,
      parentModuleId: assignment.moduleId,
    });

    const now = new Date();
    if (now < assignment.availableFrom) {
      throw new ForbiddenException({
        errorCode: 'ASSIGNMENT_NOT_YET_AVAILABLE',
        message: 'Assignment submission window has not opened yet',
      });
    }

    const existingSub = await this.prisma.submission.findUnique({
      where: {
        assignmentId_studentId: {
          assignmentId,
          studentId,
        },
      },
      select: {
        id: true,
        latestAttemptNumber: true,
        effectiveDueDate: true,
      },
    });

    const penaltyCalc = calculateLateSubmissionPenalty({
      submittedAt: now,
      dueDate: assignment.dueDate,
      hardCutOffDate: assignment.hardCutOffDate,
      effectiveDueDate: existingSub?.effectiveDueDate ?? null,
      latePenaltyPerDayPercent: assignment.latePenaltyPerDayPercent,
      maxLatePenaltyPercent: assignment.maxLatePenaltyPercent,
    });

    if (penaltyCalc.exceededHardCutoff) {
      throw new ForbiddenException({
        errorCode: 'SUBMISSION_HARD_CUTOFF_EXCEEDED',
        message: 'SUBMISSION_HARD_CUTOFF_EXCEEDED: Submission deadline and hard cutoff have passed',
      });
    }

    if ((existingSub?.latestAttemptNumber ?? 0) >= assignment.maxAttempts) {
      throw new ConflictException({
        errorCode: 'MAX_ATTEMPTS_REACHED',
        message: `MAX_ATTEMPTS_REACHED: Maximum ${assignment.maxAttempts} attempts reached for this assignment`,
      });
    }

    // Confirm object exists in MinIO and inspect exact server-recorded ContentLength & ContentType
    let headMeta: { contentLength: number; contentType: string | undefined };
    try {
      headMeta = await this.storageService.headObject(
        LMS_MINIO_BUCKETS.SUBMISSIONS,
        dto.minioKey,
      );
    } catch {
      throw new BadRequestException({
        errorCode: 'MINIO_OBJECT_NOT_FOUND',
        message: `Uploaded object '${dto.minioKey}' was not found in bucket ${LMS_MINIO_BUCKETS.SUBMISSIONS}`,
      });
    }

    if (headMeta.contentLength <= 0) {
      throw new BadRequestException('Uploaded MinIO object is empty (0 bytes)');
    }

    if (dto.fileSize !== undefined && dto.fileSize !== headMeta.contentLength) {
      throw new BadRequestException({
        errorCode: 'DECLARED_SIZE_MISMATCH',
        message: `Declared fileSize (${dto.fileSize}) does not match uploaded MinIO object size (${headMeta.contentLength})`,
      });
    }

    const maxBytes = assignment.maxFileSizeMb * 1024 * 1024;
    if (headMeta.contentLength > maxBytes) {
      throw new BadRequestException({
        errorCode: 'FILE_SIZE_EXCEEDS_LIMIT',
        message: `Uploaded object (${headMeta.contentLength} bytes) exceeds assignment maxFileSizeMb (${assignment.maxFileSizeMb} MB)`,
      });
    }

    const resolvedMime = (
      dto.mimeType ??
      headMeta.contentType ??
      'application/octet-stream'
    )
      .trim()
      .toLowerCase();

    if (assignment.allowedMimeTypes.length > 0) {
      const allowed = assignment.allowedMimeTypes.some(
        (m) => m.trim().toLowerCase() === resolvedMime,
      );
      if (!allowed) {
        throw new BadRequestException({
          errorCode: 'MIME_TYPE_NOT_ALLOWED',
          message: `MIME type '${resolvedMime}' is not allowed for this assignment`,
        });
      }
    }

    const fallbackFileName = dto.minioKey.split('/').pop() ?? 'submission.bin';
    const resolvedFileName = dto.fileName?.trim() || fallbackFileName;
    const normalizedSha256 = dto.sha256.toLowerCase();
    const effectiveMode = dto.mode ?? (assignment.submissionMode as 'FILE_UPLOAD' | 'MEDIA_RECORD');

    const { submission, attempt } = await this.prisma.$transaction(async (tx) => {
      const sub = await tx.submission.upsert({
        where: {
          assignmentId_studentId: {
            assignmentId,
            studentId,
          },
        },
        create: {
          assignmentId,
          studentId,
          latestAttemptNumber: 1,
          status: penaltyCalc.isLate
            ? SubmissionStatus.LATE_SUBMITTED
            : SubmissionStatus.SUBMITTED,
        },
        update: {
          latestAttemptNumber: { increment: 1 },
          status: penaltyCalc.isLate
            ? SubmissionStatus.LATE_SUBMITTED
            : SubmissionStatus.SUBMITTED,
        },
      });

      const createdAttempt = await tx.submissionAttempt.create({
        data: {
          submissionId: sub.id,
          attemptNumber: sub.latestAttemptNumber,
          mode: effectiveMode,
          minioKey: dto.minioKey,
          fileName: resolvedFileName,
          mimeType: resolvedMime,
          fileSize: headMeta.contentLength,
          sha256: normalizedSha256,
          checksumVerified: false,
          autogradeStatus: AutogradeStatus.NOT_APPLICABLE,
          isLate: penaltyCalc.isLate,
          lateDurationMinutes: penaltyCalc.lateDurationMinutes,
          latePenalty: penaltyCalc.latePenaltyPercent,
          submittedAt: now,
        },
      });

      return { submission: sub, attempt: createdAttempt };
    });

    await Promise.all([
      this.redisService.set(`ctx:map:submissionId:${submission.id}`, sectionId, 600),
      this.redisService.set(`ctx:map:attemptId:${attempt.id}`, sectionId, 600),
      this.queuesProducer.enqueueSubmissionIntegrity({
        attemptId: attempt.id,
        submissionId: submission.id,
        bucket: LMS_MINIO_BUCKETS.SUBMISSIONS,
        minioKey: dto.minioKey,
        expectedSha256: normalizedSha256,
        declaredMimeType: resolvedMime,
        declaredFileSize: headMeta.contentLength,
      }),
    ]);

    return this.toAttemptDetailDto(attempt, null);
  }

  async provisionGiteaStudentWorkspace(
    sectionId: string,
    assignmentId: string,
    studentId: string,
    dto?: ProvisionGiteaWorkspaceRequestDto,
  ): Promise<ProvisionGiteaWorkspaceResponseDto> {
    const assignment = await this.loadPublishedAssignmentOrThrow(sectionId, assignmentId);

    if (assignment.submissionMode !== SubmissionMode.GITEA_REPO) {
      throw new BadRequestException({
        errorCode: 'ASSIGNMENT_NOT_GITEA_MODE',
        message: 'Gitea workspace provisioning is only available for GITEA_REPO assignments',
      });
    }

    if (!assignment.giteaTemplateOwner || !assignment.giteaTemplateRepo) {
      throw new BadRequestException({
        errorCode: 'GITEA_TEMPLATE_NOT_CONFIGURED',
        message: 'Assignment does not have giteaTemplateOwner and giteaTemplateRepo configured',
      });
    }

    await assertStudentTargetUnlocked(this.prisma, {
      sectionId,
      studentId,
      targetType: 'ASSIGNMENT',
      targetId: assignment.id,
      parentModuleId: assignment.moduleId,
    });

    const now = new Date();
    if (now < assignment.availableFrom) {
      throw new ForbiddenException({
        errorCode: 'ASSIGNMENT_NOT_YET_AVAILABLE',
        message: 'Assignment is not yet open for repository provisioning',
      });
    }

    const [existing, resolvedGiteaAccount] = await Promise.all([
      this.prisma.submission.findUnique({
        where: {
          assignmentId_studentId: {
            assignmentId,
            studentId,
          },
        },
        include: {
          gradeRecord: { select: { isPublished: true } },
          attempts: {
            orderBy: { attemptNumber: 'desc' },
            take: 1,
            select: { isLate: true },
          },
        },
      }),
      this.giteaApi.ensureCollisionFreeLmsGiteaAccount(studentId),
    ]);

    const shouldIssueGitToken = Boolean(
      resolvedGiteaAccount.wasNewlyCreated === true || dto?.issueGitToken === true,
    );

    if (
      existing &&
      existing.giteaRepoOwner &&
      existing.giteaRepoName &&
      existing.giteaCloneUrl
    ) {
      await this.giteaApi.ensureRepositoryWriteCollaborator(
        existing.giteaRepoOwner,
        existing.giteaRepoName,
        resolvedGiteaAccount.giteaUsername,
        resolvedGiteaAccount,
      );
      const gitHttpToken = shouldIssueGitToken
        ? await this.giteaApi.issueScopedStudentGitHttpToken(
            resolvedGiteaAccount.giteaUsername,
            resolvedGiteaAccount,
          )
        : null;
      return {
        submissionId: existing.id,
        repoOwner: existing.giteaRepoOwner,
        repoName: existing.giteaRepoName,
        cloneUrl: existing.giteaCloneUrl,
        sshUrl: this.giteaApi.buildPublicSshUrl(
          existing.giteaRepoOwner,
          existing.giteaRepoName,
        ),
        branch: 'main',
        status: maskStudentSubmissionStatus({
          status: existing.status as SubmissionStatus,
          isGradePublished: Boolean(existing.gradeRecord?.isPublished),
          latestAttemptIsLate: Boolean(existing.attempts[0]?.isLate),
          hasAttempts: existing.latestAttemptNumber > 0 || existing.attempts.length > 0,
        }),
        giteaUsername: resolvedGiteaAccount.giteaUsername,
        gitHttpToken,
      };
    }

    const [section, student] = await Promise.all([
      this.prisma.courseSection.findUniqueOrThrow({
        where: { id: sectionId },
        select: { sectionCode: true, giteaOrgName: true },
      }),
      this.prisma.user.findUniqueOrThrow({
        where: { id: studentId },
        select: { institutionalCode: true, giteaUsername: true },
      }),
    ]);

    const targetOrg =
      section.giteaOrgName ??
      `lms-${section.sectionCode.toLowerCase().replace(/[^a-z0-9-]/g, '-')}`;

    const asgnSlug = assignment.title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 36) || 'asgn';
    const studentSlug = (
      student.institutionalCode ??
      resolvedGiteaAccount.giteaUsername ??
      studentId.slice(0, 8)
    )
      .toLowerCase()
      .replace(/[^a-z0-9-]+/g, '-');

    const targetRepoName = `${asgnSlug}-${studentSlug}-${assignmentId.slice(0, 6)}`;
    const perRepoSecret =
      existing?.giteaWebhookSecret ?? crypto.randomBytes(32).toString('hex');

    const apiWebhookBase = (
      process.env.WEBHOOK_API_BASE_URL ??
      process.env.INTERNAL_API_BASE_URL ??
      'http://host.docker.internal:4000'
    ).replace(/\/+$/, '');
    const webhookUrl = `${apiWebhookBase}/api/v1/webhooks/gitea`;

    const provisioned = await this.giteaApi.provisionStudentRepositoryFromTemplate({
      templateOwner: assignment.giteaTemplateOwner,
      templateRepo: assignment.giteaTemplateRepo,
      targetOrg,
      targetRepoName,
      studentGiteaUsername: resolvedGiteaAccount.giteaUsername,
      studentGiteaIdentity: resolvedGiteaAccount,
      webhookUrl,
      webhookSecret: perRepoSecret,
    });

    const saved = await this.prisma.submission.upsert({
      where: {
        assignmentId_studentId: {
          assignmentId,
          studentId,
        },
      },
      create: {
        assignmentId,
        studentId,
        giteaRepoOwner: provisioned.repoOwner,
        giteaRepoName: provisioned.repoName,
        giteaCloneUrl: provisioned.cloneUrl,
        giteaWebhookSecret: perRepoSecret,
        status: SubmissionStatus.PROVISIONED,
      },
      update: {
        giteaRepoOwner: provisioned.repoOwner,
        giteaRepoName: provisioned.repoName,
        giteaCloneUrl: provisioned.cloneUrl,
        giteaWebhookSecret: perRepoSecret,
        ...(existing?.status === SubmissionStatus.DRAFT
          ? { status: SubmissionStatus.PROVISIONED }
          : {}),
      },
    });

    await this.redisService.set(`ctx:map:submissionId:${saved.id}`, sectionId, 600);

    const gitHttpToken = shouldIssueGitToken
      ? await this.giteaApi.issueScopedStudentGitHttpToken(
          resolvedGiteaAccount.giteaUsername,
          resolvedGiteaAccount,
        )
      : null;

    return {
      submissionId: saved.id,
      repoOwner: provisioned.repoOwner,
      repoName: provisioned.repoName,
      cloneUrl: provisioned.cloneUrl,
      sshUrl: provisioned.sshUrl,
      branch: provisioned.branch,
      status: maskStudentSubmissionStatus({
        status: saved.status as SubmissionStatus,
        isGradePublished: Boolean(existing?.gradeRecord?.isPublished),
        latestAttemptIsLate: Boolean(existing?.attempts[0]?.isLate),
        hasAttempts: saved.latestAttemptNumber > 0 || (existing?.attempts.length ?? 0) > 0,
      }),
      giteaUsername: resolvedGiteaAccount.giteaUsername,
      gitHttpToken,
    };
  }

  async handleGiteaPushWebhook(
    rawBody: Buffer | undefined,
    signatureHeader: string | undefined,
    eventHeader: string | undefined,
    parsedBody: unknown,
  ): Promise<GiteaWebhookAcceptedResponseDto> {
    if (!rawBody || rawBody.byteLength === 0) {
      throw new UnauthorizedException({
        errorCode: 'WEBHOOK_RAW_BODY_MISSING',
        message: 'Raw request payload is required for HMAC-SHA256 verification',
      });
    }

    const payloadObj =
      parsedBody && typeof parsedBody === 'object' && !Array.isArray(parsedBody)
        ? (parsedBody as Record<string, unknown>)
        : {};

    const repoObj =
      payloadObj.repository &&
      typeof payloadObj.repository === 'object' &&
      !Array.isArray(payloadObj.repository)
        ? (payloadObj.repository as Record<string, unknown>)
        : {};

    const ownerObj =
      repoObj.owner && typeof repoObj.owner === 'object' && !Array.isArray(repoObj.owner)
        ? (repoObj.owner as Record<string, unknown>)
        : {};

    const repoOwner =
      typeof ownerObj.login === 'string'
        ? ownerObj.login
        : typeof ownerObj.username === 'string'
          ? ownerObj.username
          : '';
    const repoName = typeof repoObj.name === 'string' ? repoObj.name : '';

    const submission =
      repoOwner && repoName
        ? await this.prisma.submission.findFirst({
            where: {
              giteaRepoOwner: repoOwner,
              giteaRepoName: repoName,
            },
            include: {
              assignment: true,
            },
          })
        : null;

    const fallbackGlobalSecret =
      process.env.GITEA_WEBHOOK_SECRET ?? 'smart_lms_gitea_webhook_hmac_secret_2026';

    const validPrimary =
      submission?.giteaWebhookSecret
        ? this.giteaApi.verifyWebhookHmacSignature(
            rawBody,
            signatureHeader,
            submission.giteaWebhookSecret,
          )
        : false;

    const validFallback = this.giteaApi.verifyWebhookHmacSignature(
      rawBody,
      signatureHeader,
      fallbackGlobalSecret,
    );

    if (!validPrimary && !validFallback) {
      throw new UnauthorizedException({
        errorCode: 'INVALID_WEBHOOK_SIGNATURE',
        message: 'X-Gitea-Signature HMAC-SHA256 verification failed',
      });
    }

    if (eventHeader && eventHeader.toLowerCase() === 'ping') {
      return {
        queued: false,
        submissionId: submission?.id ?? null,
        attemptId: null,
        attemptNumber: null,
        ignoredReason: 'PING_EVENT_ACKNOWLEDGED',
      };
    }

    if (!submission) {
      throw new NotFoundException({
        errorCode: 'SUBMISSION_REPOSITORY_NOT_REGISTERED',
        message: 'No provisioned LMS submission matches this Gitea repository',
      });
    }

    const rawAfterSha = typeof payloadObj.after === 'string' ? payloadObj.after.trim() : '';
    if (!rawAfterSha || /^0+$/.test(rawAfterSha)) {
      return {
        queued: false,
        submissionId: submission.id,
        attemptId: null,
        attemptNumber: null,
        ignoredReason: 'BRANCH_DELETE_OR_EMPTY_COMMIT',
      };
    }

    const rawRef = typeof payloadObj.ref === 'string' ? payloadObj.ref : 'refs/heads/main';
    const branch = rawRef.replace(/^refs\/heads\//, '') || 'main';
    const now = new Date();

    const penaltyCalc = calculateLateSubmissionPenalty({
      submittedAt: now,
      dueDate: submission.assignment.dueDate,
      hardCutOffDate: submission.assignment.hardCutOffDate,
      effectiveDueDate: submission.effectiveDueDate,
      latePenaltyPerDayPercent: submission.assignment.latePenaltyPerDayPercent,
      maxLatePenaltyPercent: submission.assignment.maxLatePenaltyPercent,
    });

    if (penaltyCalc.exceededHardCutoff) {
      return {
        queued: false,
        submissionId: submission.id,
        attemptId: null,
        attemptNumber: null,
        ignoredReason: 'SUBMISSION_HARD_CUTOFF_EXCEEDED',
      };
    }

    if (submission.latestAttemptNumber >= submission.assignment.maxAttempts) {
      return {
        queued: false,
        submissionId: submission.id,
        attemptId: null,
        attemptNumber: null,
        ignoredReason: 'MAX_ATTEMPTS_REACHED',
      };
    }

    const parsedAutogradeCfg = submission.assignment.autogradeConfigJson
      ? AutogradeConfigSchema.safeParse(submission.assignment.autogradeConfigJson)
      : null;
    const autogradeConfig = parsedAutogradeCfg?.success ? parsedAutogradeCfg.data : undefined;

    const { updatedSub, attempt } = await this.prisma.$transaction(async (tx) => {
      const sub = await tx.submission.update({
        where: { id: submission.id },
        data: {
          latestAttemptNumber: { increment: 1 },
          status: SubmissionStatus.GRADING,
        },
      });

      const createdAttempt = await tx.submissionAttempt.create({
        data: {
          submissionId: sub.id,
          attemptNumber: sub.latestAttemptNumber,
          mode: SubmissionMode.GITEA_REPO,
          giteaCommitSha: rawAfterSha,
          giteaBranch: branch,
          sha256: rawAfterSha.padEnd(40, '0').slice(0, 64),
          checksumVerified: true,
          autogradeStatus: AutogradeStatus.QUEUED,
          isLate: penaltyCalc.isLate,
          lateDurationMinutes: penaltyCalc.lateDurationMinutes,
          latePenalty: penaltyCalc.latePenaltyPercent,
          submittedAt: now,
        },
      });

      return { updatedSub: sub, attempt: createdAttempt };
    });

    await Promise.all([
      this.redisService.set(
        `ctx:map:attemptId:${attempt.id}`,
        submission.assignment.sectionId,
        600,
      ),
      this.queuesProducer.enqueueGiteaAutograde({
        submissionId: updatedSub.id,
        attemptId: attempt.id,
        assignmentId: submission.assignmentId,
        sectionId: submission.assignment.sectionId,
        studentId: submission.studentId,
        repoOwner: submission.giteaRepoOwner ?? repoOwner,
        repoName: submission.giteaRepoName ?? repoName,
        cloneUrl:
          submission.giteaCloneUrl ??
          `${this.giteaApi.getPublicBaseUrl()}/${repoOwner}/${repoName}.git`,
        commitSha: rawAfterSha,
        branch,
        testCommand: autogradeConfig?.testCommand,
        teacherTestFiles: autogradeConfig?.teacherTestFiles,
        timeoutSec: autogradeConfig?.timeoutSec ?? 30,
        maxScore: submission.assignment.maxScore,
        latePenaltyPercent: penaltyCalc.latePenaltyPercent,
      }),
    ]);

    return {
      queued: true,
      submissionId: updatedSub.id,
      attemptId: attempt.id,
      attemptNumber: attempt.attemptNumber,
      ignoredReason: null,
    };
  }

  async getMySubmission(
    sectionId: string,
    assignmentId: string,
    studentId: string,
  ): Promise<FullSubmissionWorkspaceDto> {
    const assignment = await this.prisma.assignment.findUnique({
      where: { id: assignmentId },
      include: {
        rubric: {
          include: {
            criteria: { orderBy: { orderIndex: 'asc' } },
          },
        },
      },
    });
    if (!assignment || assignment.sectionId !== sectionId) {
      throw new NotFoundException('ASSIGNMENT_NOT_FOUND_IN_SECTION');
    }

    const submission = await this.prisma.submission.findUnique({
      where: {
        assignmentId_studentId: {
          assignmentId,
          studentId,
        },
      },
      include: {
        student: { select: { giteaUsername: true } },
        attempts: {
          orderBy: { attemptNumber: 'desc' },
          include: {
            annotations: {
              orderBy: { createdAt: 'asc' },
              include: { author: { select: { fullName: true } } },
            },
          },
        },
        gradeRecord: true,
        peerReviews: {
          where: { status: PeerReviewStatus.SUBMITTED },
          orderBy: { submittedAt: 'asc' },
        },
      },
    });

    const rubricDto = assignment.rubric ? this.mapRubric(assignment.rubric) : null;

    if (!submission) {
      return {
        id: null,
        assignmentId,
        studentId,
        status: SubmissionStatus.DRAFT,
        latestAttemptNumber: 0,
        maxAttempts: assignment.maxAttempts,
        effectiveDueDate: null,
        draftContentJson: null,
        draftUpdatedAt: null,
        giteaRepoOwner: null,
        giteaRepoName: null,
        giteaCloneUrl: null,
        finalScore: null,
        gradeRecord: null,
        rubric: rubricDto,
        attempts: [],
        receivedPeerReviews: [],
      };
    }

    const isGradePublished = Boolean(submission.gradeRecord?.isPublished);
    const hasUnpublishedDraftGrade =
      submission.gradeRecord !== null && !submission.gradeRecord.isPublished;
    const referenceAttempt =
      submission.attempts.find((a) => a.id === submission.gradeRecord?.attemptId) ??
      submission.attempts[0];

    const attemptsWithUrls = await Promise.all(
      submission.attempts.map(async (a) => {
        let downloadUrl: string | null = null;
        if (a.minioKey) {
          const signed = await this.storageService.createPresignedDownloadUrl(
            LMS_MINIO_BUCKETS.SUBMISSIONS,
            a.minioKey,
            300,
          );
          downloadUrl = signed.downloadUrl;
        }
        return this.toAttemptDetailDto(
          a,
          downloadUrl,
          isGradePublished ? a.annotations : [],
          hasUnpublishedDraftGrade,
        );
      }),
    );

    return {
      id: submission.id,
      assignmentId,
      studentId,
      status: maskStudentSubmissionStatus({
        status: submission.status as SubmissionStatus,
        isGradePublished,
        latestAttemptIsLate: Boolean(referenceAttempt?.isLate),
        hasAttempts:
          submission.attempts.length > 0 || submission.latestAttemptNumber > 0,
      }),
      latestAttemptNumber: submission.latestAttemptNumber,
      maxAttempts: assignment.maxAttempts,
      effectiveDueDate: submission.effectiveDueDate?.toISOString() ?? null,
      draftContentJson:
        submission.draftContentJson &&
        typeof submission.draftContentJson === 'object' &&
        !Array.isArray(submission.draftContentJson)
          ? (submission.draftContentJson as Record<string, unknown>)
          : null,
      draftUpdatedAt: submission.draftUpdatedAt?.toISOString() ?? null,
      giteaRepoOwner: submission.giteaRepoOwner,
      giteaRepoName: submission.giteaRepoName,
      giteaCloneUrl: submission.giteaCloneUrl,
      ...(submission.student?.giteaUsername !== undefined
        ? { giteaUsername: submission.student.giteaUsername }
        : {}),
      finalScore: isGradePublished ? (submission.gradeRecord?.finalScore ?? null) : null,
      gradeRecord:
        isGradePublished && submission.gradeRecord
          ? this.toGradeRecordResponseDto(submission.gradeRecord)
          : null,
      rubric: rubricDto,
      attempts: attemptsWithUrls,
      receivedPeerReviews: submission.peerReviews.map((pr) => ({
        anonymousAlias: pr.anonymousAlias,
        totalScore: pr.totalScore,
        feedbackMarkdown: pr.feedbackMarkdown,
        rubricScoresJson: Array.isArray(pr.rubricScoresJson)
          ? (pr.rubricScoresJson as Array<Record<string, unknown>>)
          : null,
        submittedAt: pr.submittedAt?.toISOString() ?? null,
      })),
    };
  }

  async listAssignmentSubmissions(
    sectionId: string,
    assignmentId: string,
  ): Promise<SubmissionListRowDto[]> {
    const assignment = await this.prisma.assignment.findUnique({
      where: { id: assignmentId },
      select: { sectionId: true },
    });
    if (!assignment || assignment.sectionId !== sectionId) {
      throw new NotFoundException('ASSIGNMENT_NOT_FOUND_IN_SECTION');
    }

    const submissions = await this.prisma.submission.findMany({
      where: { assignmentId },
      include: {
        student: {
          select: {
            fullName: true,
            email: true,
            institutionalCode: true,
          },
        },
        gradeRecord: {
          select: { finalScore: true },
        },
      },
      orderBy: { updatedAt: 'desc' },
    });

    return submissions.map((s) => ({
      id: s.id,
      assignmentId: s.assignmentId,
      studentId: s.studentId,
      studentName: s.student.fullName,
      studentEmail: s.student.email,
      institutionalCode: s.student.institutionalCode,
      status: s.status as SubmissionStatus,
      latestAttemptNumber: s.latestAttemptNumber,
      effectiveDueDate: s.effectiveDueDate?.toISOString() ?? null,
      giteaCloneUrl: s.giteaCloneUrl,
      finalScore: s.gradeRecord?.finalScore ?? null,
    }));
  }

  async getSubmissionById(
    sectionId: string,
    submissionId: string,
    viewerRole: SectionRole = SectionRole.TEACHER,
  ): Promise<FullSubmissionWorkspaceDto> {
    const submission = await this.prisma.submission.findUnique({
      where: { id: submissionId },
      include: {
        student: { select: { giteaUsername: true } },
        assignment: {
          include: {
            rubric: {
              include: {
                criteria: { orderBy: { orderIndex: 'asc' } },
              },
            },
          },
        },
        attempts: {
          orderBy: { attemptNumber: 'desc' },
          include: {
            annotations: {
              orderBy: { createdAt: 'asc' },
              include: { author: { select: { fullName: true } } },
            },
          },
        },
        gradeRecord: true,
        peerReviews: {
          where: { status: PeerReviewStatus.SUBMITTED },
          orderBy: { submittedAt: 'asc' },
        },
      },
    });

    if (!submission || submission.assignment.sectionId !== sectionId) {
      throw new NotFoundException('SUBMISSION_NOT_FOUND_IN_SECTION');
    }

    const isStudentViewer = viewerRole === SectionRole.STUDENT;
    const isGradePublished = Boolean(submission.gradeRecord?.isPublished);
    const canViewGrade = !isStudentViewer || isGradePublished;
    const hideAttemptAutogradeForStudent =
      isStudentViewer &&
      submission.gradeRecord !== null &&
      !submission.gradeRecord.isPublished;
    const referenceAttempt =
      submission.attempts.find((a) => a.id === submission.gradeRecord?.attemptId) ??
      submission.attempts[0];

    const attemptsWithUrls = await Promise.all(
      submission.attempts.map(async (a) => {
        let downloadUrl: string | null = null;
        if (a.minioKey) {
          const signed = await this.storageService.createPresignedDownloadUrl(
            LMS_MINIO_BUCKETS.SUBMISSIONS,
            a.minioKey,
            300,
          );
          downloadUrl = signed.downloadUrl;
        }
        return this.toAttemptDetailDto(
          a,
          downloadUrl,
          canViewGrade ? a.annotations : [],
          hideAttemptAutogradeForStudent,
        );
      }),
    );

    return {
      id: submission.id,
      assignmentId: submission.assignmentId,
      studentId: submission.studentId,
      status: isStudentViewer
        ? maskStudentSubmissionStatus({
            status: submission.status as SubmissionStatus,
            isGradePublished,
            latestAttemptIsLate: Boolean(referenceAttempt?.isLate),
            hasAttempts:
              submission.attempts.length > 0 || submission.latestAttemptNumber > 0,
          })
        : (submission.status as SubmissionStatus),
      latestAttemptNumber: submission.latestAttemptNumber,
      maxAttempts: submission.assignment.maxAttempts,
      effectiveDueDate: submission.effectiveDueDate?.toISOString() ?? null,
      draftContentJson:
        submission.draftContentJson &&
        typeof submission.draftContentJson === 'object' &&
        !Array.isArray(submission.draftContentJson)
          ? (submission.draftContentJson as Record<string, unknown>)
          : null,
      draftUpdatedAt: submission.draftUpdatedAt?.toISOString() ?? null,
      giteaRepoOwner: submission.giteaRepoOwner,
      giteaRepoName: submission.giteaRepoName,
      giteaCloneUrl: submission.giteaCloneUrl,
      ...(submission.student?.giteaUsername !== undefined
        ? { giteaUsername: submission.student.giteaUsername }
        : {}),
      finalScore: canViewGrade ? (submission.gradeRecord?.finalScore ?? null) : null,
      gradeRecord:
        canViewGrade && submission.gradeRecord
          ? this.toGradeRecordResponseDto(submission.gradeRecord)
          : null,
      rubric: submission.assignment.rubric
        ? this.mapRubric(submission.assignment.rubric)
        : null,
      attempts: attemptsWithUrls,
      receivedPeerReviews: submission.peerReviews.map((pr) => ({
        anonymousAlias: pr.anonymousAlias,
        totalScore: pr.totalScore,
        feedbackMarkdown: pr.feedbackMarkdown,
        rubricScoresJson: Array.isArray(pr.rubricScoresJson)
          ? (pr.rubricScoresJson as Array<Record<string, unknown>>)
          : null,
        submittedAt: pr.submittedAt?.toISOString() ?? null,
      })),
    };
  }

  private toGradeRecordResponseDto(gr: {
    id: string;
    submissionId: string;
    attemptId: string;
    graderId: string | null;
    rubricBreakdownJson: Prisma.JsonValue;
    rawScore: number;
    latePenaltyApplied: number;
    peerReviewScoreAvg: number | null;
    finalScore: number;
    feedbackMarkdown: string | null;
    isPublished: boolean;
    gradedAt: Date;
    updatedAt: Date;
  }): GradeRecordResponseDto {
    const breakdown: RubricScoreBreakdownItemDto[] | null = Array.isArray(
      gr.rubricBreakdownJson,
    )
      ? gr.rubricBreakdownJson
          .filter(
            (item): item is Prisma.JsonObject =>
              Boolean(item && typeof item === 'object' && !Array.isArray(item)),
          )
          .filter((rec) => typeof rec.criterionId === 'string')
          .map((rec) => ({
            criterionId: rec.criterionId as string,
            ...(typeof rec.levelId === 'string' ? { levelId: rec.levelId } : {}),
            pointsAwarded:
              typeof rec.pointsAwarded === 'number' ? rec.pointsAwarded : 0,
            ...(typeof rec.comment === 'string' ? { comment: rec.comment } : {}),
          }))
      : null;

    return {
      id: gr.id,
      submissionId: gr.submissionId,
      attemptId: gr.attemptId,
      graderId: gr.graderId,
      rawScore: gr.rawScore,
      latePenaltyApplied: gr.latePenaltyApplied,
      peerReviewScoreAvg: gr.peerReviewScoreAvg,
      finalScore: gr.finalScore,
      feedbackMarkdown: gr.feedbackMarkdown,
      rubricBreakdownJson: breakdown,
      isPublished: gr.isPublished,
      gradedAt: gr.gradedAt.toISOString(),
      updatedAt: gr.updatedAt.toISOString(),
    };
  }

  private async loadPublishedAssignmentOrThrow(sectionId: string, assignmentId: string) {
    const assignment = await this.prisma.assignment.findUnique({
      where: { id: assignmentId },
    });
    if (!assignment || assignment.sectionId !== sectionId || !assignment.isPublished) {
      throw new NotFoundException('ASSIGNMENT_NOT_FOUND_OR_UNPUBLISHED');
    }
    return assignment;
  }

  private toAttemptDetailDto(
    attempt: {
      id: string;
      submissionId: string;
      attemptNumber: number;
      mode: string;
      richTextContent: string | null;
      minioKey: string | null;
      fileName: string | null;
      mimeType: string | null;
      fileSize: number | null;
      sha256: string | null;
      checksumVerified: boolean;
      giteaCommitSha: string | null;
      giteaBranch: string | null;
      autogradeStatus: string;
      autogradeScore: number | null;
      autogradeLogJson: Prisma.JsonValue;
      isLate: boolean;
      lateDurationMinutes: number;
      latePenalty: number;
      submittedAt: Date;
    },
    downloadUrl: string | null,
    annotations: Array<{
      id: string;
      attemptId: string;
      authorId: string;
      author?: { fullName: string } | null;
      targetType: string;
      filePath: string | null;
      pageNumber: number | null;
      lineStart: number | null;
      lineEnd: number | null;
      boundingBoxJson: Prisma.JsonValue;
      commentText: string;
      isResolved: boolean;
      createdAt: Date;
      updatedAt: Date;
    }> = [],
    maskAutogradeDetails = false,
  ): SubmissionAttemptDetailDto {
    const mappedAnnotations: InlineAnnotationResponseDto[] = annotations.map((ann) => {
      let box: BoundingBoxDto | null = null;
      if (
        ann.boundingBoxJson &&
        typeof ann.boundingBoxJson === 'object' &&
        !Array.isArray(ann.boundingBoxJson)
      ) {
        const rec = ann.boundingBoxJson as Prisma.JsonObject;
        if (
          typeof rec.x === 'number' &&
          typeof rec.y === 'number' &&
          typeof rec.width === 'number' &&
          typeof rec.height === 'number'
        ) {
          box = { x: rec.x, y: rec.y, width: rec.width, height: rec.height };
        }
      }
      return {
        id: ann.id,
        attemptId: ann.attemptId,
        authorId: ann.authorId,
        authorName: ann.author?.fullName ?? null,
        targetType: ann.targetType as AnnotationTargetType,
        filePath: ann.filePath,
        pageNumber: ann.pageNumber,
        lineStart: ann.lineStart,
        lineEnd: ann.lineEnd,
        boundingBoxJson: box,
        commentText: ann.commentText,
        isResolved: ann.isResolved,
        createdAt: ann.createdAt.toISOString(),
        updatedAt: ann.updatedAt.toISOString(),
      };
    });

    return {
      id: attempt.id,
      submissionId: attempt.submissionId,
      attemptNumber: attempt.attemptNumber,
      mode: attempt.mode as SubmissionMode,
      richTextContent: attempt.richTextContent,
      minioKey: attempt.minioKey,
      downloadUrl,
      fileName: attempt.fileName,
      mimeType: attempt.mimeType,
      fileSize: attempt.fileSize,
      sha256: attempt.sha256,
      checksumVerified: attempt.checksumVerified,
      giteaCommitSha: attempt.giteaCommitSha,
      giteaBranch: attempt.giteaBranch,
      autogradeStatus: attempt.autogradeStatus as AutogradeStatus,
      autogradeScore: maskAutogradeDetails ? null : attempt.autogradeScore,
      autogradeLogJson:
        !maskAutogradeDetails &&
        attempt.autogradeLogJson &&
        typeof attempt.autogradeLogJson === 'object' &&
        !Array.isArray(attempt.autogradeLogJson)
          ? (attempt.autogradeLogJson as Record<string, unknown>)
          : null,
      isLate: attempt.isLate,
      lateDurationMinutes: attempt.lateDurationMinutes,
      latePenalty: attempt.latePenalty,
      submittedAt: attempt.submittedAt.toISOString(),
      annotations: mappedAnnotations,
    };
  }

  private mapRubric(rubric: {
    id: string;
    assignmentId: string;
    title: string;
    totalPoints: number;
    isLocked: boolean;
    criteria: Array<{
      id: string;
      title: string;
      description: string | null;
      maxPoints: number;
      orderIndex: number;
      levelsJson: Prisma.JsonValue;
    }>;
  }): RubricResponseDto {
    return {
      id: rubric.id,
      assignmentId: rubric.assignmentId,
      title: rubric.title,
      totalPoints: rubric.totalPoints,
      isLocked: rubric.isLocked,
      criteria: rubric.criteria.map((c) => ({
        id: c.id,
        title: c.title,
        description: c.description,
        maxPoints: c.maxPoints,
        orderIndex: c.orderIndex,
        levels: Array.isArray(c.levelsJson)
          ? c.levelsJson
              .filter(
                (item): item is Prisma.JsonObject =>
                  Boolean(item && typeof item === 'object' && !Array.isArray(item)),
              )
              .map(
                (rec): RubricLevelDto => ({
                  id: typeof rec.id === 'string' ? rec.id : 'lvl',
                  label: typeof rec.label === 'string' ? rec.label : 'Level',
                  points: typeof rec.points === 'number' ? rec.points : 0,
                  description: typeof rec.description === 'string' ? rec.description : '',
                }),
              )
          : [],
      })),
    };
  }
}
