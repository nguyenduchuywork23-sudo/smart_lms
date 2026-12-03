import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger } from '@nestjs/common';
import { Job } from 'bullmq';
import * as crypto from 'crypto';
import {
  SubmissionIntegrityJobPayload,
  SubmissionIntegrityJobPayloadSchema,
  SubmissionIntegrityJobResult,
} from '@smart-lms/shared';
import { StorageService } from '../../modules/storage/storage.service';
import { PrismaService } from '../../prisma';
import {
  LMS_BULLMQ_CONFIG_KEY,
  QUEUE_CONCURRENCY,
  QUEUE_NAMES,
} from '../queues.constants';

interface SyntheticProbePayload {
  readonly healthProbe?: boolean;
  readonly testProbe?: boolean;
  readonly simulateFailure?: boolean;
  readonly failOnFirstAttempt?: boolean;
}

/**
 * Inspects the first 16 magic bytes of a file stream to verify it matches the declared MIME type.
 */
export function verifyFileMagicBytes(headerBytes: Buffer, declaredMimeType: string): boolean {
  const mime = declaredMimeType.trim().toLowerCase();
  if (headerBytes.byteLength === 0) {
    return false;
  }

  // Block Windows PE / ELF executables unconditionally regardless of declared MIME
  if (
    (headerBytes.byteLength >= 2 && headerBytes[0] === 0x4d && headerBytes[1] === 0x5a) || // MZ (.exe/.dll)
    (headerBytes.byteLength >= 4 &&
      headerBytes[0] === 0x7f &&
      headerBytes[1] === 0x45 &&
      headerBytes[2] === 0x4c &&
      headerBytes[3] === 0x46) // ELF
  ) {
    return false;
  }

  if (mime === 'application/pdf') {
    return headerBytes.subarray(0, 5).toString('ascii') === '%PDF-';
  }
  if (mime === 'image/png') {
    return (
      headerBytes.byteLength >= 8 &&
      headerBytes[0] === 0x89 &&
      headerBytes[1] === 0x50 &&
      headerBytes[2] === 0x4e &&
      headerBytes[3] === 0x47
    );
  }
  if (mime === 'image/jpeg') {
    return (
      headerBytes.byteLength >= 3 &&
      headerBytes[0] === 0xff &&
      headerBytes[1] === 0xd8 &&
      headerBytes[2] === 0xff
    );
  }
  if (mime === 'image/webp') {
    return (
      headerBytes.byteLength >= 12 &&
      headerBytes.subarray(0, 4).toString('ascii') === 'RIFF' &&
      headerBytes.subarray(8, 12).toString('ascii') === 'WEBP'
    );
  }
  if (mime === 'application/zip' || mime === 'application/x-zip-compressed') {
    return (
      headerBytes.byteLength >= 4 &&
      headerBytes[0] === 0x50 &&
      headerBytes[1] === 0x4b &&
      (headerBytes[2] === 0x03 || headerBytes[2] === 0x05 || headerBytes[2] === 0x07)
    );
  }
  if (mime === 'video/mp4') {
    return headerBytes.byteLength >= 8 && headerBytes.subarray(4, 8).toString('ascii') === 'ftyp';
  }
  if (mime === 'video/webm' || mime === 'audio/webm') {
    return (
      headerBytes.byteLength >= 4 &&
      headerBytes[0] === 0x1a &&
      headerBytes[1] === 0x45 &&
      headerBytes[2] === 0xdf &&
      headerBytes[3] === 0xa3
    );
  }

  return true;
}

@Processor(
  { name: QUEUE_NAMES.SUBMISSION_INTEGRITY, configKey: LMS_BULLMQ_CONFIG_KEY },
  { concurrency: QUEUE_CONCURRENCY[QUEUE_NAMES.SUBMISSION_INTEGRITY] },
)
export class SubmissionIntegrityProcessor extends WorkerHost {
  private readonly logger = new Logger(SubmissionIntegrityProcessor.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly storageService: StorageService,
  ) {
    super();
  }

  async process(
    job: Job<SubmissionIntegrityJobPayload | SyntheticProbePayload>,
  ): Promise<SubmissionIntegrityJobResult | { readonly probe: string }> {
    const rawData = (job.data ?? {}) as Record<string, unknown>;

    if (rawData.simulateFailure === true) {
      throw new Error('Simulated submission-integrity failure');
    }
    if (rawData.failOnFirstAttempt === true && job.attemptsMade < 1) {
      throw new Error('Simulated transient submission-integrity failure');
    }
    if (
      job.name === 'health-probe' ||
      rawData.healthProbe === true ||
      rawData.testProbe === true
    ) {
      return { probe: 'ok' };
    }

    const payload = SubmissionIntegrityJobPayloadSchema.parse(job.data);
    const stream = await this.storageService.getObjectStream(payload.bucket, payload.minioKey);

    const hash = crypto.createHash('sha256');
    const headerSlices: Buffer[] = [];
    let headerCollected = 0;
    let actualByteSize = 0;

    for await (const chunk of stream) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
      hash.update(buf);
      actualByteSize += buf.byteLength;

      if (headerCollected < 16) {
        const needed = 16 - headerCollected;
        const slice = buf.subarray(0, needed);
        headerSlices.push(slice);
        headerCollected += slice.byteLength;
      }
    }

    const computedSha256 = hash.digest('hex').toLowerCase();
    const headerBuffer = Buffer.concat(headerSlices, headerCollected);
    const magicMimeMatched = verifyFileMagicBytes(headerBuffer, payload.declaredMimeType);
    const hashMatched = computedSha256 === payload.expectedSha256.toLowerCase();
    const sizeMatched = actualByteSize === payload.declaredFileSize;

    const checksumVerified = hashMatched && magicMimeMatched && sizeMatched;
    let failureReason: string | undefined;
    if (!hashMatched) {
      failureReason = `SHA-256 mismatch (expected ${payload.expectedSha256}, computed ${computedSha256})`;
    } else if (!magicMimeMatched) {
      failureReason = `Magic header mismatch for declared MIME ${payload.declaredMimeType}`;
    } else if (!sizeMatched) {
      failureReason = `Byte size mismatch (declared ${payload.declaredFileSize}, actual ${actualByteSize})`;
    }

    await this.prisma.submissionAttempt.update({
      where: { id: payload.attemptId },
      data: { checksumVerified },
    });

    if (!checksumVerified) {
      this.logger.warn(
        `Integrity check failed for attempt ${payload.attemptId}: ${failureReason ?? 'unknown'}`,
      );
    }

    return {
      attemptId: payload.attemptId,
      checksumVerified,
      computedSha256,
      magicMimeMatched,
      actualByteSize,
      failureReason,
    };
  }
}
