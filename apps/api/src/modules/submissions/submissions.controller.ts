import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Req,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiBody,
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
import {
  DraftSavedResponseDto,
  FullSubmissionWorkspaceDto,
  ProvisionGiteaWorkspaceRequestDto,
  ProvisionGiteaWorkspaceResponseDto,
  SaveSubmissionDraftDto,
  SubmissionAttemptDetailDto,
  SubmissionListRowDto,
  SubmitFileAttemptDto,
  SubmitTextAttemptDto,
} from './dto/submissions.dto';
import { SubmissionsService } from './submissions.service';

@ApiTags('Submissions')
@ApiBearerAuth('access-token')
@Controller('sections/:sectionId')
export class SubmissionsController {
  constructor(private readonly submissionsService: SubmissionsService) {}

  @Put('assignments/:assignmentId/draft')
  @Roles(GlobalRole.STUDENT)
  @CourseContext({
    idSource: 'assignmentId',
    sectionRoles: [SectionRole.STUDENT],
  })
  @ApiParam({ name: 'sectionId', format: 'uuid' })
  @ApiParam({ name: 'assignmentId', format: 'uuid' })
  @ApiOperation({
    summary: 'Auto-save Rich-Text / Markdown draft without consuming maxAttempts',
  })
  @ApiResponse({ status: 200, type: DraftSavedResponseDto })
  @ApiResponse({ status: 403, type: ApiErrorResponseDto })
  async saveDraft(
    @Param('sectionId', ParseUUIDPipe) sectionId: string,
    @Param('assignmentId', ParseUUIDPipe) assignmentId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: SaveSubmissionDraftDto,
  ): Promise<DraftSavedResponseDto> {
    return this.submissionsService.saveDraft(sectionId, assignmentId, user.sub, dto);
  }

  @Post('assignments/:assignmentId/submit-text')
  @Roles(GlobalRole.STUDENT)
  @CourseContext({
    idSource: 'assignmentId',
    sectionRoles: [SectionRole.STUDENT],
  })
  @ApiParam({ name: 'sectionId', format: 'uuid' })
  @ApiParam({ name: 'assignmentId', format: 'uuid' })
  @ApiOperation({
    summary: 'Commit Rich-Text submission as an immutable append-only SubmissionAttempt',
  })
  @ApiResponse({ status: 201, type: SubmissionAttemptDetailDto })
  @ApiResponse({ status: 400, type: ApiErrorResponseDto })
  @ApiResponse({ status: 403, type: ApiErrorResponseDto })
  @ApiResponse({ status: 409, type: ApiErrorResponseDto })
  async submitText(
    @Param('sectionId', ParseUUIDPipe) sectionId: string,
    @Param('assignmentId', ParseUUIDPipe) assignmentId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: SubmitTextAttemptDto,
  ): Promise<SubmissionAttemptDetailDto> {
    return this.submissionsService.submitTextAttempt(
      sectionId,
      assignmentId,
      user.sub,
      dto,
    );
  }

  @Post('assignments/:assignmentId/submit-file')
  @Roles(GlobalRole.STUDENT)
  @CourseContext({
    idSource: 'assignmentId',
    sectionRoles: [SectionRole.STUDENT],
  })
  @ApiParam({ name: 'sectionId', format: 'uuid' })
  @ApiParam({ name: 'assignmentId', format: 'uuid' })
  @ApiOperation({
    summary: 'Commit direct-to-MinIO file/media upload (HeadObject + SHA-256 integrity worker)',
  })
  @ApiResponse({ status: 201, type: SubmissionAttemptDetailDto })
  @ApiResponse({ status: 400, type: ApiErrorResponseDto })
  @ApiResponse({ status: 403, type: ApiErrorResponseDto })
  @ApiResponse({ status: 409, type: ApiErrorResponseDto })
  async submitFile(
    @Param('sectionId', ParseUUIDPipe) sectionId: string,
    @Param('assignmentId', ParseUUIDPipe) assignmentId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: SubmitFileAttemptDto,
  ): Promise<SubmissionAttemptDetailDto> {
    return this.submissionsService.submitFileAttempt(
      sectionId,
      assignmentId,
      user.sub,
      dto,
    );
  }

