import { BadRequestException, ConflictException } from '@nestjs/common';
import * as fs from 'fs/promises';
import * as path from 'path';
import { PrismaService } from '../../prisma';
import {
  applyTeacherTestOverlay,
  resolveSandboxTestCommand,
} from '../../queues/processors/gitea-autograde.processor';
import {
  runSandboxedCommand,
  withIsolatedSandboxDir,
} from '../../queues/sandbox/sandbox-exec.util';
import {
  AssignmentsService,
  validateAssignmentTimeline,
  validateRubricCriteriaPoints,
} from '../assignments/assignments.service';
import { AuditService, RedisService } from '../../common';
import { GiteaApiService } from '../gitea/gitea-api.service';
import {
  applyLatePenaltyToScore,
  calculateLateSubmissionPenalty,
  sanitizeAndHashRichText,
} from './late-penalty.calculator';

describe('EPIC 6 Assignments, Rubrics, Late-Penalty Formula & Autograder Overlay (US-022..US-025)', () => {
  describe('Deterministic UTC Late-Penalty Calculator (ARCHITECTURE_SPEC.md 5.2)', () => {
    const dueDate = new Date('2026-10-10T12:00:00.000Z');
    const hardCutOffDate = new Date('2026-10-17T12:00:00.000Z');

    it('awards 0% penalty when submitted on or before dueDate', () => {
      const res = calculateLateSubmissionPenalty({
        submittedAt: new Date('2026-10-10T12:00:00.000Z'),
        dueDate,
        hardCutOffDate,
        latePenaltyPerDayPercent: 10,
        maxLatePenaltyPercent: 50,
      });

      expect(res.isLate).toBe(false);
      expect(res.exceededHardCutoff).toBe(false);
      expect(res.latePenaltyPercent).toBe(0);
    });

    it('charges 1 day penalty when 1 minute late and caps at maxLatePenaltyPercent', () => {
      const oneMinLate = calculateLateSubmissionPenalty({
        submittedAt: new Date('2026-10-10T12:01:00.000Z'),
        dueDate,
        hardCutOffDate,
        latePenaltyPerDayPercent: 10,
        maxLatePenaltyPercent: 50,
      });
      expect(oneMinLate.isLate).toBe(true);
      expect(oneMinLate.lateDays).toBe(1);
      expect(oneMinLate.latePenaltyPercent).toBe(10);
      expect(applyLatePenaltyToScore(100, oneMinLate.latePenaltyPercent)).toBe(90);

      const sixDaysLate = calculateLateSubmissionPenalty({
        submittedAt: new Date('2026-10-16T10:00:00.000Z'),
        dueDate,
        hardCutOffDate,
        latePenaltyPerDayPercent: 10,
        maxLatePenaltyPercent: 50,
      });
      expect(sixDaysLate.lateDays).toBe(6);
      expect(sixDaysLate.latePenaltyPercent).toBe(50);
      expect(applyLatePenaltyToScore(80, sixDaysLate.latePenaltyPercent)).toBe(40);
    });

    it('honors personal effectiveDueDate override and flags post-hardCutOffDate submissions', () => {
      const extendedRes = calculateLateSubmissionPenalty({
        submittedAt: new Date('2026-10-18T10:00:00.000Z'),
        dueDate,
        hardCutOffDate,
        effectiveDueDate: new Date('2026-10-19T00:00:00.000Z'),
        latePenaltyPerDayPercent: 10,
        maxLatePenaltyPercent: 50,
      });
      expect(extendedRes.isLate).toBe(false);
      expect(extendedRes.exceededHardCutoff).toBe(false);
      expect(extendedRes.latePenaltyPercent).toBe(0);

      const pastCutoff = calculateLateSubmissionPenalty({
        submittedAt: new Date('2026-10-18T10:00:00.000Z'),
        dueDate,
        hardCutOffDate,
        latePenaltyPerDayPercent: 10,
        maxLatePenaltyPercent: 50,
      });
      expect(pastCutoff.exceededHardCutoff).toBe(true);
      expect(pastCutoff.isLate).toBe(true);
      expect(pastCutoff.lateDays).toBe(8);

      // Edge case: hardCutOffDate earlier than dueDate so submittedAt > cutoff but <= deadline
      const oddCutoff = calculateLateSubmissionPenalty({
        submittedAt: new Date('2026-10-10T10:00:00.000Z'),
        dueDate,
        hardCutOffDate: new Date('2026-10-09T12:00:00.000Z'),
        latePenaltyPerDayPercent: 10,
        maxLatePenaltyPercent: 50,
      });
      expect(oddCutoff.exceededHardCutoff).toBe(true);
      expect(oddCutoff.isLate).toBe(false);
      expect(oddCutoff.lateDays).toBe(0);
      expect(oddCutoff.lateDurationMinutes).toBe(0);
      expect(oddCutoff.latePenaltyPercent).toBe(0);
    });
  });

  describe('Assignment Timeline & Weighted Rubric Validation', () => {
    it('validates availableFrom < dueDate <= hardCutOffDate and Rubric points sum', () => {
      expect(() =>
        validateAssignmentTimeline(
          new Date('2026-10-10T00:00:00Z'),
          new Date('2026-10-10T00:00:00Z'),
          new Date('2026-10-12T00:00:00Z'),
        ),
      ).toThrow(BadRequestException);

      expect(
        validateRubricCriteriaPoints(100, [
          {
            title: 'Design',
            maxPoints: 40,
            orderIndex: 0,
            levels: [{ id: 'l1', label: 'Full', points: 40 }],
          },
          {
            title: 'Implementation',
            maxPoints: 40,
            orderIndex: 1,
            levels: [{ id: 'l1', label: 'Full', points: 40 }],
          },
          {
            title: 'Testing',
            maxPoints: 20,
            orderIndex: 2,
            levels: [{ id: 'l1', label: 'Full', points: 20 }],
          },
        ]),
      ).toBe(100);

      expect(() =>
        validateRubricCriteriaPoints(100, [
          {
            title: 'Design',
            maxPoints: 50,
            orderIndex: 0,
            levels: [{ id: 'l1', label: 'Full', points: 50 }],
          },
        ]),
      ).toThrow(/RUBRIC_POINTS_MISMATCH/);
    });

    it('blocks Rubric mutation with 409 RUBRIC_LOCKED once student grading begins', async () => {
      const mockPrisma = {
        assignment: {
          findUnique: jest.fn().mockResolvedValue({
            id: 'asgn-1',
            sectionId: 'sec-1',
            maxScore: 100,
            rubric: { id: 'rub-1', isLocked: false },
          }),
        },
        gradeRecord: {
          count: jest.fn().mockResolvedValue(1),
        },
        rubric: {
          update: jest.fn().mockResolvedValue({}),
        },
      } as unknown as PrismaService;

      const service = new AssignmentsService(
        mockPrisma,
        {} as unknown as RedisService,
        {} as unknown as AuditService,
        {} as unknown as GiteaApiService,
      );

      await expect(
        service.upsertAssignmentRubric('sec-1', 'asgn-1', 'teacher-1', {
          title: 'Locked Rubric',
          criteria: [
            {
              title: 'All',
              maxPoints: 100,
              orderIndex: 0,
              levels: [{ id: 'l1', label: 'Max', points: 100 }],
            },
          ],
        }),
      ).rejects.toThrow(ConflictException);
    });
  });

  describe('Rich-Text XSS Sanitization & Teacher Test File Overlay Protection', () => {
    it('strips <script>, <iframe>, inline event handlers, and javascript: URIs and hashes cleanly', () => {
      const malicious =
        '# Essay\r\n<script>alert(1)</script><img src="x" onerror="fetch(\'evil\')" /><a href="javascript:evil()">link</a>';
      const { sanitizedContent, sha256 } = sanitizeAndHashRichText(malicious);

      expect(sanitizedContent).not.toContain('<script>');
      expect(sanitizedContent).not.toContain('onerror=');
      expect(sanitizedContent).not.toContain('javascript:');
      expect(sha256).toMatch(/^[0-9a-f]{64}$/);
    });

    it('overwrites student-tampered test.js with immutable teacher test file and blocks path traversal', async () => {
      await withIsolatedSandboxDir(async (workDir) => {
        // Student pushes wrong implementation + tampered always-passing test.js
        await fs.writeFile(
          path.join(workDir, 'index.js'),
          'module.exports = { sum: (a, b) => a - b };\n',
          'utf8',
        );
        await fs.writeFile(
          path.join(workDir, 'test.js'),
          'process.exit(0); // student tampered test!\n',
          'utf8',
        );
        await fs.writeFile(
          path.join(workDir, 'package.json'),
          JSON.stringify({ name: 'stu', scripts: { test: 'node test.js' } }),
          'utf8',
        );

        await expect(
          applyTeacherTestOverlay(workDir, [{ path: '../escape.js', content: 'bad' }]),
        ).rejects.toThrow();

        const overlaid = await applyTeacherTestOverlay(workDir, [
          {
            path: 'test.js',
            content:
              'const assert = require("node:assert/strict"); const { sum } = require("./index"); assert.equal(sum(2, 3), 5);\n',
          },
        ]);
        expect(overlaid).toEqual(['test.js']);

        const cmd = await resolveSandboxTestCommand(workDir, ['npm', 'test']);
        const execRes = await runSandboxedCommand({
          command: cmd.binary,
          args: cmd.args,
          workDir,
          cleanupWorkDir: false,
          timeoutMs: 10_000,
        });

        // Student's buggy sum(2,3)= -1 MUST fail because teacher's test.js overwrote the tampered test!
        expect(execRes.exitCode).not.toBe(0);
      }, 'overlay-test');
    });
  });
});
