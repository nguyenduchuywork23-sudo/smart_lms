import {
  Body,
  Controller,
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
import {
  CreateTicketDto,
  ReviewTicketDto,
  TicketItemResponseDto,
} from './dto/tickets.dto';
import { TicketsService } from './tickets.service';

@ApiTags('Workflows')
@ApiBearerAuth('access-token')
@Controller('sections/:sectionId/tickets')
export class TicketsController {
  constructor(private readonly ticketsService: TicketsService) {}

  @Post()
  @Roles(GlobalRole.STUDENT)
  @CourseContext({
    idSource: 'sectionId',
    sectionRoles: [SectionRole.STUDENT],
  })
  @ApiParam({ name: 'sectionId', format: 'uuid' })
  @ApiOperation({
    summary: 'Create a digital AcademicTicket (DEADLINE_EXTENSION with S3 evidence or GRADE_APPEAL)',
  })
  @ApiResponse({ status: 201, type: TicketItemResponseDto })
  @ApiResponse({ status: 400, type: ApiErrorResponseDto })
  @ApiResponse({ status: 403, type: ApiErrorResponseDto })
  @ApiResponse({ status: 409, type: ApiErrorResponseDto })
  async createTicket(
    @Param('sectionId', ParseUUIDPipe) sectionId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreateTicketDto,
  ): Promise<TicketItemResponseDto> {
    return this.ticketsService.createTicket(sectionId, user.sub, dto);
  }

  @Get()
  @Roles(GlobalRole.TEACHER, GlobalRole.STUDENT)
  @CourseContext({
    idSource: 'sectionId',
    sectionRoles: [SectionRole.TEACHER, SectionRole.TA, SectionRole.STUDENT],
  })
  @ApiParam({ name: 'sectionId', format: 'uuid' })
  @ApiOperation({
    summary: 'List AcademicTickets in section (all for TEACHER/TA, own only for STUDENT)',
  })
  @ApiResponse({ status: 200, type: [TicketItemResponseDto] })
  @ApiResponse({ status: 403, type: ApiErrorResponseDto })
  async listTickets(
    @Param('sectionId', ParseUUIDPipe) sectionId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: AuthenticatedRequest,
  ): Promise<TicketItemResponseDto[]> {
    const sectionRole = req.courseContext?.sectionRole ?? SectionRole.STUDENT;
    return this.ticketsService.listSectionTickets(sectionId, user.sub, sectionRole);
  }

  @Patch(':ticketId/review')
  @Roles(GlobalRole.TEACHER)
  @CourseContext({
    idSource: 'ticketId',
    sectionRoles: [SectionRole.TEACHER],
  })
  @ApiParam({ name: 'sectionId', format: 'uuid' })
  @ApiParam({ name: 'ticketId', format: 'uuid' })
  @ApiOperation({
    summary: 'Approve, reject, or escalate an AcademicTicket (auto-updating effectiveDueDate or GradeRecord)',
  })
  @ApiResponse({ status: 200, type: TicketItemResponseDto })
  @ApiResponse({ status: 400, type: ApiErrorResponseDto })
  @ApiResponse({ status: 403, type: ApiErrorResponseDto })
  @ApiResponse({ status: 409, type: ApiErrorResponseDto })
  async reviewTicket(
    @Param('sectionId', ParseUUIDPipe) sectionId: string,
    @Param('ticketId', ParseUUIDPipe) ticketId: string,
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: AuthenticatedRequest,
    @Body() dto: ReviewTicketDto,
  ): Promise<TicketItemResponseDto> {
    const userAgent =
      typeof req.headers?.['user-agent'] === 'string' ? req.headers['user-agent'] : null;
    return this.ticketsService.reviewTicket(
      sectionId,
      ticketId,
      user.sub,
      dto,
      req.ip ?? null,
      userAgent,
    );
  }
}