  @Post('assignments/:assignmentId/gitea/provision')
  @Roles(GlobalRole.STUDENT)
  @CourseContext({
    idSource: 'assignmentId',
    sectionRoles: [SectionRole.STUDENT],
  })
  @ApiParam({ name: 'sectionId', format: 'uuid' })
  @ApiParam({ name: 'assignmentId', format: 'uuid' })
  @ApiBody({ type: ProvisionGiteaWorkspaceRequestDto, required: false })
  @ApiOperation({
    summary: 'Provision private student Gitea repository from starter template and bind webhook',
  })
  @ApiResponse({ status: 201, type: ProvisionGiteaWorkspaceResponseDto })
  @ApiResponse({ status: 400, type: ApiErrorResponseDto })
  @ApiResponse({ status: 403, type: ApiErrorResponseDto })
  async provisionGiteaWorkspace(
    @Param('sectionId', ParseUUIDPipe) sectionId: string,
    @Param('assignmentId', ParseUUIDPipe) assignmentId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto?: ProvisionGiteaWorkspaceRequestDto,
  ): Promise<ProvisionGiteaWorkspaceResponseDto> {
    return this.submissionsService.provisionGiteaStudentWorkspace(
      sectionId,
      assignmentId,
      user.sub,
      dto,
    );
  }

  @Get('assignments/:assignmentId/my-submission')
  @Roles(GlobalRole.STUDENT)
  @CourseContext({
    idSource: 'assignmentId',
    sectionRoles: [SectionRole.STUDENT],
  })
  @ApiParam({ name: 'sectionId', format: 'uuid' })
  @ApiParam({ name: 'assignmentId', format: 'uuid' })
  @ApiOperation({
    summary: 'Retrieve own Submission workspace, draft, Attempt 1..N history, autograde logs, and grade',
  })
  @ApiResponse({ status: 200, type: FullSubmissionWorkspaceDto })
  @ApiResponse({ status: 403, type: ApiErrorResponseDto })
  async getMySubmission(
    @Param('sectionId', ParseUUIDPipe) sectionId: string,
    @Param('assignmentId', ParseUUIDPipe) assignmentId: string,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<FullSubmissionWorkspaceDto> {
    return this.submissionsService.getMySubmission(sectionId, assignmentId, user.sub);
  }

  @Get('assignments/:assignmentId/submissions')
  @Roles(GlobalRole.TEACHER)
  @CourseContext({
    idSource: 'assignmentId',
    sectionRoles: [SectionRole.TEACHER, SectionRole.TA],
  })
  @ApiParam({ name: 'sectionId', format: 'uuid' })
  @ApiParam({ name: 'assignmentId', format: 'uuid' })
  @ApiOperation({
    summary: 'List all student submissions and statuses for an assignment',
  })
  @ApiResponse({ status: 200, type: [SubmissionListRowDto] })
  @ApiResponse({ status: 403, type: ApiErrorResponseDto })
  async listAssignmentSubmissions(
    @Param('sectionId', ParseUUIDPipe) sectionId: string,
    @Param('assignmentId', ParseUUIDPipe) assignmentId: string,
  ): Promise<SubmissionListRowDto[]> {
    return this.submissionsService.listAssignmentSubmissions(sectionId, assignmentId);
  }

  @Get('submissions/:submissionId')
  @Roles(GlobalRole.TEACHER, GlobalRole.STUDENT)
  @CourseContext({
    idSource: 'submissionId',
    sectionRoles: [SectionRole.TEACHER, SectionRole.TA, SectionRole.STUDENT],
    checkOwnership: true,
  })
  @ApiParam({ name: 'sectionId', format: 'uuid' })
  @ApiParam({ name: 'submissionId', format: 'uuid' })
  @ApiOperation({
    summary: 'Fetch full submission workspace, attempts, and download URLs (owner-scoped for STUDENT)',
  })
  @ApiResponse({ status: 200, type: FullSubmissionWorkspaceDto })
  @ApiResponse({ status: 403, type: ApiErrorResponseDto })
  async getSubmissionById(
    @Param('sectionId', ParseUUIDPipe) sectionId: string,
    @Param('submissionId', ParseUUIDPipe) submissionId: string,
    @Req() req: AuthenticatedRequest,
  ): Promise<FullSubmissionWorkspaceDto> {
    const sectionRole = req.courseContext?.sectionRole ?? SectionRole.TEACHER;
    return this.submissionsService.getSubmissionById(sectionId, submissionId, sectionRole);
  }
}
