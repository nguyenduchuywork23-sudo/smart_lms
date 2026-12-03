import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  EnrollmentStatus as PrismaEnrollmentStatus,
  GlobalRole as PrismaGlobalRole,
  Prisma,
  SectionRole as PrismaSectionRole,
  UserStatus as PrismaUserStatus,
} from '@prisma/client';
import * as bcrypt from 'bcryptjs';
import { GlobalRole, UserStatus } from '@smart-lms/shared';
import { AuditService, AuthenticatedUser, RedisService } from '../../common';
import { PrismaService } from '../../prisma';
import { TokenRotationService } from '../auth/token-rotation.service';
import { parseAndValidateCohortCsv } from './csv-import.parser';
import {
  AdminUserItemDto,
  AdminUsersQueryDto,
  CsvRowErrorDto,
  ImportCsvUsersRequestDto,
  ImportCsvUsersResponseDto,
  PaginatedAdminUsersResponseDto,
  UpdateUserStatusRequestDto,
} from './dto/admin.dto';

@Injectable()
export class AdminUsersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly redisService: RedisService,
    private readonly auditService: AuditService,
    private readonly tokenRotationService: TokenRotationService,
  ) {}

  async listUsers(query: AdminUsersQueryDto): Promise<PaginatedAdminUsersResponseDto> {
    const page = query.page ?? 1;
    const limit = query.limit ?? 25;
    const skip = (page - 1) * limit;

    const where: Prisma.UserWhereInput = {
      ...(query.role ? { role: query.role as PrismaGlobalRole } : {}),
      ...(query.status ? { status: query.status as PrismaUserStatus } : {}),
      ...(query.search && query.search.trim().length > 0
        ? {
            OR: [
              { email: { contains: query.search.trim(), mode: 'insensitive' } },
              { fullName: { contains: query.search.trim(), mode: 'insensitive' } },
              { institutionalCode: { contains: query.search.trim(), mode: 'insensitive' } },
            ],
          }
        : {}),
    };

    const [rows, total] = await Promise.all([
      this.prisma.user.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip,
        take: limit,
      }),
      this.prisma.user.count({ where }),
    ]);

    return {
      items: rows.map((u) => this.serializeUser(u)),
      total,
      page,
      limit,
      totalPages: Math.max(1, Math.ceil(total / limit)),
    };
  }

  async importCsvUsers(
    dto: ImportCsvUsersRequestDto,
    uploadedFileBuffer: Buffer | undefined,
    actor: AuthenticatedUser,
    meta: { ipAddress: string | null; userAgent: string | null },
  ): Promise<ImportCsvUsersResponseDto> {
    const rawCsv = uploadedFileBuffer ?? dto.csvContent ?? dto.csv;
    if (!rawCsv) {
      throw new BadRequestException({
        errorCode: 'CSV_CONTENT_REQUIRED',
        message: 'Provide CSV content via csvContent body field or multipart file upload',
      });
    }

    const parsed = await parseAndValidateCohortCsv(rawCsv);
    const errors: CsvRowErrorDto[] = [...parsed.errors];
    const atomic = Boolean(dto.atomic === true);
    const dryRun = Boolean(dto.dryRun === true);

    const candidateEmails = parsed.validRows.map((r) => r.data.email.toLowerCase());
    const candidateCodes = parsed.validRows.map((r) => r.data.institutionalCode);

    const existingUsers =
      candidateEmails.length > 0
        ? await this.prisma.user.findMany({
            where: {
              OR: [
                { email: { in: candidateEmails } },
                { institutionalCode: { in: candidateCodes } },
              ],
            },
            select: { email: true, institutionalCode: true },
          })
        : [];

    const existingEmailSet = new Set(existingUsers.map((u) => u.email.toLowerCase()));
    const existingCodeSet = new Set(
      existingUsers
        .map((u) => u.institutionalCode?.toUpperCase())
        .filter((v): v is string => Boolean(v)),
    );

    const importableRows = parsed.validRows.filter((entry) => {
      let conflict = false;
      if (existingEmailSet.has(entry.data.email.toLowerCase())) {
        errors.push({
          row: entry.rowNumber,
          field: 'email',
          reason: `Email '${entry.data.email}' already exists in Smart LMS`,
        });
        conflict = true;
      }
      if (existingCodeSet.has(entry.data.institutionalCode.toUpperCase())) {
        errors.push({
          row: entry.rowNumber,
          field: 'institutionalCode',
          reason: `Institutional code '${entry.data.institutionalCode}' already exists in Smart LMS`,
        });
        conflict = true;
      }
      return !conflict;
    });

    errors.sort((a, b) => a.row - b.row);

    if (dryRun || (atomic && errors.length > 0) || importableRows.length === 0) {
      return {
        dryRun,
        atomic,
        totalRows: parsed.totalRows,
        importedCount: 0,
        skippedCount: parsed.totalRows,
        enrolledCount: 0,
        errors,
        importedUsers: [],
      };
    }

    const initialPassword =
      dto.defaultPassword ?? process.env.CSV_DEFAULT_PASSWORD ?? 'SmartLms@2026!';
    const sharedPasswordHash = await bcrypt.hash(initialPassword, 10);

    const requestedSectionCodes = Array.from(
      new Set(
        importableRows
          .map((r) => r.data.sectionCode?.trim().toUpperCase())
          .filter((v): v is string => Boolean(v && v.length > 0)),
      ),
    );

    const matchedSections =
      requestedSectionCodes.length > 0
        ? await this.prisma.courseSection.findMany({
            where: {
              sectionCode: { in: requestedSectionCodes },
            },
            orderBy: { createdAt: 'desc' },
            select: { id: true, sectionCode: true },
          })
        : [];

    const sectionByCode = new Map<string, string>();
    for (const sec of matchedSections) {
      const upper = sec.sectionCode.toUpperCase();
      if (!sectionByCode.has(upper)) {
        sectionByCode.set(upper, sec.id);
      }
    }

    const cacheInvalidations: Array<{ sectionId: string; userId: string }> = [];

    const result = await this.prisma.$transaction(async (tx) => {
      const createdUsers: AdminUserItemDto[] = [];
      let enrolledCount = 0;

      for (const item of importableRows) {
        const giteaUsername =
          item.data.giteaUsername && item.data.giteaUsername.length > 0
            ? item.data.giteaUsername
            : null;

        const created = await tx.user.create({
          data: {
            email: item.data.email.toLowerCase(),
            passwordHash: sharedPasswordHash,
            fullName: item.data.fullName,
            institutionalCode: item.data.institutionalCode,
            giteaUsername,
            role: item.data.role as PrismaGlobalRole,
            status: PrismaUserStatus.ACTIVE,
            totpEnabled: false,
          },
        });

        createdUsers.push(this.serializeUser(created));

        const targetSectionCode = item.data.sectionCode?.trim().toUpperCase();
        if (targetSectionCode) {
          const targetSectionId = sectionByCode.get(targetSectionCode);
          if (targetSectionId) {
            const sectionRole =
              item.data.role === GlobalRole.TEACHER
                ? PrismaSectionRole.TEACHER
                : PrismaSectionRole.STUDENT;

            await tx.courseEnrollment.upsert({
              where: {
                sectionId_userId: {
                  sectionId: targetSectionId,
                  userId: created.id,
                },
              },
              update: {
                sectionRole,
                enrollmentStatus: PrismaEnrollmentStatus.ACTIVE,
              },
              create: {
                sectionId: targetSectionId,
                userId: created.id,
                sectionRole,
                enrollmentStatus: PrismaEnrollmentStatus.ACTIVE,
              },
            });

            enrolledCount += 1;
            cacheInvalidations.push({ sectionId: targetSectionId, userId: created.id });
          }
        }
      }

      await this.auditService.record(
        {
          actorId: actor.sub,
          actorRole: GlobalRole.ADMIN,
          action: 'ADMIN_USERS_CSV_IMPORTED',
          targetEntity: 'User',
          targetId: `batch:${createdUsers.length}`,
          afterJson: {
            totalRows: parsed.totalRows,
            importedCount: createdUsers.length,
            enrolledCount,
            errorCount: errors.length,
          },
          ipAddress: meta.ipAddress,
          userAgent: meta.userAgent,
        },
        tx,
      );

      return { createdUsers, enrolledCount };
    });

    await Promise.all(
      cacheInvalidations.map((inv) =>
        this.redisService.invalidateEnrollmentContext(inv.sectionId, inv.userId),
      ),
    );

    return {
      dryRun: false,
      atomic,
      totalRows: parsed.totalRows,
      importedCount: result.createdUsers.length,
      skippedCount: parsed.totalRows - result.createdUsers.length,
      enrolledCount: result.enrolledCount,
      errors,
      importedUsers: result.createdUsers,
    };
  }

  async updateUserStatus(
    userId: string,
    dto: UpdateUserStatusRequestDto,
    actor: AuthenticatedUser,
    meta: { ipAddress: string | null; userAgent: string | null },
  ): Promise<AdminUserItemDto> {
    const targetUser = await this.prisma.user.findUnique({
      where: { id: userId },
    });

    if (!targetUser) {
      throw new NotFoundException({
        errorCode: 'USER_NOT_FOUND',
        message: 'Target user account was not found',
      });
    }

    if (targetUser.role === PrismaGlobalRole.SYSADMIN) {
      throw new ForbiddenException({
        errorCode: 'CANNOT_MODIFY_SYSADMIN_ACCOUNT',
        message: 'ADMIN cannot modify or lock SYSADMIN infrastructure accounts',
      });
    }

    if (targetUser.id === actor.sub) {
      throw new BadRequestException({
        errorCode: 'CANNOT_LOCK_SELF',
        message: 'Cannot lock or alter your own active administrator account',
      });
    }

    const updated = await this.prisma.$transaction(async (tx) => {
      const saved = await tx.user.update({
        where: { id: userId },
        data: {
          status: dto.status as PrismaUserStatus,
        },
      });

      await this.auditService.record(
        {
          actorId: actor.sub,
          actorRole: GlobalRole.ADMIN,
          action: 'ADMIN_USER_STATUS_UPDATED',
          targetEntity: 'User',
          targetId: saved.id,
          beforeJson: { status: targetUser.status },
          afterJson: { status: saved.status, reason: dto.reason ?? null },
          ipAddress: meta.ipAddress,
          userAgent: meta.userAgent,
        },
        tx,
      );

      return saved;
    });

    if (dto.status !== UserStatus.ACTIVE) {
      await this.tokenRotationService.revokeAllUserSessions(
        userId,
        `ADMIN_STATUS_${dto.status}`,
        true,
      );
    } else {
      await this.tokenRotationService.unblockUserTokens(userId);
    }

    return this.serializeUser(updated);
  }

  private serializeUser(row: {
    id: string;
    email: string;
    fullName: string;
    institutionalCode: string | null;
    giteaUsername: string | null;
    role: string;
    status: string;
    totpEnabled: boolean;
    lastLoginAt: Date | null;
    createdAt: Date;
  }): AdminUserItemDto {
    return {
      id: row.id,
      email: row.email,
      fullName: row.fullName,
      institutionalCode: row.institutionalCode,
      giteaUsername: row.giteaUsername,
      role: row.role as GlobalRole,
      status: row.status as UserStatus,
      totpEnabled: row.totpEnabled,
      lastLoginAt: row.lastLoginAt ? row.lastLoginAt.toISOString() : null,
      createdAt: row.createdAt.toISOString(),
    };
  }
}
