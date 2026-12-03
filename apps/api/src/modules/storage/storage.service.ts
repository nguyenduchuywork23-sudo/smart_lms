import {
  GetObjectCommand,
  HeadObjectCommand,
  ListBucketsCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  OnModuleDestroy,
} from '@nestjs/common';
import { randomUUID } from 'crypto';
import { Readable } from 'stream';
import {
  LMS_MINIO_BUCKETS,
  LmsMinioBucket,
  PresignUploadRequest,
  SectionRole,
  StorageUploadContext,
} from '@smart-lms/shared';
import { PrismaService } from '../../prisma';
import { assertStudentTargetUnlocked } from '../curriculum/unlock-dag.evaluator';

export interface PresignedUploadResult {
  readonly uploadUrl: string;
  readonly bucket: LmsMinioBucket;
  readonly minioKey: string;
  readonly expiresAt: string;
  readonly expiresInSeconds: number;
}

export interface PresignedDownloadResult {
  readonly downloadUrl: string;
  readonly bucket: LmsMinioBucket;
  readonly objectKey: string;
  readonly expiresAt: string;
  readonly expiresInSeconds: number;
}

export interface ObjectHeadMetadata {
  readonly contentLength: number;
  readonly contentType: string | undefined;
  readonly eTag: string | undefined;
}

interface BucketPolicyConfig {
  readonly bucket: LmsMinioBucket;
  readonly defaultMaxMb: number;
  readonly allowedMimes: readonly string[];
}

const CONTEXT_BUCKET_POLICY: Readonly<Record<StorageUploadContext, BucketPolicyConfig>> = {
  [StorageUploadContext.CURRICULUM]: {
    bucket: LMS_MINIO_BUCKETS.CURRICULUM,
    defaultMaxMb: 1024,
    allowedMimes: ['video/mp4', 'video/webm', 'application/pdf'],
  },
  [StorageUploadContext.SUBMISSION]: {
    bucket: LMS_MINIO_BUCKETS.SUBMISSIONS,
    defaultMaxMb: 100,
    allowedMimes: [
      'application/pdf',
      'application/zip',
      'application/x-zip-compressed',
      'text/plain',
      'text/markdown',
      'image/png',
      'image/jpeg',
      'video/mp4',
      'video/webm',
      'audio/webm',
      'audio/mpeg',
    ],
  },
  [StorageUploadContext.TICKET]: {
    bucket: LMS_MINIO_BUCKETS.TICKETS,
    defaultMaxMb: 20,
    allowedMimes: ['application/pdf', 'image/jpeg', 'image/png'],
  },
  [StorageUploadContext.TICKET_EVIDENCE]: {
    bucket: LMS_MINIO_BUCKETS.TICKETS,
    defaultMaxMb: 20,
    allowedMimes: ['application/pdf', 'image/jpeg', 'image/png'],
  },
  [StorageUploadContext.PROCTORING]: {
    bucket: LMS_MINIO_BUCKETS.PROCTORING,
    defaultMaxMb: 2,
    allowedMimes: ['image/webp', 'image/jpeg'],
  },
  [StorageUploadContext.PROCTORING_SNAPSHOT]: {
    bucket: LMS_MINIO_BUCKETS.PROCTORING,
    defaultMaxMb: 2,
    allowedMimes: ['image/webp', 'image/jpeg'],
  },
};

const PRESIGN_TTL_SECONDS = 300;

@Injectable()
export class StorageService implements OnModuleDestroy {
  private readonly internalS3Client: S3Client;
  private readonly presignS3Client: S3Client;

  constructor(private readonly prisma: PrismaService) {
    const internalEndpoint =
      process.env.MINIO_INTERNAL_ENDPOINT ??
      process.env.MINIO_ENDPOINT ??
      'http://localhost:9000';
    const publicEndpoint = process.env.MINIO_PUBLIC_ENDPOINT ?? 'http://localhost:9000';
    const region = process.env.MINIO_REGION ?? 'us-east-1';
    const accessKeyId =
      process.env.MINIO_ACCESS_KEY ?? process.env.MINIO_ROOT_USER ?? 'lms_minio_admin';
    const secretAccessKey =
      process.env.MINIO_SECRET_KEY ??
      process.env.MINIO_ROOT_PASSWORD ??
      'SmartLmsMinioSecret2026!';

    this.internalS3Client = new S3Client({
      endpoint: internalEndpoint,
      region,
      forcePathStyle: true,
      credentials: { accessKeyId, secretAccessKey },
    });

    this.presignS3Client = new S3Client({
      endpoint: publicEndpoint,
      region,
      forcePathStyle: true,
      credentials: { accessKeyId, secretAccessKey },
    });
  }

  onModuleDestroy(): void {
    this.internalS3Client.destroy();
    this.presignS3Client.destroy();
  }

  getInternalClient(): S3Client {
    return this.internalS3Client;
  }

  getPresignClient(): S3Client {
    return this.presignS3Client;
  }

