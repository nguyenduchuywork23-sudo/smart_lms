import { BadRequestException, ConflictException } from '@nestjs/common';
import { TicketStatus, TicketType } from '@smart-lms/shared';
import { AuditService, RedisService } from '../../common';
import { PrismaService } from '../../prisma';
import { StorageService } from '../storage/storage.service';
import {
  calculateRequestedExtensionDays,
  resolveInstructorMaxExtensionDays,
  TicketsService,
} from './tickets.service';

describe('TicketsService (US-028 Deadline Extension & US-029 Grade Appeal Workflows)', () => {
  it('enforces instructor maxExtensionDays ceiling and rejects over-ceiling approvals until escalated', async () => {
    expect(resolveInstructorMaxExtensionDays({ maxExtensionDays: 5 })).toBe(5);
    expect(resolveInstructorMaxExtensionDays({})).toBe(7);
    expect(
      calculateRequestedExtensionDays(
        new Date('2026-10-01T00:00:00Z'),
        new Date('2026-10-11T00:00:00Z'),
      ),
    ).toBe(10);

    const mockPrisma = {
      academicTicket: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'tkt-1',
          sectionId: 'sec-1',
          studentId: 'stu-1',
          assignmentId: 'asgn-1',
          type: TicketType.DEADLINE_EXTENSION,
          status: TicketStatus.PENDING_TEACHER,
          requestedDueDate: new Date('2026-10-12T00:00:00Z'), // 11 days > 7 day limit
          section: { term: { gradingPolicyJson: { maxExtensionDays: 7 } } },
          assignment: { id: 'asgn-1', dueDate: new Date('2026-10-01T00:00:00Z'), maxScore: 100 },
          gradeRecord: null,
        }),
      },
    } as unknown as PrismaService;

    const service = new TicketsService(
      mockPrisma,
      {} as unknown as RedisService,
      {} as unknown as AuditService,
      {} as unknown as StorageService,
    );

    await expect(
      service.reviewTicket('sec-1', 'tkt-1', 'teacher-1', {
        status: 'APPROVED',
        resolutionNote: 'Trying direct approval of 11-day extension',
      }),
    ).rejects.toThrow(BadRequestException);
  });

  it('prevents duplicate open GRADE_APPEAL tickets (409) and validates adjustedScore bounds', async () => {
    const mockPrismaDuplicate = {
      gradeRecord: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'gr-1',
          finalScore: 72,
          isPublished: true,
          submission: {
            studentId: 'stu-1',
            assignment: { id: 'asgn-1', sectionId: 'sec-1' },
          },
        }),
      },
      academicTicket: {
        findFirst: jest.fn().mockResolvedValue({ id: 'existing-open-tkt' }),
      },
    } as unknown as PrismaService;

    const dupService = new TicketsService(
      mockPrismaDuplicate,
      {} as unknown as RedisService,
      {} as unknown as AuditService,
      {} as unknown as StorageService,
    );

    await expect(
      dupService.createTicket('sec-1', 'stu-1', {
        type: TicketType.GRADE_APPEAL,
        gradeRecordId: 'gr-1',
        reasonMarkdown: 'Requesting rubric re-evaluation on Criterion 2.',
      }),
    ).rejects.toThrow(ConflictException);

    // Out-of-bounds adjustedScore > maxScore (100) rejected on approval
    const mockPrismaBounds = {
      academicTicket: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'tkt-appeal',
          sectionId: 'sec-1',
          studentId: 'stu-1',
          gradeRecordId: 'gr-1',
          type: TicketType.GRADE_APPEAL,
          status: TicketStatus.PENDING_TEACHER,
          previousScore: 72,
          section: { term: { gradingPolicyJson: {} } },
          assignment: { maxScore: 100 },
          gradeRecord: {
            id: 'gr-1',
            submission: { assignment: { maxScore: 100 } },
          },
        }),
      },
    } as unknown as PrismaService;

    const boundsService = new TicketsService(
      mockPrismaBounds,
      {} as unknown as RedisService,
      {} as unknown as AuditService,
      {} as unknown as StorageService,
    );

    await expect(
      boundsService.reviewTicket('sec-1', 'tkt-appeal', 'teacher-1', {
        status: 'APPROVED',
        resolutionNote: 'Adjusting score',
        adjustedScore: 120,
      }),
    ).rejects.toThrow(BadRequestException);
  });
});
