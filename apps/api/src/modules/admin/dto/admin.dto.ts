import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  EnrollmentStatus,
  GlobalRole,
  JsonValue,
  SectionRole,
  SectionStatus,
  TermStatus,
  TicketStatus,
  TicketType,
  UserStatus,
} from '@smart-lms/shared';
import { Transform, Type } from 'class-transformer';
import {
  IsArray,
  IsBoolean,
  IsEnum,
  IsInt,
  IsISO8601,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';

export class CreateAcademicTermDto {
  @ApiProperty({ example: '2027-SPRING', maxLength: 32 })
  @IsString()
  @MinLength(2)
  @MaxLength(32)
  code: string;

  @ApiProperty({ example: 'Spring Semester 2027', maxLength: 120 })
  @IsString()
  @MinLength(2)
  @MaxLength(120)
  name: string;

  @ApiProperty({ example: '2027-01-15T00:00:00.000Z' })
  @IsISO8601()
  startDate: string;

  @ApiProperty({ example: '2027-05-30T23:59:59.000Z' })
  @IsISO8601()
  endDate: string;

  @ApiPropertyOptional({ default: false })
  @IsOptional()
  @IsBoolean()
  isCurrent?: boolean = false;

  @ApiPropertyOptional({ enum: TermStatus, default: TermStatus.UPCOMING })
  @IsOptional()
  @IsEnum(TermStatus)
  status?: TermStatus = TermStatus.UPCOMING;

  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: true,
    example: {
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
  })
  @IsOptional()
  @IsObject()
  gradingPolicyJson?: Record<string, JsonValue>;
}

export class UpdateAcademicTermDto {
  @ApiPropertyOptional({ maxLength: 120 })
  @IsOptional()
  @IsString()
  @MinLength(2)
  @MaxLength(120)
  name?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsISO8601()
  startDate?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsISO8601()
  endDate?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  isCurrent?: boolean;

  @ApiPropertyOptional({ enum: TermStatus })
  @IsOptional()
  @IsEnum(TermStatus)
  status?: TermStatus;

  @ApiPropertyOptional({ type: 'object', additionalProperties: true })
  @IsOptional()
  @IsObject()
  gradingPolicyJson?: Record<string, JsonValue>;
}

export class AcademicTermResponseDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty({ example: '2026-FALL' })
  code: string;

  @ApiProperty({ example: 'Fall Semester 2026' })
  name: string;

  @ApiProperty()
  startDate: string;

  @ApiProperty()
  endDate: string;

  @ApiProperty()
  isCurrent: boolean;

  @ApiProperty({ enum: TermStatus })
  status: TermStatus;

  @ApiProperty({ type: 'object', additionalProperties: true })
  gradingPolicyJson: JsonValue;

  @ApiProperty()
  createdAt: string;

  @ApiProperty()
  updatedAt: string;
}

export class CreateDepartmentDto {
  @ApiProperty({ example: 'SE', maxLength: 32 })
  @IsString()
  @MinLength(2)
  @MaxLength(32)
  code: string;

  @ApiProperty({ example: 'Department of Software Engineering', maxLength: 150 })
  @IsString()
  @MinLength(2)
  @MaxLength(150)
  name: string;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  description?: string | null;

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  isActive?: boolean = true;
}

export class DepartmentResponseDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty({ example: 'CS' })
  code: string;

  @ApiProperty({ example: 'Department of Computer Science' })
  name: string;

  @ApiPropertyOptional({ nullable: true })
  description: string | null;

  @ApiProperty()
  isActive: boolean;

  @ApiProperty()
  createdAt: string;

  @ApiProperty()
  updatedAt: string;
}