  sanitizeFileName(rawFileName: string): string {
    if (
      !rawFileName ||
      rawFileName.includes('..') ||
      rawFileName.includes('/') ||
      rawFileName.includes('\\')
    ) {
      throw new BadRequestException('INVALID_FILE_NAME_PATH_TRAVERSAL');
    }
    const cleaned = rawFileName
      .trim()
      .replace(/[^a-zA-Z0-9._-]/g, '_')
      .replace(/_{2,}/g, '_')
      .slice(0, 140);
    if (!cleaned || cleaned === '.' || cleaned === '..') {
      throw new BadRequestException('INVALID_FILE_NAME');
    }
    return cleaned;
  }

  async resolveDynamicMaxUploadMb(fallbackMaxMb: number): Promise<number> {
    const setting = await this.prisma.systemSetting.findUnique({
      where: { key: 'storage.maxUploadSizeMb' },
      select: { valueJson: true },
    });
    if (!setting || setting.valueJson === null) {
      return fallbackMaxMb;
    }
    if (typeof setting.valueJson === 'number' && setting.valueJson > 0) {
      return setting.valueJson;
    }
    if (typeof setting.valueJson === 'object' && !Array.isArray(setting.valueJson)) {
      const record = setting.valueJson as Record<string, unknown>;
      const candidate = record.maxMb ?? record.value;
      if (typeof candidate === 'number' && candidate > 0) {
        return candidate;
      }
    }
    return fallbackMaxMb;
  }

  async createPresignedUploadUrl(
    actorUserId: string,
    request: PresignUploadRequest,
    actorSectionRole: SectionRole = SectionRole.STUDENT,
  ): Promise<PresignedUploadResult> {
    const safeFileName = this.sanitizeFileName(request.fileName);
    const policy = CONTEXT_BUCKET_POLICY[request.context];
    if (!policy) {
      throw new BadRequestException('UNSUPPORTED_UPLOAD_CONTEXT');
    }

    let allowedMimes: readonly string[] = policy.allowedMimes;
    let effectiveMaxMb = policy.defaultMaxMb;

    if (request.context === StorageUploadContext.CURRICULUM) {
      const dynamicSystemMaxMb = await this.resolveDynamicMaxUploadMb(policy.defaultMaxMb);
      effectiveMaxMb = Math.max(policy.defaultMaxMb, dynamicSystemMaxMb);
    }

    if (request.context === StorageUploadContext.SUBMISSION) {
      const dynamicSystemMaxMb = await this.resolveDynamicMaxUploadMb(policy.defaultMaxMb);
      effectiveMaxMb = dynamicSystemMaxMb;

      if (request.targetId) {
        const assignment = await this.prisma.assignment.findUnique({
          where: { id: request.targetId },
          select: {
            id: true,
            sectionId: true,
            moduleId: true,
            availableFrom: true,
            hardCutOffDate: true,
            allowedMimeTypes: true,
            maxFileSizeMb: true,
            isPublished: true,
          },
        });
        if (!assignment || assignment.sectionId !== request.sectionId) {
          throw new NotFoundException('ASSIGNMENT_NOT_FOUND_IN_SECTION');
        }

        if (actorSectionRole === SectionRole.STUDENT) {
          if (assignment.isPublished === false) {
            throw new NotFoundException('ASSIGNMENT_NOT_PUBLISHED');
          }

          if (typeof this.prisma.unlockRule?.findMany === 'function') {
            await assertStudentTargetUnlocked(this.prisma, {
              sectionId: request.sectionId,
              studentId: actorUserId,
              targetType: 'ASSIGNMENT',
              targetId: assignment.id,
              parentModuleId: assignment.moduleId,
            });
          }

          const now = new Date();
          if (assignment.availableFrom && now < assignment.availableFrom) {
            throw new ForbiddenException({
              errorCode: 'ASSIGNMENT_NOT_YET_AVAILABLE',
              message: 'Assignment submission window has not opened yet',
            });
          }

          if (assignment.hardCutOffDate) {
            const existingSubmission =
              typeof this.prisma.submission?.findUnique === 'function'
                ? await this.prisma.submission.findUnique({
                    where: {
                      assignmentId_studentId: {
                        assignmentId: assignment.id,
                        studentId: actorUserId,
                      },
                    },
                    select: { effectiveDueDate: true },
                  })
                : null;

            const effectiveCutoff =
              existingSubmission?.effectiveDueDate &&
              existingSubmission.effectiveDueDate > assignment.hardCutOffDate
                ? existingSubmission.effectiveDueDate
                : assignment.hardCutOffDate;

            if (now > effectiveCutoff) {
              throw new ForbiddenException({
                errorCode: 'SUBMISSION_HARD_CUTOFF_EXCEEDED',
                message: 'SUBMISSION_HARD_CUTOFF_EXCEEDED: Submission window has closed',
              });
            }
          }
        }

        if (assignment.allowedMimeTypes.length > 0) {
          allowedMimes = assignment.allowedMimeTypes;
        }
        effectiveMaxMb = Math.min(dynamicSystemMaxMb, assignment.maxFileSizeMb);
      }
    }

    const normalizedMime = request.mimeType.trim().toLowerCase();
    const mimeMatched = allowedMimes.some(
      (allowed) => allowed.trim().toLowerCase() === normalizedMime,
    );
    if (!mimeMatched) {
      throw new BadRequestException({
        errorCode: 'MIME_TYPE_NOT_ALLOWED',
        message: `MIME_TYPE_NOT_ALLOWED: ${normalizedMime} is not permitted for ${request.context}`,
      });
    }

    const maxBytes = Math.floor(effectiveMaxMb * 1024 * 1024);
    if (request.fileSize <= 0 || request.fileSize > maxBytes) {
      throw new BadRequestException({
        errorCode: 'FILE_SIZE_EXCEEDS_LIMIT',
        message: `FILE_SIZE_EXCEEDS_LIMIT: ${request.fileSize} bytes exceeds maximum ${effectiveMaxMb} MB`,
      });
    }

    const scopeSegment = request.targetId ?? actorUserId;
    const minioKey = `${request.sectionId}/${request.context.toLowerCase()}/${scopeSegment}/${randomUUID()}-${safeFileName}`;

    const hexSha256 = request.sha256.toLowerCase();
    const checksumBase64 = Buffer.from(hexSha256, 'hex').toString('base64');

    const putCommand = new PutObjectCommand({
      Bucket: policy.bucket,
      Key: minioKey,
      ContentType: normalizedMime,
      ContentLength: request.fileSize,
      ChecksumSHA256: checksumBase64,
      Metadata: {
        'sha256-hex': hexSha256,
        'uploaded-by': actorUserId,
      },
    });

    const uploadUrl = await getSignedUrl(this.presignS3Client, putCommand, {
      expiresIn: PRESIGN_TTL_SECONDS,
    });

    const expiresAt = new Date(Date.now() + PRESIGN_TTL_SECONDS * 1000).toISOString();

    return {
      uploadUrl,
      bucket: policy.bucket,
      minioKey,
      expiresAt,
      expiresInSeconds: PRESIGN_TTL_SECONDS,
    };
  }

