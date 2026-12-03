import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiParam,
  ApiQuery,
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
  CreateInlineAnnotationDto,
  DeleteInlineAnnotationResponseDto,
  DetailedGradeRecordResponseDto,
  InlineAnnotationResponseDto,
  SectionGradebookResponseDto,
  SubmitRubricGradeDto,
  UpdateInlineAnnotationDto,
} from './dto/grading.dto';
import { GradingService } from './grading.service';

@ApiTags('Grading')
@ApiBearerAuth('access-token')
@Controller('sections/:sectionId')
export class GradingController {
  constructor(private readonly gradingService: GradingService) {}

  @Post('attempts/:attemptId/annotations')
  @Roles(GlobalRole.TEACHER)
  @CourseContext({
    idSource: 'attemptId',
    sectionRoles: [SectionRole.TEACHER, SectionRole.TA],
  })
  @ApiParam({ name: 'sectionId', format: 'uuid' })
  @ApiParam({ name: 'attemptId', format: 'uuid' })
  @ApiOperation({
    summary: 'Pin spatial/line InlineAnnotation on a PDF region, code line, or text range',
  })
  @ApiResponse({ status: 201, type: InlineAnnotationResponseDto })
  @ApiResponse({ status: 400, type: ApiErrorResponseDto })
  @ApiResponse({ status: 403, type: ApiErrorResponseDto })
  async createAnnotation(
    @Param('sectionId', ParseUUIDPipe) sectionId: string,
    @Param('attemptId', ParseUUIDPipe) attemptId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreateInlineAnnotationDto,
  ): Promise<InlineAnnotationResponseDto> {
    return this.gradingService.createInlineAnnotation(sectionId, attemptId, user.sub, dto);
  }

  @Patch('annotations/:annotationId')
  @Roles(GlobalRole.TEACHER)
  @CourseContext({
    idSource: 'annotationId',
    sectionRoles: [SectionRole.TEACHER, SectionRole.TA],
  })
  @ApiParam({ name: 'sectionId', format: 'uuid' })
  @ApiParam({ name: 'annotationId', format: 'uuid' })
  @ApiOperation({
    summary: 'Edit comment text or toggle resolved status on an InlineAnnotation',
  })
  @ApiResponse({ status: 200, type: InlineAnnotationResponseDto })
  @ApiResponse({ status: 403, type: ApiErrorResponseDto })
  async updateAnnotation(
    @Param('sectionId', ParseUUIDPipe) sectionId: string,
    @Param('annotationId', ParseUUIDPipe) annotationId: string,
    @Body() dto: UpdateInlineAnnotationDto,
  ): Promise<InlineAnnotationResponseDto> {
    return this.gradingService.updateInlineAnnotation(sectionId, annotationId, dto);
  }

  @Delete('annotations/:annotationId')
  @Roles(GlobalRole.TEACHER)
  @CourseContext({
    idSource: 'annotationId',
    sectionRoles: [SectionRole.TEACHER, SectionRole.TA],
  })
  @ApiParam({ name: 'sectionId', format: 'uuid' })
  @ApiParam({ name: 'annotationId', format: 'uuid' })
  @ApiOperation({
    summary: 'Delete an InlineAnnotation from a submission attempt',
  })
  @ApiResponse({ status: 200, type: DeleteInlineAnnotationResponseDto })
  @ApiResponse({ status: 403, type: ApiErrorResponseDto })
  async deleteAnnotation(
    @Param('sectionId', ParseUUIDPipe) sectionId: string,
    @Param('annotationId', ParseUUIDPipe) annotationId: string,
  ): Promise<DeleteInlineAnnotationResponseDto> {
    return this.gradingService.deleteInlineAnnotation(sectionId, annotationId);
  }

  @Post('submissions/:submissionId/grade')
  @Roles(GlobalRole.TEACHER)
  @CourseContext({
    idSource: 'submissionId',
    sectionRoles: [SectionRole.TEACHER],
  })
  @ApiParam({ name: 'sectionId', format: 'uuid' })
  @ApiParam({ name: 'submissionId', format: 'uuid' })
  @ApiOperation({
    summary: 'Submit Rubric or raw score, calculate GradeRecord net of late penalty, refresh finalScore, and write AuditLog',
  })
  @ApiResponse({ status: 201, type: DetailedGradeRecordResponseDto })
  @ApiResponse({ status: 400, type: ApiErrorResponseDto })
  @ApiResponse({ status: 403, type: ApiErrorResponseDto })
  async submitGrade(
    @Param('sectionId', ParseUUIDPipe) sectionId: string,
    @Param('submissionId', ParseUUIDPipe) submissionId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: AuthenticatedRequest,
    @Body() dto: SubmitRubricGradeDto,
  ): Promise<DetailedGradeRecordResponseDto> {
    const userAgent =
      typeof req.headers?.['user-agent'] === 'string' ? req.headers['user-agent'] : null;
    return this.gradingService.submitSubmissionGrade(
      sectionId,
      submissionId,
      user.sub,
      dto,
      req.ip ?? null,
      userAgent,
    );
  }

  @Get('gradebook')
  @Roles(GlobalRole.TEACHER, GlobalRole.STUDENT)
  @CourseContext({
    idSource: 'sectionId',
    sectionRoles: [SectionRole.TEACHER, SectionRole.TA, SectionRole.STUDENT],
  })
  @ApiParam({ name: 'sectionId', format: 'uuid' })
  @ApiQuery({ name: 'format', required: false, enum: ['json', 'csv'] })
  @ApiOperation({
    summary: 'Fetch section Gradebook matrix (all students for TEACHER/TA, personal transcript for STUDENT)',
  })
  @ApiResponse({ status: 200, type: SectionGradebookResponseDto })
  @ApiResponse({ status: 403, type: ApiErrorResponseDto })
  async getGradebook(
    @Param('sectionId', ParseUUIDPipe) sectionId: string,
    @Query('format') format: string | undefined,
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: AuthenticatedRequest,
  ): Promise<SectionGradebookResponseDto> {
    const sectionRole = req.courseContext?.sectionRole ?? SectionRole.STUDENT;
    return this.gradingService.getSectionGradebook(sectionId, user.sub, sectionRole, format);
  }
}
