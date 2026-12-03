import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Job } from 'bullmq';
import {
  EnrollmentStatus,
  SectionRole,
  TelemetryRollupJobPayload,
  TelemetryRollupJobPayloadSchema,
  TelemetryRollupJobResult,
} from '@smart-lms/shared';
import { PrismaService } from '../../prisma';
import {
  LMS_BULLMQ_CONFIG_KEY,
  QUEUE_CONCURRENCY,
  QUEUE_NAMES,
} from '../queues.constants';

interface SyntheticProbePayload {
  readonly healthProbe?: boolean;
  readonly testProbe?: boolean;
  readonly simulateFailure?: boolean;
  readonly failOnFirstAttempt?: boolean;
}

@Processor(
  { name: QUEUE_NAMES.TELEMETRY_ROLLUP, configKey: LMS_BULLMQ_CONFIG_KEY },
  { concurrency: QUEUE_CONCURRENCY[QUEUE_NAMES.TELEMETRY_ROLLUP] },
)
export class TelemetryRollupProcessor extends WorkerHost {
  constructor(private readonly prisma: PrismaService) {
    super();
  }

  async process(
    job: Job<TelemetryRollupJobPayload | SyntheticProbePayload>,
  ): Promise<TelemetryRollupJobResult | { readonly probe: string }> {
    const startedAt = Date.now();
    const rawData = (job.data ?? {}) as Record<string, unknown>;

    if (rawData.simulateFailure === true) {
      throw new Error('Simulated telemetry-rollup failure');
    }
    if (rawData.failOnFirstAttempt === true && job.attemptsMade < 1) {
      throw new Error('Simulated transient telemetry-rollup failure');
    }
    if (
      job.name === 'health-probe' ||
      rawData.healthProbe === true ||
      rawData.testProbe === true
    ) {
      return { probe: 'ok' };
    }

    const payload = TelemetryRollupJobPayloadSchema.parse(job.data);

    const enrollments = await this.prisma.courseEnrollment.findMany({
      where: {
        sectionRole: SectionRole.STUDENT,
        enrollmentStatus: EnrollmentStatus.ACTIVE,
        ...(payload.sectionId ? { sectionId: payload.sectionId } : {}),
        ...(payload.studentId ? { userId: payload.studentId } : {}),
      },
      select: {
        id: true,
        sectionId: true,
        userId: true,
        attendanceRate: true,
      },
    });

    if (enrollments.length === 0) {
      return {
        processedEnrollments: 0,
        updatedAttendanceCount: 0,
        durationMs: Math.max(0, Date.now() - startedAt),
      };
    }

    const uniqueSectionIds = Array.from(new Set(enrollments.map((e) => e.sectionId)));
    const lessons = await this.prisma.lesson.findMany({
      where: {
        isPublished: true,
        module: {
          isPublished: true,
          sectionId: { in: uniqueSectionIds },
        },
      },
      select: {
        id: true,
        module: { select: { sectionId: true } },
      },
    });

    const sectionLessonMap = new Map<string, Set<string>>();
    for (const lesson of lessons) {
      const secId = lesson.module.sectionId;
      let set = sectionLessonMap.get(secId);
      if (!set) {
        set = new Set<string>();
        sectionLessonMap.set(secId, set);
      }
      set.add(lesson.id);
    }

    const creditedRows = await this.prisma.learningTelemetry.findMany({
      where: {
        sectionId: { in: uniqueSectionIds },
        attendanceCredited: true,
        ...(payload.studentId ? { studentId: payload.studentId } : {}),
      },
      select: {
        sectionId: true,
        studentId: true,
        lessonId: true,
      },
    });

    const studentCreditedCount = new Map<string, number>();
    for (const row of creditedRows) {
      const validSet = sectionLessonMap.get(row.sectionId);
      if (validSet && validSet.has(row.lessonId)) {
        const key = `${row.sectionId}:${row.studentId}`;
        studentCreditedCount.set(key, (studentCreditedCount.get(key) ?? 0) + 1);
      }
    }

    let updatedAttendanceCount = 0;
    for (const enrollment of enrollments) {
      const totalLessons = sectionLessonMap.get(enrollment.sectionId)?.size ?? 0;
      const credited =
        studentCreditedCount.get(`${enrollment.sectionId}:${enrollment.userId}`) ?? 0;
      const nextRate =
        totalLessons > 0 ? Number(Math.min(100, (credited / totalLessons) * 100).toFixed(2)) : 0;

      if (Math.abs(nextRate - enrollment.attendanceRate) >= 0.01) {
        await this.prisma.courseEnrollment.update({
          where: { id: enrollment.id },
          data: { attendanceRate: nextRate },
        });
        updatedAttendanceCount += 1;
      }
    }

    return {
      processedEnrollments: enrollments.length,
      updatedAttendanceCount,
      durationMs: Math.max(0, Date.now() - startedAt),
    };
  }
}