  async createPresignedDownloadUrl(
    bucket: LmsMinioBucket,
    objectKey: string,
    expiresInSeconds = PRESIGN_TTL_SECONDS,
  ): Promise<PresignedDownloadResult> {
    if (!objectKey || objectKey.includes('..') || objectKey.startsWith('/')) {
      throw new BadRequestException('INVALID_OBJECT_KEY');
    }

    const getCommand = new GetObjectCommand({
      Bucket: bucket,
      Key: objectKey,
    });

    const downloadUrl = await getSignedUrl(this.presignS3Client, getCommand, {
      expiresIn: expiresInSeconds,
    });

    const expiresAt = new Date(Date.now() + expiresInSeconds * 1000).toISOString();

    return {
      downloadUrl,
      bucket,
      objectKey,
      expiresAt,
      expiresInSeconds,
    };
  }

  async headObject(bucket: string, objectKey: string): Promise<ObjectHeadMetadata> {
    const response = await this.internalS3Client.send(
      new HeadObjectCommand({
        Bucket: bucket,
        Key: objectKey,
      }),
    );

    return {
      contentLength: response.ContentLength ?? 0,
      contentType: response.ContentType,
      eTag: response.ETag,
    };
  }

  async getObjectStream(bucket: string, objectKey: string): Promise<Readable> {
    const response = await this.internalS3Client.send(
      new GetObjectCommand({
        Bucket: bucket,
        Key: objectKey,
      }),
    );

    if (!response.Body || !(response.Body instanceof Readable)) {
      throw new NotFoundException(`MinIO object stream unavailable for ${bucket}/${objectKey}`);
    }

    return response.Body;
  }

  async putJsonSnapshot(
    bucket: string,
    objectKey: string,
    payload: Readonly<Record<string, unknown>>,
  ): Promise<{ readonly bucket: string; readonly key: string; readonly byteLength: number }> {
    const serialized = JSON.stringify(payload, null, 2);
    const bodyBuffer = Buffer.from(serialized, 'utf8');

    await this.internalS3Client.send(
      new PutObjectCommand({
        Bucket: bucket,
        Key: objectKey,
        Body: bodyBuffer,
        ContentType: 'application/json',
        ContentLength: bodyBuffer.byteLength,
      }),
    );

    return {
      bucket,
      key: objectKey,
      byteLength: bodyBuffer.byteLength,
    };
  }

  async checkReadiness(): Promise<{ readonly healthy: boolean; readonly bucketCount: number }> {
    const result = await this.internalS3Client.send(new ListBucketsCommand({}));
    return {
      healthy: true,
      bucketCount: result.Buckets?.length ?? 0,
    };
  }
}
