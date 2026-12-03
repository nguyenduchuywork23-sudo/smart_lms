import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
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
import {
  IntegrityEventRecordedResponseDto,
  IntegrityReportsQueryDto,
  IntegritySectionReportsResponseDto,
  RecordIntegrityEventDto,
} from './dto/integrity.dto';
import { IntegrityService } from './integrity.service';

@ApiTags('Integrity')
@ApiBearerAuth('access-token')
@Controller('sections/:sectionId/integrity')
export class IntegrityController {
  constructor(private readonly integrityService: IntegrityService) {}

  @Post('events')
  @Roles(GlobalRole.STUDENT)
  @CourseContext({
    idSource: 'sectionId',
    sectionRoles: [SectionRole.STUDENT],
  })
  @ApiParam({ name: 'sectionId', format: 'uuid' })
  @ApiOperation({
    summary: 'Record remote proctoring ExamIntegrityLog event (visibilitychange, tab blur, or S3 webcam snapshot)',
  })
  @ApiResponse({ status: 201, type: IntegrityEventRecordedResponseDto })
  @ApiResponse({ status: 400, type: ApiErrorResponseDto })
  @ApiResponse({ status: 403, type: ApiErrorResponseDto })
  async recordEvent(
    @Param('sectionId', ParseUUIDPipe) sectionId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: AuthenticatedRequest,
    @Body() dto: RecordIntegrityEventDto,
  ): Promise<IntegrityEventRecordedResponseDto> {
    const userAgent =
      typeof req.headers?.['user-agent'] === 'string' ? req.headers['user-agent'] : null;
    return this.integrityService.recordIntegrityEvent(
      sectionId,
      user.sub,
      dto,
      req.ip ?? null,
      userAgent,
    );
  }

  @Get('reports')
  @Roles(GlobalRole.ADMIN, GlobalRole.TEACHER)
  @CourseContext({
    idSource: 'sectionId',
    sectionRoles: [SectionRole.TEACHER, SectionRole.TA],
    allowAdminRead: true,
  })
  @ApiParam({ name: 'sectionId', format: 'uuid' })
  @ApiOperation({
    summary: 'View ranked proctoring risk sessions, chronological tab-switch timelines, and pre-signed webcam snapshots',
  })
  @ApiResponse({ status: 200, type: IntegritySectionReportsResponseDto })
  @ApiResponse({ status: 403, type: ApiErrorResponseDto })
  async getReports(
    @Param('sectionId', ParseUUIDPipe) sectionId: string,
    @Query() query: IntegrityReportsQueryDto,
  ): Promise<IntegritySectionReportsResponseDto> {
    return this.integrityService.getSectionIntegrityReports(sectionId, query);
  }
}
