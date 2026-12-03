import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Req,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiParam,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { GlobalRole, SectionRole } from '@smart-lms/shared';
import {
  ApiErrorResponseDto,
  AuthenticatedRequest,
  AuthenticatedUser,
  CourseContext,
  CurrentUser,
  Roles,
} from '../../common';
import { AssignmentsService } from './assignments.service';
import {
  AssignmentResponseDto,
  CreateAssignmentDto,
  RubricResponseDto,
  UpdateAssignmentDto,
  UpsertRubricDto,
} from './dto/assignments.dto';

@ApiTags('Assignments')
@ApiBearerAuth('access-token')
@Controller('sections/:sectionId/assignments')
export class AssignmentsController {
  constructor(private readonly assignmentsService: AssignmentsService) {}

  @Get()
  @Roles(GlobalRole.TEACHER, GlobalRole.STUDENT)
  @CourseContext({
    idSource: 'sectionId',
    sectionRoles: [SectionRole.TEACHER, SectionRole.TA, SectionRole.STUDENT],
  })
  @ApiParam({ name: 'sectionId', format: 'uuid' })
  @ApiOperation({
    summary: 'List section assignments with live prerequisite unlock state, Rubric, and effectiveDueDate',
  })
  @ApiResponse({ status: 200, type: [AssignmentResponseDto] })
  @ApiResponse({ status: 403, type: ApiErrorResponseDto })
  async listAssignments(
    @Param('sectionId', ParseUUIDPipe) sectionId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: AuthenticatedRequest,
  ): Promise<AssignmentResponseDto[]> {
    const sectionRole = req.courseContext?.sectionRole ?? SectionRole.STUDENT;
    return this.assignmentsService.listSectionAssignments(sectionId, user.sub, sectionRole);
  }

  @Post()
  @Roles(GlobalRole.TEACHER)
  @CourseContext({
    idSource: 'sectionId',
    sectionRoles: [SectionRole.TEACHER],
  })
  @ApiParam({ name: 'sectionId', format: 'uuid' })
  @ApiOperation({
    summary: 'Create a multi-modal Assignment (RICH_TEXT, FILE_UPLOAD, MEDIA_RECORD, or GITEA_REPO)',
  })
  @ApiResponse({ status: 201, type: AssignmentResponseDto })
  @ApiResponse({ status: 400, type: ApiErrorResponseDto })
  @ApiResponse({ status: 403, type: ApiErrorResponseDto })
  async createAssignment(
    @Param('sectionId', ParseUUIDPipe) sectionId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreateAssignmentDto,
  ): Promise<AssignmentResponseDto> {
    return this.assignmentsService.createAssignment(sectionId, user.sub, dto);
  }

  @Patch(':assignmentId')
  @Roles(GlobalRole.TEACHER)
  @CourseContext({
    idSource: 'assignmentId',
    sectionRoles: [SectionRole.TEACHER],
  })
  @ApiParam({ name: 'sectionId', format: 'uuid' })
  @ApiParam({ name: 'assignmentId', format: 'uuid' })
  @ApiOperation({
    summary: 'Update assignment deadlines, late-penalty policy, or autograder configuration',
  })
  @ApiResponse({ status: 200, type: AssignmentResponseDto })
  @ApiResponse({ status: 400, type: ApiErrorResponseDto })
  @ApiResponse({ status: 403, type: ApiErrorResponseDto })
  async updateAssignment(
    @Param('sectionId', ParseUUIDPipe) sectionId: string,
    @Param('assignmentId', ParseUUIDPipe) assignmentId: string,
    @Body() dto: UpdateAssignmentDto,
  ): Promise<AssignmentResponseDto> {
    return this.assignmentsService.updateAssignment(sectionId, assignmentId, dto);
  }

  @Put(':assignmentId/rubric')
  @Roles(GlobalRole.TEACHER)
  @CourseContext({
    idSource: 'assignmentId',
    sectionRoles: [SectionRole.TEACHER],
  })
  @ApiParam({ name: 'sectionId', format: 'uuid' })
  @ApiParam({ name: 'assignmentId', format: 'uuid' })
  @ApiOperation({
    summary: 'Upsert weighted Rubric and RubricCriterion matrix (sum must match assignment.maxScore)',
  })
  @ApiResponse({ status: 200, type: RubricResponseDto })
  @ApiResponse({ status: 400, type: ApiErrorResponseDto })
  @ApiResponse({ status: 403, type: ApiErrorResponseDto })
  @ApiResponse({ status: 409, type: ApiErrorResponseDto })
  async upsertRubric(
    @Param('sectionId', ParseUUIDPipe) sectionId: string,
    @Param('assignmentId', ParseUUIDPipe) assignmentId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: UpsertRubricDto,
  ): Promise<RubricResponseDto> {
    return this.assignmentsService.upsertAssignmentRubric(
      sectionId,
      assignmentId,
      user.sub,
      dto,
    );
  }
}
