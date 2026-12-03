import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  CompletionStatus,
  CurriculumUnlockTriggerReason,
  EnrollmentStatus,
  LessonType,
  SectionRole,
} from '@smart-lms/shared';
import { PrismaService } from '../../prisma';
import { QueuesProducerService } from '../../queues';
import { assertStudentTargetUnlocked } from '../curriculum/unlock-dag.evaluator';
import {
  HeartbeatTelemetryResponseDto,
  QuizAttemptResponseDto,
  RecordHeartbeatDto,
  SectionAttendanceMatrixResponseDto,
  StudentModuleProgressDto,
  StudentSectionAttendanceRowDto,
  SubmitQuizAttemptDto,
} from './dto/telemetry.dto';
import {
  calculateSectionAttendanceRate,
  evaluateLessonCompletionState,
  parseWatchedRangesJson,
  scoreQuizAttemptServerSide,
  validateAndMergeHeartbeatInterval,
} from './telemetry-calculators.util';

@Injectable()
export class TelemetryService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly queuesProducer: QueuesProducerService,
  ) {}

  async recordVideoHeartbeat(
    sectionId: string,
    lessonId: string,
    studentId: string,
    dto: RecordHeartbeatDto,
  ): Promise<HeartbeatTelemetryResponseDto> {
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

    if (!lesson || lesson.module.sectionId !== sectionId || !lesson.isPublished || !lesson.module.isPublished) {
      throw new NotFoundException('LESSON_NOT_FOUND_OR_UNPUBLISHED');
    }

    await assertStudentTargetUnlocked(this.prisma, {
      sectionId,
      studentId,
      targetType: 'LESSON',
      targetId: lesson.id,
      parentModuleId: lesson.moduleId,
    });

    const existingTelemetry = await this.prisma.learningTelemetry.findUnique({
      where: {
        studentId_lessonId: {
          studentId,
          lessonId,
        },
      },
    });

    const existingRanges = parseWatchedRangesJson(existingTelemetry?.watchedRangesJson);
    const merged = validateAndMergeHeartbeatInterval(
      existingRanges,
      existingTelemetry?.maxPositionSec ?? 0,
      {
        startSec: dto.startSec,
        endSec: dto.endSec,
        currentPosSec: dto.currentPosSec,
        playbackRate: dto.playbackRate ?? 1.0,
      },
      lesson.mediaDurationSec,
    );

    const nextWatchPercent = Math.max(existingTelemetry?.watchPercent ?? 0, merged.watchPercent);
    const bestQuizScore = existingTelemetry?.bestQuizScore ?? null;

    const completionEval = evaluateLessonCompletionState({
      lessonType: lesson.type as LessonType,
      requiredWatchPercent: lesson.requiredWatchPercent,
      minPassScore: lesson.minPassScore,
      hasMediaAsset: Boolean(lesson.minioObjectKey || lesson.mediaDurationSec),
      watchPercent: nextWatchPercent,
      bestQuizScore,
    });

    const nextAttendanceCredited =
      Boolean(existingTelemetry?.attendanceCredited) || completionEval.attendanceCredited;
    const nextCompletionStatus =
      existingTelemetry?.completionStatus === CompletionStatus.COMPLETED
        ? CompletionStatus.COMPLETED
        : completionEval.completionStatus;

    const now = new Date();

    const updatedTelemetry = await this.prisma.learningTelemetry.upsert({
      where: {
        studentId_lessonId: {
          studentId,
          lessonId,
        },
      },
      create: {
        studentId,
        sectionId,
        lessonId,
        watchedSeconds: merged.watchedSeconds,
        maxPositionSec: merged.maxPositionSec,
        watchPercent: nextWatchPercent,
        watchedRangesJson: merged.mergedRanges as unknown as Prisma.InputJsonArray,
        heartbeatCount: 1,
        completionStatus: nextCompletionStatus,
        attendanceCredited: nextAttendanceCredited,
        completedAt: nextCompletionStatus === CompletionStatus.COMPLETED ? now : null,
        lastHeartbeatAt: now,
      },
      update: {
        watchedSeconds: merged.watchedSeconds,
        maxPositionSec: merged.maxPositionSec,
        watchPercent: nextWatchPercent,
        watchedRangesJson: merged.mergedRanges as unknown as Prisma.InputJsonArray,
        heartbeatCount: { increment: 1 },
        completionStatus: nextCompletionStatus,
        attendanceCredited: nextAttendanceCredited,
        ...(nextCompletionStatus === CompletionStatus.COMPLETED && !existingTelemetry?.completedAt
          ? { completedAt: now }
          : {}),
        lastHeartbeatAt: now,
      },
    });

    const sectionAttendanceRate = await this.recomputeStudentSectionAttendance(
      sectionId,
      studentId,
    );

    if (nextWatchPercent >= lesson.requiredWatchPercent) {
      await this.queuesProducer
        .enqueueCurriculumUnlock({
          sectionId,
          studentId,
          triggerLessonId: lessonId,
          triggerReason: CurriculumUnlockTriggerReason.HEARTBEAT_THRESHOLD,
        })
        .catch(() => undefined);
    }

    return {
      lessonId,
      watchedSeconds: updatedTelemetry.watchedSeconds,
      maxPositionSec: updatedTelemetry.maxPositionSec,
      watchPercent: updatedTelemetry.watchPercent,
      heartbeatCount: updatedTelemetry.heartbeatCount,
      completionStatus: updatedTelemetry.completionStatus as CompletionStatus,
      attendanceCredited: updatedTelemetry.attendanceCredited,
      sectionAttendanceRate,
    };
  }

  async submitQuizAttempt(
    sectionId: string,
    lessonId: string,
    studentId: string,
    dto: SubmitQuizAttemptDto,
  ): Promise<QuizAttemptResponseDto> {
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

    if (!lesson || lesson.module.sectionId !== sectionId || !lesson.isPublished || !lesson.module.isPublished) {
      throw new NotFoundException('LESSON_NOT_FOUND_OR_UNPUBLISHED');
    }

    if (lesson.type !== LessonType.QUIZ && !lesson.quizSchemaJson) {
      throw new BadRequestException('LESSON_IS_NOT_A_QUIZ');
    }

    await assertStudentTargetUnlocked(this.prisma, {
      sectionId,
      studentId,
      targetType: 'LESSON',
      targetId: lesson.id,
      parentModuleId: lesson.moduleId,
    });

    const scored = scoreQuizAttemptServerSide(lesson.quizSchemaJson, dto.answers);

    const existingTelemetry = await this.prisma.learningTelemetry.findUnique({
      where: {
        studentId_lessonId: {
          studentId,
          lessonId,
        },
      },
    });

    const nextBestScore =
      existingTelemetry?.bestQuizScore !== null && existingTelemetry?.bestQuizScore !== undefined
        ? Math.max(existingTelemetry.bestQuizScore, scored.scorePercent)
        : scored.scorePercent;

    const currentWatchPercent = existingTelemetry?.watchPercent ?? 0;
    const effectiveMinPass = lesson.minPassScore ?? 70;
    const passed = scored.scorePercent >= effectiveMinPass;

    const completionEval = evaluateLessonCompletionState({
      lessonType: lesson.type as LessonType,
      requiredWatchPercent: lesson.requiredWatchPercent,
      minPassScore: effectiveMinPass,
      hasMediaAsset: Boolean(lesson.minioObjectKey || lesson.mediaDurationSec),
      watchPercent: currentWatchPercent,
      bestQuizScore: nextBestScore,
    });

    const nextAttendanceCredited =
      Boolean(existingTelemetry?.attendanceCredited) || completionEval.attendanceCredited;
    const nextCompletionStatus =
      existingTelemetry?.completionStatus === CompletionStatus.COMPLETED
        ? CompletionStatus.COMPLETED
        : completionEval.completionStatus;

    const now = new Date();

    const updated = await this.prisma.learningTelemetry.upsert({
      where: {
        studentId_lessonId: {
          studentId,
          lessonId,
        },
      },
      create: {
        studentId,
        sectionId,
        lessonId,
        quizAttemptsCount: 1,
        bestQuizScore: nextBestScore,
        completionStatus: nextCompletionStatus,
        attendanceCredited: nextAttendanceCredited,
        completedAt: nextCompletionStatus === CompletionStatus.COMPLETED ? now : null,
        lastHeartbeatAt: now,
      },
      update: {
        quizAttemptsCount: { increment: 1 },
        bestQuizScore: nextBestScore,
        completionStatus: nextCompletionStatus,
        attendanceCredited: nextAttendanceCredited,
        ...(nextCompletionStatus === CompletionStatus.COMPLETED && !existingTelemetry?.completedAt
          ? { completedAt: now }
          : {}),
        lastHeartbeatAt: now,
      },
    });

    const sectionAttendanceRate = await this.recomputeStudentSectionAttendance(
      sectionId,
      studentId,
    );

    if (passed || nextBestScore >= effectiveMinPass) {
      await this.queuesProducer
        .enqueueCurriculumUnlock({
          sectionId,
          studentId,
          triggerLessonId: lessonId,
          triggerReason: CurriculumUnlockTriggerReason.QUIZ_PASSED,
        })
        .catch(() => undefined);
    }

    return {
      lessonId,
      attemptScorePercent: scored.scorePercent,
      bestQuizScore: nextBestScore,
      passed,
      minPassScore: lesson.minPassScore,
      quizAttemptsCount: updated.quizAttemptsCount,
      completionStatus: updated.completionStatus as CompletionStatus,
      attendanceCredited: updated.attendanceCredited,
      sectionAttendanceRate,
      breakdown: scored.breakdown,
    };
  }

  async getSectionAttendanceMatrix(
    sectionId: string,
    viewerUserId: string,
    viewerSectionRole: SectionRole,
  ): Promise<SectionAttendanceMatrixResponseDto> {
    const isStudent = viewerSectionRole === SectionRole.STUDENT;

    const section = await this.prisma.courseSection.findUnique({
      where: { id: sectionId },
      select: {
        id: true,
        sectionCode: true,
        atRiskThresholdDays: true,
        modules: {
          where: { isPublished: true },
          orderBy: { orderIndex: 'asc' },
          select: {
            id: true,
            title: true,
            lessons: {
              where: { isPublished: true },
              select: { id: true },
            },
          },
        },
        assignments: {
          where: { isPublished: true },
          select: {
            id: true,
            title: true,
            dueDate: true,
          },
        },
      },
    });

    if (!section) {
      throw new NotFoundException('COURSE_SECTION_NOT_FOUND');
    }

    const publishedLessonIds = new Set<string>();
    for (const mod of section.modules) {
      for (const l of mod.lessons) {
        publishedLessonIds.add(l.id);
      }
    }
    const totalPublishedLessons = publishedLessonIds.size;

    const [enrollments, telemetryRows, upcomingSubmissions] = await Promise.all([
      this.prisma.courseEnrollment.findMany({
        where: {
          sectionId,
          sectionRole: SectionRole.STUDENT,
          enrollmentStatus: EnrollmentStatus.ACTIVE,
          ...(isStudent ? { userId: viewerUserId } : {}),
        },
        include: {
          user: {
            select: {
              id: true,
              fullName: true,
              email: true,
              institutionalCode: true,
            },
          },
        },
        orderBy: { user: { fullName: 'asc' } },
      }),
      this.prisma.learningTelemetry.findMany({
        where: {
          sectionId,
          ...(isStudent ? { studentId: viewerUserId } : {}),
        },
        select: {
          studentId: true,
          lessonId: true,
          watchedSeconds: true,
          attendanceCredited: true,
          lastHeartbeatAt: true,
        },
      }),
      this.prisma.submission.findMany({
        where: {
          assignment: { sectionId, isPublished: true },
          ...(isStudent ? { studentId: viewerUserId } : {}),
        },
        select: {
          assignmentId: true,
          studentId: true,
          latestAttemptNumber: true,
          effectiveDueDate: true,
        },
      }),
    ]);

    const telemetryByStudent = new Map<
      string,
      Array<{
        lessonId: string;
        watchedSeconds: number;
        attendanceCredited: boolean;
        lastHeartbeatAt: Date;
      }>
    >();
    for (const row of telemetryRows) {
      let arr = telemetryByStudent.get(row.studentId);
      if (!arr) {
        arr = [];
        telemetryByStudent.set(row.studentId, arr);
      }
      arr.push(row);
    }

    const submissionLookup = new Map<string, { latestAttemptNumber: number; effectiveDueDate: Date | null }>();
    for (const sub of upcomingSubmissions) {
      submissionLookup.set(`${sub.studentId}:${sub.assignmentId}`, {
        latestAttemptNumber: sub.latestAttemptNumber,
        effectiveDueDate: sub.effectiveDueDate,
      });
    }

    const nowMs = Date.now();
    const inactivityThresholdMs = section.atRiskThresholdDays * 86_400_000;
    let atRiskCount = 0;

    const studentRows: StudentSectionAttendanceRowDto[] = enrollments.map((enroll) => {
      const stuTelemetry = telemetryByStudent.get(enroll.userId) ?? [];
      const creditedLessonSet = new Set<string>();
      let totalWatchedSeconds = 0;
      let latestHeartbeatMs: number | null = null;

      for (const item of stuTelemetry) {
        totalWatchedSeconds += item.watchedSeconds;
        if (item.attendanceCredited && publishedLessonIds.has(item.lessonId)) {
          creditedLessonSet.add(item.lessonId);
        }
        const hbMs = item.lastHeartbeatAt.getTime();
        if (latestHeartbeatMs === null || hbMs > latestHeartbeatMs) {
          latestHeartbeatMs = hbMs;
        }
      }

      const computedRate = calculateSectionAttendanceRate(
        totalPublishedLessons,
        creditedLessonSet.size,
      );

      const atRiskReasons: string[] = [];
      const referenceActiveMs = latestHeartbeatMs ?? enroll.enrolledAt.getTime();
      if (nowMs - referenceActiveMs >= inactivityThresholdMs) {
        atRiskReasons.push(`Inactive >= ${section.atRiskThresholdDays} days`);
      }

      for (const asgn of section.assignments) {
        const subEntry = submissionLookup.get(`${enroll.userId}:${asgn.id}`);
        if (subEntry && subEntry.latestAttemptNumber > 0) {
          continue;
        }
        const dueMs = (subEntry?.effectiveDueDate ?? asgn.dueDate).getTime();
        const remainingMs = dueMs - nowMs;
        if (remainingMs > 0 && remainingMs <= 86_400_000) {
          atRiskReasons.push(`Unsubmitted deadline < 24h: ${asgn.title}`);
        }
      }

      const atRisk = atRiskReasons.length > 0;
      if (atRisk) {
        atRiskCount += 1;
      }

      const moduleProgress: StudentModuleProgressDto[] = section.modules.map((mod) => ({
        moduleId: mod.id,
        moduleTitle: mod.title,
        completedLessons: mod.lessons.filter((l) => creditedLessonSet.has(l.id)).length,
        totalLessons: mod.lessons.length,
      }));

      return {
        studentId: enroll.user.id,
        fullName: enroll.user.fullName,
        email: enroll.user.email,
        institutionalCode: enroll.user.institutionalCode,
        attendanceRate: totalPublishedLessons > 0 ? computedRate : enroll.attendanceRate,
        creditedLessonsCount: creditedLessonSet.size,
        totalPublishedLessons,
        totalWatchedSeconds,
        lastActiveAt: latestHeartbeatMs !== null ? new Date(latestHeartbeatMs).toISOString() : null,
        atRisk,
        atRiskReasons,
        moduleProgress,
      };
    });

    return {
      sectionId: section.id,
      sectionCode: section.sectionCode,
      totalPublishedLessons,
      atRiskCount,
      students: studentRows,
    };
  }

  private async recomputeStudentSectionAttendance(
    sectionId: string,
    studentId: string,
  ): Promise<number> {
    const [publishedLessons, creditedTelemetry] = await Promise.all([
      this.prisma.lesson.findMany({
        where: {
          isPublished: true,
          module: {
            sectionId,
            isPublished: true,
          },
        },
        select: { id: true },
      }),
      this.prisma.learningTelemetry.findMany({
        where: {
          sectionId,
          studentId,
          attendanceCredited: true,
        },
        select: { lessonId: true },
      }),
    ]);

    const publishedSet = new Set(publishedLessons.map((l) => l.id));
    let creditedCount = 0;
    for (const row of creditedTelemetry) {
      if (publishedSet.has(row.lessonId)) {
        creditedCount += 1;
      }
    }

    const attendanceRate = calculateSectionAttendanceRate(publishedSet.size, creditedCount);

    await this.prisma.courseEnrollment.updateMany({
      where: {
        sectionId,
        userId: studentId,
        enrollmentStatus: EnrollmentStatus.ACTIVE,
      },
      data: { attendanceRate },
    });

    return attendanceRate;
  }
}
