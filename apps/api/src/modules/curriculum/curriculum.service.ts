import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import * as crypto from 'crypto';
import {
  CompletionStatus,
  EnrollmentStatus,
  GlobalRole,
  LessonType,
  LMS_MINIO_BUCKETS,
  LogicOperator,
  SectionRole,
  SectionStatus,
  SubmissionStatus,
  TicketStatus,
  TicketType,
  UnlockTargetType,
} from '@smart-lms/shared';
import { AuditService, RedisService } from '../../common';
import { PrismaService } from '../../prisma';
import { TelemetryProgressSnapshot } from '../../queues/processors/curriculum-unlock.processor';
import { StorageService } from '../storage/storage.service';
import {
  AcademicTicketResponseDto,
  CreateLessonDto,
  CreateModuleDto,
  CreateSectionTicketDto,
  CreateUnlockRuleDto,
  CurriculumLessonNodeDto,
  CurriculumModuleNodeDto,
  CurriculumTreeResponseDto,
  DeleteUnlockRuleResponseDto,
  EnrolledSectionResponseDto,
  GradeRecordResponseDto,
  LessonResponseDto,
  ModuleResponseDto,
  ReviewSectionTicketDto,
  SubmitSectionGradeDto,
  UnlockedLessonContentResponseDto,
  UnlockConditionNodeDto,
  UnlockRuleResponseDto,
  UpdateLessonDto,
  UpdateModuleDto,
} from './dto/curriculum.dto';
import {
  assertStudentTargetUnlocked,
  detectUnlockDagCycle,
  evaluateRulesWithDiagnostics,
  extractRuleConditions,
} from './unlock-dag.evaluator';

/**
 * Strips `correctOptionIds` and answer keys from quiz schemas before returning to STUDENT viewers.
 */
export function sanitizeQuizSchemaForRole(
  rawQuizJson: unknown,
  viewerRole: SectionRole,
): Record<string, unknown> | null {
  if (!rawQuizJson || typeof rawQuizJson !== 'object' || Array.isArray(rawQuizJson)) {
    return null;
  }
  const source = rawQuizJson as Record<string, unknown>;
  if (viewerRole !== SectionRole.STUDENT) {
    return { ...source };
  }

  const sanitized: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(source)) {
    if (/correct|answer|solution/i.test(key)) {
      continue;
    }
    if (key === 'questions' && Array.isArray(val)) {
      sanitized.questions = val.map((q) => {
        if (!q || typeof q !== 'object' || Array.isArray(q)) {
          return q;
        }
        const qRec = q as Record<string, unknown>;
        const cleanQ: Record<string, unknown> = {};
        for (const [qk, qv] of Object.entries(qRec)) {
          if (/correct|answer|solution/i.test(qk)) {
            continue;
          }
          cleanQ[qk] = qv;
        }
        return cleanQ;
      });
    } else {
      sanitized[key] = val;
    }
  }
  return sanitized;
}

