import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import {
  LMS_MINIO_BUCKETS,
  LmsMinioBucket,
  StorageUploadContext,
} from '@smart-lms/shared';

export class PresignUploadRequestDto {
  @ApiProperty({
    enum: Object.values(StorageUploadContext),
    example: StorageUploadContext.SUBMISSION,
    description: 'Domain upload context determining target MinIO bucket and MIME/size ceiling',
  })
  @IsEnum(StorageUploadContext)
  context!: StorageUploadContext;

  @ApiProperty({
    format: 'uuid',
    description: 'CourseSection UUID owning this upload context',
  })
  @IsUUID()
  sectionId!: string;

  @ApiPropertyOptional({
    format: 'uuid',
    description: 'Optional target entity UUID (e.g., assignmentId, lessonId, or ticketId)',
  })
  @IsOptional()
  @IsUUID()
  targetId?: string;

  @ApiProperty({
    example: 'lab01-solution.pdf',
    maxLength: 255,
  })
  @IsString()
  @MinLength(1)
  @MaxLength(255)
  fileName!: string;

  @ApiProperty({
    example: 'application/pdf',
    maxLength: 128,
  })
  @IsString()
  @MinLength(3)
  @MaxLength(128)
  mimeType!: string;

  @ApiProperty({
    example: 524288,
    minimum: 1,
    description: 'Exact file byte size verified on S3 PutObject signature',
  })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  fileSize!: number;

  @ApiProperty({
    example: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
    description: '64-character lowercase/uppercase hex SHA-256 checksum',
  })
  @IsString()
  @Matches(/^[0-9a-fA-F]{64}$/, {
    message: 'sha256 must be a valid 64-character hexadecimal SHA-256 digest',
  })
  sha256!: string;
}

export class PresignUploadResponseDto {
  @ApiProperty({ description: 'Pre-signed HTTP PUT URL targeting MinIO public endpoint' })
  uploadUrl!: string;

  @ApiProperty({ enum: Object.values(LMS_MINIO_BUCKETS) })
  bucket!: LmsMinioBucket;

  @ApiProperty({ description: 'Deterministic MinIO object key to commit after upload' })
  minioKey!: string;

  @ApiProperty({ format: 'date-time' })
  expiresAt!: string;

  @ApiProperty({ example: 300 })
  expiresInSeconds!: number;
}

export class PresignDownloadQueryDto {
  @ApiProperty({
    enum: Object.values(LMS_MINIO_BUCKETS),
    example: LMS_MINIO_BUCKETS.TICKETS,
  })
  @IsEnum(LMS_MINIO_BUCKETS)
  bucket!: LmsMinioBucket;

  @ApiProperty({
    example: '00000000-0000-4000-8000-000000000001/ticket/user-id/doc.pdf',
  })
  @IsString()
  @MinLength(3)
  @MaxLength(512)
  objectKey!: string;
}

export class PresignDownloadResponseDto {
  @ApiProperty({ description: 'Short-lived pre-signed HTTP GET URL' })
  downloadUrl!: string;

  @ApiProperty({ enum: Object.values(LMS_MINIO_BUCKETS) })
  bucket!: LmsMinioBucket;

  @ApiProperty()
  objectKey!: string;

  @ApiProperty({ format: 'date-time' })
  expiresAt!: string;

  @ApiProperty({ example: 300 })
  expiresInSeconds!: number;
}
