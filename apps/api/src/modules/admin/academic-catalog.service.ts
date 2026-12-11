import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import {
  Prisma,
  SectionStatus as PrismaSectionStatus,
  TermStatus as PrismaTermStatus,
} from '@prisma/client';
import {
  EnrollmentStatus,
  GlobalRole,
  JsonValue,
  SectionRole,
  SectionStatus,
  TermStatus,
} from '@smart-lms/shared';
import { AuditService, AuthenticatedUser } from '../../common';
import { PrismaService } from '../../prisma';
import {
  AcademicTermResponseDto,
  CourseResponseDto,
  CourseSectionResponseDto,
  CreateAcademicTermDto,
  CreateCourseDto,
  CreateCourseSectionDto,
  CreateDepartmentDto,
  DepartmentResponseDto,
  UpdateAcademicTermDto,
} from './dto/admin.dto';

export function deriveSectionGiteaOrgName(termCode: string, sectionCode: string): string {
  const cleanSection = sectionCode
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '');

  const trimmedTerm = termCode.trim().toUpperCase();
  const termMatch = /^(\d{4})[-_]?([A-Z]+)$/.exec(trimmedTerm);
  if (termMatch) {
    const year = termMatch[1];
    const season = termMatch[2] ?? '';
    const suffix =
      season.startsWith('FALL')
        ? 'f'
        : season.startsWith('SPR')
          ? 'sp'
          : season.startsWith('SUM')
            ? 'su'
            : season.startsWith('WIN')
              ? 'w'
              : season.slice(0, 2).toLowerCase();
    return `${year}${suffix}-${cleanSection}`.slice(0, 100);
  }

  const cleanTerm = termCode
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return `${cleanTerm}-${cleanSection}`.slice(0, 100);
}

@Injectable()
export class AcademicCatalogService {
  private readonly logger = new Logger(AcademicCatalogService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly auditService: AuditService,
  ) {}

  async listTerms(): Promise<AcademicTermResponseDto[]> {
    const rows = await this.prisma.academicTerm.findMany({
      orderBy: [{ isCurrent: 'desc' }, { startDate: 'desc' }],
    });
    return rows.map((row) => ({
      id: row.id,
      code: row.code,
      name: row.name,
      startDate: row.startDate.toISOString(),
      endDate: row.endDate.toISOString(),
      isCurrent: row.isCurrent,
      status: row.status as TermStatus,
      gradingPolicyJson: row.gradingPolicyJson as JsonValue,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    }));
  }

  async createTerm(
    dto: CreateAcademicTermDto,
    actor: AuthenticatedUser,
    meta: { ipAddress: string | null; userAgent: string | null },
  ): Promise<AcademicTermResponseDto> {
    const startDate = new Date(dto.startDate);
    const endDate = new Date(dto.endDate);
    if (startDate.getTime() >= endDate.getTime()) {
      throw new BadRequestException({
        errorCode: 'INVALID_TERM_DATE_RANGE',
        message: 'startDate must be strictly earlier than endDate',
      });
    }

    const defaultGradingPolicy: Prisma.InputJsonObject = {
      scale: [
        { letter: 'A', minScore: 90 },
        { letter: 'B', minScore: 80 },
        { letter: 'C', minScore: 70 },
        { letter: 'D', minScore: 60 },
        { letter: 'F', minScore: 0 },
      ],
      maxTeacherExtensionDays: 7,
      minAttendancePercent: 80,
    };

    const policyPayload = (dto.gradingPolicyJson ??
      defaultGradingPolicy) as Prisma.InputJsonObject;

    const created = await this.prisma.$transaction(async (tx) => {
      if (dto.isCurrent === true) {
        await tx.academicTerm.updateMany({
          where: { isCurrent: true },
          data: { isCurrent: false },
        });
      }

      const term = await tx.academicTerm.create({
        data: {
          code: dto.code.trim().toUpperCase(),
          name: dto.name.trim(),
          startDate,
          endDate,
          isCurrent: Boolean(dto.isCurrent),
          status: (dto.status ?? TermStatus.UPCOMING) as PrismaTermStatus,
          gradingPolicyJson: policyPayload,
        },
      });

      await this.auditService.record(
        {
          actorId: actor.sub,
          actorRole: GlobalRole.ADMIN,
          action: 'ADMIN_TERM_CREATED',
          targetEntity: 'AcademicTerm',
          targetId: term.id,
          afterJson: {
            code: term.code,
            isCurrent: term.isCurrent,
            status: term.status,
          },
          ipAddress: meta.ipAddress,
          userAgent: meta.userAgent,
        },
        tx,
      );

      return term;
    });

    return {
      id: created.id,
      code: created.code,
      name: created.name,
      startDate: created.startDate.toISOString(),
      endDate: created.endDate.toISOString(),
      isCurrent: created.isCurrent,
      status: created.status as TermStatus,
      gradingPolicyJson: created.gradingPolicyJson as JsonValue,
      createdAt: created.createdAt.toISOString(),
      updatedAt: created.updatedAt.toISOString(),
    };
  }

