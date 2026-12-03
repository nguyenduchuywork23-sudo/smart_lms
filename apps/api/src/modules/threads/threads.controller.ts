import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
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
  AuthenticatedUser,
  CourseContext,
  CurrentUser,
  Roles,
} from '../../common';
import {
  ContextualThreadNodeDto,
  CreateContextualThreadDto,
  ModerateContextualThreadDto,
  ThreadQueryFilterDto,
} from './dto/threads.dto';
import { ThreadsService } from './threads.service';

@ApiTags('Workflows')
@ApiBearerAuth('access-token')
@Controller('sections/:sectionId/threads')
export class ThreadsController {
  constructor(private readonly threadsService: ThreadsService) {}

  @Get()
  @Roles(GlobalRole.TEACHER, GlobalRole.STUDENT)
  @CourseContext({
    idSource: 'sectionId',
    sectionRoles: [SectionRole.TEACHER, SectionRole.TA, SectionRole.STUDENT],
  })
  @ApiParam({ name: 'sectionId', format: 'uuid' })
  @ApiOperation({
    summary: 'Fetch hierarchical ContextualThread Q&A discussion tree anchored to a lesson or assignment',
  })
  @ApiResponse({ status: 200, type: [ContextualThreadNodeDto] })
  @ApiResponse({ status: 403, type: ApiErrorResponseDto })
  async listThreads(
    @Param('sectionId', ParseUUIDPipe) sectionId: string,
    @Query() query: ThreadQueryFilterDto,
  ): Promise<ContextualThreadNodeDto[]> {
    return this.threadsService.listThreadsTree(sectionId, query);
  }

  @Post()
  @Roles(GlobalRole.TEACHER, GlobalRole.STUDENT)
  @CourseContext({
    idSource: 'sectionId',
    sectionRoles: [SectionRole.TEACHER, SectionRole.TA, SectionRole.STUDENT],
  })
  @ApiParam({ name: 'sectionId', format: 'uuid' })
  @ApiOperation({
    summary: 'Post a contextual question or nested reply inside an enrolled CourseSection',
  })
  @ApiResponse({ status: 201, type: ContextualThreadNodeDto })
  @ApiResponse({ status: 400, type: ApiErrorResponseDto })
  @ApiResponse({ status: 403, type: ApiErrorResponseDto })
  async createThread(
    @Param('sectionId', ParseUUIDPipe) sectionId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreateContextualThreadDto,
  ): Promise<ContextualThreadNodeDto> {
    return this.threadsService.createThreadOrReply(sectionId, user.sub, dto);
  }

  @Patch(':threadId/moderate')
  @Roles(GlobalRole.TEACHER)
  @CourseContext({
    idSource: 'threadId',
    sectionRoles: [SectionRole.TEACHER, SectionRole.TA],
  })
  @ApiParam({ name: 'sectionId', format: 'uuid' })
  @ApiParam({ name: 'threadId', format: 'uuid' })
  @ApiOperation({
    summary: 'Endorse answer, mark resolved, or pin a ContextualThread as section Teacher/TA',
  })
  @ApiResponse({ status: 200, type: ContextualThreadNodeDto })
  @ApiResponse({ status: 403, type: ApiErrorResponseDto })
  async moderateThread(
    @Param('sectionId', ParseUUIDPipe) sectionId: string,
    @Param('threadId', ParseUUIDPipe) threadId: string,
    @Body() dto: ModerateContextualThreadDto,
  ): Promise<ContextualThreadNodeDto> {
    return this.threadsService.moderateThread(sectionId, threadId, dto);
  }
}
