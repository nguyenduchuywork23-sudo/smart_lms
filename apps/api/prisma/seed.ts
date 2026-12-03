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

const prisma = new PrismaClient();

export const DEFAULT_SEED_PASSWORD = 'SmartLms@2026!';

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
        token: process.env.GITEA_ADMIN_TOKEN ?? 'pending_bootstrap',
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