  async updateTerm(
    termId: string,
    dto: UpdateAcademicTermDto,
    actor: AuthenticatedUser,
    meta: { ipAddress: string | null; userAgent: string | null },
  ): Promise<AcademicTermResponseDto> {
    const existing = await this.prisma.academicTerm.findUnique({
      where: { id: termId },
    });
    if (!existing) {
      throw new NotFoundException({
        errorCode: 'TERM_NOT_FOUND',
        message: 'Academic term was not found',
      });
    }

    const nextStart = dto.startDate ? new Date(dto.startDate) : existing.startDate;
    const nextEnd = dto.endDate ? new Date(dto.endDate) : existing.endDate;
    if (nextStart.getTime() >= nextEnd.getTime()) {
      throw new BadRequestException({
        errorCode: 'INVALID_TERM_DATE_RANGE',
        message: 'startDate must be strictly earlier than endDate',
      });
    }

    const updated = await this.prisma.$transaction(async (tx) => {
      if (dto.isCurrent === true) {
        await tx.academicTerm.updateMany({
          where: {
            id: { not: termId },
            isCurrent: true,
          },
          data: { isCurrent: false },
        });
      }

      const saved = await tx.academicTerm.update({
        where: { id: termId },
        data: {
          ...(dto.name !== undefined ? { name: dto.name.trim() } : {}),
          ...(dto.startDate !== undefined ? { startDate: nextStart } : {}),
          ...(dto.endDate !== undefined ? { endDate: nextEnd } : {}),
          ...(dto.isCurrent !== undefined ? { isCurrent: dto.isCurrent } : {}),
          ...(dto.status !== undefined ? { status: dto.status as PrismaTermStatus } : {}),
          ...(dto.gradingPolicyJson !== undefined
            ? { gradingPolicyJson: dto.gradingPolicyJson as Prisma.InputJsonObject }
            : {}),
        },
      });

      await this.auditService.record(
        {
          actorId: actor.sub,
          actorRole: GlobalRole.ADMIN,
          action: 'ADMIN_TERM_UPDATED',
          targetEntity: 'AcademicTerm',
          targetId: saved.id,
          beforeJson: {
            name: existing.name,
            isCurrent: existing.isCurrent,
            status: existing.status,
            gradingPolicyJson: existing.gradingPolicyJson,
          },
          afterJson: {
            name: saved.name,
            isCurrent: saved.isCurrent,
            status: saved.status,
            gradingPolicyJson: saved.gradingPolicyJson,
          },
          ipAddress: meta.ipAddress,
          userAgent: meta.userAgent,
        },
        tx,
      );

      return saved;
    });

    return {
      id: updated.id,
      code: updated.code,
      name: updated.name,
      startDate: updated.startDate.toISOString(),
      endDate: updated.endDate.toISOString(),
      isCurrent: updated.isCurrent,
      status: updated.status as TermStatus,
      gradingPolicyJson: updated.gradingPolicyJson as JsonValue,
      createdAt: updated.createdAt.toISOString(),
      updatedAt: updated.updatedAt.toISOString(),
    };
  }

