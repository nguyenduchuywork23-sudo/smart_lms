import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import {
  ApiBearerAuth,
  ApiConsumes,
  ApiOperation,
  ApiParam,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { GlobalRole } from '@smart-lms/shared';
import {
  ApiErrorResponseDto,
  AuthenticatedRequest,
  AuthenticatedUser,
  CurrentUser,
  Roles,
} from '../../common';
import { AcademicCatalogService } from './academic-catalog.service';
import { AdminTicketOverrideService } from './admin-ticket-override.service';
import { AdminUsersService } from './admin-users.service';
import {
  AcademicTermResponseDto,
  AdminAnalyticsOverviewResponseDto,
  AdminTicketOverrideRequestDto,
  AdminTicketQueryDto,
  AdminTicketResponseDto,
  AdminUserItemDto,
  AdminUsersQueryDto,
  CourseEnrollmentResponseDto,
  CourseQueryDto,
  CourseResponseDto,
  CourseSectionResponseDto,
  CreateAcademicTermDto,
  CreateCourseDto,
  CreateCourseSectionDto,
  CreateDepartmentDto,
  CreateSectionEnrollmentsRequestDto,
  CreateSectionEnrollmentsResponseDto,
  DeleteEnrollmentResponseDto,
  DepartmentResponseDto,
  ImportCsvUsersRequestDto,
  ImportCsvUsersResponseDto,
  PaginatedAdminUsersResponseDto,
  SectionQueryDto,
  UpdateAcademicTermDto,
  UpdateUserStatusRequestDto,
} from './dto/admin.dto';
import { EnrollmentService } from './enrollment.service';

function extractMeta(req: AuthenticatedRequest): {
  ipAddress: string | null;
  userAgent: string | null;
} {
  const forwarded = req.headers['x-forwarded-for'];
  const ipAddress =
    (typeof forwarded === 'string' ? forwarded.split(',')[0]?.trim() : undefined) ??
    req.ip ??
    null;
  const userAgent =
    typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : null;
  return { ipAddress, userAgent };
}

@ApiTags('Admin')
@ApiBearerAuth('access-token')
@Roles(GlobalRole.ADMIN)
@Controller('admin')
export class AdminController {
  constructor(
    private readonly catalogService: AcademicCatalogService,
    private readonly usersService: AdminUsersService,
    private readonly enrollmentService: EnrollmentService,
    private readonly ticketOverrideService: AdminTicketOverrideService,
  ) {}

  @Get('terms')
  @ApiOperation({ summary: 'List all AcademicTerm records' })
  @ApiResponse({ status: 200, type: [AcademicTermResponseDto] })
  async listTerms(): Promise<AcademicTermResponseDto[]> {
    return this.catalogService.listTerms();
  }

  @Post('terms')
  @ApiOperation({
    summary: 'Create AcademicTerm & grading policy (enforces single current term)',
  })
  @ApiResponse({ status: 201, type: AcademicTermResponseDto })
  @ApiResponse({ status: 400, type: ApiErrorResponseDto })
  @ApiResponse({ status: 409, type: ApiErrorResponseDto })
  async createTerm(
    @Body() dto: CreateAcademicTermDto,
    @CurrentUser() actor: AuthenticatedUser,
    @Req() req: AuthenticatedRequest,
  ): Promise<AcademicTermResponseDto> {
    return this.catalogService.createTerm(dto, actor, extractMeta(req));
  }

  @Patch('terms/:termId')
  @ApiOperation({
    summary: 'Update AcademicTerm status, grading policy, or atomic isCurrent flag',
  })
  @ApiParam({ name: 'termId', format: 'uuid' })
  @ApiResponse({ status: 200, type: AcademicTermResponseDto })
  async updateTerm(
    @Param('termId', ParseUUIDPipe) termId: string,
    @Body() dto: UpdateAcademicTermDto,
    @CurrentUser() actor: AuthenticatedUser,
    @Req() req: AuthenticatedRequest,
  ): Promise<AcademicTermResponseDto> {
    return this.catalogService.updateTerm(termId, dto, actor, extractMeta(req));
  }

  @Get('departments')
  @ApiOperation({ summary: 'List academic Department records' })
  @ApiResponse({ status: 200, type: [DepartmentResponseDto] })
  async listDepartments(): Promise<DepartmentResponseDto[]> {
    return this.catalogService.listDepartments();
  }

  @Post('departments')
  @ApiOperation({ summary: 'Create an academic Department' })
  @ApiResponse({ status: 201, type: DepartmentResponseDto })
  @ApiResponse({ status: 409, type: ApiErrorResponseDto })
  async createDepartment(
    @Body() dto: CreateDepartmentDto,
    @CurrentUser() actor: AuthenticatedUser,
    @Req() req: AuthenticatedRequest,
  ): Promise<DepartmentResponseDto> {
    return this.catalogService.createDepartment(dto, actor, extractMeta(req));
  }

  @Get('courses')
  @ApiOperation({ summary: 'List catalog Course records' })
  @ApiResponse({ status: 200, type: [CourseResponseDto] })
  async listCourses(@Query() query: CourseQueryDto): Promise<CourseResponseDto[]> {
    return this.catalogService.listCourses(query.departmentId);
  }

  @Post('courses')
  @ApiOperation({ summary: 'Create a catalog Course under a Department' })
  @ApiResponse({ status: 201, type: CourseResponseDto })
  @ApiResponse({ status: 409, type: ApiErrorResponseDto })
  async createCourse(
    @Body() dto: CreateCourseDto,
    @CurrentUser() actor: AuthenticatedUser,
    @Req() req: AuthenticatedRequest,
  ): Promise<CourseResponseDto> {
    return this.catalogService.createCourse(dto, actor, extractMeta(req));
  }

  @Get('sections')
  @ApiOperation({ summary: 'List CourseSection cohorts with enrollment counts' })
  @ApiResponse({ status: 200, type: [CourseSectionResponseDto] })
  async listSections(
    @Query() query: SectionQueryDto,
  ): Promise<CourseSectionResponseDto[]> {
    return this.catalogService.listSections(query.termId, query.courseId);
  }

  @Post('sections')
  @ApiOperation({
    summary: 'Create CourseSection and provision private Gitea organization namespace',
  })
  @ApiResponse({ status: 201, type: CourseSectionResponseDto })
  @ApiResponse({ status: 409, type: ApiErrorResponseDto })
  async createSection(
    @Body() dto: CreateCourseSectionDto,
    @CurrentUser() actor: AuthenticatedUser,
    @Req() req: AuthenticatedRequest,
  ): Promise<CourseSectionResponseDto> {
    return this.catalogService.createSection(dto, actor, extractMeta(req));
  }

  @Get('users')
  @ApiOperation({ summary: 'Search and filter Teacher & Student user accounts' })
  @ApiResponse({ status: 200, type: PaginatedAdminUsersResponseDto })
  async listUsers(
    @Query() query: AdminUsersQueryDto,
  ): Promise<PaginatedAdminUsersResponseDto> {
    return this.usersService.listUsers(query);
  }

  @Post('users/import-csv')
  @HttpCode(HttpStatus.OK)
  @UseInterceptors(FileInterceptor('file'))
  @ApiConsumes('application/json', 'multipart/form-data')
  @ApiOperation({
    summary:
      'Bulk CSV cohort user import with row-level Zod validation and SYSADMIN/ADMIN privilege block',
  })
  @ApiResponse({ status: 200, type: ImportCsvUsersResponseDto })
  @ApiResponse({ status: 403, type: ApiErrorResponseDto })
  async importUsersCsv(
    @Body() dto: ImportCsvUsersRequestDto,
    @UploadedFile() file: Express.Multer.File | undefined,
    @CurrentUser() actor: AuthenticatedUser,
    @Req() req: AuthenticatedRequest,
  ): Promise<ImportCsvUsersResponseDto> {
    return this.usersService.importCsvUsers(
      dto,
      file?.buffer,
      actor,
      extractMeta(req),
    );
  }

  @Patch('users/:userId/status')
  @ApiOperation({
    summary:
      'Lock, suspend, or unlock user account and immediately revoke active sessions & Redis tokens',
  })
  @ApiParam({ name: 'userId', format: 'uuid' })
  @ApiResponse({ status: 200, type: AdminUserItemDto })
  @ApiResponse({ status: 403, type: ApiErrorResponseDto })
  async updateUserStatus(
    @Param('userId', ParseUUIDPipe) userId: string,
    @Body() dto: UpdateUserStatusRequestDto,
    @CurrentUser() actor: AuthenticatedUser,
    @Req() req: AuthenticatedRequest,
  ): Promise<AdminUserItemDto> {
    return this.usersService.updateUserStatus(
      userId,
      dto,
      actor,
      extractMeta(req),
    );
  }

  @Get('sections/:sectionId/enrollments')
  @ApiOperation({ summary: 'List all CourseEnrollment records in a section' })
  @ApiParam({ name: 'sectionId', format: 'uuid' })
  @ApiResponse({ status: 200, type: [CourseEnrollmentResponseDto] })
  async listSectionEnrollments(
    @Param('sectionId', ParseUUIDPipe) sectionId: string,
  ): Promise<CourseEnrollmentResponseDto[]> {
    return this.enrollmentService.listSectionEnrollments(sectionId);
  }

  @Post('sections/:sectionId/enrollments')
  @ApiOperation({
    summary:
      'Assign Teachers/Students to a CourseSection with capacity check & instant Redis cache bust',
  })
  @ApiParam({ name: 'sectionId', format: 'uuid' })
  @ApiResponse({ status: 201, type: CreateSectionEnrollmentsResponseDto })
  @ApiResponse({ status: 409, type: ApiErrorResponseDto })
  async assignSectionEnrollments(
    @Param('sectionId', ParseUUIDPipe) sectionId: string,
    @Body() dto: CreateSectionEnrollmentsRequestDto,
    @CurrentUser() actor: AuthenticatedUser,
    @Req() req: AuthenticatedRequest,
  ): Promise<CreateSectionEnrollmentsResponseDto> {
    return this.enrollmentService.assignEnrollments(
      sectionId,
      dto,
      actor,
      extractMeta(req),
    );
  }

  @Delete('sections/:sectionId/enrollments/:enrollmentId')
  @ApiOperation({
    summary: 'Remove CourseEnrollment and immediately flush Redis CourseContextGuard cache',
  })
  @ApiParam({ name: 'sectionId', format: 'uuid' })
  @ApiParam({ name: 'enrollmentId', format: 'uuid' })
  @ApiResponse({ status: 200, type: DeleteEnrollmentResponseDto })
  async removeSectionEnrollment(
    @Param('sectionId', ParseUUIDPipe) sectionId: string,
    @Param('enrollmentId', ParseUUIDPipe) enrollmentId: string,
    @CurrentUser() actor: AuthenticatedUser,
    @Req() req: AuthenticatedRequest,
  ): Promise<DeleteEnrollmentResponseDto> {
    return this.enrollmentService.removeEnrollment(
      sectionId,
      enrollmentId,
      actor,
      extractMeta(req),
    );
  }

  @Get('tickets')
  @ApiOperation({ summary: 'List ESCALATED_ADMIN and LEAVE_EXCESS_OVERRIDE AcademicTickets' })
  @ApiResponse({ status: 200, type: [AdminTicketResponseDto] })
  async listEscalatedTickets(
    @Query() query: AdminTicketQueryDto,
  ): Promise<AdminTicketResponseDto[]> {
    return this.ticketOverrideService.listTickets(query.status);
  }

  @ApiTags('Workflows', 'Admin')
  @Patch('tickets/:ticketId/override')
  @ApiOperation({
    summary:
      'Adjudicate ESCALATED_ADMIN or LEAVE_EXCESS_OVERRIDE ticket and update Submission.effectiveDueDate',
  })
  @ApiParam({ name: 'ticketId', format: 'uuid' })
  @ApiResponse({ status: 200, type: AdminTicketResponseDto })
  @ApiResponse({ status: 400, type: ApiErrorResponseDto })
  async overrideTicket(
    @Param('ticketId', ParseUUIDPipe) ticketId: string,
    @Body() dto: AdminTicketOverrideRequestDto,
    @CurrentUser() actor: AuthenticatedUser,
    @Req() req: AuthenticatedRequest,
  ): Promise<AdminTicketResponseDto> {
    return this.ticketOverrideService.overrideTicket(
      ticketId,
      dto,
      actor,
      extractMeta(req),
    );
  }

  @Get('analytics/overview')
  @ApiOperation({
    summary: 'Institution-wide asynchronous attendance, submission, grade & ticket analytics',
  })
  @ApiResponse({ status: 200, type: AdminAnalyticsOverviewResponseDto })
  async getAnalyticsOverview(): Promise<AdminAnalyticsOverviewResponseDto> {
    return this.ticketOverrideService.getAnalyticsOverview();
  }
}
