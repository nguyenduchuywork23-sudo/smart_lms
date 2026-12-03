import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import {
  EnrollmentStatus,
  GlobalRole,
  LMS_MINIO_BUCKETS,
  SectionRole,
  StorageUploadContext,
} from '@smart-lms/shared';
import {
  ApiErrorResponseDto,
  AuthenticatedRequest,
  AuthenticatedUser,
  CourseContext,
  CurrentUser,
  Roles,
} from '../../common';
import { PrismaService } from '../../prisma';
import {
  PresignDownloadQueryDto,
  PresignDownloadResponseDto,
  PresignUploadRequestDto,
  PresignUploadResponseDto,
} from './dto/storage.dto';
import { StorageService } from './storage.service';

const UUID_PREFIX_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

@ApiTags('Storage')
@ApiBearerAuth('access-token')
@Controller('storage')
export class StorageController {
  constructor(
    private readonly storageService: StorageService,
    private readonly prisma: PrismaService,
  ) {}

  @Post('presign-upload')
  @Roles(GlobalRole.TEACHER, GlobalRole.STUDENT)
  @CourseContext({
    idSource: 'sectionId',
    sectionRoles: [SectionRole.TEACHER, SectionRole.TA, SectionRole.STUDENT],
  })
  @ApiOperation({
    summary: 'Issue MIME/size/SHA-256 constrained MinIO Pre-signed PUT URL',
  })
  @ApiResponse({ status: 201, type: PresignUploadResponseDto })
  @ApiResponse({ status: 400, type: ApiErrorResponseDto })
  @ApiResponse({ status: 403, type: ApiErrorResponseDto })
  async presignUpload(
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: AuthenticatedRequest,
    @Body() dto: PresignUploadRequestDto,
  ): Promise<PresignUploadResponseDto> {
    if (
      dto.context === StorageUploadContext.CURRICULUM &&
      req.courseContext?.sectionRole !== SectionRole.TEACHER
    ) {
      throw new ForbiddenException({
        errorCode: 'INSUFFICIENT_SECTION_ROLE',
        message: 'Only the assigned section TEACHER may upload curriculum assets',
      });
    }

    const sectionRole = req.courseContext?.sectionRole ?? SectionRole.STUDENT;
    return this.storageService.createPresignedUploadUrl(user.sub, dto, sectionRole);
  }

  @Get('presign-download')
  @Roles(GlobalRole.ADMIN, GlobalRole.TEACHER, GlobalRole.STUDENT)
  @ApiOperation({
    summary: 'Issue authorized short-lived MinIO Pre-signed GET URL',
  })
  @ApiResponse({ status: 200, type: PresignDownloadResponseDto })
  @ApiResponse({ status: 400, type: ApiErrorResponseDto })
  @ApiResponse({ status: 403, type: ApiErrorResponseDto })
  async presignDownload(
    @CurrentUser() user: AuthenticatedUser,
    @Query() query: PresignDownloadQueryDto,
  ): Promise<PresignDownloadResponseDto> {
    if (user.role !== GlobalRole.ADMIN) {
      await this.verifyNonAdminDownloadAuthorization(user, query);
    }

    return this.storageService.createPresignedDownloadUrl(query.bucket, query.objectKey);
  }

  private async verifyNonAdminDownloadAuthorization(
    user: AuthenticatedUser,
    query: PresignDownloadQueryDto,
  ): Promise<void> {
    if (
      user.role === GlobalRole.STUDENT &&
      query.bucket === LMS_MINIO_BUCKETS.PROCTORING
    ) {
      throw new ForbiddenException({
        errorCode: 'PROCTORING_EVIDENCE_RESTRICTED',
        message: 'Students are not permitted to download proctoring snapshot objects',
      });
    }

    const [leadingSegment] = query.objectKey.split('/');
    if (!leadingSegment || !UUID_PREFIX_REGEX.test(leadingSegment)) {
      throw new ForbiddenException({
        errorCode: 'OBJECT_SECTION_CONTEXT_MISSING',
        message: 'Object key is not bound to an authorized course section',
      });
    }

    const enrollment = await this.prisma.courseEnrollment.findUnique({
      where: {
        sectionId_userId: {
          sectionId: leadingSegment,
          userId: user.sub,
        },
      },
      select: {
        sectionRole: true,
        enrollmentStatus: true,
      },
    });

    if (!enrollment || enrollment.enrollmentStatus !== EnrollmentStatus.ACTIVE) {
      throw new ForbiddenException({
        errorCode: 'COURSE_CONTEXT_ACCESS_DENIED',
        message: 'Active enrollment in the owning course section is required',
      });
    }

    if (enrollment.sectionRole === SectionRole.STUDENT) {
      if (query.bucket === LMS_MINIO_BUCKETS.SUBMISSIONS) {
        const ownsAttempt = await this.prisma.submissionAttempt.findFirst({
          where: {
            minioKey: query.objectKey,
            OR: [
              { submission: { studentId: user.sub } },
              {
                submission: {
                  peerReviews: {
                    some: { reviewerStudentId: user.sub },
                  },
                },
              },
            ],
          },
          select: { id: true },
        });
        if (!ownsAttempt && !query.objectKey.includes(`/${user.sub}/`)) {
          throw new ForbiddenException({
            errorCode: 'HORIZONTAL_IDOR_OWNERSHIP_DENIED',
            message: 'Students can only download their own or assigned peer-review submission artifacts',
          });
        }
      }

      if (query.bucket === LMS_MINIO_BUCKETS.TICKETS) {
        const ownsTicket = await this.prisma.academicTicket.findFirst({
          where: {
            evidenceMinioKey: query.objectKey,
            studentId: user.sub,
          },
          select: { id: true },
        });
        if (!ownsTicket && !query.objectKey.includes(`/${user.sub}/`)) {
          throw new ForbiddenException({
            errorCode: 'HORIZONTAL_IDOR_OWNERSHIP_DENIED',
            message: 'Students can only download their own ticket evidence documents',
          });
        }
      }
    }
  }
}
