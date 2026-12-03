import { z } from 'zod';
import {
  GlobalRole,
  SectionRole,
  SectionStatus,
  TermStatus,
  TicketStatus,
  TicketType,
  UserStatus,
} from '../enums';
import { JsonValue, JsonValueSchema } from './sysadmin';

export const GradingScaleThresholdSchema = z.object({
  letter: z.string().trim().min(1).max(8),
  minScore: z.number().min(0).max(100),
});

export const GradingPolicyJsonSchema = z
  .object({
    scale: z.array(GradingScaleThresholdSchema).min(1).optional(),
    maxTeacherExtensionDays: z.number().int().min(0).max(90).optional(),
    minAttendancePercent: z.number().min(0).max(100).optional(),
  })
  .passthrough();

export const CreateAcademicTermSchema = z
  .object({
    code: z.string().trim().min(2).max(32),
    name: z.string().trim().min(2).max(120),
    startDate: z.string().datetime(),
    endDate: z.string().datetime(),
    isCurrent: z.boolean().default(false),
    status: z
      .enum([TermStatus.UPCOMING, TermStatus.ACTIVE, TermStatus.CLOSED, TermStatus.ARCHIVED])
      .default(TermStatus.UPCOMING),
    gradingPolicyJson: z.record(JsonValueSchema).default({
      scale: [
        { letter: 'A', minScore: 90 },
        { letter: 'B', minScore: 80 },
        { letter: 'C', minScore: 70 },
        { letter: 'D', minScore: 60 },
        { letter: 'F', minScore: 0 },
      ],
      maxTeacherExtensionDays: 7,
      minAttendancePercent: 80,
    }),
  })
  .refine((val) => new Date(val.startDate).getTime() < new Date(val.endDate).getTime(), {
    message: 'startDate must be strictly earlier than endDate',
    path: ['endDate'],
  });
export type CreateAcademicTermInput = z.infer<typeof CreateAcademicTermSchema>;

export const UpdateAcademicTermSchema = z.object({
  name: z.string().trim().min(2).max(120).optional(),
  startDate: z.string().datetime().optional(),
  endDate: z.string().datetime().optional(),
  isCurrent: z.boolean().optional(),
  status: z
    .enum([TermStatus.UPCOMING, TermStatus.ACTIVE, TermStatus.CLOSED, TermStatus.ARCHIVED])
    .optional(),
  gradingPolicyJson: z.record(JsonValueSchema).optional(),
});
export type UpdateAcademicTermInput = z.infer<typeof UpdateAcademicTermSchema>;

export const CreateDepartmentSchema = z.object({
  code: z.string().trim().min(2).max(32),
  name: z.string().trim().min(2).max(150),
  description: z.string().trim().max(2000).nullable().optional(),
  isActive: z.boolean().default(true),
});
export type CreateDepartmentInput = z.infer<typeof CreateDepartmentSchema>;

export const CreateCourseSchema = z.object({
  departmentId: z.string().uuid(),
  code: z.string().trim().min(2).max(32),
  title: z.string().trim().min(2).max(200),
  credits: z.number().int().min(1).max(20).default(3),
  description: z.string().trim().max(4000).nullable().optional(),
  defaultGradingScaleJson: z.record(JsonValueSchema).nullable().optional(),
  isActive: z.boolean().default(true),
});
export type CreateCourseInput = z.infer<typeof CreateCourseSchema>;

export const CreateCourseSectionSchema = z.object({
  courseId: z.string().uuid(),
  termId: z.string().uuid(),
  sectionCode: z.string().trim().min(2).max(50),
  capacity: z.number().int().min(1).max(2000).default(60),
  latePolicyJson: z.record(JsonValueSchema).nullable().optional(),
  atRiskThresholdDays: z.number().int().min(1).max(90).default(7),
  status: z
    .enum([
      SectionStatus.DRAFT,
      SectionStatus.OPEN,
      SectionStatus.IN_PROGRESS,
      SectionStatus.GRADING_LOCKED,
      SectionStatus.ARCHIVED,
    ])
    .default(SectionStatus.OPEN),
});
export type CreateCourseSectionInput = z.infer<typeof CreateCourseSectionSchema>;