@Injectable()
export class CurriculumService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly redisService: RedisService,
    private readonly auditService: AuditService,
    private readonly storageService: StorageService,
  ) {}

  async listEnrolledSections(userId: string): Promise<EnrolledSectionResponseDto[]> {
    const enrollments = await this.prisma.courseEnrollment.findMany({
      where: {
        userId,
        enrollmentStatus: EnrollmentStatus.ACTIVE,
      },
      include: {
        section: {
          include: {
            course: {
              include: {
                department: true,
              },
            },
            term: true,
            _count: {
              select: {
                modules: true,
                assignments: true,
              },
            },
          },
        },
      },
      orderBy: [{ enrolledAt: 'desc' }],
    });

    return enrollments.map((enrollment) => ({
      sectionId: enrollment.sectionId,
      sectionCode: enrollment.section.sectionCode,
      sectionStatus: enrollment.section.status as SectionStatus,
      sectionRole: enrollment.sectionRole as SectionRole,
      attendanceRate: enrollment.attendanceRate,
      finalScore: enrollment.finalScore,
      letterGrade: enrollment.letterGrade,
      capacity: enrollment.section.capacity,
      giteaOrgName: enrollment.section.giteaOrgName,
      moduleCount: enrollment.section._count.modules,
      assignmentCount: enrollment.section._count.assignments,
      course: {
        id: enrollment.section.course.id,
        code: enrollment.section.course.code,
        title: enrollment.section.course.title,
        credits: enrollment.section.course.credits,
        departmentCode: enrollment.section.course.department.code,
        departmentName: enrollment.section.course.department.name,
      },
      term: {
        id: enrollment.section.term.id,
        code: enrollment.section.term.code,
        name: enrollment.section.term.name,
        isCurrent: enrollment.section.term.isCurrent,
      },
    }));
  }

  async getSectionCurriculum(
    sectionId: string,
    viewerUserId: string,
    viewerSectionRole: SectionRole,
  ): Promise<CurriculumTreeResponseDto> {
    const isStudent = viewerSectionRole === SectionRole.STUDENT;

    const section = await this.prisma.courseSection.findUnique({
      where: { id: sectionId },
      include: {
        course: {
          select: {
            code: true,
            title: true,
          },
        },
        modules: {
          where: isStudent ? { isPublished: true } : undefined,
          orderBy: { orderIndex: 'asc' },
          include: {
            lessons: {
              where: isStudent ? { isPublished: true } : undefined,
              orderBy: { orderIndex: 'asc' },
            },
          },
        },
        unlockRules: {
          orderBy: { createdAt: 'asc' },
        },
      },
    });

    if (!section) {
      throw new NotFoundException('COURSE_SECTION_NOT_FOUND');
    }

    const lessonTitleMap = new Map<string, string>();
    for (const mod of section.modules) {
      for (const lesson of mod.lessons) {
        lessonTitleMap.set(lesson.id, lesson.title);
      }
    }

    const telemetryMap = new Map<string, TelemetryProgressSnapshot>();
    const attendanceMap = new Map<string, boolean>();

    if (isStudent) {
      const telemetryRows = await this.prisma.learningTelemetry.findMany({
        where: {
          sectionId,
          studentId: viewerUserId,
        },
        select: {
          lessonId: true,
          watchPercent: true,
          bestQuizScore: true,
          attendanceCredited: true,
        },
      });
      for (const row of telemetryRows) {
        telemetryMap.set(row.lessonId, {
          watchPercent: row.watchPercent,
          bestQuizScore: row.bestQuizScore,
        });
        attendanceMap.set(row.lessonId, row.attendanceCredited);
      }
    }

    const moduleRules = section.unlockRules.filter(
      (r) => r.targetType === UnlockTargetType.MODULE,
    );
    const lessonRules = section.unlockRules.filter(
      (r) => r.targetType === UnlockTargetType.LESSON,
    );

    const moduleNodes: CurriculumModuleNodeDto[] = section.modules.map((mod) => {
      const modEval = isStudent
        ? evaluateRulesWithDiagnostics(
            moduleRules.filter((r) => r.targetModuleId === mod.id),
            telemetryMap,
            lessonTitleMap,
          )
        : { isUnlocked: true, unmetPrerequisites: [] };

      const lessonNodes: CurriculumLessonNodeDto[] = mod.lessons.map((lesson) => {
        const applicableLessonRules = [
          ...moduleRules.filter((r) => r.targetModuleId === mod.id),
          ...lessonRules.filter((r) => r.targetLessonId === lesson.id),
        ];

        const lessonEval = isStudent
          ? evaluateRulesWithDiagnostics(applicableLessonRules, telemetryMap, lessonTitleMap)
          : { isUnlocked: true, unmetPrerequisites: [] };

        const studentTelemetry = telemetryMap.get(lesson.id);
        return {
          id: lesson.id,
          moduleId: lesson.moduleId,
          title: lesson.title,
          type: lesson.type as LessonType,
          orderIndex: lesson.orderIndex,
          isPublished: lesson.isPublished,
          isUnlocked: lessonEval.isUnlocked,
          requiredWatchPercent: lesson.requiredWatchPercent,
          minPassScore: lesson.minPassScore,
          mediaDurationSec: lesson.mediaDurationSec,
          minioObjectKey: isStudent ? null : lesson.minioObjectKey,
          watchedPercent: isStudent ? (studentTelemetry?.watchPercent ?? 0) : null,
          bestQuizScore: isStudent ? (studentTelemetry?.bestQuizScore ?? null) : null,
          attendanceCredited: isStudent ? (attendanceMap.get(lesson.id) ?? false) : null,
          unmetPrerequisites: lessonEval.unmetPrerequisites,
          quizSchemaJson: sanitizeQuizSchemaForRole(lesson.quizSchemaJson, viewerSectionRole),
        };
      });

      return {
        id: mod.id,
        sectionId: mod.sectionId,
        title: mod.title,
        description: mod.description,
        orderIndex: mod.orderIndex,
        isPublished: mod.isPublished,
        isUnlocked: modEval.isUnlocked,
        unmetPrerequisites: modEval.unmetPrerequisites,
        lessons: lessonNodes,
      };
    });

    return {
      sectionId: section.id,
      sectionCode: section.sectionCode,
      sectionStatus: section.status as SectionStatus,
      viewerSectionRole,
      courseCode: section.course.code,
      courseTitle: section.course.title,
      modules: moduleNodes,
      unlockRules: section.unlockRules.map((r) => this.toUnlockRuleDto(r)),
    };
  }

  async createModule(sectionId: string, dto: CreateModuleDto): Promise<ModuleResponseDto> {
    const sectionExists = await this.prisma.courseSection.findUnique({
      where: { id: sectionId },
      select: { id: true },
    });
    if (!sectionExists) {
      throw new NotFoundException('COURSE_SECTION_NOT_FOUND');
    }

    const created = await this.prisma.module.create({
      data: {
        sectionId,
        title: dto.title.trim(),
        description: dto.description ?? null,
        orderIndex: dto.orderIndex ?? 0,
        isPublished: dto.isPublished ?? false,
      },
    });

    await this.redisService.set(`ctx:map:moduleId:${created.id}`, sectionId, 600);

    return {
      id: created.id,
      sectionId: created.sectionId,
      title: created.title,
      description: created.description,
      orderIndex: created.orderIndex,
      isPublished: created.isPublished,
      createdAt: created.createdAt.toISOString(),
    };
  }

  async updateModule(
    sectionId: string,
    moduleId: string,
    dto: UpdateModuleDto,
  ): Promise<ModuleResponseDto> {
    const existing = await this.prisma.module.findUnique({
      where: { id: moduleId },
    });
    if (!existing || existing.sectionId !== sectionId) {
      throw new NotFoundException('MODULE_NOT_FOUND_IN_SECTION');
    }

    const updated = await this.prisma.module.update({
      where: { id: moduleId },
      data: {
        ...(dto.title !== undefined ? { title: dto.title.trim() } : {}),
        ...(dto.description !== undefined ? { description: dto.description } : {}),
        ...(dto.orderIndex !== undefined ? { orderIndex: dto.orderIndex } : {}),
        ...(dto.isPublished !== undefined ? { isPublished: dto.isPublished } : {}),
      },
    });

    return {
      id: updated.id,
      sectionId: updated.sectionId,
      title: updated.title,
      description: updated.description,
      orderIndex: updated.orderIndex,
      isPublished: updated.isPublished,
      createdAt: updated.createdAt.toISOString(),
    };
  }

  async createLesson(
    sectionId: string,
    moduleId: string,
    dto: CreateLessonDto,
  ): Promise<LessonResponseDto> {
    const mod = await this.prisma.module.findUnique({
      where: { id: moduleId },
      select: { id: true, sectionId: true },
    });
    if (!mod || mod.sectionId !== sectionId) {
      throw new NotFoundException('MODULE_NOT_FOUND_IN_SECTION');
    }

    const created = await this.prisma.lesson.create({
      data: {
        moduleId,
        title: dto.title.trim(),
        type: dto.type,
        contentMarkdown: dto.contentMarkdown ?? null,
        minioObjectKey: dto.minioObjectKey ?? null,
        mediaDurationSec: dto.mediaDurationSec ?? null,
        quizSchemaJson: dto.quizSchemaJson
          ? (dto.quizSchemaJson as Prisma.InputJsonObject)
          : Prisma.JsonNull,
        minPassScore: dto.minPassScore ?? null,
        requiredWatchPercent: dto.requiredWatchPercent ?? 85,
        orderIndex: dto.orderIndex ?? 0,
        isPublished: dto.isPublished ?? false,
      },
    });

    await this.redisService.set(`ctx:map:lessonId:${created.id}`, sectionId, 600);

    return {
      id: created.id,
      moduleId: created.moduleId,
      title: created.title,
      type: created.type as LessonType,
      contentMarkdown: created.contentMarkdown,
      minioObjectKey: created.minioObjectKey,
      mediaDurationSec: created.mediaDurationSec,
      minPassScore: created.minPassScore,
      requiredWatchPercent: created.requiredWatchPercent,
      orderIndex: created.orderIndex,
      isPublished: created.isPublished,
    };
  }

  async updateLesson(
    sectionId: string,
    lessonId: string,
    dto: UpdateLessonDto,
  ): Promise<LessonResponseDto> {
    const existing = await this.prisma.lesson.findUnique({
      where: { id: lessonId },
      include: { module: { select: { sectionId: true } } },
    });
    if (!existing || existing.module.sectionId !== sectionId) {
      throw new NotFoundException('LESSON_NOT_FOUND_IN_SECTION');
    }

    const updated = await this.prisma.lesson.update({
      where: { id: lessonId },
      data: {
        ...(dto.title !== undefined ? { title: dto.title.trim() } : {}),
        ...(dto.type !== undefined ? { type: dto.type } : {}),
        ...(dto.contentMarkdown !== undefined ? { contentMarkdown: dto.contentMarkdown } : {}),
        ...(dto.minioObjectKey !== undefined ? { minioObjectKey: dto.minioObjectKey } : {}),
        ...(dto.mediaDurationSec !== undefined ? { mediaDurationSec: dto.mediaDurationSec } : {}),
        ...(dto.quizSchemaJson !== undefined
          ? { quizSchemaJson: dto.quizSchemaJson as Prisma.InputJsonObject }
          : {}),
        ...(dto.minPassScore !== undefined ? { minPassScore: dto.minPassScore } : {}),
        ...(dto.requiredWatchPercent !== undefined
          ? { requiredWatchPercent: dto.requiredWatchPercent }
          : {}),
        ...(dto.orderIndex !== undefined ? { orderIndex: dto.orderIndex } : {}),
        ...(dto.isPublished !== undefined ? { isPublished: dto.isPublished } : {}),
      },
    });

    return {
      id: updated.id,
      moduleId: updated.moduleId,
      title: updated.title,
      type: updated.type as LessonType,
      contentMarkdown: updated.contentMarkdown,
      minioObjectKey: updated.minioObjectKey,
      mediaDurationSec: updated.mediaDurationSec,
      minPassScore: updated.minPassScore,
      requiredWatchPercent: updated.requiredWatchPercent,
      orderIndex: updated.orderIndex,
      isPublished: updated.isPublished,
    };
  }

  async createUnlockRule(
    sectionId: string,
    dto: CreateUnlockRuleDto,
  ): Promise<UnlockRuleResponseDto> {
    if (dto.targetType === UnlockTargetType.MODULE) {
      if (!dto.targetModuleId) {
        throw new BadRequestException('targetModuleId is required when targetType is MODULE');
      }
      const mod = await this.prisma.module.findUnique({
        where: { id: dto.targetModuleId },
        select: { sectionId: true },
      });
      if (!mod || mod.sectionId !== sectionId) {
        throw new NotFoundException('TARGET_MODULE_NOT_FOUND_IN_SECTION');
      }
    } else if (dto.targetType === UnlockTargetType.LESSON) {
      if (!dto.targetLessonId) {
        throw new BadRequestException('targetLessonId is required when targetType is LESSON');
      }
      const lesson = await this.prisma.lesson.findUnique({
        where: { id: dto.targetLessonId },
        select: { module: { select: { sectionId: true } } },
      });
      if (!lesson || lesson.module.sectionId !== sectionId) {
        throw new NotFoundException('TARGET_LESSON_NOT_FOUND_IN_SECTION');
      }
    } else if (dto.targetType === UnlockTargetType.ASSIGNMENT) {
      if (!dto.targetAssignmentId) {
        throw new BadRequestException(
          'targetAssignmentId is required when targetType is ASSIGNMENT',
        );
      }
      const assignment = await this.prisma.assignment.findUnique({
        where: { id: dto.targetAssignmentId },
        select: { sectionId: true },
      });
      if (!assignment || assignment.sectionId !== sectionId) {
        throw new NotFoundException('TARGET_ASSIGNMENT_NOT_FOUND_IN_SECTION');
      }
    }

    const candidateConditions = extractRuleConditions({
      targetType: dto.targetType,
      targetModuleId: dto.targetModuleId ?? null,
      targetLessonId: dto.targetLessonId ?? null,
      targetAssignmentId: dto.targetAssignmentId ?? null,
      sourceLessonId: dto.sourceLessonId ?? null,
      ruleOperator: dto.ruleOperator ?? LogicOperator.AND,
      minWatchPercent: dto.minWatchPercent ?? null,
      minQuizScore: dto.minQuizScore ?? null,
      conditionsJson: dto.conditionsJson ?? null,
    });

    if (candidateConditions.length === 0) {
      throw new BadRequestException(
        'At least one sourceLessonId prerequisite condition is required',
      );
    }

    const [sectionModules, existingRules] = await Promise.all([
      this.prisma.module.findMany({
        where: { sectionId },
        select: {
          id: true,
          lessons: { select: { id: true } },
        },
      }),
      this.prisma.unlockRule.findMany({
        where: { sectionId },
      }),
    ]);

    const validSectionLessonIds = new Set<string>();
    const moduleLessonsMap = new Map<string, readonly string[]>();
    for (const mod of sectionModules) {
      const ids = mod.lessons.map((l) => l.id);
      moduleLessonsMap.set(mod.id, ids);
      for (const id of ids) {
        validSectionLessonIds.add(id);
      }
    }

    for (const cond of candidateConditions) {
      if (!validSectionLessonIds.has(cond.sourceLessonId)) {
        throw new BadRequestException(
          `Source prerequisite lesson ${cond.sourceLessonId} does not belong to section ${sectionId}`,
        );
      }
    }

    const cycleCheck = detectUnlockDagCycle(
      existingRules,
      {
        targetType: dto.targetType,
        targetModuleId: dto.targetModuleId ?? null,
        targetLessonId: dto.targetLessonId ?? null,
        targetAssignmentId: dto.targetAssignmentId ?? null,
        sourceLessonId: dto.sourceLessonId ?? null,
        ruleOperator: dto.ruleOperator ?? LogicOperator.AND,
        minWatchPercent: dto.minWatchPercent ?? null,
        minQuizScore: dto.minQuizScore ?? null,
        conditionsJson: dto.conditionsJson ?? null,
      },
      moduleLessonsMap,
    );

    if (cycleCheck.hasCycle) {
      throw new BadRequestException({
        errorCode: 'PREREQUISITE_DAG_CYCLE_DETECTED',
        message:
          'PREREQUISITE_DAG_CYCLE_DETECTED: Prerequisite rule introduces a dependency cycle in the curriculum DAG',
        cyclePath: cycleCheck.cyclePath,
      });
    }

    const created = await this.prisma.unlockRule.create({
      data: {
        sectionId,
        targetType: dto.targetType,
        targetModuleId: dto.targetType === UnlockTargetType.MODULE ? dto.targetModuleId : null,
        targetLessonId: dto.targetType === UnlockTargetType.LESSON ? dto.targetLessonId : null,
        targetAssignmentId:
          dto.targetType === UnlockTargetType.ASSIGNMENT ? dto.targetAssignmentId : null,
        sourceLessonId: dto.sourceLessonId ?? null,
        ruleOperator: dto.ruleOperator ?? LogicOperator.AND,
        minWatchPercent: dto.minWatchPercent ?? null,
        minQuizScore: dto.minQuizScore ?? null,
        conditionsJson: dto.conditionsJson
          ? (dto.conditionsJson as unknown as Prisma.InputJsonArray)
          : Prisma.JsonNull,
      },
    });

    await this.redisService.set(`ctx:map:ruleId:${created.id}`, sectionId, 600);

    return this.toUnlockRuleDto(created);
  }

  async deleteUnlockRule(
    sectionId: string,
    ruleId: string,
  ): Promise<DeleteUnlockRuleResponseDto> {
    const existing = await this.prisma.unlockRule.findUnique({
      where: { id: ruleId },
      select: { id: true, sectionId: true },
    });
    if (!existing || existing.sectionId !== sectionId) {
      throw new NotFoundException('UNLOCK_RULE_NOT_FOUND_IN_SECTION');
    }

    await this.prisma.unlockRule.delete({
      where: { id: ruleId },
    });
    await this.redisService.del(`ctx:map:ruleId:${ruleId}`);

    return {
      deleted: true,
      ruleId,
    };
  }

  async getUnlockedLessonContent(
    sectionId: string,
    lessonId: string,
    viewerUserId: string,
    viewerSectionRole: SectionRole,
  ): Promise<UnlockedLessonContentResponseDto> {
    const isStudent = viewerSectionRole === SectionRole.STUDENT;

    const lesson = await this.prisma.lesson.findUnique({
      where: { id: lessonId },
      include: {
        module: {
          select: {
            id: true,
            sectionId: true,
            isPublished: true,
          },
        },
      },
    });

    if (!lesson || lesson.module.sectionId !== sectionId) {
      throw new NotFoundException('LESSON_NOT_FOUND_IN_SECTION');
    }

    if (isStudent && (!lesson.isPublished || !lesson.module.isPublished)) {
      throw new NotFoundException('LESSON_NOT_PUBLISHED');
    }

    if (isStudent) {
      await assertStudentTargetUnlocked(this.prisma, {
        sectionId,
        studentId: viewerUserId,
        targetType: 'LESSON',
        targetId: lesson.id,
        parentModuleId: lesson.moduleId,
      });
    }

    let streamingUrl: string | null = null;
    let streamingExpiresAt: string | null = null;

    if (lesson.minioObjectKey) {
      const presigned = await this.storageService.createPresignedDownloadUrl(
        LMS_MINIO_BUCKETS.CURRICULUM,
        lesson.minioObjectKey,
        300,
      );
      streamingUrl = presigned.downloadUrl;
      streamingExpiresAt = presigned.expiresAt;
    }

    const telemetryRow = isStudent
      ? await this.prisma.learningTelemetry.findUnique({
          where: {
            studentId_lessonId: {
              studentId: viewerUserId,
              lessonId: lesson.id,
            },
          },
        })
      : null;

    return {
      id: lesson.id,
      moduleId: lesson.moduleId,
      sectionId,
      title: lesson.title,
      type: lesson.type as LessonType,
      contentMarkdown: lesson.contentMarkdown,
      minioObjectKey: lesson.minioObjectKey,
      streamingUrl,
      streamingExpiresAt,
      mediaDurationSec: lesson.mediaDurationSec,
      requiredWatchPercent: lesson.requiredWatchPercent,
      minPassScore: lesson.minPassScore,
      quizSchemaJson: sanitizeQuizSchemaForRole(lesson.quizSchemaJson, viewerSectionRole),
      telemetry: telemetryRow
        ? {
            watchedSeconds: telemetryRow.watchedSeconds,
            maxPositionSec: telemetryRow.maxPositionSec,
            watchPercent: telemetryRow.watchPercent,
            bestQuizScore: telemetryRow.bestQuizScore,
            quizAttemptsCount: telemetryRow.quizAttemptsCount,
            completionStatus: telemetryRow.completionStatus as CompletionStatus,
            attendanceCredited: telemetryRow.attendanceCredited,
          }
        : isStudent
          ? {
              watchedSeconds: 0,
              maxPositionSec: 0,
              watchPercent: 0,
              bestQuizScore: null,
              quizAttemptsCount: 0,
              completionStatus: CompletionStatus.NOT_STARTED,
              attendanceCredited: false,
            }
          : null,
    };
  }

  async submitGrade(
    sectionId: string,
    submissionId: string,
    graderId: string,
    dto: SubmitSectionGradeDto,
    ipAddress?: string | null,
    userAgent?: string | null,
  ): Promise<GradeRecordResponseDto> {
    const submission = await this.prisma.submission.findUnique({
      where: { id: submissionId },
      include: {
        assignment: { select: { sectionId: true, maxScore: true } },
        attempts: { orderBy: { attemptNumber: 'desc' }, take: 1 },
        gradeRecord: true,
      },
    });

    if (!submission || submission.assignment.sectionId !== sectionId) {
      throw new NotFoundException('SUBMISSION_NOT_FOUND_IN_SECTION');
    }

    if (dto.rawScore > submission.assignment.maxScore) {
      throw new BadRequestException(
        `RAW_SCORE_EXCEEDS_MAX: rawScore (${dto.rawScore}) cannot exceed assignment maxScore (${submission.assignment.maxScore})`,
      );
    }

    const targetAttemptId = dto.attemptId ?? submission.attempts[0]?.id;
    if (!targetAttemptId) {
      throw new BadRequestException('NO_SUBMISSION_ATTEMPT_AVAILABLE_TO_GRADE');
    }

    const targetAttempt = await this.prisma.submissionAttempt.findUnique({
      where: { id: targetAttemptId },
      select: { id: true, submissionId: true, latePenalty: true },
    });
    if (!targetAttempt || targetAttempt.submissionId !== submissionId) {
      throw new BadRequestException('ATTEMPT_DOES_NOT_BELONG_TO_SUBMISSION');
    }

    const latePenaltyApplied = targetAttempt.latePenalty;
    const finalScore = Math.max(
      0,
      Number((dto.rawScore * (1 - latePenaltyApplied / 100)).toFixed(2)),
    );

    const beforeJson = submission.gradeRecord
      ? {
          rawScore: submission.gradeRecord.rawScore,
          finalScore: submission.gradeRecord.finalScore,
          isPublished: submission.gradeRecord.isPublished,
        }
      : null;

    const record = await this.prisma.$transaction(async (tx) => {
      const upserted = await tx.gradeRecord.upsert({
        where: { submissionId },
        create: {
          submissionId,
          attemptId: targetAttemptId,
          graderId,
          rawScore: dto.rawScore,
          latePenaltyApplied,
          finalScore,
          feedbackMarkdown: dto.feedbackMarkdown ?? null,
          isPublished: dto.isPublished ?? true,
        },
        update: {
          attemptId: targetAttemptId,
          graderId,
          rawScore: dto.rawScore,
          latePenaltyApplied,
          finalScore,
          feedbackMarkdown: dto.feedbackMarkdown ?? null,
          isPublished: dto.isPublished ?? true,
          gradedAt: new Date(),
        },
      });

      await tx.submission.update({
        where: { id: submissionId },
        data: { status: SubmissionStatus.GRADED },
      });

      await this.auditService.record(
        {
          actorId: graderId,
          actorRole: GlobalRole.TEACHER,
          action: 'GRADE_UPDATED',
          targetEntity: 'GradeRecord',
          targetId: upserted.id,
          beforeJson,
          afterJson: {
            submissionId,
            attemptId: targetAttemptId,
            rawScore: upserted.rawScore,
            latePenaltyApplied: upserted.latePenaltyApplied,
            finalScore: upserted.finalScore,
            isPublished: upserted.isPublished,
          },
          ipAddress: ipAddress ?? null,
          userAgent: userAgent ?? null,
        },
        tx,
      );

      return upserted;
    });

    return {
      id: record.id,
      submissionId: record.submissionId,
      attemptId: record.attemptId,
      graderId: record.graderId,
      rawScore: record.rawScore,
      latePenaltyApplied: record.latePenaltyApplied,
      peerReviewScoreAvg: record.peerReviewScoreAvg,
      finalScore: record.finalScore,
      feedbackMarkdown: record.feedbackMarkdown,
      rubricBreakdownJson: null,
      isPublished: record.isPublished,
      gradedAt: record.gradedAt.toISOString(),
      updatedAt: record.updatedAt.toISOString(),
    };
  }

  async createTicket(
    sectionId: string,
    studentId: string,
    dto: CreateSectionTicketDto,
  ): Promise<AcademicTicketResponseDto> {
    let previousScore: number | null = null;

    if (dto.type === TicketType.DEADLINE_EXTENSION) {
      if (!dto.assignmentId || !dto.requestedDueDate) {
        throw new BadRequestException(
          'DEADLINE_EXTENSION requires assignmentId and requestedDueDate',
        );
      }
      const asgn = await this.prisma.assignment.findUnique({
        where: { id: dto.assignmentId },
        select: { sectionId: true },
      });
      if (!asgn || asgn.sectionId !== sectionId) {
        throw new NotFoundException('ASSIGNMENT_NOT_FOUND_IN_SECTION');
      }
    }

    if (dto.type === TicketType.GRADE_APPEAL) {
      if (!dto.gradeRecordId) {
        throw new BadRequestException('GRADE_APPEAL requires gradeRecordId');
      }
      const gradeRecord = await this.prisma.gradeRecord.findUnique({
        where: { id: dto.gradeRecordId },
        include: {
          submission: {
            include: {
              assignment: { select: { sectionId: true } },
            },
          },
        },
      });
      if (
        !gradeRecord ||
        gradeRecord.submission.studentId !== studentId ||
        gradeRecord.submission.assignment.sectionId !== sectionId
      ) {
        throw new NotFoundException('GRADE_RECORD_NOT_FOUND_FOR_STUDENT');
      }

      const duplicateOpen = await this.prisma.academicTicket.findFirst({
        where: {
          gradeRecordId: dto.gradeRecordId,
          status: { in: [TicketStatus.PENDING_TEACHER, TicketStatus.ESCALATED_ADMIN] },
        },
        select: { id: true },
      });
      if (duplicateOpen) {
        throw new ConflictException('OPEN_GRADE_APPEAL_ALREADY_EXISTS');
      }
      previousScore = gradeRecord.finalScore;
    }

    const suffix = crypto.randomBytes(3).toString('hex').toUpperCase();
    const ticketCode = `TKT-${new Date().getUTCFullYear()}-${suffix}`;

    const created = await this.prisma.$transaction(async (tx) => {
      const ticket = await tx.academicTicket.create({
        data: {
          ticketCode,
          sectionId,
          studentId,
          assignmentId: dto.assignmentId ?? null,
          gradeRecordId: dto.gradeRecordId ?? null,
          type: dto.type,
          status: TicketStatus.PENDING_TEACHER,
          reasonMarkdown: dto.reasonMarkdown,
          requestedDueDate: dto.requestedDueDate ? new Date(dto.requestedDueDate) : null,
          evidenceMinioKey: dto.evidenceMinioKey ?? null,
          evidenceSha256: dto.evidenceSha256 ?? null,
          evidenceMimeType: dto.evidenceMimeType ?? null,
          previousScore,
        },
      });

      if (dto.type === TicketType.GRADE_APPEAL && dto.gradeRecordId) {
        const gr = await tx.gradeRecord.findUnique({
          where: { id: dto.gradeRecordId },
          select: { submissionId: true },
        });
        if (gr) {
          await tx.submission.update({
            where: { id: gr.submissionId },
            data: { status: SubmissionStatus.APPEALED },
          });
        }
      }

      return ticket;
    });

    await this.redisService.set(`ctx:map:ticketId:${created.id}`, sectionId, 600);

    return this.toTicketDto(created);
  }

  async listTickets(
    sectionId: string,
    viewerUserId: string,
    viewerRole: SectionRole,
  ): Promise<AcademicTicketResponseDto[]> {
    const tickets = await this.prisma.academicTicket.findMany({
      where: {
        sectionId,
        ...(viewerRole === SectionRole.STUDENT ? { studentId: viewerUserId } : {}),
      },
      orderBy: { createdAt: 'desc' },
    });

    return tickets.map((t) => this.toTicketDto(t));
  }

  async reviewTicket(
    sectionId: string,
    ticketId: string,
    teacherId: string,
    dto: ReviewSectionTicketDto,
    ipAddress?: string | null,
    userAgent?: string | null,
  ): Promise<AcademicTicketResponseDto> {
    const existing = await this.prisma.academicTicket.findUnique({
      where: { id: ticketId },
    });
    if (!existing || existing.sectionId !== sectionId) {
      throw new NotFoundException('TICKET_NOT_FOUND_IN_SECTION');
    }

    if (existing.status !== TicketStatus.PENDING_TEACHER) {
      throw new ConflictException(`Ticket is already in ${existing.status} status`);
    }

    const updated = await this.prisma.$transaction(async (tx) => {
      const nextTicket = await tx.academicTicket.update({
        where: { id: ticketId },
        data: {
          status: dto.status,
          teacherReviewerId: teacherId,
          resolutionNote: dto.resolutionNote,
          adjustedScore: dto.adjustedScore ?? existing.adjustedScore,
          resolvedAt:
            dto.status === TicketStatus.APPROVED || dto.status === TicketStatus.REJECTED
              ? new Date()
              : null,
        },
      });

      if (
        dto.status === TicketStatus.APPROVED &&
        existing.type === TicketType.DEADLINE_EXTENSION &&
        existing.assignmentId &&
        existing.requestedDueDate
      ) {
        await tx.submission.upsert({
          where: {
            assignmentId_studentId: {
              assignmentId: existing.assignmentId,
              studentId: existing.studentId,
            },
          },
          create: {
            assignmentId: existing.assignmentId,
            studentId: existing.studentId,
            effectiveDueDate: existing.requestedDueDate,
            status: SubmissionStatus.DRAFT,
          },
          update: {
            effectiveDueDate: existing.requestedDueDate,
          },
        });
      }

      if (existing.type === TicketType.GRADE_APPEAL && existing.gradeRecordId) {
        const gr = await tx.gradeRecord.findUnique({
          where: { id: existing.gradeRecordId },
          select: { id: true, submissionId: true, finalScore: true },
        });
        if (gr) {
          if (dto.status === TicketStatus.APPROVED && dto.adjustedScore !== undefined) {
            await tx.gradeRecord.update({
              where: { id: gr.id },
              data: { finalScore: dto.adjustedScore },
            });
            await tx.submission.update({
              where: { id: gr.submissionId },
              data: { status: SubmissionStatus.GRADED },
            });
          } else if (dto.status === TicketStatus.REJECTED) {
            await tx.submission.update({
              where: { id: gr.submissionId },
              data: { status: SubmissionStatus.GRADED },
            });
          }
        }
      }

      await this.auditService.record(
        {
          actorId: teacherId,
          actorRole: GlobalRole.TEACHER,
          action:
            dto.status === TicketStatus.ESCALATED_ADMIN
              ? 'TICKET_ESCALATED_ADMIN'
              : 'TICKET_REVIEWED_BY_TEACHER',
          targetEntity: 'AcademicTicket',
          targetId: ticketId,
          beforeJson: { status: existing.status, previousScore: existing.previousScore },
          afterJson: {
            status: nextTicket.status,
            resolutionNote: nextTicket.resolutionNote,
            adjustedScore: nextTicket.adjustedScore,
          },
          ipAddress: ipAddress ?? null,
          userAgent: userAgent ?? null,
        },
        tx,
      );

      return nextTicket;
    });

    return this.toTicketDto(updated);
  }

  private toUnlockRuleDto(rule: {
    id: string;
    sectionId: string;
    targetType: string;
    targetModuleId: string | null;
    targetLessonId: string | null;
    targetAssignmentId: string | null;
    sourceLessonId: string | null;
    ruleOperator: string;
    minWatchPercent: number | null;
    minQuizScore: number | null;
    conditionsJson: Prisma.JsonValue;
    createdAt: Date;
  }): UnlockRuleResponseDto {
    const parsedConditions: UnlockConditionNodeDto[] | null = Array.isArray(rule.conditionsJson)
      ? rule.conditionsJson
          .filter(
            (item): item is Prisma.JsonObject =>
              Boolean(item && typeof item === 'object' && !Array.isArray(item)),
          )
          .filter((rec) => typeof rec.sourceLessonId === 'string')
          .map((rec) => ({
            sourceLessonId: rec.sourceLessonId as string,
            ...(typeof rec.minWatchPercent === 'number'
              ? { minWatchPercent: rec.minWatchPercent }
              : {}),
            ...(typeof rec.minQuizScore === 'number' ? { minQuizScore: rec.minQuizScore } : {}),
          }))
      : null;

    return {
      id: rule.id,
      sectionId: rule.sectionId,
      targetType: rule.targetType as UnlockTargetType,
      targetModuleId: rule.targetModuleId,
      targetLessonId: rule.targetLessonId,
      targetAssignmentId: rule.targetAssignmentId,
      sourceLessonId: rule.sourceLessonId,
      ruleOperator: rule.ruleOperator as LogicOperator,
      minWatchPercent: rule.minWatchPercent,
      minQuizScore: rule.minQuizScore,
      conditionsJson: parsedConditions,
      createdAt: rule.createdAt.toISOString(),
    };
  }

  private toTicketDto(ticket: {
    id: string;
    ticketCode: string;
    sectionId: string;
    studentId: string;
    assignmentId: string | null;
    gradeRecordId: string | null;
    type: string;
    status: string;
    reasonMarkdown: string;
    requestedDueDate: Date | null;
    evidenceMinioKey: string | null;
    resolutionNote: string | null;
    previousScore: number | null;
    adjustedScore: number | null;
    createdAt: Date;
  }): AcademicTicketResponseDto {
    return {
      id: ticket.id,
      ticketCode: ticket.ticketCode,
      sectionId: ticket.sectionId,
      studentId: ticket.studentId,
      assignmentId: ticket.assignmentId,
      gradeRecordId: ticket.gradeRecordId,
      type: ticket.type as TicketType,
      status: ticket.status as TicketStatus,
      reasonMarkdown: ticket.reasonMarkdown,
      requestedDueDate: ticket.requestedDueDate?.toISOString() ?? null,
      evidenceMinioKey: ticket.evidenceMinioKey,
      resolutionNote: ticket.resolutionNote,
      previousScore: ticket.previousScore,
      adjustedScore: ticket.adjustedScore,
      createdAt: ticket.createdAt.toISOString(),
    };
  }
}
