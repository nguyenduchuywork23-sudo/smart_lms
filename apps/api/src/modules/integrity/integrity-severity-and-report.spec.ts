import { IntegrityEventType, RiskSeverity } from '@smart-lms/shared';
import { PrismaService } from '../../prisma';
import { StorageService } from '../storage/storage.service';
import {
  aggregateProctoringSessions,
  calculateIntegrityRiskSeverity,
} from './integrity-calculators.util';
import { IntegrityService } from './integrity.service';

describe('IntegrityModule (US-031 Severity Escalation & US-032 Proctoring Risk Timeline)', () => {
  it('escalates RiskSeverity accurately across TAB_BLUR, FULLSCREEN_EXIT, WEBCAM_MISSING, and IP_CHANGE', () => {
    expect(
      calculateIntegrityRiskSeverity({
        eventType: IntegrityEventType.TAB_BLUR,
        tabSwitchCount: 1,
      }),
    ).toBe(RiskSeverity.LOW);

    expect(
      calculateIntegrityRiskSeverity({
        eventType: IntegrityEventType.VISIBILITY_HIDDEN,
        tabSwitchCount: 2,
      }),
    ).toBe(RiskSeverity.MEDIUM);

    expect(
      calculateIntegrityRiskSeverity({
        eventType: IntegrityEventType.FULLSCREEN_EXIT,
        tabSwitchCount: 1,
      }),
    ).toBe(RiskSeverity.MEDIUM);

    expect(
      calculateIntegrityRiskSeverity({
        eventType: IntegrityEventType.TAB_BLUR,
        tabSwitchCount: 3,
      }),
    ).toBe(RiskSeverity.HIGH);

    expect(
      calculateIntegrityRiskSeverity({
        eventType: IntegrityEventType.WEBCAM_MISSING,
        tabSwitchCount: 0,
      }),
    ).toBe(RiskSeverity.HIGH);

    expect(
      calculateIntegrityRiskSeverity({
        eventType: IntegrityEventType.TAB_BLUR,
        tabSwitchCount: 5,
      }),
    ).toBe(RiskSeverity.CRITICAL);

    expect(
      calculateIntegrityRiskSeverity({
        eventType: IntegrityEventType.IP_CHANGE,
        tabSwitchCount: 0,
      }),
    ).toBe(RiskSeverity.CRITICAL);
  });

  it('groups proctored sessions, ranks by peak severity & tabSwitchCount, filters by severity, and signs 300s snapshot URLs', async () => {
    const rawEvents = [
      {
        id: 'ev-low',
        studentId: 'stu-1',
        studentName: 'Student One',
        studentEmail: 'student1@lms.edu',
        institutionalCode: 'STU-1',
        lessonId: 'lesson-quiz',
        assignmentId: null,
        sessionToken: 'sess-low',
        eventType: IntegrityEventType.WEBCAM_SNAPSHOT,
        tabSwitchCount: 0,
        snapshotMinioKey: 'sec-1/proctoring/stu-1/frame1.webp',
        snapshotSha256: 'a'.repeat(64),
        severity: RiskSeverity.LOW,
        ipAddress: '127.0.0.1',
        occurredAt: new Date('2026-11-10T09:00:00Z'),
      },
      {
        id: 'ev-high-1',
        studentId: 'stu-2',
        studentName: 'Student Two',
        studentEmail: 'student2@lms.edu',
        institutionalCode: 'STU-2',
        lessonId: 'lesson-quiz',
        assignmentId: null,
        sessionToken: 'sess-high',
        eventType: IntegrityEventType.TAB_BLUR,
        tabSwitchCount: 4,
        snapshotMinioKey: 'sec-1/proctoring/stu-2/frame2.webp',
        snapshotSha256: 'b'.repeat(64),
        severity: RiskSeverity.HIGH,
        ipAddress: '127.0.0.1',
        occurredAt: new Date('2026-11-10T09:05:00Z'),
      },
    ];

    const rankedAll = aggregateProctoringSessions(rawEvents);
    expect(rankedAll).toHaveLength(2);
    expect(rankedAll[0]?.sessionToken).toBe('sess-high');
    expect(rankedAll[0]?.peakSeverity).toBe(RiskSeverity.HIGH);

    const mockPrisma = {
      examIntegrityLog: {
        findMany: jest.fn().mockResolvedValue(
          rawEvents.map((ev) => ({
            ...ev,
            student: {
              fullName: ev.studentName,
              email: ev.studentEmail,
              institutionalCode: ev.institutionalCode,
            },
          })),
        ),
      },
    } as unknown as PrismaService;

    const presignSpy = jest.fn().mockResolvedValue({
      downloadUrl: 'http://localhost:9000/lms-proctoring/signed-frame?X-Amz-Expires=300',
    });
    const mockStorage = {
      createPresignedDownloadUrl: presignSpy,
    } as unknown as StorageService;

    const service = new IntegrityService(mockPrisma, mockStorage);
    const filteredReport = await service.getSectionIntegrityReports('sec-1', {
      severity: RiskSeverity.HIGH,
    });

    expect(filteredReport.totalSessions).toBe(1);
    expect(filteredReport.sessions[0]?.studentId).toBe('stu-2');
    expect(filteredReport.sessions[0]?.events[0]?.snapshotDownloadUrl).toContain('X-Amz-Expires=300');
    expect(presignSpy).toHaveBeenCalledWith(
      'lms-proctoring',
      'sec-1/proctoring/stu-2/frame2.webp',
      300,
    );
  });

  it('sorts tied severity sessions by maxTabSwitchCount then lastEventAt', () => {
    const base = {
      studentName: 'Test',
      studentEmail: 't@lms.edu',
      institutionalCode: 'S',
      lessonId: 'l-1',
      assignmentId: null,
      eventType: IntegrityEventType.TAB_BLUR,
      snapshotMinioKey: null,
      snapshotSha256: null,
      severity: RiskSeverity.HIGH,
      ipAddress: '127.0.0.1',
    };
    const res = aggregateProctoringSessions([
      {
        ...base,
        id: 'e1',
        studentId: 's1',
        sessionToken: 'tok-1',
        tabSwitchCount: 3,
        occurredAt: new Date('2026-11-10T10:00:00Z'),
      },
      {
        ...base,
        id: 'e1b',
        studentId: 's1',
        sessionToken: 'tok-1',
        tabSwitchCount: 2,
        occurredAt: new Date('2026-11-10T09:50:00Z'),
      },
      {
        ...base,
        id: 'e2',
        studentId: 's2',
        sessionToken: 'tok-2',
        tabSwitchCount: 4,
        occurredAt: new Date('2026-11-10T09:00:00Z'),
      },
      {
        ...base,
        id: 'e3',
        studentId: 's3',
        sessionToken: 'tok-3',
        tabSwitchCount: 3,
        occurredAt: new Date('2026-11-10T11:00:00Z'),
      },
    ]);
    expect(res.map((s) => s.sessionToken)).toEqual(['tok-2', 'tok-3', 'tok-1']);
    expect(aggregateProctoringSessions(
      [
        {
          ...base,
          id: 'e4',
          studentId: 's4',
          sessionToken: 'tok-4',
          tabSwitchCount: 1,
          severity: RiskSeverity.LOW,
          occurredAt: new Date('2026-11-10T11:00:00Z'),
        },
      ],
      RiskSeverity.CRITICAL,
    )).toEqual([]);
  });
});
