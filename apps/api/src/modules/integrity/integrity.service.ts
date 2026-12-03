import { BadRequestException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  IntegrityEventType,
  LMS_MINIO_BUCKETS,
  RiskSeverity,
} from '@smart-lms/shared';
import { PrismaService } from '../../prisma';
import { StorageService } from '../storage/storage.service';
import {
  IntegrityEventRecordedResponseDto,
  IntegrityReportsQueryDto,
  IntegritySectionReportsResponseDto,
  IntegritySessionReportDto,
  IntegrityTimelineEventDto,
  RecordIntegrityEventDto,
} from './dto/integrity.dto';
import {
  aggregateProctoringSessions,
  calculateIntegrityRiskSeverity,
} from './integrity-calculators.util';

@Injectable()
export class IntegrityService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storageService: StorageService,
  ) {}

  async recordIntegrityEvent(
    sectionId: string,
    studentId: string,
    dto: RecordIntegrityEventDto,
    ipAddress?: string | null,
    userAgent?: string | null,
  ): Promise<IntegrityEventRecordedResponseDto> {
    if (dto.lessonId) {
      const lesson = await this.prisma.lesson.findUnique({
        where: { id: dto.lessonId },
        select: { module: { select: { sectionId: true } } },
      });
      if (!lesson || lesson.module.sectionId !== sectionId) {
        throw new BadRequestException('LESSON_NOT_IN_SECTION');
      }
    }

    if (dto.assignmentId) {
      const asgn = await this.prisma.assignment.findUnique({
        where: { id: dto.assignmentId },
        select: { sectionId: true },
      });
      if (!asgn || asgn.sectionId !== sectionId) {
        throw new BadRequestException('ASSIGNMENT_NOT_IN_SECTION');
      }
    }

    const previousLatest = await this.prisma.examIntegrityLog.findFirst({
      where: {
        sectionId,
        studentId,
        sessionToken: dto.sessionToken.trim(),
      },
      orderBy: { occurredAt: 'desc' },
      select: {
        tabSwitchCount: true,
        ipAddress: true,
      },
    });

    const isSwitchEvent =
      dto.eventType === IntegrityEventType.TAB_BLUR ||
      dto.eventType === IntegrityEventType.VISIBILITY_HIDDEN ||
      dto.eventType === IntegrityEventType.FULLSCREEN_EXIT;

    const prevCount = previousLatest?.tabSwitchCount ?? 0;
    const effectiveTabSwitchCount =
      dto.tabSwitchCount !== undefined && dto.tabSwitchCount > 0
        ? Math.max(prevCount, dto.tabSwitchCount)
        : isSwitchEvent
          ? prevCount + 1
          : prevCount;

    let effectiveEventType = dto.eventType;
    if (
      previousLatest?.ipAddress &&
      ipAddress &&
      previousLatest.ipAddress !== ipAddress &&
      dto.eventType !== IntegrityEventType.IP_CHANGE
    ) {
      effectiveEventType = IntegrityEventType.IP_CHANGE;
    }

    const severity = calculateIntegrityRiskSeverity({
      eventType: effectiveEventType,
      tabSwitchCount: effectiveTabSwitchCount,
    });

    const created = await this.prisma.examIntegrityLog.create({
      data: {
        studentId,
        sectionId,
        lessonId: dto.lessonId ?? null,
        assignmentId: dto.assignmentId ?? null,
        sessionToken: dto.sessionToken.trim(),
        eventType: effectiveEventType,
        tabSwitchCount: effectiveTabSwitchCount,
        snapshotMinioKey: dto.snapshotMinioKey ?? null,
        snapshotSha256: dto.snapshotSha256?.toLowerCase() ?? null,
        metadataJson: dto.metadataJson
          ? (dto.metadataJson as Prisma.InputJsonObject)
          : Prisma.JsonNull,
        ipAddress: ipAddress ?? null,
        userAgent: userAgent ?? null,
        severity,
      },
    });

    return {
      id: created.id,
      sessionToken: created.sessionToken,
      eventType: created.eventType as IntegrityEventType,
      tabSwitchCount: created.tabSwitchCount,
      severity: created.severity as RiskSeverity,
      occurredAt: created.occurredAt.toISOString(),
    };
  }

  async getSectionIntegrityReports(
    sectionId: string,
    query: IntegrityReportsQueryDto,
  ): Promise<IntegritySectionReportsResponseDto> {
    const rawLogs = await this.prisma.examIntegrityLog.findMany({
      where: {
        sectionId,
        ...(query.lessonId ? { lessonId: query.lessonId } : {}),
        ...(query.assignmentId ? { assignmentId: query.assignmentId } : {}),
      },
      include: {
        student: {
          select: {
            fullName: true,
            email: true,
            institutionalCode: true,
          },
        },
      },
      orderBy: { occurredAt: 'asc' },
    });

    const aggregated = aggregateProctoringSessions(
      rawLogs.map((l) => ({
        id: l.id,
        studentId: l.studentId,
        studentName: l.student.fullName,
        studentEmail: l.student.email,
        institutionalCode: l.student.institutionalCode,
        lessonId: l.lessonId,
        assignmentId: l.assignmentId,
        sessionToken: l.sessionToken,
        eventType: l.eventType as IntegrityEventType,
        tabSwitchCount: l.tabSwitchCount,
        snapshotMinioKey: l.snapshotMinioKey,
        snapshotSha256: l.snapshotSha256,
        severity: l.severity as RiskSeverity,
        ipAddress: l.ipAddress,
        occurredAt: l.occurredAt,
      })),
      query.severity,
    );

    const sessionsWithSignedSnapshots: IntegritySessionReportDto[] = await Promise.all(
      aggregated.map(async (session) => {
        const eventsWithUrls: IntegrityTimelineEventDto[] = await Promise.all(
          session.events.map(async (ev) => {
            let snapshotDownloadUrl: string | null = null;
            if (ev.snapshotMinioKey) {
              const signed = await this.storageService
                .createPresignedDownloadUrl(
                  LMS_MINIO_BUCKETS.PROCTORING,
                  ev.snapshotMinioKey,
                  300,
                )
                .catch(() => null);
              snapshotDownloadUrl = signed?.downloadUrl ?? null;
            }
            return {
              id: ev.id,
              eventType: ev.eventType,
              tabSwitchCount: ev.tabSwitchCount,
              severity: ev.severity,
              snapshotMinioKey: ev.snapshotMinioKey,
              snapshotSha256: ev.snapshotSha256,
              snapshotDownloadUrl,
              ipAddress: ev.ipAddress,
              occurredAt: ev.occurredAt.toISOString(),
            };
          }),
        );

        return {
          sessionToken: session.sessionToken,
          studentId: session.studentId,
          studentName: session.studentName,
          studentEmail: session.studentEmail,
          institutionalCode: session.institutionalCode,
          lessonId: session.lessonId,
          assignmentId: session.assignmentId,
          peakSeverity: session.peakSeverity,
          maxTabSwitchCount: session.maxTabSwitchCount,
          eventCount: session.eventCount,
          snapshotCount: session.snapshotCount,
          startedAt: session.startedAt,
          lastEventAt: session.lastEventAt,
          events: eventsWithUrls,
        };
      }),
    );

    const highOrCriticalCount = sessionsWithSignedSnapshots.filter(
      (s) => s.peakSeverity === RiskSeverity.HIGH || s.peakSeverity === RiskSeverity.CRITICAL,
    ).length;

    return {
      sectionId,
      totalSessions: sessionsWithSignedSnapshots.length,
      highOrCriticalCount,
      sessions: sessionsWithSignedSnapshots,
    };
  }
}