  async listDepartments(): Promise<DepartmentResponseDto[]> {
    const rows = await this.prisma.department.findMany({
      orderBy: { code: 'asc' },
    });
    return rows.map((row) => ({
      id: row.id,
      code: row.code,
      name: row.name,
      description: row.description,
      isActive: row.isActive,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    }));
  }

  async createDepartment(
    dto: CreateDepartmentDto,
    actor: AuthenticatedUser,
    meta: { ipAddress: string | null; userAgent: string | null },
  ): Promise<DepartmentResponseDto> {
    const created = await this.prisma.$transaction(async (tx) => {
      const dept = await tx.department.create({
        data: {
          code: dto.code.trim().toUpperCase(),
          name: dto.name.trim(),
          description: dto.description ?? null,
          isActive: dto.isActive ?? true,
        },
      });

      await this.auditService.record(
        {
          actorId: actor.sub,
          actorRole: GlobalRole.ADMIN,
          action: 'ADMIN_DEPARTMENT_CREATED',
          targetEntity: 'Department',
          targetId: dept.id,
          afterJson: { code: dept.code, name: dept.name },
          ipAddress: meta.ipAddress,
          userAgent: meta.userAgent,
        },
        tx,
      );

      return dept;
    });

    return {
      id: created.id,
      code: created.code,
      name: created.name,
      description: created.description,
      isActive: created.isActive,
      createdAt: created.createdAt.toISOString(),
      updatedAt: created.updatedAt.toISOString(),
    };
  }

  async listCourses(departmentId?: string): Promise<CourseResponseDto[]> {
    const rows = await this.prisma.course.findMany({
      where: departmentId ? { departmentId } : undefined,
      include: {
        department: { select: { code: true } },
      },
      orderBy: { code: 'asc' },
    });
    return rows.map((row) => ({
      id: row.id,
      departmentId: row.departmentId,
      departmentCode: row.department.code,
      code: row.code,
      title: row.title,
      credits: row.credits,
      description: row.description,
      defaultGradingScaleJson: (row.defaultGradingScaleJson ?? null) as JsonValue,
      isActive: row.isActive,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    }));
  }

  async createCourse(
    dto: CreateCourseDto,
    actor: AuthenticatedUser,
    meta: { ipAddress: string | null; userAgent: string | null },
  ): Promise<CourseResponseDto> {
    const dept = await this.prisma.department.findUnique({
      where: { id: dto.departmentId },
      select: { id: true, code: true },
    });
    if (!dept) {
      throw new NotFoundException({
        errorCode: 'DEPARTMENT_NOT_FOUND',
        message: 'Target department does not exist',
      });
    }

    const created = await this.prisma.$transaction(async (tx) => {
      const course = await tx.course.create({
        data: {
          departmentId: dto.departmentId,
          code: dto.code.trim().toUpperCase(),
          title: dto.title.trim(),
          credits: dto.credits ?? 3,
          description: dto.description ?? null,
          defaultGradingScaleJson: dto.defaultGradingScaleJson
            ? (dto.defaultGradingScaleJson as Prisma.InputJsonObject)
            : Prisma.JsonNull,
          isActive: dto.isActive ?? true,
        },
      });

      await this.auditService.record(
        {
          actorId: actor.sub,
          actorRole: GlobalRole.ADMIN,
          action: 'ADMIN_COURSE_CREATED',
          targetEntity: 'Course',
          targetId: course.id,
          afterJson: {
            code: course.code,
            title: course.title,
            departmentCode: dept.code,
          },
          ipAddress: meta.ipAddress,
          userAgent: meta.userAgent,
        },
        tx,
      );

      return course;
    });

    return {
      id: created.id,
      departmentId: created.departmentId,
      departmentCode: dept.code,
      code: created.code,
      title: created.title,
      credits: created.credits,
      description: created.description,
      defaultGradingScaleJson: (created.defaultGradingScaleJson ?? null) as JsonValue,
      isActive: created.isActive,
      createdAt: created.createdAt.toISOString(),
      updatedAt: created.updatedAt.toISOString(),
    };
  }

