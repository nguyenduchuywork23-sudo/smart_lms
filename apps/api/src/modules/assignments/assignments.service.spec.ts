import { BadRequestException, NotFoundException } from '@nestjs/common';
import { SectionRole, SubmissionMode, SubmissionStatus } from '@smart-lms/shared';
import {
  AssignmentsService,
  validateAssignmentTimeline,
  validateRubricCriteriaPoints,
} from './assignments.service';
import { AuditService, RedisService } from '../../common';
import { PrismaService } from '../../prisma';
import { GiteaApiService } from '../gitea/gitea-api.service';

describe('AssignmentsService (US-022)', () => {
  let service: AssignmentsService;
  let prisma: {
    courseSection: { findUnique: jest.Mock };
    assignment: { findMany: jest.Mock; findUnique: jest.Mock; create: jest.Mock; update: jest.Mock };
    unlockRule: { findMany: jest.Mock };
    learningTelemetry: { findMany: jest.Mock };
    lesson: { findMany: jest.Mock };
    module: { findMany: jest.Mock };
    submission: { findMany: jest.Mock };
    gradeRecord: { count: jest.Mock };
    rubric: { findUnique: jest.Mock; upsert: jest.Mock };
    rubricCriterion: { deleteMany: jest.Mock; create: jest.Mock };
    $transaction: jest.Mock;
  };
  let redis: { getJson: jest.Mock; setJson: jest.Mock; set: jest.Mock; del: jest.Mock };
  let audit: { record: jest.Mock };
  let gitea: { ensureAssignmentTemplateRepo: jest.Mock };

  const baseDates = {
    availableFrom: '2026-01-01T00:00:00.000Z',
    dueDate: '2026-01-10T00:00:00.000Z',
    hardCutOffDate: '2026-01-12T00:00:00.000Z',
  };

  beforeEach(() => {
    prisma = {
      courseSection: { findUnique: jest.fn() },
      assignment: {
        findMany: jest.fn(),
        findUnique: jest.fn(),
        create: jest.fn(),
        update: jest.fn(),
      },
      unlockRule: { findMany: jest.fn() },
      learningTelemetry: { findMany: jest.fn() },
      lesson: { findMany: jest.fn().mockResolvedValue([]) },
      module: { findMany: jest.fn().mockResolvedValue([]) },
      submission: { findMany: jest.fn().mockResolvedValue([]) },
      gradeRecord: { count: jest.fn().mockResolvedValue(0) },
      rubric: { findUnique: jest.fn(), upsert: jest.fn() },
      rubricCriterion: { deleteMany: jest.fn(), create: jest.fn() },
      $transaction: jest.fn(async (cb) => cb(prisma)),
    };
    redis = {
      getJson: jest.fn().mockResolvedValue(null),
      setJson: jest.fn().mockResolvedValue(undefined),
      set: jest.fn().mockResolvedValue(undefined),
      del: jest.fn().mockResolvedValue(undefined),
    };
    audit = { record: jest.fn().mockResolvedValue(undefined) };
    gitea = {
      ensureAssignmentTemplateRepo: jest
        .fn()
        .mockResolvedValue({ owner: 'org', repoName: 'tpl-1', cloneUrl: 'http://gitea/org/tpl-1.git' }),
    };

    service = new AssignmentsService(
      prisma as unknown as PrismaService,
      redis as unknown as RedisService,
      audit as unknown as AuditService,
      gitea as unknown as GiteaApiService,
    );
  });

  describe('validateAssignmentTimeline', () => {
    it('accepts valid chronological dates', () => {
      expect(() =>
        validateAssignmentTimeline(
          new Date(baseDates.availableFrom),
          new Date(baseDates.dueDate),
          new Date(baseDates.hardCutOffDate),
        ),
      ).not.toThrow();
    });

    it('throws INVALID_ASSIGNMENT_DATES on NaN dates', () => {
      expect(() =>
        validateAssignmentTimeline(new Date('invalid'), new Date(baseDates.dueDate), new Date(baseDates.hardCutOffDate)),
      ).toThrow(BadRequestException);
    });

    it('throws INVALID_ASSIGNMENT_TIMELINE when availableFrom >= dueDate', () => {
      expect(() =>
        validateAssignmentTimeline(
          new Date(baseDates.dueDate),
          new Date(baseDates.dueDate),
          new Date(baseDates.hardCutOffDate),
        ),
      ).toThrow(BadRequestException);
    });

    it('throws INVALID_ASSIGNMENT_TIMELINE when dueDate > hardCutOffDate', () => {
      expect(() =>
        validateAssignmentTimeline(
          new Date(baseDates.availableFrom),
          new Date(baseDates.hardCutOffDate),
          new Date(baseDates.dueDate),
        ),
      ).toThrow(BadRequestException);
    });
  });

  describe('validateRubricCriteriaPoints', () => {
    it('returns total points when criteria match assignmentMaxScore', () => {
      const total = validateRubricCriteriaPoints(100, [
        {
          title: 'Correctness',
          maxPoints: 60,
          orderIndex: 0,
          levels: [{ id: 'l1', label: 'Full', points: 60, description: 'All pass' }],
        },
        {
          title: 'Style',
          maxPoints: 40,
          orderIndex: 1,
          levels: [{ id: 'l2', label: 'Clean', points: 40, description: 'Clean code' }],
        },
      ]);
      expect(total).toBe(100);
    });

    it('throws RUBRIC_CRITERIA_REQUIRED when empty', () => {
      expect(() => validateRubricCriteriaPoints(100, [])).toThrow(BadRequestException);
    });

    it('throws INVALID_CRITERION_POINTS when maxPoints <= 0', () => {
      expect(() =>
        validateRubricCriteriaPoints(100, [{ title: 'Bad', maxPoints: 0, orderIndex: 0, levels: [] }]),
      ).toThrow(BadRequestException);
    });

    it('throws INVALID_RUBRIC_LEVEL_POINTS when level points exceed criterion maxPoints', () => {
      expect(() =>
        validateRubricCriteriaPoints(100, [
          {
            title: 'Bad Level',
            maxPoints: 50,
            orderIndex: 0,
            levels: [{ id: 'l1', label: 'Too High', points: 60, description: 'Invalid' }],
          },
        ]),
      ).toThrow(BadRequestException);
    });
  });

  describe('createAssignment', () => {
    it('creates a FILE_UPLOAD assignment and records audit log', async () => {
      prisma.courseSection.findUnique.mockResolvedValue({
        id: 'sec-1',
        sectionCode: 'CS301-01',
        course: { code: 'CS301' },
      });
      prisma.assignment.create.mockResolvedValue({
        id: 'asgn-1',
        sectionId: 'sec-1',
        title: 'Lab 1',
        description: 'Upload PDF',
        submissionMode: SubmissionMode.FILE_UPLOAD,
        maxScore: 100,
        availableFrom: new Date(baseDates.availableFrom),
        dueDate: new Date(baseDates.dueDate),
        hardCutOffDate: new Date(baseDates.hardCutOffDate),
        latePenaltyPerDayPercent: 10,
        maxAttempts: 3,
        isPublished: true,
        giteaTemplateOwner: null,
        giteaTemplateRepo: null,
        rubric: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      const res = await service.createAssignment('sec-1', 'teacher-1', {
        title: 'Lab 1',
        instructionsMarkdown: '# Instructions',
        submissionMode: SubmissionMode.FILE_UPLOAD,
        maxScore: 100,
        ...baseDates,
        latePenaltyPerDayPercent: 10,
        maxAttempts: 3,
        isPublished: true,
      });

      expect(res.id).toBe('asgn-1');
      expect(gitea.ensureAssignmentTemplateRepo).not.toHaveBeenCalled();
      expect(audit.record).toHaveBeenCalledTimes(1);
    });

    it('throws NotFoundException when section does not exist', async () => {
      prisma.courseSection.findUnique.mockResolvedValue(null);
      await expect(
        service.createAssignment('missing-sec', 'teacher-1', {
          title: 'Lab 1',
          instructionsMarkdown: '# Instructions',
          submissionMode: SubmissionMode.RICH_TEXT,
          maxScore: 100,
          ...baseDates,
        }),
      ).rejects.toThrow(NotFoundException);
    });

    it('provisions Gitea template repo when submissionMode is GITEA_REPO', async () => {
      prisma.courseSection.findUnique.mockResolvedValue({
        id: 'sec-1',
        sectionCode: 'CS301-01',
        course: { code: 'CS301' },
      });
      prisma.assignment.create.mockResolvedValue({
        id: 'asgn-git',
        sectionId: 'sec-1',
        title: 'Git Lab',
        description: 'Push code',
        submissionMode: SubmissionMode.GITEA_REPO,
        maxScore: 100,
        availableFrom: new Date(baseDates.availableFrom),
        dueDate: new Date(baseDates.dueDate),
        hardCutOffDate: new Date(baseDates.hardCutOffDate),
        latePenaltyPerDayPercent: 0,
        maxAttempts: 5,
        isPublished: true,
        giteaTemplateOwner: 'org',
        giteaTemplateRepo: 'tpl-1',
        rubric: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      const res = await service.createAssignment('sec-1', 'teacher-1', {
        title: 'Git Lab',
        instructionsMarkdown: '# Instructions',
        submissionMode: SubmissionMode.GITEA_REPO,
        maxScore: 100,
        ...baseDates,
      });

      expect(res.id).toBe('asgn-git');
      expect(res.giteaTemplateRepo).toBe('tpl-1');
    });
  });

  describe('listSectionAssignments', () => {
    it('filters unpublished assignments for STUDENT', async () => {
      prisma.courseSection.findUnique.mockResolvedValue({ id: 'sec-1' });
      prisma.assignment.findMany.mockResolvedValue([
        {
          id: 'asgn-pub',
          sectionId: 'sec-1',
          title: 'Published',
          description: 'D',
          submissionMode: SubmissionMode.RICH_TEXT,
          maxScore: 100,
          availableFrom: new Date(baseDates.availableFrom),
          dueDate: new Date(baseDates.dueDate),
          hardCutOffDate: new Date(baseDates.hardCutOffDate),
          latePenaltyPerDayPercent: 0,
          maxAttempts: 1,
          isPublished: true,
          giteaTemplateOwner: null,
          giteaTemplateRepo: null,
          rubric: null,
          submissions: [{ id: 'sub-1', status: SubmissionStatus.SUBMITTED, attempts: [{ id: 'att-1' }] }],
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      ]);
      prisma.unlockRule.findMany.mockResolvedValue([]);
      prisma.learningTelemetry.findMany.mockResolvedValue([]);

      const res = await service.listSectionAssignments('sec-1', 'student-1', SectionRole.STUDENT);

      expect(prisma.assignment.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { sectionId: 'sec-1', isPublished: true },
        }),
      );
      expect(res).toHaveLength(1);
    });
  });

  describe('updateAssignment', () => {
    it('throws NotFoundException when assignment does not exist', async () => {
      prisma.assignment.findUnique.mockResolvedValue(null);
      await expect(
        service.updateAssignment('missing-asgn', 'teacher-1', { title: 'New' }),
      ).rejects.toThrow(NotFoundException);
    });
  });

  describe('upsertAssignmentRubric', () => {
    it('throws NotFoundException when assignment does not exist', async () => {
      prisma.assignment.findUnique.mockResolvedValue(null);
      await expect(
        service.upsertAssignmentRubric('sec-1', 'missing-asgn', 'teacher-1', {
          title: 'Rubric',
          criteria: [{ title: 'C1', maxPoints: 100, orderIndex: 0, levels: [] }],
        }),
      ).rejects.toThrow(NotFoundException);
    });

    it('throws ConflictException when total criterion points != assignment maxScore', async () => {
      prisma.assignment.findUnique.mockResolvedValue({
        id: 'asgn-1',
        sectionId: 'sec-1',
        maxScore: 100,
      });
      await expect(
        service.upsertAssignmentRubric('sec-1', 'asgn-1', 'teacher-1', {
          title: 'Rubric',
          criteria: [
            {
              title: 'C1',
              maxPoints: 50,
              orderIndex: 0,
              levels: [{ id: 'l1', label: 'Ok', points: 50, description: 'ok' }],
            },
          ],
        }),
      ).rejects.toThrow(BadRequestException);
    });
  });
});
