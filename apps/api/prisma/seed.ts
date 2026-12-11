import {
  EnrollmentStatus,
  GlobalRole,
  Prisma,
  PrismaClient,
  SectionRole,
  SectionStatus,
  SettingCategory,
  TermStatus,
  UserStatus,
} from '@prisma/client';
import * as bcrypt from 'bcryptjs';
import * as crypto from 'crypto';

const prisma = new PrismaClient();

export const DEFAULT_SEED_PASSWORD = 'SmartLms@2026!';

function isPlaceholderGiteaSeedToken(raw: string | null | undefined): boolean {
  if (!raw) {
    return true;
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return true;
  }
  return /^(replace[-_]|pending[-_]bootstrap|changeme|placeholder|<)/i.test(trimmed);
}

async function resolveAndBootstrapGiteaBestEffort(
  userSpecs: ReadonlyArray<{
    readonly email: string;
    readonly fullName: string;
    readonly giteaUsername: string | null;
  }>,
  existingDbToken: string | null,
): Promise<string> {
  const giteaUrl = (
    process.env.GITEA_INTERNAL_URL ??
    process.env.GITEA_URL ??
    'http://localhost:3002'
  ).replace(/\/+$/, '');
  const adminUser = process.env.GITEA_ADMIN_USERNAME?.trim() || 'lms-gitea-admin';
  const adminPass = process.env.GITEA_ADMIN_PASSWORD?.trim() || 'SmartLmsGiteaAdmin2026!';
  const basicAuth = `Basic ${Buffer.from(`${adminUser}:${adminPass}`, 'utf8').toString('base64')}`;

  const envToken = process.env.GITEA_ADMIN_TOKEN?.trim() ?? '';
  let resolvedToken = !isPlaceholderGiteaSeedToken(envToken)
    ? envToken
    : !isPlaceholderGiteaSeedToken(existingDbToken)
      ? (existingDbToken ?? '')
      : '';

  try {
    const health = await fetch(`${giteaUrl}/api/healthz`, {
      method: 'GET',
      signal: AbortSignal.timeout(3000),
    });
    if (!health.ok) {
      return resolvedToken || 'pending_bootstrap';
    }

    if (!resolvedToken) {
      const tokenResp = await fetch(
        `${giteaUrl}/api/v1/users/${encodeURIComponent(adminUser)}/tokens`,
        {
          method: 'POST',
          headers: {
            Authorization: basicAuth,
            Accept: 'application/json',
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            name: `smart-lms-seed-${Date.now()}-${crypto.randomBytes(2).toString('hex')}`,
            scopes: ['all'],
          }),
          signal: AbortSignal.timeout(5000),
        },
      );
      if (tokenResp.ok) {
        const tokenJson = (await tokenResp.json()) as { sha1?: string };
        if (tokenJson.sha1 && !isPlaceholderGiteaSeedToken(tokenJson.sha1)) {
          resolvedToken = tokenJson.sha1.trim();
        }
      }
    }

    const authHeader = resolvedToken ? `token ${resolvedToken}` : basicAuth;
    const headers: Record<string, string> = {
      Authorization: authHeader,
      Accept: 'application/json',
      'Content-Type': 'application/json',
    };

    const orgSpecs: ReadonlyArray<{
      readonly username: string;
      readonly fullName: string;
      readonly visibility: 'public' | 'private';
    }> = [
      {
        username: 'lms-templates',
        fullName: 'Smart LMS Starter Templates',
        visibility: 'public',
      },
      {
        username: '2026f-cs301-01',
        fullName: 'CS301-01 Distributed Systems (Fall 2026)',
        visibility: 'private',
      },
    ];

    for (const org of orgSpecs) {
      const checkOrg = await fetch(`${giteaUrl}/api/v1/orgs/${org.username}`, {
        method: 'GET',
        headers,
        signal: AbortSignal.timeout(5000),
      });
      if (checkOrg.status === 404) {
        await fetch(`${giteaUrl}/api/v1/orgs`, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            username: org.username,
            full_name: org.fullName,
            visibility: org.visibility,
            repo_admin_change_team_access: true,
          }),
          signal: AbortSignal.timeout(5000),
        });
      }
    }

    const repoCheck = await fetch(`${giteaUrl}/api/v1/repos/lms-templates/cs301-starter`, {
      method: 'GET',
      headers,
      signal: AbortSignal.timeout(5000),
    });
    if (repoCheck.status === 404) {
      await fetch(`${giteaUrl}/api/v1/orgs/lms-templates/repos`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          name: 'cs301-starter',
          description: 'CS301 Distributed Systems Node.js Starter Template',
          private: false,
          auto_init: true,
          default_branch: 'main',
          template: true,
        }),
        signal: AbortSignal.timeout(8000),
      });
    }

    await fetch(`${giteaUrl}/api/v1/repos/lms-templates/cs301-starter`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({
        template: true,
        default_branch: 'main',
      }),
      signal: AbortSignal.timeout(5000),
    });

    const starterFiles: ReadonlyArray<{ readonly path: string; readonly content: string }> = [
      {
        path: 'index.js',
        content: 'function sum(a, b) {\n  return a + b;\n}\n\nmodule.exports = { sum };\n',
      },
      {
        path: 'test.js',
        content:
          'const assert = require("node:assert/strict");\nconst { sum } = require("./index");\nassert.equal(sum(2, 3), 5);\nconsole.log("STARTER_SELF_CHECK_OK");\n',
      },
      {
        path: 'package.json',
        content: JSON.stringify(
          {
            name: 'cs301-starter',
            version: '1.0.0',
            main: 'index.js',
            scripts: { test: 'node test.js' },
          },
          null,
          2,
        ),
      },
      {
        path: 'README.md',
        content: '# CS301 Starter Workspace\n\nImplement `sum(a, b)` in `index.js`.\n',
      },
    ];

    for (const file of starterFiles) {
      const fileCheck = await fetch(
        `${giteaUrl}/api/v1/repos/lms-templates/cs301-starter/contents/${file.path}?ref=main`,
        {
          method: 'GET',
          headers,
          signal: AbortSignal.timeout(5000),
        },
      );
      if (fileCheck.status === 404) {
        await fetch(
          `${giteaUrl}/api/v1/repos/lms-templates/cs301-starter/contents/${file.path}`,
          {
            method: 'POST',
            headers,
            body: JSON.stringify({
              message: `chore: seed starter ${file.path}`,
              content: Buffer.from(file.content, 'utf8').toString('base64'),
              branch: 'main',
            }),
            signal: AbortSignal.timeout(5000),
          },
        );
      }
    }

    const seedPass = process.env.LMS_SEED_PASSWORD?.trim() || DEFAULT_SEED_PASSWORD;
    for (const u of userSpecs) {
      if (!u.giteaUsername) {
        continue;
      }
      const userCheck = await fetch(
        `${giteaUrl}/api/v1/users/${encodeURIComponent(u.giteaUsername)}`,
        {
          method: 'GET',
          headers,
          signal: AbortSignal.timeout(5000),
        },
      );
      if (userCheck.status === 404) {
        await fetch(`${giteaUrl}/api/v1/admin/users`, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            username: u.giteaUsername,
            email: u.email,
            full_name: u.fullName,
            password: seedPass,
            must_change_password: false,
            visibility: 'public',
          }),
          signal: AbortSignal.timeout(5000),
        });
      }
    }
  } catch {
    // Best-effort Gitea bootstrap during DB seed when Gitea container is offline
  }

  return resolvedToken || 'pending_bootstrap';
}

