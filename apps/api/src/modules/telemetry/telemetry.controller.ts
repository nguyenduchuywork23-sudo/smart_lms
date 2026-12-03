import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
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
import {
  HeartbeatTelemetryResponseDto,
  QuizAttemptResponseDto,
  RecordHeartbeatDto,
  SectionAttendanceMatrixResponseDto,
  SubmitQuizAttemptDto,
} from './dto/telemetry.dto';
import { TelemetryService } from './telemetry.service';

@ApiTags('Telemetry')
@ApiBearerAuth('access-token')
@Controller('sections/:sectionId')
export class TelemetryController {
  constructor(private readonly telemetryService: TelemetryService) {}

  @Post('lessons/:lessonId/heartbeat')
  @HttpCode(HttpStatus.OK)
  @Roles(GlobalRole.STUDENT)
  @CourseContext({
    idSource: 'lessonId',
    sectionRoles: [SectionRole.STUDENT],
  })
  @ApiParam({ name: 'sectionId', format: 'uuid' })
  @ApiParam({ name: 'lessonId', format: 'uuid' })
  @ApiOperation({
    summary: 'Record anti-fast-forward video playback heartbeat, credit attendance, and trigger unlock',
  })
  @ApiResponse({ status: 200, type: HeartbeatTelemetryResponseDto })
  @ApiResponse({ status: 400, type: ApiErrorResponseDto })
  @ApiResponse({ status: 403, type: ApiErrorResponseDto })
  async recordHeartbeat(
    @Param('sectionId', ParseUUIDPipe) sectionId: string,
    @Param('lessonId', ParseUUIDPipe) lessonId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: RecordHeartbeatDto,
  ): Promise<HeartbeatTelemetryResponseDto> {
    return this.telemetryService.recordVideoHeartbeat(sectionId, lessonId, user.sub, dto);
  }

  @Post('lessons/:lessonId/quiz-attempt')
  @Roles(GlobalRole.STUDENT)
  @CourseContext({
    idSource: 'lessonId',
    sectionRoles: [SectionRole.STUDENT],
  })
  @ApiParam({ name: 'sectionId', format: 'uuid' })
  @ApiParam({ name: 'lessonId', format: 'uuid' })
  @ApiOperation({
    summary: 'Score lesson quiz submission server-side, credit attendance, and evaluate UnlockRules',
  })
  @ApiResponse({ status: 201, type: QuizAttemptResponseDto })
  @ApiResponse({ status: 400, type: ApiErrorResponseDto })
  @ApiResponse({ status: 403, type: ApiErrorResponseDto })
  async submitQuizAttempt(
    @Param('sectionId', ParseUUIDPipe) sectionId: string,
    @Param('lessonId', ParseUUIDPipe) lessonId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: SubmitQuizAttemptDto,
  ): Promise<QuizAttemptResponseDto> {
    return this.telemetryService.submitQuizAttempt(sectionId, lessonId, user.sub, dto);
  }

  @Get('telemetry/attendance')
  @Roles(GlobalRole.TEACHER, GlobalRole.STUDENT)
  @CourseContext({
    idSource: 'sectionId',
    sectionRoles: [SectionRole.TEACHER, SectionRole.TA, SectionRole.STUDENT],
  })
  @ApiParam({ name: 'sectionId', format: 'uuid' })
  @ApiOperation({
    summary: 'Fetch section telemetry attendance matrix and at-risk flags (student-scoped for STUDENT)',
  })
  @ApiResponse({ status: 200, type: SectionAttendanceMatrixResponseDto })
  @ApiResponse({ status: 403, type: ApiErrorResponseDto })
  async getSectionAttendance(
    @Param('sectionId', ParseUUIDPipe) sectionId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: AuthenticatedRequest,
  ): Promise<SectionAttendanceMatrixResponseDto> {
    const sectionRole = req.courseContext?.sectionRole ?? SectionRole.STUDENT;
    return this.telemetryService.getSectionAttendanceMatrix(sectionId, user.sub, sectionRole);
  }
}