  async listSections(termId?: string, courseId?: string): Promise<CourseSectionResponseDto[]> {
    const rows = await this.prisma.courseSection.findMany({
      where: {
        ...(termId ? { termId } : {}),
        ...(courseId ? { courseId } : {}),
      },
      include: {
        course: { select: { code: true, title: true } },
        term: { select: { code: true } },
        enrollments: {
          include: {
            user: {
              select: {
                email: true,
                fullName: true,
                institutionalCode: true,
              },
            },
          },
          orderBy: { enrolledAt: 'asc' },
        },
      },
      orderBy: [{ createdAt: 'desc' }],
    });

    return rows.map((row) => this.serializeSection(row));
  }

  async createSection(
    dto: CreateCourseSectionDto,
    actor: AuthenticatedUser,
    meta: { ipAddress: string | null; userAgent: string | null },
  ): Promise<CourseSectionResponseDto> {
    const [course, term] = await Promise.all([
      this.prisma.course.findUnique({ where: { id: dto.courseId } }),
      this.prisma.academicTerm.findUnique({ where: { id: dto.termId } }),
    ]);

    if (!course) {
      throw new NotFoundException({
        errorCode: 'COURSE_NOT_FOUND',
        message: 'Target catalog course was not found',
      });
    }
    if (!term) {
      throw new NotFoundException({
        errorCode: 'TERM_NOT_FOUND',
        message: 'Target academic term was not found',
      });
    }

    const cleanSectionCode = dto.sectionCode.trim().toUpperCase();
    const existingDuplicate = await this.prisma.courseSection.findUnique({
      where: {
        courseId_termId_sectionCode: {
          courseId: course.id,
          termId: term.id,
          sectionCode: cleanSectionCode,
        },
      },
      select: { id: true },
    });
    if (existingDuplicate) {
      throw new ConflictException({
        errorCode: 'SECTION_ALREADY_EXISTS',
        message: `Section ${cleanSectionCode} already exists for course ${course.code} in term ${term.code}`,
      });
    }

    const giteaOrgName =
      dto.giteaOrgName?.trim().toLowerCase() ??
      deriveSectionGiteaOrgName(term.code, cleanSectionCode);

    await this.provisionGiteaOrganizationBestEffort(
      giteaOrgName,
      `${course.code} — ${cleanSectionCode} (${term.name})`,
    );

    const created = await this.prisma.$transaction(async (tx) => {
      const sec = await tx.courseSection.create({
        data: {
          courseId: course.id,
          termId: term.id,
          sectionCode: cleanSectionCode,
          capacity: dto.capacity ?? 60,
          giteaOrgName,
          latePolicyJson: dto.latePolicyJson
            ? (dto.latePolicyJson as Prisma.InputJsonObject)
            : {
                latePenaltyPerDayPercent: 10,
                maxLatePenaltyPercent: 50,
              },
          atRiskThresholdDays: dto.atRiskThresholdDays ?? 7,
          status: (dto.status ?? SectionStatus.OPEN) as PrismaSectionStatus,
        },
        include: {
          course: { select: { code: true, title: true } },
          term: { select: { code: true } },
          enrollments: {
            include: {
              user: {
                select: {
                  email: true,
                  fullName: true,
                  institutionalCode: true,
                },
              },
            },
          },
        },
      });

      await this.auditService.record(
        {
          actorId: actor.sub,
          actorRole: GlobalRole.ADMIN,
          action: 'ADMIN_SECTION_CREATED',
          targetEntity: 'CourseSection',
          targetId: sec.id,
          afterJson: {
            sectionCode: sec.sectionCode,
            courseCode: course.code,
            termCode: term.code,
            giteaOrgName: sec.giteaOrgName,
            capacity: sec.capacity,
          },
          ipAddress: meta.ipAddress,
          userAgent: meta.userAgent,
        },
        tx,
      );

      return sec;
    });

    return this.serializeSection(created);
  }

