import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import {
  GlobalRole,
  SectionRole,
  SubmissionMode,
  SubmissionStatus,
  UnlockTargetType,
} from '@smart-lms/shared';
import { AuditService, RedisService } from '../../common';
import { PrismaService } from '../../prisma';
import { TelemetryProgressSnapshot } from '../../queues/processors/curriculum-unlock.processor';
import { evaluateRulesWithDiagnostics } from '../curriculum/unlock-dag.evaluator';
import { GiteaApiService } from '../gitea/gitea-api.service';
import { maskStudentSubmissionStatus } from '../submissions/submissions.service';
import {
  AssignmentResponseDto,
  CreateAssignmentDto,
  RubricCriterionInputDto,
  RubricLevelDto,
  RubricResponseDto,
  UpdateAssignmentDto,
  UpsertRubricDto,
} from './dto/assignments.dto';

export function validateAssignmentTimeline(
  availableFrom: Date,
  dueDate: Date,
  hardCutOffDate: Date,
): void {
  if (
    Number.isNaN(availableFrom.getTime()) ||
    Number.isNaN(dueDate.getTime()) ||
    Number.isNaN(hardCutOffDate.getTime())
  ) {
    throw new BadRequestException({
      errorCode: 'INVALID_ASSIGNMENT_DATES',
      message: 'availableFrom, dueDate, and hardCutOffDate must be valid ISO-8601 timestamps',
    });
  }

  if (availableFrom >= dueDate) {
    throw new BadRequestException({
      errorCode: 'INVALID_ASSIGNMENT_TIMELINE',
      message: 'availableFrom must be strictly earlier than dueDate',
    });
  }

  if (dueDate > hardCutOffDate) {
    throw new BadRequestException({
      errorCode: 'INVALID_ASSIGNMENT_TIMELINE',
      message: 'dueDate must be earlier than or equal to hardCutOffDate',
    });
  }
}

export function validateRubricCriteriaPoints(
  assignmentMaxScore: number,
  criteria: readonly RubricCriterionInputDto[],
): number {
  if (criteria.length === 0) {
    throw new BadRequestException({
      errorCode: 'RUBRIC_CRITERIA_REQUIRED',
      message: 'Rubric must contain at least one criterion',
    });
  }

  let totalCriterionPoints = 0;
  for (const crit of criteria) {
    if (crit.maxPoints <= 0) {
      throw new BadRequestException({
        errorCode: 'INVALID_CRITERION_POINTS',
        message: `Criterion '${crit.title}' must have maxPoints > 0`,
      });
    }
    for (const lvl of crit.levels) {
      if (lvl.points < 0 || lvl.points > crit.maxPoints + 0.001) {
        throw new BadRequestException({
          errorCode: 'INVALID_RUBRIC_LEVEL_POINTS',
          message: `Level '${lvl.label}' points (${lvl.points}) cannot exceed criterion maxPoints (${crit.maxPoints})`,
        });
      }
    }
    totalCriterionPoints += crit.maxPoints;
  }

  const roundedTotal = Number(totalCriterionPoints.toFixed(2));
  if (Math.abs(roundedTotal - assignmentMaxScore) > 0.01) {
    throw new BadRequestException({
      errorCode: 'RUBRIC_POINTS_MISMATCH',
      message: `RUBRIC_POINTS_MISMATCH: Criterion maxPoints sum (${roundedTotal}) must equal assignment maxScore (${assignmentMaxScore})`,
    });
  }

  return roundedTotal;
}

