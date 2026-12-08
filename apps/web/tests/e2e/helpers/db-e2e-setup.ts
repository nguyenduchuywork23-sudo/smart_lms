import {
  PrismaClient,
  SubmissionMode,
  SubmissionStatus,
  TicketStatus,
  TicketType,
} from '@prisma/client';

const DEFAULT_DB_URL =
  'postgresql://lms_user:SmartLmsPgSecret2026!@localhost:5432/smart_lms?schema=public';

function createE2ePrisma(): PrismaClient {
  return new PrismaClient({
    datasources: {
      db: {
        url: process.env.DATABASE_URL ?? DEFAULT_DB_URL,
      },
    },
  });
}

export async function reset2faForPlaywrightOnboarding(email: string): Promise<void> {
  const prisma = createE2ePrisma();
  try {
    const user = await prisma.user.findUnique({ where: { email } });
    if (!user) return;
    await prisma.totpSecret.deleteMany({ where: { userId: user.id } });
    await prisma.user.update({
      where: { id: user.id },
      data: { totpEnabled: false },
    });
  } finally {
    await prisma.$disconnect();
  }
}

export async function seedEscalatedTicketForPlaywrightAdmin(): Promise<string> {
  const prisma = createE2ePrisma();
  try {
    const section = await prisma.courseSection.findFirstOrThrow({
      where: { sectionCode: 'CS301-01' },
    });
    const student1 = await prisma.user.findUniqueOrThrow({
      where: { email: 'student1@lms.edu' },
    });
    const teacher = await prisma.user.findUniqueOrThrow({
      where: { email: 'teacher@lms.edu' },
    });

    let assignment = await prisma.assignment.findFirst({
      where: { sectionId: section.id, isPublished: true },
    });
    if (!assignment) {
      assignment = await prisma.assignment.create({
        data: {
          sectionId: section.id,
          title: 'Playwright Escalated Extension Assignment',
          instructionsMarkdown: 'Target assignment for Admin ticket override E2E.',
          submissionMode: SubmissionMode.RICH_TEXT,
          availableFrom: new Date(Date.now() - 3600_000),
          dueDate: new Date(Date.now() + 86400_000 * 7),
          hardCutOffDate: new Date(Date.now() + 86400_000 * 21),
          isPublished: true,
        },
      });
    }

    const ticketCode = `TKT-PW-${Date.now().toString().slice(-6)}`;
    await prisma.academicTicket.create({
      data: {
        ticketCode,
        sectionId: section.id,
        studentId: student1.id,
        assignmentId: assignment.id,
        type: TicketType.DEADLINE_EXTENSION,
        status: TicketStatus.ESCALATED_ADMIN,
        teacherReviewerId: teacher.id,
        reasonMarkdown: 'Playwright E2E hospitalization leave exceeding 7-day instructor limit.',
        requestedDueDate: new Date(Date.now() + 14 * 86400_000),
        resolutionNote: 'Escalated by Teacher to Admin adjudication.',
      },
    });

    return ticketCode;
  } finally {
    await prisma.$disconnect();
  }
}

export async function ensureStudent2SubmissionTarget(): Promise<{
  sectionId: string;
  student2SubmissionId: string;
}> {
  const prisma = createE2ePrisma();
  try {
    const section = await prisma.courseSection.findFirstOrThrow({
      where: { sectionCode: 'CS301-01' },
    });
    const student2 = await prisma.user.findUniqueOrThrow({
      where: { email: 'student2@lms.edu' },
    });

    let assignment = await prisma.assignment.findFirst({
      where: {
        sectionId: section.id,
        title: 'Playwright Anti-IDOR Target Assignment',
      },
    });

    if (!assignment) {
      assignment = await prisma.assignment.create({
        data: {
          sectionId: section.id,
          title: 'Playwright Anti-IDOR Target Assignment',
          instructionsMarkdown: 'Target assignment for URL UUID tampering E2E check.',
          submissionMode: SubmissionMode.RICH_TEXT,
          availableFrom: new Date(Date.now() - 3600_000),
          dueDate: new Date(Date.now() + 86400_000 * 14),
          hardCutOffDate: new Date(Date.now() + 86400_000 * 21),
          isPublished: true,
        },
      });
    }

    const sub = await prisma.submission.upsert({
      where: {
        assignmentId_studentId: {
          assignmentId: assignment.id,
          studentId: student2.id,
        },
      },
      update: {},
      create: {
        assignmentId: assignment.id,
        studentId: student2.id,
        latestAttemptNumber: 1,
        status: SubmissionStatus.SUBMITTED,
      },
    });

    return {
      sectionId: section.id,
      student2SubmissionId: sub.id,
    };
  } finally {
    await prisma.$disconnect();
  }
}

export async function resolveSeedSectionId(sectionCode = 'CS301-01'): Promise<string> {
  const prisma = new PrismaClient();
  try {
    const section = await prisma.courseSection.findFirstOrThrow({
      where: { sectionCode },
      select: { id: true },
    });
    return section.id;
  } finally {
    await prisma.$disconnect();
  }
}

export async function ensureStudentEnrolledInSection(
  studentEmail: string,
  sectionId: string,
): Promise<void> {
  const prisma = new PrismaClient();
  try {
    const student = await prisma.user.findUniqueOrThrow({
      where: { email: studentEmail },
      select: { id: true },
    });
    await prisma.courseEnrollment.upsert({
      where: {
        sectionId_userId: {
          sectionId,
          userId: student.id,
        },
      },
      update: { enrollmentStatus: 'ACTIVE' },
      create: {
        sectionId,
        userId: student.id,
        sectionRole: 'STUDENT',
        enrollmentStatus: 'ACTIVE',
      },
    });
  } finally {
    await prisma.$disconnect();
  }
}
