import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import {
  GlobalRole as PrismaGlobalRole,
  TicketStatus as PrismaTicketStatus,
  TicketType as PrismaTicketType,
} from '@prisma/client';
import { AuthTokenScope, GlobalRole, SectionRole, TicketStatus } from '@smart-lms/shared';
import { AuditService, AuthenticatedUser, RedisService } from '../../common';
import { PrismaService } from '../../prisma';
import {
  AcademicCatalogService,
  deriveSectionGiteaOrgName,
} from './academic-catalog.service';
import { AdminTicketOverrideService } from './admin-ticket-override.service';
import { parseAndValidateCohortCsv } from './csv-import.parser';
import { EnrollmentService } from './enrollment.service';

describe('Admin Domain Services (Catalog, CSV Cohort Parser, Enrollments & Ticket Override)', () => {
  const adminActor: AuthenticatedUser = {
    id: 'adm-1',
    sub: 'adm-1',
    email: 'admin@lms.edu',
    role: GlobalRole.ADMIN,
    tfaEnabled: true,
    tfaVerified: true,
    sessionId: 's1',
    jti: 'j1',
    scope: AuthTokenScope.FULL,
  };

  it('validates AcademicTerm date ordering, single-isCurrent invariant, and Gitea org naming', async () => {
    expect(deriveSectionGiteaOrgName('2026-FALL', 'CS301-01')).toBe('2026f-cs301-01');

    const updateManyMock = jest.fn().mockResolvedValue({ count: 1 });
    const mockPrisma = {
      academicTerm: {
        updateMany: updateManyMock,
        create: jest.fn().mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
          id: 'term-new',
          ...data,
          createdAt: new Date(),
          updatedAt: new Date(),
        })),
      },
      $transaction: jest.fn().mockImplementation(async (cb: (tx: unknown) => Promise<unknown>) =>
        cb(mockPrisma),
      ),
    } as unknown as PrismaService;

    const catalog = new AcademicCatalogService(
      mockPrisma,
      { record: jest.fn().mockResolvedValue({ id: 'a1' }) } as unknown as AuditService,
    );

    await expect(
      catalog.createTerm(
        {
          code: '2027-BAD',
          name: 'Invalid Term',
          startDate: '2027-06-01T00:00:00.000Z',
          endDate: '2027-01-01T00:00:00.000Z',
          isCurrent: true,
        },
        adminActor,
        { ipAddress: '127.0.0.1', userAgent: 'Jest' },
      ),
    ).rejects.toThrow(BadRequestException);

    const created = await catalog.createTerm(
      {
        code: '2027-SPRING',
        name: 'Spring 2027',
        startDate: '2027-01-15T00:00:00.000Z',
        endDate: '2027-05-30T00:00:00.000Z',
        isCurrent: true,
      },
      adminActor,
      { ipAddress: '127.0.0.1', userAgent: 'Jest' },
    );

    expect(created.isCurrent).toBe(true);
    expect(updateManyMock).toHaveBeenCalledWith({
      where: { isCurrent: true },
      data: { isCurrent: false },
    });
  });

  it('parses UTF-8 BOM CSV with Vietnamese diacritics, flags row errors, and blocks SYSADMIN role', async () => {
    const csvWithBom =
      '\uFEFFemail,fullName,institutionalCode,role,sectionCode\n' +
      'nguyenvana@lms.edu,Nguyễn Văn An,STU-9001,STUDENT,CS301-01\n' +
      'bad-email,Trần Thị Bình,STU-9002,STUDENT,CS301-01\n' +
      'dup@lms.edu,Lê Minh Châu,STU-9001,STUDENT,CS301-01\n';

    const parsed = await parseAndValidateCohortCsv(csvWithBom);
    expect(parsed.totalRows).toBe(3);
    expect(parsed.validRows).toHaveLength(1);
    expect(parsed.validRows[0]?.data.fullName).toBe('Nguyễn Văn An');
    expect(parsed.errors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ row: 3, field: 'email' }),
        expect.objectContaining({ row: 4, field: 'institutionalCode' }),
      ]),
    );

    const privilegeEscalationCsv =
      'email,fullName,institutionalCode,role\nhacker@lms.edu,Evil User,SYS-999,SYSADMIN\n';
    await expect(parseAndValidateCohortCsv(privilegeEscalationCsv)).rejects.toThrow(
      ForbiddenException,
    );
  });

  it('enforces section capacity ceiling (409) and invalidates Redis ctx:enroll cache immediately', async () => {
    const invalidateSectionEnrollments = jest.fn().mockResolvedValue(undefined);
    const invalidateEnrollmentContext = jest.fn().mockResolvedValue(undefined);

    const mockPrisma = {
      courseSection: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'sec-1',
          sectionCode: 'CS301-01',
          capacity: 2,
        }),
      },
      user: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: '11111111-1111-4111-8111-111111111111',
            email: 's3@lms.edu',
            fullName: 'Student 3',
            institutionalCode: 'STU-3',
            role: PrismaGlobalRole.STUDENT,
          },
        ]),
      },
      courseEnrollment: {
        count: jest.fn().mockResolvedValue(2), // Already at capacity!
        findMany: jest.fn().mockResolvedValue([]),
        upsert: jest.fn().mockResolvedValue({
          id: 'enr-3',
          sectionId: 'sec-1',
          userId: '11111111-1111-4111-8111-111111111111',
          sectionRole: SectionRole.STUDENT,
          enrollmentStatus: 'ACTIVE',
          attendanceRate: 0,
          finalScore: null,
          letterGrade: null,
          enrolledAt: new Date(),
          user: {
            email: 's3@lms.edu',
            fullName: 'Student 3',
            institutionalCode: 'STU-3',
          },
        }),
        findUnique: jest.fn().mockResolvedValue({
          id: 'enr-3',
          sectionId: 'sec-1',
          userId: '11111111-1111-4111-8111-111111111111',
          sectionRole: SectionRole.STUDENT,
          enrollmentStatus: 'ACTIVE',
        }),
        delete: jest.fn().mockResolvedValue({ id: 'enr-3' }),
      },
      $transaction: jest.fn().mockImplementation(async (cb: (tx: unknown) => Promise<unknown>) =>
        cb(mockPrisma),
      ),
    } as unknown as PrismaService;

    const service = new EnrollmentService(
      mockPrisma,
      {
        invalidateSectionEnrollments,
        invalidateEnrollmentContext,
      } as unknown as RedisService,
      { record: jest.fn().mockResolvedValue({ id: 'a1' }) } as unknown as AuditService,
    );

    // Without overrideCapacity -> 409 SECTION_CAPACITY_EXCEEDED
    await expect(
      service.assignEnrollments(
        'sec-1',
        {
          userId: '11111111-1111-4111-8111-111111111111',
          sectionRole: SectionRole.STUDENT,
          overrideCapacity: false,
        },
        adminActor,
        { ipAddress: '127.0.0.1', userAgent: 'Jest' },
      ),
    ).rejects.toThrow(ConflictException);

    // With overrideCapacity=true -> succeeds and flushes Redis context cache
    await service.assignEnrollments(
      'sec-1',
      {
        userId: '11111111-1111-4111-8111-111111111111',
        sectionRole: SectionRole.STUDENT,
        overrideCapacity: true,
      },
      adminActor,
      { ipAddress: '127.0.0.1', userAgent: 'Jest' },
    );
    expect(invalidateSectionEnrollments).toHaveBeenCalledWith('sec-1', [
      '11111111-1111-4111-8111-111111111111',
    ]);

    // Removing enrollment flushes Redis context cache immediately
    await service.removeEnrollment('sec-1', 'enr-3', adminActor, {
      ipAddress: '127.0.0.1',
      userAgent: 'Jest',
    });
    expect(invalidateEnrollmentContext).toHaveBeenCalledWith(
      'sec-1',
      '11111111-1111-4111-8111-111111111111',
    );
  });

  it('guards AcademicTicket override state transitions and updates Submission.effectiveDueDate', async () => {
    const submissionUpsert = jest.fn().mockResolvedValue({ id: 'sub-1' });
    const mockPrisma = {
      academicTicket: {
        findUnique: jest
          .fn()
          .mockResolvedValueOnce({
            id: 'tkt-pending',
            ticketCode: 'TKT-1',
            sectionId: 'sec-1',
            studentId: 'stu-1',
            assignmentId: 'asgn-1',
            type: PrismaTicketType.DEADLINE_EXTENSION,
            status: PrismaTicketStatus.PENDING_TEACHER,
            reasonMarkdown: 'Medical note',
            requestedDueDate: new Date('2026-12-25T23:59:59.000Z'),
            section: { sectionCode: 'CS301-01' },
            student: { email: 'student1@lms.edu' },
            gradeRecord: null,
          })
          .mockResolvedValueOnce({
            id: 'tkt-escalated',
            ticketCode: 'TKT-2',
            sectionId: 'sec-1',
            studentId: 'stu-1',
            assignmentId: 'asgn-1',
            type: PrismaTicketType.DEADLINE_EXTENSION,
            status: PrismaTicketStatus.ESCALATED_ADMIN,
            reasonMarkdown: 'Hospitalization > 7 days',
            requestedDueDate: new Date('2026-12-25T23:59:59.000Z'),
            evidenceMinioKey: 'tickets/evidence.pdf',
            resolutionNote: null,
            previousScore: null,
            adjustedScore: null,
            createdAt: new Date(),
            section: { sectionCode: 'CS301-01' },
            student: { email: 'student1@lms.edu' },
            gradeRecord: null,
          }),
        update: jest.fn().mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
          id: 'tkt-escalated',
          ticketCode: 'TKT-2',
          sectionId: 'sec-1',
          studentId: 'stu-1',
          assignmentId: 'asgn-1',
          type: PrismaTicketType.DEADLINE_EXTENSION,
          reasonMarkdown: 'Hospitalization > 7 days',
          requestedDueDate: new Date('2026-12-28T23:59:59.000Z'),
          evidenceMinioKey: 'tickets/evidence.pdf',
          previousScore: null,
          adjustedScore: null,
          createdAt: new Date(),
          ...data,
        })),
      },
      submission: {
        upsert: submissionUpsert,
      },
      $transaction: jest.fn().mockImplementation(async (cb: (tx: unknown) => Promise<unknown>) =>
        cb(mockPrisma),
      ),
    } as unknown as PrismaService;

    const service = new AdminTicketOverrideService(
      mockPrisma,
      { record: jest.fn().mockResolvedValue({ id: 'a1' }) } as unknown as AuditService,
    );

    // Non-escalated PENDING_TEACHER DEADLINE_EXTENSION cannot bypass teacher review
    await expect(
      service.overrideTicket(
        'tkt-pending',
        { decision: TicketStatus.APPROVED },
        adminActor,
        { ipAddress: '127.0.0.1', userAgent: 'Jest' },
      ),
    ).rejects.toThrow(BadRequestException);

    // ESCALATED_ADMIN ticket override approves & sets Submission.effectiveDueDate
    const approved = await service.overrideTicket(
      'tkt-escalated',
      {
        decision: TicketStatus.APPROVED,
        requestedDueDate: '2026-12-28T23:59:59.000Z',
        resolutionNote: 'Verified hospital discharge summary',
      },
      adminActor,
      { ipAddress: '127.0.0.1', userAgent: 'Jest' },
    );

    expect(approved.status).toBe(TicketStatus.APPROVED);
    expect(approved.effectiveDueDate).toBe('2026-12-28T23:59:59.000Z');
    expect(submissionUpsert).toHaveBeenCalledWith(
      expect.objectContaining({
        update: { effectiveDueDate: new Date('2026-12-28T23:59:59.000Z') },
      }),
    );
  });
});