export const CsvCohortUserRowSchema = z.object({
  email: z.string().trim().email('Invalid institutional email address').max(255),
  fullName: z.string().trim().min(2, 'Full name must have at least 2 characters').max(150),
  institutionalCode: z
    .string()
    .trim()
    .min(2, 'Institutional code must have at least 2 characters')
    .max(64),
  role: z.enum([GlobalRole.TEACHER, GlobalRole.STUDENT], {
    errorMap: () => ({ message: 'Role must be TEACHER or STUDENT' }),
  }),
  sectionCode: z.string().trim().max(50).optional().or(z.literal('')),
  giteaUsername: z.string().trim().max(100).optional().or(z.literal('')),
});
export type CsvCohortUserRow = z.infer<typeof CsvCohortUserRowSchema>;

export interface CsvRowValidationError {
  row: number;
  field: string;
  reason: string;
}

export interface CsvImportSummary {
  dryRun: boolean;
  atomic: boolean;
  totalRows: number;
  importedCount: number;
  skippedCount: number;
  enrolledCount: number;
  errors: CsvRowValidationError[];
}

export const UpdateUserLifecycleStatusSchema = z.object({
  status: z.enum([
    UserStatus.ACTIVE,
    UserStatus.LOCKED,
    UserStatus.SUSPENDED,
    UserStatus.PENDING_ACTIVATION,
  ]),
  reason: z.string().trim().max(500).optional(),
});
export type UpdateUserLifecycleStatusInput = z.infer<typeof UpdateUserLifecycleStatusSchema>;

export const SectionEnrollmentEntrySchema = z.object({
  userId: z.string().uuid(),
  sectionRole: z.enum([SectionRole.TEACHER, SectionRole.TA, SectionRole.STUDENT]),
});
export type SectionEnrollmentEntry = z.infer<typeof SectionEnrollmentEntrySchema>;

export const AssignSectionEnrollmentsSchema = z.object({
  userId: z.string().uuid().optional(),
  userIds: z.array(z.string().uuid()).optional(),
  sectionRole: z.enum([SectionRole.TEACHER, SectionRole.TA, SectionRole.STUDENT]).optional(),
  enrollments: z.array(SectionEnrollmentEntrySchema).optional(),
  overrideCapacity: z.boolean().default(false),
});
export type AssignSectionEnrollmentsInput = z.infer<typeof AssignSectionEnrollmentsSchema>;

export const AdminTicketOverrideSchema = z.object({
  decision: z.enum([TicketStatus.APPROVED, TicketStatus.REJECTED]).default(TicketStatus.APPROVED),
  status: z.enum([TicketStatus.APPROVED, TicketStatus.REJECTED]).optional(),
  requestedDueDate: z.string().datetime().optional(),
  adjustedScore: z.number().min(0).max(1000).optional(),
  resolutionNote: z.string().trim().max(2000).optional(),
});
export type AdminTicketOverrideInput = z.infer<typeof AdminTicketOverrideSchema>;

export interface DepartmentAttendanceMetric {
  departmentId: string;
  departmentCode: string;
  departmentName: string;
  sectionCount: number;
  activeEnrollments: number;
  averageAttendanceRate: number;
}

export interface AdminAnalyticsOverviewSummary {
  totalActiveUsers: number;
  totalActiveTeachers: number;
  totalActiveStudents: number;
  totalActiveSections: number;
  overallAttendanceRate: number;
  submissionOnTimeRate: number;
  tickets: {
    openCount: number;
    escalatedAdminCount: number;
    approvedCount: number;
    rejectedCount: number;
  };
  departmentBreakdown: DepartmentAttendanceMetric[];
  gradeDistribution: Record<string, number>;
}

export interface EscalatedTicketSummary {
  id: string;
  ticketCode: string;
  sectionId: string;
  studentId: string;
  assignmentId: string | null;
  type: TicketType;
  status: TicketStatus;
  reasonMarkdown: string;
  requestedDueDate: string | null;
  evidenceMinioKey: string | null;
  resolutionNote: string | null;
  previousScore: number | null;
  adjustedScore: number | null;
  resolvedAt: string | null;
  createdAt: string;
  metadata?: JsonValue;
}
