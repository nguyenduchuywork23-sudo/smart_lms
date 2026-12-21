import { ConflictException } from '@nestjs/common';
import {
  AnnotationTargetType,
  AutogradeStatus,
  SectionRole,
  SubmissionMode,
  SubmissionStatus,
} from '@smart-lms/shared';
import { RedisService } from '../../common';
import { PrismaService } from '../../prisma';
import { QueuesProducerService } from '../../queues';
import { StorageService } from '../storage/storage.service';
import {
  maskStudentSubmissionStatus,
  SubmissionsService,
} from '../submissions/submissions.service';
import {
  buildGiteaUsernameCandidates,
  deriveBaseGiteaUsername,
  formatGiteaPublicSshUrl,
  GITEA_RESERVED_USERNAMES,
  GiteaApiService,
} from './gitea-api.service';

describe('US-025 & US-026 Regression Unit Suite: Collision-Free Gitea Provisioning, SSH URL Hygiene & Draft Grade Masking', () => {
  const originalFetch = global.fetch;
  const originalEnv = { ...process.env };

  afterEach(() => {
    global.fetch = originalFetch;
    process.env = { ...originalEnv };
    jest.restoreAllMocks();
  });

  describe('Gitea Base Username Sanitization & Reserved Name Protection', () => {
    it('derives lowercase [a-z0-9-]+ username (max 26 chars, no leading/trailing/double hyphens) preferring institutionalCode over email', () => {
      expect(
        deriveBaseGiteaUsername({
          institutionalCode: '  STU__2026--0099!! ',
          email: 'ignored.local@lms.edu',
        }),
      ).toBe('stu-2026-0099');

      expect(
        deriveBaseGiteaUsername({
          institutionalCode: null,
          email: '..Nguyen.Duc__Huy+Lab@smart-lms.app',
        }),
      ).toBe('nguyen-duc-huy-lab');

      const veryLong = deriveBaseGiteaUsername({
        institutionalCode: 'DEPT-COMPUTER-SCIENCE-2026-COHORT-9999',
        email: 'long@lms.edu',
      });
      expect(veryLong.length).toBeLessThanOrEqual(26);
      expect(veryLong).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
    });

    it('prefixes lms- for every Gitea reserved system username', () => {
      const mandatoryReserved = [
        'admin',
        'administrator',
        'root',
        'git',
        'gitea',
        'api',
        'org',
        'orgs',
        'user',
        'users',
        'repo',
        'repos',
        'login',
        'logout',
        'explore',
        'raw',
        'metrics',
        'healthz',
        'swagger',
        'oauth2',
        'webhooks',
      ];

      for (const word of mandatoryReserved) {
        expect(GITEA_RESERVED_USERNAMES.has(word)).toBe(true);
        const derived = deriveBaseGiteaUsername({
          institutionalCode: null,
          email: `${word}@dept.lms.edu`,
        });
        expect(derived).toBe(`lms-${word}`);
        expect(derived.length).toBeLessThanOrEqual(26);
      }
    });

    it('builds deterministic escalating UUID suffix candidates (-uuid6 -> -uuid10 -> -uuid10-counter)', () => {
      const candidates = buildGiteaUsernameCandidates(
        'collision-stu',
        'a1b2c3d4-e5f6-4789-8012-3456789abcde',
      );
      expect(candidates[0]).toBe('collision-stu');
      expect(candidates[1]).toBe('collision-stu-a1b2c3');
      expect(candidates[2]).toBe('collision-stu-a1b2c3d4e5');
      expect(candidates[3]).toBe('collision-stu-a1b2c3d4e5-1');
    });
  });

  describe('Gitea Collision-Free Account Resolution (DB + Gitea Users + Gitea Orgs + P2002 Retry)', () => {
    it('links existing unowned Gitea user when email matches case-insensitively', async () => {
      const mockPrisma = {
        user: {
          findUniqueOrThrow: jest.fn().mockResolvedValue({
            id: '11111111-2222-4333-8444-555555555555',
            email: 'Alice.Match@lms.edu',
            fullName: 'Alice Match',
            institutionalCode: null,
            giteaUsername: null,
            giteaUserId: null,
          }),
          findFirst: jest.fn().mockResolvedValue(null),
          update: jest.fn().mockResolvedValue({
            giteaUsername: 'alice-match',
            giteaUserId: 77,
          }),
        },
        systemSetting: { findUnique: jest.fn().mockResolvedValue(null) },
      } as unknown as PrismaService;

      process.env.GITEA_ADMIN_TOKEN = 'valid_bootstrapped_token_1234567890';

      global.fetch = jest.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.endsWith('/api/v1/orgs/alice-match')) {
          return new Response('', { status: 404 });
        }
        if (url.endsWith('/api/v1/users/alice-match')) {
          return new Response(
            JSON.stringify({
              id: 77,
              login: 'alice-match',
              email: 'alice.match@lms.edu',
            }),
            { status: 200 },
          );
        }
        throw new Error(`Unexpected fetch URL: ${url}`);
      }) as typeof fetch;

      const service = new GiteaApiService(mockPrisma);
      const resolved = await service.ensureCollisionFreeLmsGiteaAccount(
        '11111111-2222-4333-8444-555555555555',
      );

      expect(resolved).toEqual({
        userId: '11111111-2222-4333-8444-555555555555',
        email: 'Alice.Match@lms.edu',
        giteaUsername: 'alice-match',
        giteaUserId: 77,
      });
    });

    it('never hijacks another LMS user, Gitea org, or different-email Gitea user and recovers from P2002 race', async () => {
      const userId = 'abcdef12-3456-4789-8000-112233445566';
      let updateCallCount = 0;

      const mockPrisma = {
        user: {
          findUniqueOrThrow: jest.fn().mockResolvedValue({
            id: userId,
            email: 'collide@b.lms.edu',
            fullName: 'Collide Student B',
            institutionalCode: null,
            giteaUsername: null,
            giteaUserId: null,
          }),
          findFirst: jest.fn(async (args: { where?: { giteaUsername?: string } }) => {
            // Base candidate 'collide' is owned by another LMS student in PostgreSQL
            if (args.where?.giteaUsername === 'collide') {
              return { id: 'other-lms-user-id' };
            }
            return null;
          }),
          findUnique: jest.fn().mockResolvedValue({
            giteaUsername: null,
            giteaUserId: null,
          }),
          update: jest.fn(async (args: { data: { giteaUsername: string; giteaUserId: number | null } }) => {
            updateCallCount += 1;
            if (updateCallCount === 1) {
              // Simulate concurrent P2002 race on 10-char suffix candidate
              const p2002 = Object.assign(new Error('Unique constraint failed'), {
                code: 'P2002',
              });
              throw p2002;
            }
            return {
              giteaUsername: args.data.giteaUsername,
              giteaUserId: args.data.giteaUserId,
            };
          }),
        },
        systemSetting: { findUnique: jest.fn().mockResolvedValue(null) },
      } as unknown as PrismaService;

      process.env.GITEA_ADMIN_TOKEN = 'valid_bootstrapped_token_1234567890';
      const createdPayloads: Array<Record<string, unknown>> = [];

      global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? 'GET';

        // 6-char candidate 'collide-abcdef' collides with an existing Gitea user owning a DIFFERENT email
        if (url.endsWith('/api/v1/orgs/collide-abcdef')) {
          return new Response('', { status: 404 });
        }
        if (url.endsWith('/api/v1/users/collide-abcdef')) {
          return new Response(
            JSON.stringify({
              id: 501,
              login: 'collide-abcdef',
              email: 'someone.else@external.org',
            }),
            { status: 200 },
          );
        }

        // 10-char candidate 'collide-abcdef1234' is free in Gitea, created, hits DB P2002, and cleans up
        if (url.endsWith('/api/v1/orgs/collide-abcdef1234')) {
          return new Response('', { status: 404 });
        }
        if (url.endsWith('/api/v1/users/collide-abcdef1234') && method === 'GET') {
          return new Response('', { status: 404 });
        }
        if (url.endsWith('/api/v1/admin/users/collide-abcdef1234') && method === 'DELETE') {
          return new Response(null, { status: 204 });
        }

        // Counter candidate 'collide-abcdef1234-1' succeeds end-to-end
        if (url.endsWith('/api/v1/orgs/collide-abcdef1234-1')) {
          return new Response('', { status: 404 });
        }
        if (url.endsWith('/api/v1/users/collide-abcdef1234-1') && method === 'GET') {
          return new Response('', { status: 404 });
        }

        if (url.endsWith('/api/v1/admin/users') && method === 'POST') {
          const parsed = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
          createdPayloads.push(parsed);
          return new Response(
            JSON.stringify({
              id: 902,
              login: parsed.username,
              email: parsed.email,
            }),
            { status: 201 },
          );
        }

        throw new Error(`Unexpected fetch ${method} ${url}`);
      }) as typeof fetch;

      const service = new GiteaApiService(mockPrisma);
      const resolved = await service.ensureCollisionFreeLmsGiteaAccount(userId);

      expect(resolved.giteaUsername).toBe('collide-abcdef1234-1');
      expect(resolved.giteaUserId).toBe(902);
      expect(createdPayloads.length).toBe(2);
      expect(createdPayloads[1]?.must_change_password).toBe(false);
      expect(typeof createdPayloads[1]?.password).toBe('string');
      expect(String(createdPayloads[1]?.password).length).toBeGreaterThanOrEqual(24);
    });

    it('rejects pre-existing giteaUsername with mismatched giteaUserId, mismatched email, admin flag, cross-user ID ownership, or stale 404 without calling PUT collaborators', async () => {
      process.env.GITEA_ADMIN_TOKEN = 'valid_bootstrapped_token_1234567890';
      const putCollabCalls: string[] = [];

      // 1) Stored giteaUserId (101) != live Gitea id (202) -> 409 GITEA_USER_IDENTITY_MISMATCH
      const prismaIdMismatch = {
        user: {
          findUniqueOrThrow: jest.fn().mockResolvedValue({
            id: 'stu-id-mismatch',
            email: 'same@lms.edu',
            fullName: 'ID Mismatch Student',
            institutionalCode: null,
            giteaUsername: 'preset-stu',
            giteaUserId: 101,
          }),
          findFirst: jest.fn().mockResolvedValue(null),
        },
        systemSetting: { findUnique: jest.fn().mockResolvedValue(null) },
      } as unknown as PrismaService;

      global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (init?.method === 'PUT' && url.includes('/collaborators/')) {
          putCollabCalls.push(url);
        }
        if (url.endsWith('/api/v1/orgs/pre-set-stu') || url.endsWith('/api/v1/orgs/preSet-stu') || url.endsWith('/api/v1/orgs/pre-set')) {
          return new Response('', { status: 404 });
        }
        if (url.includes('/api/v1/orgs/')) {
          return new Response('', { status: 404 });
        }
        if (url.endsWith('/api/v1/users/preset-stu') || url.endsWith('/api/v1/users/pre%20set-stu') || url.includes('/api/v1/users/')) {
          return new Response(
            JSON.stringify({
              id: 202,
              login: 'pre-set-stu',
              email: 'same@lms.edu',
              is_admin: false,
            }),
            { status: 200 },
          );
        }
        throw new Error(`Unexpected fetch: ${url}`);
      }) as typeof fetch;

      (prismaIdMismatch.user.findUniqueOrThrow as jest.Mock).mockResolvedValue({
        id: 'stu-id-mismatch',
        email: 'same@lms.edu',
        fullName: 'ID Mismatch Student',
        institutionalCode: null,
        giteaUsername: 'pre-set-stu',
        giteaUserId: 101,
      });

      const svc1 = new GiteaApiService(prismaIdMismatch);
      await expect(
        svc1.ensureCollisionFreeLmsGiteaAccount('stu-id-mismatch'),
      ).rejects.toThrow(ConflictException);

      // 2) Pre-existing giteaUsername (giteaUserId: null) where live Gitea user has DIFFERENT email -> 409
      const prismaEmailMismatch = {
        user: {
          findUniqueOrThrow: jest.fn().mockResolvedValue({
            id: 'stu-email-mismatch',
            email: 'attacker@lms.edu',
            fullName: 'Attacker Student',
            institutionalCode: null,
            giteaUsername: 'victim-handle',
            giteaUserId: null,
          }),
          findFirst: jest.fn().mockResolvedValue(null),
        },
        systemSetting: { findUnique: jest.fn().mockResolvedValue(null) },
      } as unknown as PrismaService;

      global.fetch = jest.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/api/v1/orgs/')) {
          return new Response('', { status: 404 });
        }
        if (url.endsWith('/api/v1/users/victim-handle')) {
          return new Response(
            JSON.stringify({
              id: 303,
              login: 'victim-handle',
              email: 'real.victim@lms.edu',
              is_admin: false,
            }),
            { status: 200 },
          );
        }
        throw new Error(`Unexpected fetch: ${url}`);
      }) as typeof fetch;

      const svc2 = new GiteaApiService(prismaEmailMismatch);
      await expect(
        svc2.ensureCollisionFreeLmsGiteaAccount('stu-email-mismatch'),
      ).rejects.toThrow(ConflictException);

      // 3) Pre-existing giteaUsername where live Gitea user has is_admin: true -> 409
      global.fetch = jest.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.includes('/api/v1/orgs/')) {
          return new Response('', { status: 404 });
        }
        if (url.endsWith('/api/v1/users/victim-handle')) {
          return new Response(
            JSON.stringify({
              id: 1,
              login: 'victim-handle',
              email: 'attacker@lms.edu',
              is_admin: true,
            }),
            { status: 200 },
          );
        }
        throw new Error(`Unexpected fetch: ${url}`);
      }) as typeof fetch;

      await expect(
        svc2.ensureCollisionFreeLmsGiteaAccount('stu-email-mismatch'),
      ).rejects.toThrow(ConflictException);

      // 4) Pre-existing giteaUsername + non-null giteaUserId where live Gitea returns 404 -> 409 (never silently recreated!)
      const prismaMissing404 = {
        user: {
          findUniqueOrThrow: jest.fn().mockResolvedValue({
            id: 'stu-stale-404',
            email: 'stale@lms.edu',
            fullName: 'Stale Renamed Student',
            institutionalCode: null,
            giteaUsername: 'renamed-in-gitea',
            giteaUserId: 4040,
          }),
          findFirst: jest.fn().mockResolvedValue(null),
        },
        systemSetting: { findUnique: jest.fn().mockResolvedValue(null) },
      } as unknown as PrismaService;

      let postCreateCalled = false;
      global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (init?.method === 'POST' && url.endsWith('/api/v1/admin/users')) {
          postCreateCalled = true;
        }
        if (url.includes('/api/v1/orgs/') || url.includes('/api/v1/users/')) {
          return new Response('', { status: 404 });
        }
        throw new Error(`Unexpected fetch: ${url}`);
      }) as typeof fetch;

      const svc3 = new GiteaApiService(prismaMissing404);
      await expect(
        svc3.ensureCollisionFreeLmsGiteaAccount('stu-stale-404'),
      ).rejects.toThrow(ConflictException);
      expect(postCreateCalled).toBe(false);

      // 5) Direct ensureRepositoryWriteCollaborator pre-grant guard blocks mismatched live ID without calling PUT .../collaborators/...
      global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (init?.method === 'PUT' && url.includes('/collaborators/')) {
          putCollabCalls.push(url);
          return new Response(null, { status: 204 });
        }
        if (url.endsWith('/api/v1/users/legit-handle')) {
          return new Response(
            JSON.stringify({
              id: 999,
              login: 'legit-handle',
              email: 'legit@lms.edu',
              is_admin: false,
            }),
            { status: 200 },
          );
        }
        throw new Error(`Unexpected fetch: ${url}`);
      }) as typeof fetch;

      await expect(
        svc1.ensureRepositoryWriteCollaborator(
          'lms-cs301',
          'lab1-stu',
          'legit-handle',
          {
            userId: 'stu-legit',
            giteaUserId: 555,
            email: 'legit@lms.edu',
          },
        ),
      ).rejects.toThrow(ConflictException);
      expect(putCollabCalls).toEqual([]);
    });

    it('binds giteaUserId and grants write collaborator access for a legitimate pre-existing giteaUsername with matching email', async () => {
      process.env.GITEA_ADMIN_TOKEN = 'valid_bootstrapped_token_1234567890';
      const putCollabCalls: string[] = [];

      const prismaLegit = {
        user: {
          findUniqueOrThrow: jest.fn().mockResolvedValue({
            id: 'stu-legit-pre',
            email: 'legit.pre@lms.edu',
            fullName: 'Legit Pre-Set Student',
            institutionalCode: null,
            giteaUsername: 'legit-pre-stu',
            giteaUserId: null,
          }),
          findFirst: jest.fn().mockResolvedValue(null),
          update: jest.fn().mockResolvedValue({
            giteaUsername: 'legit-pre-stu',
            giteaUserId: 808,
          }),
        },
        systemSetting: { findUnique: jest.fn().mockResolvedValue(null) },
      } as unknown as PrismaService;

      global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? 'GET';
        if (url.endsWith('/api/v1/orgs/legit-pre-stu')) {
          return new Response('', { status: 404 });
        }
        if (url.endsWith('/api/v1/users/legit-pre-stu') && method === 'GET') {
          return new Response(
            JSON.stringify({
              id: 808,
              login: 'legit-pre-stu',
              email: 'legit.pre@lms.edu',
              is_admin: false,
            }),
            { status: 200 },
          );
        }
        if (
          url.endsWith('/api/v1/repos/lms-cs301/lab1/collaborators/legit-pre-stu') &&
          method === 'PUT'
        ) {
          putCollabCalls.push(url);
          return new Response(null, { status: 204 });
        }
        throw new Error(`Unexpected fetch: ${method} ${url}`);
      }) as typeof fetch;

      const svc = new GiteaApiService(prismaLegit);
      const account = await svc.ensureCollisionFreeLmsGiteaAccount('stu-legit-pre');
      expect(account).toEqual({
        userId: 'stu-legit-pre',
        email: 'legit.pre@lms.edu',
        giteaUsername: 'legit-pre-stu',
        giteaUserId: 808,
      });

      await svc.ensureRepositoryWriteCollaborator(
        'lms-cs301',
        'lab1',
        account.giteaUsername,
        account,
      );
      expect(putCollabCalls).toHaveLength(1);
    });
  });

  describe('SSH URL Formatting Without localhost:2222 or Container Host Leaks', () => {
    it('emits git@<domain>:<owner>/<repo>.git for external production GITEA_PUBLIC_URL even if GITEA_SSH_PORT=2222 is set', () => {
      const prodSsh = formatGiteaPublicSshUrl('2026f-cs301-01', 'lab1-stu-001', {
        publicUrl: 'https://git.smart-lms.app',
        sshPort: '2222',
      });
      expect(prodSsh).toBe('git@git.smart-lms.app:2026f-cs301-01/lab1-stu-001.git');
      expect(prodSsh).not.toContain('localhost');
      expect(prodSsh).not.toContain('2222');
    });

    it('emits ssh://git@localhost:<port>/<owner>/<repo>.git only for localhost / 127.0.0.1 / internal Docker host', () => {
      expect(
        formatGiteaPublicSshUrl('org-a', 'repo-b', {
          publicUrl: 'http://localhost:3002',
          sshPort: '2222',
        }),
      ).toBe('ssh://git@localhost:2222/org-a/repo-b.git');

      expect(
        formatGiteaPublicSshUrl('org-a', 'repo-b', {
          publicUrl: 'http://127.0.0.1:3002',
          sshPort: '2222',
        }),
      ).toBe('ssh://git@127.0.0.1:2222/org-a/repo-b.git');

      // Internal Docker service hostname 'gitea' must never leak to students
      expect(
        formatGiteaPublicSshUrl('org-a', 'repo-b', {
          publicUrl: 'http://gitea:3000',
          sshPort: '2222',
        }),
      ).toBe('ssh://git@localhost:2222/org-a/repo-b.git');
    });

    it('respects explicit GITEA_SSH_DOMAIN and GITEA_SSH_BASE_URL overrides', () => {
      expect(
        formatGiteaPublicSshUrl('org-a', 'repo-b', {
          sshDomain: 'git.smart-lms.app',
          publicUrl: 'http://localhost:3002',
          sshPort: '2222',
        }),
      ).toBe('git@git.smart-lms.app:org-a/repo-b.git');

      expect(
        formatGiteaPublicSshUrl('org-a', 'repo-b', {
          sshBaseUrl: 'ssh://git@git.smart-lms.app:2202',
          publicUrl: 'https://git.smart-lms.app',
        }),
      ).toBe('ssh://git@git.smart-lms.app:2202/org-a/repo-b.git');
    });
  });

  describe('Strict Unpublished Draft Grade Masking (isPublished: false vs true)', () => {
    it('masks GRADED status to SUBMITTED or LATE_SUBMITTED when grade is unpublished', () => {
      expect(
        maskStudentSubmissionStatus({
          status: SubmissionStatus.GRADED,
          isGradePublished: false,
          latestAttemptIsLate: false,
          hasAttempts: true,
        }),
      ).toBe(SubmissionStatus.SUBMITTED);

      expect(
        maskStudentSubmissionStatus({
          status: SubmissionStatus.GRADED,
          isGradePublished: false,
          latestAttemptIsLate: true,
          hasAttempts: true,
        }),
      ).toBe(SubmissionStatus.LATE_SUBMITTED);

      expect(
        maskStudentSubmissionStatus({
          status: SubmissionStatus.GRADED,
          isGradePublished: true,
          latestAttemptIsLate: true,
          hasAttempts: true,
        }),
      ).toBe(SubmissionStatus.GRADED);
    });

    it('hides draft gradeRecord, annotations, and GRADED status from STUDENT while exposing full draft to TEACHER, and exposes feedbackMarkdown & rubricBreakdownJson when published', async () => {
      const gradedAt = new Date('2026-11-01T10:00:00.000Z');
      const updatedAt = new Date('2026-11-01T11:30:00.000Z');
      let publishedState = false;

      const buildMockSubmission = () => ({
        id: 'sub-1',
        assignmentId: 'asgn-1',
        studentId: 'stu-1',
        status: SubmissionStatus.GRADED,
        latestAttemptNumber: 1,
        effectiveDueDate: null,
        draftContentJson: null,
        draftUpdatedAt: null,
        giteaRepoOwner: null,
        giteaRepoName: null,
        giteaCloneUrl: null,
        assignment: {
          id: 'asgn-1',
          sectionId: 'sec-1',
          maxAttempts: 3,
          rubric: null,
        },
        attempts: [
          {
            id: 'att-1',
            submissionId: 'sub-1',
            attemptNumber: 1,
            mode: SubmissionMode.RICH_TEXT,
            richTextContent: '# Late Essay',
            minioKey: null,
            fileName: null,
            mimeType: 'text/markdown',
            fileSize: 12,
            sha256: 'a'.repeat(64),
            checksumVerified: true,
            giteaCommitSha: null,
            giteaBranch: null,
            autogradeStatus: AutogradeStatus.PASSED,
            autogradeScore: 95,
            autogradeLogJson: { stdout: 'DRAFT_AUTOGRADE_SECRET_LOG', exitCode: 0 },
            isLate: true,
            lateDurationMinutes: 45,
            latePenalty: 10,
            submittedAt: gradedAt,
            annotations: [
              {
                id: 'ann-1',
                attemptId: 'att-1',
                authorId: 'tch-1',
                author: { fullName: 'Dr. Teacher' },
                targetType: AnnotationTargetType.CODE_LINE,
                filePath: null,
                pageNumber: null,
                lineStart: 1,
                lineEnd: 1,
                boundingBoxJson: null,
                commentText: 'Draft inline note',
                isResolved: false,
                createdAt: gradedAt,
                updatedAt,
              },
            ],
          },
        ],
        gradeRecord: {
          id: 'gr-1',
          submissionId: 'sub-1',
          attemptId: 'att-1',
          graderId: 'tch-1',
          rawScore: 90,
          latePenaltyApplied: 10,
          peerReviewScoreAvg: 88.5,
          finalScore: 81,
          feedbackMarkdown: 'Detailed rubric feedback markdown.',
          rubricBreakdownJson: [
            {
              criterionId: 'crit-1',
              levelId: 'lvl-hi',
              pointsAwarded: 90,
              comment: 'Strong proof',
            },
          ],
          isPublished: publishedState,
          gradedAt,
          updatedAt,
        },
        peerReviews: [],
      });

      const mockPrisma = {
        assignment: {
          findUnique: jest.fn().mockResolvedValue({
            id: 'asgn-1',
            sectionId: 'sec-1',
            maxAttempts: 3,
            rubric: null,
          }),
        },
        submission: {
          findUnique: jest.fn(async () => buildMockSubmission()),
        },
      } as unknown as PrismaService;

      const submissionsService = new SubmissionsService(
        mockPrisma,
        {} as unknown as RedisService,
        {} as unknown as StorageService,
        {} as unknown as GiteaApiService,
        {} as unknown as QueuesProducerService,
      );

      // 1. Draft state (isPublished = false): STUDENT sees masked LATE_SUBMITTED, null gradeRecord & [] annotations
      const studentDraftMySub = await submissionsService.getMySubmission(
        'sec-1',
        'asgn-1',
        'stu-1',
      );
      expect(studentDraftMySub.status).toBe(SubmissionStatus.LATE_SUBMITTED);
      expect(studentDraftMySub.finalScore).toBeNull();
      expect(studentDraftMySub.gradeRecord).toBeNull();
      expect(studentDraftMySub.attempts[0]?.annotations).toEqual([]);
      expect(studentDraftMySub.attempts[0]?.autogradeScore).toBeNull();
      expect(studentDraftMySub.attempts[0]?.autogradeLogJson).toBeNull();

      const studentDraftById = await submissionsService.getSubmissionById(
        'sec-1',
        'sub-1',
        SectionRole.STUDENT,
      );
      expect(studentDraftById.status).toBe(SubmissionStatus.LATE_SUBMITTED);
      expect(studentDraftById.finalScore).toBeNull();
      expect(studentDraftById.gradeRecord).toBeNull();
      expect(studentDraftById.attempts[0]?.annotations).toEqual([]);
      expect(studentDraftById.attempts[0]?.autogradeScore).toBeNull();
      expect(studentDraftById.attempts[0]?.autogradeLogJson).toBeNull();

      // TEACHER sees full draft gradeRecord, annotations, autogradeScore & autogradeLogJson
      const teacherDraftById = await submissionsService.getSubmissionById(
        'sec-1',
        'sub-1',
        SectionRole.TEACHER,
      );
      expect(teacherDraftById.status).toBe(SubmissionStatus.GRADED);
      expect(teacherDraftById.finalScore).toBe(81);
      expect(teacherDraftById.attempts[0]?.annotations).toHaveLength(1);
      expect(teacherDraftById.attempts[0]?.autogradeScore).toBe(95);
      expect(teacherDraftById.attempts[0]?.autogradeLogJson).toEqual({
        stdout: 'DRAFT_AUTOGRADE_SECRET_LOG',
        exitCode: 0,
      });
      expect(teacherDraftById.gradeRecord).toEqual({
        id: 'gr-1',
        submissionId: 'sub-1',
        attemptId: 'att-1',
        graderId: 'tch-1',
        rawScore: 90,
        latePenaltyApplied: 10,
        peerReviewScoreAvg: 88.5,
        finalScore: 81,
        feedbackMarkdown: 'Detailed rubric feedback markdown.',
        rubricBreakdownJson: [
          {
            criterionId: 'crit-1',
            levelId: 'lvl-hi',
            pointsAwarded: 90,
            comment: 'Strong proof',
          },
        ],
        isPublished: false,
        gradedAt: gradedAt.toISOString(),
        updatedAt: updatedAt.toISOString(),
      });

      // 2. Published state (isPublished = true): STUDENT receives full gradeRecord including feedbackMarkdown & rubricBreakdownJson
      publishedState = true;
      const studentPublishedMySub = await submissionsService.getMySubmission(
        'sec-1',
        'asgn-1',
        'stu-1',
      );
      expect(studentPublishedMySub.status).toBe(SubmissionStatus.GRADED);
      expect(studentPublishedMySub.finalScore).toBe(81);
      expect(studentPublishedMySub.attempts[0]?.annotations).toHaveLength(1);
      expect(studentPublishedMySub.attempts[0]?.autogradeScore).toBe(95);
      expect(studentPublishedMySub.attempts[0]?.autogradeLogJson).toEqual({
        stdout: 'DRAFT_AUTOGRADE_SECRET_LOG',
        exitCode: 0,
      });
      expect(studentPublishedMySub.gradeRecord?.isPublished).toBe(true);
      expect(studentPublishedMySub.gradeRecord?.feedbackMarkdown).toBe(
        'Detailed rubric feedback markdown.',
      );
      expect(studentPublishedMySub.gradeRecord?.peerReviewScoreAvg).toBe(88.5);
      expect(studentPublishedMySub.gradeRecord?.rubricBreakdownJson).toEqual([
        {
          criterionId: 'crit-1',
          levelId: 'lvl-hi',
          pointsAwarded: 90,
          comment: 'Strong proof',
        },
      ]);
    });

    it('rotates prior smart-lms-git-https* tokens, verifies immutable giteaUserId, fails closed on revoke/list errors, blocks concurrent rotations, and refuses admin accounts', async () => {
      process.env.GITEA_ADMIN_TOKEN = 'valid_bootstrapped_token_1234567890';
      const deletedTokenIds: number[] = [];
      let createdScopes: string[] = [];
      let listStatus = 200;
      let deleteStatus = 204;

      const mockPrisma = {
        user: {
          findFirst: jest.fn().mockResolvedValue(null),
        },
        oAuthAccount: {
          findFirst: jest.fn().mockResolvedValue(null),
        },
      } as unknown as PrismaService;

      global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const method = init?.method ?? 'GET';

        if (url.endsWith('/api/v1/users/lms-gitea-admin')) {
          return new Response(
            JSON.stringify({ id: 1, login: 'lms-gitea-admin', is_admin: true }),
            { status: 200 },
          );
        }
        if (url.endsWith('/api/v1/users/stu-pat-01') && method === 'GET') {
          return new Response(
            JSON.stringify({
              id: 42,
              login: 'stu-pat-01',
              email: 'stu.pat@lms.edu',
              is_admin: false,
            }),
            { status: 200 },
          );
        }
        if (url.endsWith('/api/v1/users/stu-pat-01/tokens') && method === 'GET') {
          if (listStatus !== 200) {
            return new Response('list failure', { status: listStatus });
          }
          return new Response(
            JSON.stringify([
              { id: 11, name: 'smart-lms-git-https-old-1' },
              { id: 12, name: 'personal-ide-token-keep' },
            ]),
            { status: 200 },
          );
        }
        if (url.endsWith('/api/v1/users/stu-pat-01/tokens/11') && method === 'DELETE') {
          deletedTokenIds.push(11);
          return new Response(null, { status: deleteStatus });
        }
        if (url.endsWith('/api/v1/users/stu-pat-01/tokens') && method === 'POST') {
          const parsed = JSON.parse(String(init?.body ?? '{}')) as {
            scopes?: string[];
          };
          createdScopes = parsed.scopes ?? [];
          return new Response(
            JSON.stringify({
              id: 13,
              name: 'smart-lms-git-https-new',
              sha1: 'f'.repeat(40),
            }),
            { status: 201 },
          );
        }
        throw new Error(`Unexpected fetch ${method} ${url}`);
      }) as typeof fetch;

      const svc = new GiteaApiService(mockPrisma);

      // 1. Refuse admin account
      await expect(
        svc.issueScopedStudentGitHttpToken('lms-gitea-admin', {
          userId: 'u-admin',
          giteaUserId: 1,
          email: 'admin@lms.edu',
        }),
      ).rejects.toThrow(ConflictException);

      // 2. Refuse mismatched immutable giteaUserId
      await expect(
        svc.issueScopedStudentGitHttpToken('stu-pat-01', {
          userId: 'u-stu',
          giteaUserId: 999,
          email: 'stu.pat@lms.edu',
        }),
      ).rejects.toThrow(ConflictException);

      // 3. Fail-closed when token list fails (must NOT mint new token)
      listStatus = 500;
      await expect(
        svc.issueScopedStudentGitHttpToken('stu-pat-01', {
          userId: 'u-stu',
          giteaUserId: 42,
          email: 'stu.pat@lms.edu',
        }),
      ).rejects.toThrow(/Failed listing existing Gitea tokens/);
      expect(createdScopes).toEqual([]);

      // 4. Fail-closed when revoking existing token fails (must NOT mint new token)
      listStatus = 200;
      deleteStatus = 500;
      await expect(
        svc.issueScopedStudentGitHttpToken('stu-pat-01', {
          userId: 'u-stu',
          giteaUserId: 42,
          email: 'stu.pat@lms.edu',
        }),
      ).rejects.toThrow(/Failed revoking existing Git HTTPS token/);
      expect(createdScopes).toEqual([]);

      // 5. Reject concurrent rotation race for same user
      deleteStatus = 204;
      deletedTokenIds.length = 0;
      const [first, second] = await Promise.allSettled([
        svc.issueScopedStudentGitHttpToken('stu-pat-01', {
          userId: 'u-stu',
          giteaUserId: 42,
          email: 'stu.pat@lms.edu',
        }),
        svc.issueScopedStudentGitHttpToken('stu-pat-01', {
          userId: 'u-stu',
          giteaUserId: 42,
          email: 'stu.pat@lms.edu',
        }),
      ]);
      const fulfilled = [first, second].filter((r) => r.status === 'fulfilled');
      const rejected = [first, second].filter((r) => r.status === 'rejected');
      expect(fulfilled.length).toBe(1);
      expect(rejected.length).toBe(1);
      expect((fulfilled[0] as PromiseFulfilledResult<string>).value).toBe('f'.repeat(40));
      expect(deletedTokenIds).toEqual([11]);
      expect(createdScopes).toEqual(['write:repository', 'read:user']);
    });
  });
});