interface SeedUserSpec {
  email: string;
  fullName: string;
  institutionalCode: string;
  giteaUsername: string | null;
  role: GlobalRole;
}

interface SeedSettingSpec {
  key: string;
  category: SettingCategory;
  valueJson: Prisma.InputJsonValue;
  isSecret: boolean;
  description: string;
}

async function main(): Promise<void> {
  const passwordHash = await bcrypt.hash(DEFAULT_SEED_PASSWORD, 10);

  const userSpecs: SeedUserSpec[] = [
    {
      email: 'sysadmin@lms.edu',
      fullName: 'System Infrastructure Administrator',
      institutionalCode: 'SYS-0001',
      giteaUsername: null,
      role: GlobalRole.SYSADMIN,
    },
    {
      email: 'admin@lms.edu',
      fullName: 'Academic Operations Administrator',
      institutionalCode: 'ADM-0001',
      giteaUsername: null,
      role: GlobalRole.ADMIN,
    },
    {
      email: 'teacher@lms.edu',
      fullName: 'Dr. Nguyen Minh Khoa',
      institutionalCode: 'TCH-0001',
      giteaUsername: 'teacher-lms',
      role: GlobalRole.TEACHER,
    },
    {
      email: 'student1@lms.edu',
      fullName: 'Tran Thu Ha',
      institutionalCode: 'STU-2026001',
      giteaUsername: 'student1-lms',
      role: GlobalRole.STUDENT,
    },
    {
      email: 'student2@lms.edu',
      fullName: 'Le Hoang Nam',
      institutionalCode: 'STU-2026002',
      giteaUsername: 'student2-lms',
      role: GlobalRole.STUDENT,
    },
  ];

  const usersByEmail = new Map<string, { id: string; email: string; role: GlobalRole }>();

  for (const spec of userSpecs) {
    const user = await prisma.user.upsert({
      where: { email: spec.email },
      update: {
        fullName: spec.fullName,
        institutionalCode: spec.institutionalCode,
        giteaUsername: spec.giteaUsername,
        role: spec.role,
        status: UserStatus.ACTIVE,
        passwordHash,
      },
      create: {
        email: spec.email,
        passwordHash,
        fullName: spec.fullName,
        institutionalCode: spec.institutionalCode,
        giteaUsername: spec.giteaUsername,
        role: spec.role,
        status: UserStatus.ACTIVE,
        totpEnabled: false,
      },
      select: { id: true, email: true, role: true },
    });
    usersByEmail.set(user.email, user);
  }

  const sysadmin = usersByEmail.get('sysadmin@lms.edu');
  if (!sysadmin) {
    throw new Error('Failed to seed sysadmin@lms.edu');
  }

  const existingGiteaSetting = await prisma.systemSetting.findUnique({
    where: { key: 'gitea.adminToken' },
    select: { valueJson: true },
  });
  let existingDbGiteaToken: string | null = null;
  if (typeof existingGiteaSetting?.valueJson === 'string') {
    existingDbGiteaToken = existingGiteaSetting.valueJson;
  } else if (
    existingGiteaSetting?.valueJson &&
    typeof existingGiteaSetting.valueJson === 'object' &&
    !Array.isArray(existingGiteaSetting.valueJson)
  ) {
    const rec = existingGiteaSetting.valueJson as Record<string, unknown>;
    if (typeof rec.token === 'string') {
      existingDbGiteaToken = rec.token;
    }
  }

  const resolvedSeedGiteaToken = await resolveAndBootstrapGiteaBestEffort(
    userSpecs,
    existingDbGiteaToken,
  );

  const defaultSettings: SeedSettingSpec[] = [
    {
      key: 'storage.maxUploadSizeMb',
      category: SettingCategory.STORAGE,
      valueJson: { maxMb: 50 },
      isSecret: false,
      description: 'Global maximum file upload size in megabytes for student submissions.',
    },
    {
      key: 'storage.allowedMimeTypes',
      category: SettingCategory.STORAGE,
      valueJson: {
        mimeTypes: [
          'video/mp4',
          'video/webm',
          'application/pdf',
          'image/jpeg',
          'image/png',
          'image/webp',
          'application/zip',
          'text/plain',
          'text/markdown',
        ],
      },
      isSecret: false,
      description: 'Globally permitted MIME types for direct MinIO pre-signed uploads.',
    },
    {
      key: 'storage.bucketQuotasMb',
      category: SettingCategory.STORAGE,
      valueJson: {
        curriculum: 1024,
        submissions: 100,
        tickets: 20,
        proctoring: 2,
      },
      isSecret: false,
      description: 'Per-bucket object size ceilings in megabytes.',
    },
    {
      key: 'gitea.baseUrl',
      category: SettingCategory.GITEA,
      valueJson: {
        internalUrl: process.env.GITEA_INTERNAL_URL ?? 'http://localhost:3002',
        publicUrl: process.env.GITEA_PUBLIC_URL ?? 'http://localhost:3002',
      },
      isSecret: false,
      description: 'Self-hosted Gitea internal REST API and student git clone URLs.',
    },
    {
      key: 'gitea.adminToken',
      category: SettingCategory.GITEA,
      valueJson: {
        token: resolvedSeedGiteaToken,
      },
      isSecret: true,
      description: 'Gitea administrative API access token for repository provisioning.',
    },
    {
      key: 'gitea.webhookSecret',
      category: SettingCategory.GITEA,
      valueJson: {
        secret: process.env.GITEA_WEBHOOK_SECRET ?? 'smart_lms_gitea_webhook_hmac_secret_2026',
      },
      isSecret: true,
      description: 'Default HMAC-SHA256 signing secret for Gitea push webhooks.',
    },
    {
      key: 'oauth.providers',
      category: SettingCategory.OAUTH,
      valueJson: {
        google: { enabled: true, clientId: process.env.GOOGLE_CLIENT_ID ?? 'mock-google-client-id' },
        gitea: { enabled: true, clientId: process.env.GITEA_OAUTH_CLIENT_ID ?? 'mock-gitea-oauth-client-id' },
        oidc: {
          enabled: true,
          issuerUrl: process.env.OIDC_ISSUER_URL ?? 'https://idp.lms.edu',
          clientId: process.env.OIDC_CLIENT_ID ?? 'mock-oidc-client-id',
        },
      },
      isSecret: false,
      description: 'Enabled institutional OAuth2 / OIDC identity providers.',
    },
    {
      key: 'smtp.config',
      category: SettingCategory.SMTP,
      valueJson: {
        host: 'smtp.lms.edu',
        port: 587,
        secure: false,
        fromEmail: 'noreply@lms.edu',
      },
      isSecret: false,
      description: 'Outbound transactional SMTP relay host settings.',
    },
    {
      key: 'smtp.password',
      category: SettingCategory.SMTP,
      valueJson: {
        password: 'SmtpRelaySecret2026!',
      },
      isSecret: true,
      description: 'Outbound SMTP authentication secret.',
    },
    {
      key: 'security.sessionPolicy',
      category: SettingCategory.SECURITY,
      valueJson: {
        accessTokenTtlMinutes: 15,
        refreshTokenTtlDays: 7,
        mandatoryAdminTotp: true,
      },
      isSecret: false,
      description: 'JWT session lifetime and mandatory privileged 2FA policy.',
    },
    {
      key: 'maintenance.mode',
      category: SettingCategory.MAINTENANCE,
      valueJson: {
        enabled: false,
        reason: null,
        estimatedEndAt: null,
      },
      isSecret: false,
      description: 'Global emergency Maintenance Mode lockout state.',
    },
    {
      key: 'academic.defaults',
      category: SettingCategory.ACADEMIC_DEFAULT,
      valueJson: {
        maxTeacherExtensionDays: 7,
        minAttendancePercent: 80,
        defaultLatePenaltyPerDayPercent: 10,
        maxLatePenaltyPercent: 50,
      },
      isSecret: false,
      description: 'Default institutional grading, attendance, and extension ceilings.',
    },
  ];

  for (const setting of defaultSettings) {
    await prisma.systemSetting.upsert({
      where: { key: setting.key },
      update: {
        category: setting.category,
        valueJson: setting.valueJson,
        isSecret: setting.isSecret,
        description: setting.description,
      },
      create: {
        key: setting.key,
        category: setting.category,
        valueJson: setting.valueJson,
        isSecret: setting.isSecret,
        description: setting.description,
        updatedById: sysadmin.id,
      },
    });
  }

  // Academic structure: 1 active current Term, 1 Department, 1 Course, 1 CourseSection, 3 Enrollments
  const term = await prisma.$transaction(async (tx) => {
    await tx.academicTerm.updateMany({
      where: { code: { not: '2026-FALL' }, isCurrent: true },
      data: { isCurrent: false },
    });

    return tx.academicTerm.upsert({
      where: { code: '2026-FALL' },
      update: {
        name: 'Fall Semester 2026',
        isCurrent: true,
        status: TermStatus.ACTIVE,
      },
      create: {
        code: '2026-FALL',
        name: 'Fall Semester 2026',
        startDate: new Date('2026-09-01T00:00:00.000Z'),
        endDate: new Date('2026-12-31T23:59:59.000Z'),
        isCurrent: true,
        status: TermStatus.ACTIVE,
        gradingPolicyJson: {
          scale: [
            { letter: 'A', minScore: 90 },
            { letter: 'B', minScore: 80 },
            { letter: 'C', minScore: 70 },
            { letter: 'D', minScore: 60 },
            { letter: 'F', minScore: 0 },
          ],
          maxTeacherExtensionDays: 7,
          minAttendancePercent: 80,
        },
      },
    });
  });

  const department = await prisma.department.upsert({
    where: { code: 'CS' },
    update: {
      name: 'Department of Computer Science & Software Engineering',
      isActive: true,
    },
    create: {
      code: 'CS',
      name: 'Department of Computer Science & Software Engineering',
      description: 'Core computing, distributed systems, and software engineering programs.',
      isActive: true,
    },
  });

  const course = await prisma.course.upsert({
    where: { code: 'CS301' },
    update: {
      title: 'Distributed Systems & Cloud Architecture',
      credits: 4,
      departmentId: department.id,
      isActive: true,
    },
    create: {
      departmentId: department.id,
      code: 'CS301',
      title: 'Distributed Systems & Cloud Architecture',
      credits: 4,
      description:
        'Asynchronous engineering course covering fault-tolerant distributed state machines, object storage, and CI/CD pipelines.',
      defaultGradingScaleJson: {
        assignmentsWeightPercent: 60,
        quizzesWeightPercent: 25,
        peerReviewWeightPercent: 15,
      },
      isActive: true,
    },
  });

  const section = await prisma.courseSection.upsert({
    where: {
      courseId_termId_sectionCode: {
        courseId: course.id,
        termId: term.id,
        sectionCode: 'CS301-01',
      },
    },
    update: {
      capacity: 60,
      status: SectionStatus.IN_PROGRESS,
      giteaOrgName: '2026f-cs301-01',
      atRiskThresholdDays: 7,
    },
    create: {
      courseId: course.id,
      termId: term.id,
      sectionCode: 'CS301-01',
      capacity: 60,
      giteaOrgName: '2026f-cs301-01',
      latePolicyJson: {
        latePenaltyPerDayPercent: 10,
        maxLatePenaltyPercent: 50,
      },
      atRiskThresholdDays: 7,
      status: SectionStatus.IN_PROGRESS,
    },
  });

  const teacher = usersByEmail.get('teacher@lms.edu');
  const student1 = usersByEmail.get('student1@lms.edu');
  const student2 = usersByEmail.get('student2@lms.edu');

  if (!teacher || !student1 || !student2) {
    throw new Error('Missing seeded teacher or student accounts');
  }

  const enrollments: Array<{ userId: string; sectionRole: SectionRole }> = [
    { userId: teacher.id, sectionRole: SectionRole.TEACHER },
    { userId: student1.id, sectionRole: SectionRole.STUDENT },
    { userId: student2.id, sectionRole: SectionRole.STUDENT },
  ];

  for (const item of enrollments) {
    await prisma.courseEnrollment.upsert({
      where: {
        sectionId_userId: {
          sectionId: section.id,
          userId: item.userId,
        },
      },
      update: {
        sectionRole: item.sectionRole,
        enrollmentStatus: EnrollmentStatus.ACTIVE,
      },
      create: {
        sectionId: section.id,
        userId: item.userId,
        sectionRole: item.sectionRole,
        enrollmentStatus: EnrollmentStatus.ACTIVE,
        attendanceRate: item.sectionRole === SectionRole.STUDENT ? 100 : 0,
      },
    });
  }

  console.log(
    JSON.stringify({
      seeded: true,
      users: Array.from(usersByEmail.values()),
      termId: term.id,
      departmentId: department.id,
      courseId: course.id,
      sectionId: section.id,
      sectionCode: section.sectionCode,
    }),
  );
}

main()
  .catch((error: unknown) => {
    console.error('[seed] Failed to seed Smart LMS database:', error);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