@Injectable()
export class AssignmentsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly redisService: RedisService,
    private readonly auditService: AuditService,
    private readonly giteaApi: GiteaApiService,
  ) {}

  async listSectionAssignments(
    sectionId: string,
    viewerUserId: string,
    viewerRole: SectionRole,
  ): Promise<AssignmentResponseDto[]> {
    const isStudent = viewerRole === SectionRole.STUDENT;

    const [assignments, unlockRules, lessons, telemetryRows, studentSubmissions] =
      await Promise.all([
        this.prisma.assignment.findMany({
          where: {
            sectionId,
            ...(isStudent ? { isPublished: true } : {}),
          },
          include: {
            rubric: {
              include: {
                criteria: {
                  orderBy: { orderIndex: 'asc' },
                },
              },
            },
          },
          orderBy: { dueDate: 'asc' },
        }),
        isStudent
          ? this.prisma.unlockRule.findMany({
              where: {
                sectionId,
                targetType: { in: [UnlockTargetType.ASSIGNMENT, UnlockTargetType.MODULE] },
              },
            })
          : Promise.resolve([]),
        isStudent
          ? this.prisma.lesson.findMany({
              where: { module: { sectionId } },
              select: { id: true, title: true },
            })
          : Promise.resolve([]),
        isStudent
          ? this.prisma.learningTelemetry.findMany({
              where: { sectionId, studentId: viewerUserId },
              select: { lessonId: true, watchPercent: true, bestQuizScore: true },
            })
          : Promise.resolve([]),
        isStudent
          ? this.prisma.submission.findMany({
              where: {
                studentId: viewerUserId,
                assignment: { sectionId },
              },
              select: {
                assignmentId: true,
                status: true,
                latestAttemptNumber: true,
                effectiveDueDate: true,
                gradeRecord: {
                  select: { isPublished: true },
                },
                attempts: {
                  orderBy: { attemptNumber: 'desc' },
                  take: 1,
                  select: { isLate: true },
                },
              },
            })
          : Promise.resolve([]),
      ]);

    const telemetryMap = new Map<string, TelemetryProgressSnapshot>();
    for (const row of telemetryRows) {
      telemetryMap.set(row.lessonId, {
        watchPercent: row.watchPercent,
        bestQuizScore: row.bestQuizScore,
      });
    }

    const titleMap = new Map<string, string>();
    for (const lesson of lessons) {
      titleMap.set(lesson.id, lesson.title);
    }

    const subMap = new Map<
      string,
      { status: SubmissionStatus; effectiveDueDate: Date | null }
    >();
    for (const sub of studentSubmissions) {
      const maskedStatus = maskStudentSubmissionStatus({
        status: sub.status as SubmissionStatus,
        isGradePublished: Boolean(sub.gradeRecord?.isPublished),
        latestAttemptIsLate: Boolean(sub.attempts[0]?.isLate),
        hasAttempts: sub.latestAttemptNumber > 0 || sub.attempts.length > 0,
      });
      subMap.set(sub.assignmentId, {
        status: maskedStatus,
        effectiveDueDate: sub.effectiveDueDate,
      });
    }

    return assignments.map((asgn) => {
      const applicableRules = isStudent
        ? unlockRules.filter(
            (r) =>
              (r.targetType === UnlockTargetType.ASSIGNMENT &&
                r.targetAssignmentId === asgn.id) ||
              (asgn.moduleId &&
                r.targetType === UnlockTargetType.MODULE &&
                r.targetModuleId === asgn.moduleId),
          )
        : [];

      const unlockEval = isStudent
        ? evaluateRulesWithDiagnostics(applicableRules, telemetryMap, titleMap)
        : { isUnlocked: true, unmetPrerequisites: [] };

      const mySub = subMap.get(asgn.id);

      return this.toAssignmentDto(asgn, {
        isUnlocked: unlockEval.isUnlocked,
        unmetPrerequisites: unlockEval.unmetPrerequisites,
        effectiveDueDate: mySub?.effectiveDueDate ?? null,
        mySubmissionStatus: mySub?.status ?? null,
      });
    });
  }

  async createAssignment(
    sectionId: string,
    actorId: string,
    dto: CreateAssignmentDto,
  ): Promise<AssignmentResponseDto> {
    const section = await this.prisma.courseSection.findUnique({
      where: { id: sectionId },
      select: { id: true },
    });
    if (!section) {
      throw new NotFoundException('COURSE_SECTION_NOT_FOUND');
    }

    if (dto.moduleId) {
      const mod = await this.prisma.module.findUnique({
        where: { id: dto.moduleId },
        select: { sectionId: true },
      });
      if (!mod || mod.sectionId !== sectionId) {
        throw new BadRequestException('MODULE_NOT_IN_SECTION');
      }
    }

    const availableFrom = new Date(dto.availableFrom);
    const dueDate = new Date(dto.dueDate);
    const hardCutOffDate = new Date(dto.hardCutOffDate);
    validateAssignmentTimeline(availableFrom, dueDate, hardCutOffDate);

    if (dto.submissionMode === SubmissionMode.GITEA_REPO) {
      if (dto.giteaTemplateOwner && dto.giteaTemplateRepo) {
        await this.giteaApi.verifyTemplateRepository(
          dto.giteaTemplateOwner.trim(),
          dto.giteaTemplateRepo.trim(),
        );
      }
    }

    const created = await this.prisma.assignment.create({
      data: {
        sectionId,
        moduleId: dto.moduleId ?? null,
        title: dto.title.trim(),
        instructionsMarkdown: dto.instructionsMarkdown,
        submissionMode: dto.submissionMode,
        isGroupAssignment: dto.isGroupAssignment ?? false,
        maxScore: dto.maxScore ?? 100,
        weightPercent: dto.weightPercent ?? 10,
        availableFrom,
        dueDate,
        hardCutOffDate,
        latePenaltyPerDayPercent: dto.latePenaltyPerDayPercent ?? 10,
        maxLatePenaltyPercent: dto.maxLatePenaltyPercent ?? 50,
        maxAttempts: dto.maxAttempts ?? 5,
        allowedMimeTypes: dto.allowedMimeTypes ?? ['application/pdf'],
        maxFileSizeMb: dto.maxFileSizeMb ?? 50,
        giteaTemplateOwner: dto.giteaTemplateOwner?.trim() ?? null,
        giteaTemplateRepo: dto.giteaTemplateRepo?.trim() ?? null,
        autogradeConfigJson: dto.autogradeConfigJson
          ? (dto.autogradeConfigJson as unknown as Prisma.InputJsonObject)
          : Prisma.JsonNull,
        peerReviewEnabled: dto.peerReviewEnabled ?? false,
        peerReviewsPerStudent: dto.peerReviewsPerStudent ?? 2,
        peerReviewDueAt: dto.peerReviewDueAt ? new Date(dto.peerReviewDueAt) : null,
        proctoringEnabled: dto.proctoringEnabled ?? false,
        isPublished: dto.isPublished ?? true,
      },
      include: {
        rubric: {
          include: {
            criteria: { orderBy: { orderIndex: 'asc' } },
          },
        },
      },
    });

    await this.redisService.set(`ctx:map:assignmentId:${created.id}`, sectionId, 600);
    await this.auditService
      .record({
        actorId,
        actorRole: GlobalRole.TEACHER,
        action: 'ASSIGNMENT_CREATED',
        targetEntity: 'Assignment',
        targetId: created.id,
        afterJson: {
          sectionId,
          title: created.title,
          submissionMode: created.submissionMode,
          maxScore: created.maxScore,
        },
      })
      .catch(() => undefined);

    return this.toAssignmentDto(created, {
      isUnlocked: true,
      unmetPrerequisites: [],
      effectiveDueDate: null,
      mySubmissionStatus: null,
    });
  }

  async updateAssignment(
    sectionId: string,
    assignmentId: string,
    dto: UpdateAssignmentDto,
  ): Promise<AssignmentResponseDto> {
    const existing = await this.prisma.assignment.findUnique({
      where: { id: assignmentId },
    });
    if (!existing || existing.sectionId !== sectionId) {
      throw new NotFoundException('ASSIGNMENT_NOT_FOUND_IN_SECTION');
    }

    const nextAvailable = dto.availableFrom
      ? new Date(dto.availableFrom)
      : existing.availableFrom;
    const nextDue = dto.dueDate ? new Date(dto.dueDate) : existing.dueDate;
    const nextHardCutoff = dto.hardCutOffDate
      ? new Date(dto.hardCutOffDate)
      : existing.hardCutOffDate;

    validateAssignmentTimeline(nextAvailable, nextDue, nextHardCutoff);

    const nextTemplateOwner =
      dto.giteaTemplateOwner !== undefined
        ? dto.giteaTemplateOwner.trim()
        : existing.giteaTemplateOwner;
    const nextTemplateRepo =
      dto.giteaTemplateRepo !== undefined
        ? dto.giteaTemplateRepo.trim()
        : existing.giteaTemplateRepo;

    if (
      existing.submissionMode === SubmissionMode.GITEA_REPO &&
      (dto.giteaTemplateOwner !== undefined || dto.giteaTemplateRepo !== undefined) &&
      nextTemplateOwner &&
      nextTemplateRepo
    ) {
      await this.giteaApi.verifyTemplateRepository(nextTemplateOwner, nextTemplateRepo);
    }

    const updated = await this.prisma.assignment.update({
      where: { id: assignmentId },
      data: {
        ...(dto.moduleId !== undefined ? { moduleId: dto.moduleId } : {}),
        ...(dto.title !== undefined ? { title: dto.title.trim() } : {}),
        ...(dto.instructionsMarkdown !== undefined
          ? { instructionsMarkdown: dto.instructionsMarkdown }
          : {}),
        ...(dto.maxScore !== undefined ? { maxScore: dto.maxScore } : {}),
        ...(dto.weightPercent !== undefined ? { weightPercent: dto.weightPercent } : {}),
        ...(dto.availableFrom !== undefined ? { availableFrom: nextAvailable } : {}),
        ...(dto.dueDate !== undefined ? { dueDate: nextDue } : {}),
        ...(dto.hardCutOffDate !== undefined ? { hardCutOffDate: nextHardCutoff } : {}),
        ...(dto.latePenaltyPerDayPercent !== undefined
          ? { latePenaltyPerDayPercent: dto.latePenaltyPerDayPercent }
          : {}),
        ...(dto.maxLatePenaltyPercent !== undefined
          ? { maxLatePenaltyPercent: dto.maxLatePenaltyPercent }
          : {}),
        ...(dto.maxAttempts !== undefined ? { maxAttempts: dto.maxAttempts } : {}),
        ...(dto.allowedMimeTypes !== undefined
          ? { allowedMimeTypes: dto.allowedMimeTypes }
          : {}),
        ...(dto.maxFileSizeMb !== undefined ? { maxFileSizeMb: dto.maxFileSizeMb } : {}),
        ...(dto.giteaTemplateOwner !== undefined
          ? { giteaTemplateOwner: nextTemplateOwner }
          : {}),
        ...(dto.giteaTemplateRepo !== undefined ? { giteaTemplateRepo: nextTemplateRepo } : {}),
        ...(dto.autogradeConfigJson !== undefined
          ? {
              autogradeConfigJson: dto.autogradeConfigJson as unknown as Prisma.InputJsonObject,
            }
          : {}),
        ...(dto.peerReviewEnabled !== undefined
          ? { peerReviewEnabled: dto.peerReviewEnabled }
          : {}),
        ...(dto.peerReviewsPerStudent !== undefined
          ? { peerReviewsPerStudent: dto.peerReviewsPerStudent }
          : {}),
        ...(dto.peerReviewDueAt !== undefined
          ? { peerReviewDueAt: new Date(dto.peerReviewDueAt) }
          : {}),
        ...(dto.proctoringEnabled !== undefined
          ? { proctoringEnabled: dto.proctoringEnabled }
          : {}),
        ...(dto.isPublished !== undefined ? { isPublished: dto.isPublished } : {}),
      },
      include: {
        rubric: {
          include: {
            criteria: { orderBy: { orderIndex: 'asc' } },
          },
        },
      },
    });

    return this.toAssignmentDto(updated, {
      isUnlocked: true,
      unmetPrerequisites: [],
      effectiveDueDate: null,
      mySubmissionStatus: null,
    });
  }

  async upsertAssignmentRubric(
    sectionId: string,
    assignmentId: string,
    actorId: string,
    dto: UpsertRubricDto,
  ): Promise<RubricResponseDto> {
    const assignment = await this.prisma.assignment.findUnique({
      where: { id: assignmentId },
      include: {
        rubric: true,
      },
    });
    if (!assignment || assignment.sectionId !== sectionId) {
      throw new NotFoundException('ASSIGNMENT_NOT_FOUND_IN_SECTION');
    }

    const gradedSubmissionCount = await this.prisma.gradeRecord.count({
      where: {
        submission: { assignmentId },
      },
    });

    if (assignment.rubric?.isLocked || gradedSubmissionCount > 0) {
      if (assignment.rubric && !assignment.rubric.isLocked) {
        await this.prisma.rubric.update({
          where: { id: assignment.rubric.id },
          data: { isLocked: true },
        });
      }
      throw new ConflictException({
        errorCode: 'RUBRIC_LOCKED',
        message: 'RUBRIC_LOCKED: Rubric cannot be modified once student grading has commenced',
      });
    }

    const totalPoints = validateRubricCriteriaPoints(assignment.maxScore, dto.criteria);

    const saved = await this.prisma.$transaction(async (tx) => {
      const rubric = await tx.rubric.upsert({
        where: { assignmentId },
        create: {
          assignmentId,
          title: dto.title.trim(),
          totalPoints,
          isLocked: false,
        },
        update: {
          title: dto.title.trim(),
          totalPoints,
        },
      });

      await tx.rubricCriterion.deleteMany({
        where: { rubricId: rubric.id },
      });

      const sortedCriteria = [...dto.criteria].sort((a, b) => a.orderIndex - b.orderIndex);
      for (let idx = 0; idx < sortedCriteria.length; idx += 1) {
        const crit = sortedCriteria[idx];
        await tx.rubricCriterion.create({
          data: {
            rubricId: rubric.id,
            title: crit.title.trim(),
            description: crit.description ?? null,
            maxPoints: crit.maxPoints,
            orderIndex: crit.orderIndex ?? idx,
            levelsJson: crit.levels.map((lvl) => ({
              id: lvl.id,
              label: lvl.label,
              points: lvl.points,
              description: lvl.description ?? '',
            })) as unknown as Prisma.InputJsonArray,
          },
        });
      }

      await this.auditService.record(
        {
          actorId,
          actorRole: GlobalRole.TEACHER,
          action: 'RUBRIC_UPSERTED',
          targetEntity: 'Rubric',
          targetId: rubric.id,
          afterJson: {
            assignmentId,
            title: rubric.title,
            totalPoints: rubric.totalPoints,
            criterionCount: sortedCriteria.length,
          },
        },
        tx,
      );

      return tx.rubric.findUniqueOrThrow({
        where: { id: rubric.id },
        include: {
          criteria: { orderBy: { orderIndex: 'asc' } },
        },
      });
    });

    return this.toRubricDto(saved);
  }

  private toRubricDto(rubric: {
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

  private toAssignmentDto(
    asgn: {
      id: string;
      sectionId: string;
      moduleId: string | null;
      title: string;
      instructionsMarkdown: string;
      submissionMode: string;
      isGroupAssignment: boolean;
      maxScore: number;
      weightPercent: number;
      availableFrom: Date;
      dueDate: Date;
      hardCutOffDate: Date;
      latePenaltyPerDayPercent: number;
      maxLatePenaltyPercent: number;
      maxAttempts: number;
      allowedMimeTypes: string[];
      maxFileSizeMb: number;
      giteaTemplateOwner: string | null;
      giteaTemplateRepo: string | null;
      peerReviewEnabled: boolean;
      peerReviewsPerStudent: number;
      peerReviewDueAt: Date | null;
      proctoringEnabled: boolean;
      isPublished: boolean;
      rubric?: {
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
      } | null;
    },
    ctx: {
      isUnlocked: boolean;
      unmetPrerequisites: AssignmentResponseDto['unmetPrerequisites'];
      effectiveDueDate: Date | null;
      mySubmissionStatus: SubmissionStatus | null;
    },
  ): AssignmentResponseDto {
    return {
      id: asgn.id,
      sectionId: asgn.sectionId,
      moduleId: asgn.moduleId,
      title: asgn.title,
      instructionsMarkdown: asgn.instructionsMarkdown,
      submissionMode: asgn.submissionMode as SubmissionMode,
      isGroupAssignment: asgn.isGroupAssignment,
      maxScore: asgn.maxScore,
      weightPercent: asgn.weightPercent,
      availableFrom: asgn.availableFrom.toISOString(),
      dueDate: asgn.dueDate.toISOString(),
      hardCutOffDate: asgn.hardCutOffDate.toISOString(),
      effectiveDueDate: ctx.effectiveDueDate?.toISOString() ?? null,
      latePenaltyPerDayPercent: asgn.latePenaltyPerDayPercent,
      maxLatePenaltyPercent: asgn.maxLatePenaltyPercent,
      maxAttempts: asgn.maxAttempts,
      allowedMimeTypes: asgn.allowedMimeTypes,
      maxFileSizeMb: asgn.maxFileSizeMb,
      giteaTemplateOwner: asgn.giteaTemplateOwner,
      giteaTemplateRepo: asgn.giteaTemplateRepo,
      peerReviewEnabled: asgn.peerReviewEnabled,
      peerReviewsPerStudent: asgn.peerReviewsPerStudent,
      peerReviewDueAt: asgn.peerReviewDueAt?.toISOString() ?? null,
      proctoringEnabled: asgn.proctoringEnabled,
      isPublished: asgn.isPublished,
      isUnlocked: ctx.isUnlocked,
      unmetPrerequisites: ctx.unmetPrerequisites,
      mySubmissionStatus: ctx.mySubmissionStatus,
      rubric: asgn.rubric ? this.toRubricDto(asgn.rubric) : null,
    };
  }
}