  private async provisionGiteaOrganizationBestEffort(
    orgName: string,
    fullName: string,
  ): Promise<void> {
    const baseUrl = (
      process.env.GITEA_INTERNAL_URL ??
      process.env.GITEA_URL ??
      'http://localhost:3002'
    ).replace(/\/$/, '');
    const rawToken = process.env.GITEA_ADMIN_TOKEN?.trim();
    const isPlaceholder =
      !rawToken || /^(replace[-_]|pending[-_]bootstrap|changeme|placeholder|<)/i.test(rawToken);
    const adminUser = process.env.GITEA_ADMIN_USERNAME?.trim() || 'lms-gitea-admin';
    const adminPass = process.env.GITEA_ADMIN_PASSWORD?.trim() || 'SmartLmsGiteaAdmin2026!';
    const authHeader = !isPlaceholder
      ? `token ${rawToken}`
      : `Basic ${Buffer.from(`${adminUser}:${adminPass}`, 'utf8').toString('base64')}`;

    const headers = {
      Authorization: authHeader,
      Accept: 'application/json',
      'Content-Type': 'application/json',
    };

    try {
      const checkRes = await fetch(
        `${baseUrl}/api/v1/orgs/${encodeURIComponent(orgName)}`,
        {
          method: 'GET',
          headers,
          signal: AbortSignal.timeout(4000),
        },
      );
      if (checkRes.status === 200) {
        return;
      }
      if (checkRes.status === 404) {
        await fetch(`${baseUrl}/api/v1/orgs`, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            username: orgName,
            full_name: fullName.slice(0, 100),
            visibility: 'private',
            repo_admin_change_team_access: true,
          }),
          signal: AbortSignal.timeout(5000),
        });
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Gitea unreachable';
      this.logger.warn(`Gitea org provision warning for ${orgName}: ${msg}`);
    }
  }

  private serializeSection(row: {
    id: string;
    courseId: string;
    termId: string;
    sectionCode: string;
    capacity: number;
    giteaOrgName: string | null;
    latePolicyJson: Prisma.JsonValue | null;
    atRiskThresholdDays: number;
    status: string;
    createdAt: Date;
    updatedAt: Date;
    course: { code: string; title: string };
    term: { code: string };
    enrollments: Array<{
      id: string;
      sectionId: string;
      userId: string;
      sectionRole: string;
      enrollmentStatus: string;
      attendanceRate: number;
      finalScore: number | null;
      letterGrade: string | null;
      enrolledAt: Date;
      user: {
        email: string;
        fullName: string;
        institutionalCode: string | null;
      };
    }>;
  }): CourseSectionResponseDto {
    const activeEnrollments = row.enrollments.filter(
      (e) => e.enrollmentStatus === EnrollmentStatus.ACTIVE,
    );
    const teacherCount = activeEnrollments.filter(
      (e) => e.sectionRole === SectionRole.TEACHER || e.sectionRole === SectionRole.TA,
    ).length;
    const studentCount = activeEnrollments.filter(
      (e) => e.sectionRole === SectionRole.STUDENT,
    ).length;

    return {
      id: row.id,
      courseId: row.courseId,
      courseCode: row.course.code,
      courseTitle: row.course.title,
      termId: row.termId,
      termCode: row.term.code,
      sectionCode: row.sectionCode,
      capacity: row.capacity,
      giteaOrgName: row.giteaOrgName,
      latePolicyJson: (row.latePolicyJson ?? null) as JsonValue,
      atRiskThresholdDays: row.atRiskThresholdDays,
      status: row.status as SectionStatus,
      teacherCount,
      studentCount,
      enrollments: row.enrollments.map((e) => ({
        id: e.id,
        sectionId: e.sectionId,
        userId: e.userId,
        userEmail: e.user.email,
        userFullName: e.user.fullName,
        institutionalCode: e.user.institutionalCode,
        sectionRole: e.sectionRole as SectionRole,
        enrollmentStatus: e.enrollmentStatus as EnrollmentStatus,
        attendanceRate: e.attendanceRate,
        finalScore: e.finalScore,
        letterGrade: e.letterGrade,
        enrolledAt: e.enrolledAt.toISOString(),
      })),
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }
}
