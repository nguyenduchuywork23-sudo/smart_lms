import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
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
  AssignedPeerReviewItemDto,
  DispatchPeerReviewsRequestDto,
  DispatchPeerReviewsResponseDto,
  SubmitPeerReviewDto,
  SubmitPeerReviewResponseDto,
} from './dto/peer-review.dto';
import { PeerReviewService } from './peer-review.service';

@ApiTags('PeerReview')
@ApiBearerAuth('access-token')
@Controller('sections/:sectionId')
export class PeerReviewController {
  constructor(private readonly peerReviewService: PeerReviewService) {}

  @Post('assignments/:assignmentId/peer-reviews/dispatch')
  @Roles(GlobalRole.TEACHER)
  @CourseContext({
    idSource: 'assignmentId',
    sectionRoles: [SectionRole.TEACHER],
  })
  @ApiParam({ name: 'sectionId', format: 'uuid' })
  @ApiParam({ name: 'assignmentId', format: 'uuid' })
  @ApiOperation({
    summary: 'Dispatch anonymized Double-Blind PeerReviewAssignment pairs across submitted students',
  })
  @ApiResponse({ status: 201, type: DispatchPeerReviewsResponseDto })
  @ApiResponse({ status: 403, type: ApiErrorResponseDto })
  async dispatchPeerReviews(
    @Param('sectionId', ParseUUIDPipe) sectionId: string,
    @Param('assignmentId', ParseUUIDPipe) assignmentId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: DispatchPeerReviewsRequestDto,
  ): Promise<DispatchPeerReviewsResponseDto> {
    return this.peerReviewService.dispatchAssignmentPeerReviews(
      sectionId,
      assignmentId,
      user.sub,
      dto,
    );
  }

  @Get('assignments/:assignmentId/peer-reviews/assigned')
  @Roles(GlobalRole.STUDENT)
  @CourseContext({
    idSource: 'assignmentId',
    sectionRoles: [SectionRole.STUDENT],
  })
  @ApiParam({ name: 'sectionId', format: 'uuid' })
  @ApiParam({ name: 'assignmentId', format: 'uuid' })
  @ApiOperation({
    summary: 'List double-blind peer submissions assigned to the current Student (author identity stripped)',
  })
  @ApiResponse({ status: 200, type: [AssignedPeerReviewItemDto] })
  @ApiResponse({ status: 403, type: ApiErrorResponseDto })
  async listAssignedPeerReviews(
    @Param('sectionId', ParseUUIDPipe) sectionId: string,
    @Param('assignmentId', ParseUUIDPipe) assignmentId: string,
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<AssignedPeerReviewItemDto[]> {
    return this.peerReviewService.listAssignedPeerReviewsForStudent(
      sectionId,
      assignmentId,
      user.sub,
    );
  }

  @Post('peer-reviews/:peerReviewId/submit')
  @Roles(GlobalRole.STUDENT)
  @CourseContext({
    idSource: 'peerReviewId',
    sectionRoles: [SectionRole.STUDENT],
    checkOwnership: true,
  })
  @ApiParam({ name: 'sectionId', format: 'uuid' })
  @ApiParam({ name: 'peerReviewId', format: 'uuid' })
  @ApiOperation({
    summary: 'Submit double-blind peer rubric review and update target peerReviewScoreAvg',
  })
  @ApiResponse({ status: 201, type: SubmitPeerReviewResponseDto })
  @ApiResponse({ status: 400, type: ApiErrorResponseDto })
  @ApiResponse({ status: 403, type: ApiErrorResponseDto })
  async submitPeerReview(
    @Param('sectionId', ParseUUIDPipe) sectionId: string,
    @Param('peerReviewId', ParseUUIDPipe) peerReviewId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: SubmitPeerReviewDto,
  ): Promise<SubmitPeerReviewResponseDto> {
    return this.peerReviewService.submitPeerReviewEvaluation(
      sectionId,
      peerReviewId,
      user.sub,
      dto,
    );
  }
}