export class CreateCourseDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  departmentId: string;

  @ApiProperty({ example: 'CS401', maxLength: 32 })
  @IsString()
  @MinLength(2)
  @MaxLength(32)
  code: string;

  @ApiProperty({ example: 'Distributed Consensus & Fault Tolerance', maxLength: 200 })
  @IsString()
  @MinLength(2)
  @MaxLength(200)
  title: string;

  @ApiPropertyOptional({ default: 3, minimum: 1, maximum: 20 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(20)
  credits?: number = 3;

  @ApiPropertyOptional({ nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(4000)
  description?: string | null;

  @ApiPropertyOptional({ nullable: true, type: 'object', additionalProperties: true })
  @IsOptional()
  @IsObject()
  defaultGradingScaleJson?: Record<string, JsonValue> | null;

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  isActive?: boolean = true;
}

export class CourseQueryDto {
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  departmentId?: string;
}

export class CourseResponseDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty({ format: 'uuid' })
  departmentId: string;

  @ApiPropertyOptional({ example: 'CS' })
  departmentCode?: string;

  @ApiProperty({ example: 'CS301' })
  code: string;

  @ApiProperty({ example: 'Distributed Systems & Cloud Architecture' })
  title: string;

  @ApiProperty({ example: 4 })
  credits: number;

  @ApiPropertyOptional({ nullable: true })
  description: string | null;

  @ApiPropertyOptional({ nullable: true, type: 'object', additionalProperties: true })
  defaultGradingScaleJson: JsonValue;

  @ApiProperty()
  isActive: boolean;

  @ApiProperty()
  createdAt: string;

  @ApiProperty()
  updatedAt: string;
}

export class CreateCourseSectionDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  courseId: string;

  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  termId: string;

  @ApiProperty({ example: 'CS301-02', maxLength: 50 })
  @IsString()
  @MinLength(2)
  @MaxLength(50)
  sectionCode: string;

  @ApiPropertyOptional({ default: 60, minimum: 1, maximum: 2000 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(2000)
  capacity?: number = 60;

  @ApiPropertyOptional({ maxLength: 100 })
  @IsOptional()
  @IsString()
  @MaxLength(100)
  giteaOrgName?: string;

  @ApiPropertyOptional({ nullable: true, type: 'object', additionalProperties: true })
  @IsOptional()
  @IsObject()
  latePolicyJson?: Record<string, JsonValue> | null;

  @ApiPropertyOptional({ default: 7, minimum: 1, maximum: 90 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(90)
  atRiskThresholdDays?: number = 7;

  @ApiPropertyOptional({ enum: SectionStatus, default: SectionStatus.OPEN })
  @IsOptional()
  @IsEnum(SectionStatus)
  status?: SectionStatus = SectionStatus.OPEN;
}

export class SectionQueryDto {
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  termId?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsUUID()
  courseId?: string;
}

export class CourseEnrollmentResponseDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty({ format: 'uuid' })
  sectionId: string;

  @ApiProperty({ format: 'uuid' })
  userId: string;

  @ApiPropertyOptional({ example: 'student1@lms.edu' })
  userEmail?: string;

  @ApiPropertyOptional({ example: 'Tran Thu Ha' })
  userFullName?: string;

  @ApiPropertyOptional({ nullable: true, example: 'STU-2026001' })
  institutionalCode?: string | null;

  @ApiProperty({ enum: SectionRole })
  sectionRole: SectionRole;

  @ApiProperty({ enum: EnrollmentStatus })
  enrollmentStatus: EnrollmentStatus;

  @ApiProperty({ example: 100 })
  attendanceRate: number;

  @ApiPropertyOptional({ nullable: true })
  finalScore: number | null;

  @ApiPropertyOptional({ nullable: true })
  letterGrade: string | null;

  @ApiProperty()
  enrolledAt: string;
}

export class CourseSectionResponseDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty({ format: 'uuid' })
  courseId: string;

  @ApiProperty({ example: 'CS301' })
  courseCode: string;

  @ApiProperty({ example: 'Distributed Systems & Cloud Architecture' })
  courseTitle: string;

  @ApiProperty({ format: 'uuid' })
  termId: string;

  @ApiProperty({ example: '2026-FALL' })
  termCode: string;

  @ApiProperty({ example: 'CS301-01' })
  sectionCode: string;

  @ApiProperty({ example: 60 })
  capacity: number;

  @ApiPropertyOptional({ nullable: true, example: '2026f-cs301-01' })
  giteaOrgName: string | null;

  @ApiPropertyOptional({ nullable: true, type: 'object', additionalProperties: true })
  latePolicyJson: JsonValue;

  @ApiProperty({ example: 7 })
  atRiskThresholdDays: number;

  @ApiProperty({ enum: SectionStatus })
  status: SectionStatus;

  @ApiProperty({ example: 1 })
  teacherCount: number;

  @ApiProperty({ example: 2 })
  studentCount: number;

  @ApiProperty({ type: [CourseEnrollmentResponseDto] })
  enrollments: CourseEnrollmentResponseDto[];

  @ApiProperty()
  createdAt: string;

  @ApiProperty()
  updatedAt: string;
}

export class AdminUsersQueryDto {
  @ApiPropertyOptional({ enum: GlobalRole })
  @IsOptional()
  @IsEnum(GlobalRole)
  role?: GlobalRole;

  @ApiPropertyOptional({ enum: UserStatus })
  @IsOptional()
  @IsEnum(UserStatus)
  status?: UserStatus;

  @ApiPropertyOptional({ description: 'Search by email, fullName, or institutionalCode' })
  @IsOptional()
  @IsString()
  @MaxLength(150)
  search?: string;

  @ApiPropertyOptional({ default: 1, minimum: 1 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number = 1;

  @ApiPropertyOptional({ default: 25, minimum: 1, maximum: 200 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  limit?: number = 25;
}

export class AdminUserItemDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty({ example: 'student1@lms.edu' })
  email: string;

  @ApiProperty({ example: 'Tran Thu Ha' })
  fullName: string;

  @ApiPropertyOptional({ nullable: true, example: 'STU-2026001' })
  institutionalCode: string | null;

  @ApiPropertyOptional({ nullable: true, example: 'student1-lms' })
  giteaUsername: string | null;

  @ApiProperty({ enum: GlobalRole })
  role: GlobalRole;

  @ApiProperty({ enum: UserStatus })
  status: UserStatus;

  @ApiProperty()
  totpEnabled: boolean;

  @ApiPropertyOptional({ nullable: true })
  lastLoginAt: string | null;

  @ApiProperty()
  createdAt: string;
}

export class PaginatedAdminUsersResponseDto {
  @ApiProperty({ type: [AdminUserItemDto] })
  items: AdminUserItemDto[];

  @ApiProperty()
  total: number;

  @ApiProperty()
  page: number;

  @ApiProperty()
  limit: number;

  @ApiProperty()
  totalPages: number;
}

const toBooleanOptional = ({ value }: { value: unknown }): boolean | undefined => {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    const lower = value.trim().toLowerCase();
    if (lower === 'true' || lower === '1') return true;
    if (lower === 'false' || lower === '0') return false;
  }
  return Boolean(value);
};

export class ImportCsvUsersRequestDto {
  @ApiPropertyOptional({
    description: 'Raw UTF-8 CSV content (email,fullName,institutionalCode,role,sectionCode)',
  })
  @IsOptional()
  @IsString()
  csvContent?: string;

  @ApiPropertyOptional({ description: 'Alias field for raw UTF-8 CSV content' })
  @IsOptional()
  @IsString()
  csv?: string;

  @ApiPropertyOptional({ default: false, description: 'Roll back all rows if any row has errors' })
  @IsOptional()
  @Transform(toBooleanOptional)
  @IsBoolean()
  atomic?: boolean = false;

  @ApiPropertyOptional({ default: false, description: 'Validate CSV without writing to database' })
  @IsOptional()
  @Transform(toBooleanOptional)
  @IsBoolean()
  dryRun?: boolean = false;

  @ApiPropertyOptional({ minLength: 8, maxLength: 128 })
  @IsOptional()
  @IsString()
  @MinLength(8)
  @MaxLength(128)
  defaultPassword?: string;
}

export class CsvRowErrorDto {
  @ApiProperty({ example: 14 })
  row: number;

  @ApiProperty({ example: 'email' })
  field: string;

  @ApiProperty({ example: 'Invalid institutional email address' })
  reason: string;
}

export class ImportCsvUsersResponseDto {
  @ApiProperty()
  dryRun: boolean;

  @ApiProperty()
  atomic: boolean;

  @ApiProperty({ example: 50 })
  totalRows: number;

  @ApiProperty({ example: 48 })
  importedCount: number;

  @ApiProperty({ example: 2 })
  skippedCount: number;

  @ApiProperty({ example: 48 })
  enrolledCount: number;

  @ApiProperty({ type: [CsvRowErrorDto] })
  errors: CsvRowErrorDto[];

  @ApiProperty({ type: [AdminUserItemDto] })
  importedUsers: AdminUserItemDto[];
}

export class UpdateUserStatusRequestDto {
  @ApiProperty({ enum: UserStatus, example: UserStatus.LOCKED })
  @IsEnum(UserStatus)
  status: UserStatus;

  @ApiPropertyOptional({ maxLength: 500 })
  @IsOptional()
  @IsString()
  @MaxLength(500)
  reason?: string;
}

export class EnrollmentAssignmentItemDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  userId: string;

  @ApiProperty({ enum: SectionRole, example: SectionRole.STUDENT })
  @IsEnum(SectionRole)
  sectionRole: SectionRole;
}

export class CreateSectionEnrollmentsRequestDto {
  @ApiPropertyOptional({ format: 'uuid', description: 'Single user ID convenience field' })
  @IsOptional()
  @IsUUID()
  userId?: string;

  @ApiPropertyOptional({ type: [String], description: 'Bulk user IDs sharing sectionRole' })
  @IsOptional()
  @IsArray()
  @IsUUID('4', { each: true })
  userIds?: string[];

  @ApiPropertyOptional({ enum: SectionRole })
  @IsOptional()
  @IsEnum(SectionRole)
  sectionRole?: SectionRole;

  @ApiPropertyOptional({ type: [EnrollmentAssignmentItemDto] })
  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => EnrollmentAssignmentItemDto)
  enrollments?: EnrollmentAssignmentItemDto[];

  @ApiPropertyOptional({ default: false })
  @IsOptional()
  @IsBoolean()
  overrideCapacity?: boolean = false;
}

export class CreateSectionEnrollmentsResponseDto {
  @ApiProperty({ example: 1 })
  enrolledCount: number;

  @ApiProperty({ type: [CourseEnrollmentResponseDto] })
  enrollments: CourseEnrollmentResponseDto[];

  @ApiPropertyOptional({ type: CourseEnrollmentResponseDto })
  enrollment?: CourseEnrollmentResponseDto;
}

export class DeleteEnrollmentResponseDto {
  @ApiProperty({ example: true })
  removed: boolean;

  @ApiProperty({ format: 'uuid' })
  enrollmentId: string;

  @ApiProperty({ format: 'uuid' })
  sectionId: string;

  @ApiProperty({ format: 'uuid' })
  userId: string;
}

export class AdminTicketQueryDto {
  @ApiPropertyOptional({ enum: TicketStatus })
  @IsOptional()
  @IsEnum(TicketStatus)
  status?: TicketStatus;
}

export class AdminTicketOverrideRequestDto {
  @ApiPropertyOptional({
    enum: [TicketStatus.APPROVED, TicketStatus.REJECTED],
    default: TicketStatus.APPROVED,
  })
  @IsOptional()
  @IsEnum([TicketStatus.APPROVED, TicketStatus.REJECTED])
  decision?: 'APPROVED' | 'REJECTED';

  @ApiPropertyOptional({
    enum: [TicketStatus.APPROVED, TicketStatus.REJECTED],
    description: 'Alias for decision',
  })
  @IsOptional()
  @IsEnum([TicketStatus.APPROVED, TicketStatus.REJECTED])
  status?: 'APPROVED' | 'REJECTED';

  @ApiPropertyOptional({ example: '2026-12-20T23:59:59.000Z' })
  @IsOptional()
  @IsISO8601()
  requestedDueDate?: string;

  @ApiPropertyOptional({ example: 88 })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(0)
  @Max(1000)
  adjustedScore?: number;

  @ApiPropertyOptional({ maxLength: 2000 })
  @IsOptional()
  @IsString()
  @MaxLength(2000)
  resolutionNote?: string;
}

export class AdminTicketResponseDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty({ example: 'TKT-2026-0001' })
  ticketCode: string;

  @ApiProperty({ format: 'uuid' })
  sectionId: string;

  @ApiPropertyOptional({ example: 'CS301-01' })
  sectionCode?: string;

  @ApiProperty({ format: 'uuid' })
  studentId: string;

  @ApiPropertyOptional({ example: 'student1@lms.edu' })
  studentEmail?: string;

  @ApiPropertyOptional({ nullable: true, format: 'uuid' })
  assignmentId: string | null;

  @ApiProperty({ enum: TicketType })
  type: TicketType;

  @ApiProperty({ enum: TicketStatus })
  status: TicketStatus;

  @ApiProperty()
  reasonMarkdown: string;

  @ApiPropertyOptional({ nullable: true })
  requestedDueDate: string | null;

  @ApiPropertyOptional({ nullable: true })
  effectiveDueDate?: string | null;

  @ApiPropertyOptional({ nullable: true })
  evidenceMinioKey: string | null;

  @ApiPropertyOptional({ nullable: true })
  resolutionNote: string | null;

  @ApiPropertyOptional({ nullable: true })
  previousScore: number | null;

  @ApiPropertyOptional({ nullable: true })
  adjustedScore: number | null;

  @ApiPropertyOptional({ nullable: true })
  resolvedAt: string | null;

  @ApiProperty()
  createdAt: string;
}

export class DepartmentAnalyticsItemDto {
  @ApiProperty({ format: 'uuid' })
  departmentId: string;

  @ApiProperty({ example: 'CS' })
  departmentCode: string;

  @ApiProperty({ example: 'Department of Computer Science' })
  departmentName: string;

  @ApiProperty({ example: 2 })
  sectionCount: number;

  @ApiProperty({ example: 45 })
  activeEnrollments: number;

  @ApiProperty({ example: 92.5 })
  averageAttendanceRate: number;
}

export class TicketAnalyticsBreakdownDto {
  @ApiProperty({ example: 3 })
  openCount: number;

  @ApiProperty({ example: 1 })
  escalatedAdminCount: number;

  @ApiProperty({ example: 10 })
  approvedCount: number;

  @ApiProperty({ example: 2 })
  rejectedCount: number;
}

export class AdminAnalyticsOverviewResponseDto {
  @ApiProperty({ example: 120 })
  totalActiveUsers: number;

  @ApiProperty({ example: 12 })
  totalActiveTeachers: number;

  @ApiProperty({ example: 106 })
  totalActiveStudents: number;

  @ApiProperty({ example: 8 })
  totalActiveSections: number;

  @ApiProperty({ example: 94.2 })
  overallAttendanceRate: number;

  @ApiProperty({ example: 91.5 })
  submissionOnTimeRate: number;

  @ApiProperty({ type: TicketAnalyticsBreakdownDto })
  tickets: TicketAnalyticsBreakdownDto;

  @ApiProperty({ type: [DepartmentAnalyticsItemDto] })
  departmentBreakdown: DepartmentAnalyticsItemDto[];

  @ApiProperty({
    type: 'object',
    additionalProperties: { type: 'number' },
    example: { A: 20, B: 35, C: 15, D: 5, F: 2, UNGRADED: 29 },
  })
  gradeDistribution: Record<string, number>;
}
