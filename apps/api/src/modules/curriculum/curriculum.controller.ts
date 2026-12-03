import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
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
import { CurriculumService } from './curriculum.service';
import {
  CreateLessonDto,
  CreateModuleDto,
  CreateUnlockRuleDto,
  CurriculumTreeResponseDto,
  DeleteUnlockRuleResponseDto,
  EnrolledSectionResponseDto,
  LessonResponseDto,
  ModuleResponseDto,
  UnlockedLessonContentResponseDto,
  UnlockRuleResponseDto,
  UpdateLessonDto,
  UpdateModuleDto,
} from './dto/curriculum.dto';

@ApiTags('Curriculum')
@ApiBearerAuth('access-token')
@Controller('sections')
export class CurriculumController {
  constructor(private readonly curriculumService: CurriculumService) {}

  @Get()
  @Roles(GlobalRole.TEACHER, GlobalRole.STUDENT)
  @ApiOperation({
    summary: 'List assigned or enrolled CourseSections for the authenticated Teacher or Student',
  })
  @ApiResponse({ status: 200, type: [EnrolledSectionResponseDto] })
  @ApiResponse({ status: 401, type: ApiErrorResponseDto })
  @ApiResponse({ status: 403, type: ApiErrorResponseDto })
  async listMySections(
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<EnrolledSectionResponseDto[]> {
    return this.curriculumService.listEnrolledSections(user.sub);
  }

  @Get(':sectionId/curriculum')
  @Roles(GlobalRole.TEACHER, GlobalRole.STUDENT)
  @CourseContext({
    idSource: 'sectionId',
    sectionRoles: [SectionRole.TEACHER, SectionRole.TA, SectionRole.STUDENT],
  })
  @ApiParam({ name: 'sectionId', format: 'uuid' })
  @ApiOperation({
    summary: 'Fetch hierarchical Module -> Lesson curriculum tree with live unlock statuses',
  })
  @ApiResponse({ status: 200, type: CurriculumTreeResponseDto })
  @ApiResponse({ status: 403, type: ApiErrorResponseDto })
  @ApiResponse({ status: 404, type: ApiErrorResponseDto })
  async getSectionCurriculum(
    @Param('sectionId', ParseUUIDPipe) sectionId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: AuthenticatedRequest,
  ): Promise<CurriculumTreeResponseDto> {
    const sectionRole = req.courseContext?.sectionRole ?? SectionRole.STUDENT;
    return this.curriculumService.getSectionCurriculum(sectionId, user.sub, sectionRole);
  }

  @Post(':sectionId/modules')
  @Roles(GlobalRole.TEACHER)
  @CourseContext({
    idSource: 'sectionId',
    sectionRoles: [SectionRole.TEACHER],
  })
  @ApiParam({ name: 'sectionId', format: 'uuid' })
  @ApiOperation({
    summary: 'Create a curriculum Module inside an assigned CourseSection',
  })
  @ApiResponse({ status: 201, type: ModuleResponseDto })
  @ApiResponse({ status: 403, type: ApiErrorResponseDto })
  async createModule(
    @Param('sectionId', ParseUUIDPipe) sectionId: string,
    @Body() dto: CreateModuleDto,
  ): Promise<ModuleResponseDto> {
    return this.curriculumService.createModule(sectionId, dto);
  }

  @Patch(':sectionId/modules/:moduleId')
  @Roles(GlobalRole.TEACHER)
  @CourseContext({
    idSource: 'moduleId',
    sectionRoles: [SectionRole.TEACHER],
  })
  @ApiParam({ name: 'sectionId', format: 'uuid' })
  @ApiParam({ name: 'moduleId', format: 'uuid' })
  @ApiOperation({
    summary: 'Update, reorder, or publish a curriculum Module',
  })
  @ApiResponse({ status: 200, type: ModuleResponseDto })
  @ApiResponse({ status: 403, type: ApiErrorResponseDto })
  async updateModule(
    @Param('sectionId', ParseUUIDPipe) sectionId: string,
    @Param('moduleId', ParseUUIDPipe) moduleId: string,
    @Body() dto: UpdateModuleDto,
  ): Promise<ModuleResponseDto> {
    return this.curriculumService.updateModule(sectionId, moduleId, dto);
  }

  @Post(':sectionId/modules/:moduleId/lessons')
  @Roles(GlobalRole.TEACHER)
  @CourseContext({
    idSource: 'moduleId',
    sectionRoles: [SectionRole.TEACHER],
  })
  @ApiParam({ name: 'sectionId', format: 'uuid' })
  @ApiParam({ name: 'moduleId', format: 'uuid' })
  @ApiOperation({
    summary: 'Create a Lesson (VIDEO, DOCUMENT_PDF, MARKDOWN, or QUIZ) inside a Module',
  })
  @ApiResponse({ status: 201, type: LessonResponseDto })
  @ApiResponse({ status: 403, type: ApiErrorResponseDto })
  async createLesson(
    @Param('sectionId', ParseUUIDPipe) sectionId: string,
    @Param('moduleId', ParseUUIDPipe) moduleId: string,
    @Body() dto: CreateLessonDto,
  ): Promise<LessonResponseDto> {
    return this.curriculumService.createLesson(sectionId, moduleId, dto);
  }

  @Patch(':sectionId/lessons/:lessonId')
  @Roles(GlobalRole.TEACHER)
  @CourseContext({
    idSource: 'lessonId',
    sectionRoles: [SectionRole.TEACHER],
  })
  @ApiParam({ name: 'sectionId', format: 'uuid' })
  @ApiParam({ name: 'lessonId', format: 'uuid' })
  @ApiOperation({
    summary: 'Update Lesson content, MinIO object key, or quiz schema',
  })
  @ApiResponse({ status: 200, type: LessonResponseDto })
  @ApiResponse({ status: 403, type: ApiErrorResponseDto })
  async updateLesson(
    @Param('sectionId', ParseUUIDPipe) sectionId: string,
    @Param('lessonId', ParseUUIDPipe) lessonId: string,
    @Body() dto: UpdateLessonDto,
  ): Promise<LessonResponseDto> {
    return this.curriculumService.updateLesson(sectionId, lessonId, dto);
  }

  @Post(':sectionId/unlock-rules')
  @Roles(GlobalRole.TEACHER)
  @CourseContext({
    idSource: 'sectionId',
    sectionRoles: [SectionRole.TEACHER],
  })
  @ApiParam({ name: 'sectionId', format: 'uuid' })
  @ApiOperation({
    summary: 'Create a cycle-checked DAG UnlockRule gating a Module, Lesson, or Assignment',
  })
  @ApiResponse({ status: 201, type: UnlockRuleResponseDto })
  @ApiResponse({ status: 400, type: ApiErrorResponseDto })
  @ApiResponse({ status: 403, type: ApiErrorResponseDto })
  async createUnlockRule(
    @Param('sectionId', ParseUUIDPipe) sectionId: string,
    @Body() dto: CreateUnlockRuleDto,
  ): Promise<UnlockRuleResponseDto> {
    return this.curriculumService.createUnlockRule(sectionId, dto);
  }

  @Delete(':sectionId/unlock-rules/:ruleId')
  @Roles(GlobalRole.TEACHER)
  @CourseContext({
    idSource: 'ruleId',
    sectionRoles: [SectionRole.TEACHER],
  })
  @ApiParam({ name: 'sectionId', format: 'uuid' })
  @ApiParam({ name: 'ruleId', format: 'uuid' })
  @ApiOperation({
    summary: 'Delete an UnlockRule from a CourseSection',
  })
  @ApiResponse({ status: 200, type: DeleteUnlockRuleResponseDto })
  @ApiResponse({ status: 403, type: ApiErrorResponseDto })
  @ApiResponse({ status: 404, type: ApiErrorResponseDto })
  async deleteUnlockRule(
    @Param('sectionId', ParseUUIDPipe) sectionId: string,
    @Param('ruleId', ParseUUIDPipe) ruleId: string,
  ): Promise<DeleteUnlockRuleResponseDto> {
    return this.curriculumService.deleteUnlockRule(sectionId, ruleId);
  }

  @Get(':sectionId/lessons/:lessonId/content')
  @Roles(GlobalRole.TEACHER, GlobalRole.STUDENT)
  @CourseContext({
    idSource: 'lessonId',
    sectionRoles: [SectionRole.TEACHER, SectionRole.TA, SectionRole.STUDENT],
  })
  @ApiParam({ name: 'sectionId', format: 'uuid' })
  @ApiParam({ name: 'lessonId', format: 'uuid' })
  @ApiOperation({
    summary: 'Fetch unlocked Lesson content, pre-signed MinIO streaming URL, and resume telemetry',
  })
  @ApiResponse({ status: 200, type: UnlockedLessonContentResponseDto })
  @ApiResponse({ status: 403, type: ApiErrorResponseDto })
  @ApiResponse({ status: 404, type: ApiErrorResponseDto })
  async getLessonContent(
    @Param('sectionId', ParseUUIDPipe) sectionId: string,
    @Param('lessonId', ParseUUIDPipe) lessonId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: AuthenticatedRequest,
  ): Promise<UnlockedLessonContentResponseDto> {
    const sectionRole = req.courseContext?.sectionRole ?? SectionRole.STUDENT;
    return this.curriculumService.getUnlockedLessonContent(
      sectionId,
      lessonId,
      user.sub,
      sectionRole,
    );
  }
}
