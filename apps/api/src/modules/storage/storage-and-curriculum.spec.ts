import { BadRequestException } from '@nestjs/common';
import * as crypto from 'crypto';
import {
  SectionRole,
  StorageUploadContext,
} from '@smart-lms/shared';
import { PrismaService } from '../../prisma';
import { sanitizeQuizSchemaForRole } from '../curriculum/curriculum.service';
import { GiteaApiService } from '../gitea/gitea-api.service';
import { StorageService } from './storage.service';

describe('StorageService, GiteaApiService & Curriculum Serializer', () => {
  describe('StorageService', () => {
    it('maintains distinct internal and public presign S3 clients and blocks path traversal / disallowed MIMEs', async () => {
      const mockPrisma = {
        systemSetting: {
          findUnique: jest.fn().mockResolvedValue({ valueJson: 25 }),
        },
        assignment: {
          findUnique: jest.fn().mockResolvedValue({
            sectionId: '11111111-1111-4111-8111-111111111111',
            allowedMimeTypes: ['application/pdf'],
            maxFileSizeMb: 10,
          }),
        },
      } as unknown as PrismaService;

      const service = new StorageService(mockPrisma);

      expect(service.getInternalClient()).not.toBe(service.getPresignClient());
      expect(() => service.sanitizeFileName('../etc/passwd')).toThrow(BadRequestException);

      const dummySha = 'a'.repeat(64);

      // Disallowed .exe MIME rejected before signing
      await expect(
        service.createPresignedUploadUrl('user-1', {
          context: StorageUploadContext.SUBMISSION,
          sectionId: '11111111-1111-4111-8111-111111111111',
          targetId: '22222222-2222-4222-8222-222222222222',
          fileName: 'malware.exe',
          mimeType: 'application/x-msdownload',
          fileSize: 1024,
          sha256: dummySha,
        }),
      ).rejects.toThrow(BadRequestException);

      // Exceeding min(systemSetting=25MB, assignment=10MB) rejected
      await expect(
        service.createPresignedUploadUrl('user-1', {
          context: StorageUploadContext.SUBMISSION,
          sectionId: '11111111-1111-4111-8111-111111111111',
          targetId: '22222222-2222-4222-8222-222222222222',
          fileName: 'oversize.pdf',
          mimeType: 'application/pdf',
          fileSize: 15 * 1024 * 1024,
          sha256: dummySha,
        }),
      ).rejects.toThrow(BadRequestException);

      // Valid PDF generates host-aligned presigned PUT URL
      const signed = await service.createPresignedUploadUrl('user-1', {
        context: StorageUploadContext.SUBMISSION,
        sectionId: '11111111-1111-4111-8111-111111111111',
        targetId: '22222222-2222-4222-8222-222222222222',
        fileName: 'report.pdf',
        mimeType: 'application/pdf',
        fileSize: 1024 * 1024,
        sha256: dummySha,
      });

      expect(signed.bucket).toBe('lms-submissions');
      expect(signed.minioKey).toContain('11111111-1111-4111-8111-111111111111/submission/');
      expect(signed.uploadUrl).toContain('X-Amz-Signature=');

      service.onModuleDestroy();
    });
  });

  describe('GiteaApiService', () => {
    it('verifies X-Gitea-Signature via constant-time HMAC-SHA256 and redacts clone URL tokens', () => {
      const giteaService = new GiteaApiService({} as unknown as PrismaService);
      const secret = 'webhook-hmac-secret-2026';
      const payload = JSON.stringify({ ref: 'refs/heads/main', after: 'abcdef1234567' });
      const validSig = crypto.createHmac('sha256', secret).update(payload).digest('hex');

      expect(giteaService.verifyWebhookHmacSignature(payload, validSig, secret)).toBe(true);
      expect(giteaService.verifyWebhookHmacSignature(payload, `sha256=${validSig}`, secret)).toBe(
        true,
      );
      expect(giteaService.verifyWebhookHmacSignature(`${payload}tampered`, validSig, secret)).toBe(
        false,
      );
      expect(giteaService.verifyWebhookHmacSignature(payload, 'deadbeef', secret)).toBe(false);

      const rawLog = 'fatal: unable to access http://lms-gitea-admin:7aca1389@gitea:3000/org/repo.git/';
      const scrubbed = giteaService.redactCredentialsFromText(rawLog);
      expect(scrubbed).not.toContain('7aca1389');
      expect(scrubbed).toContain('http://[REDACTED]@gitea:3000');
    });
  });

  describe('Curriculum Quiz Answer Scrubbing', () => {
    it('strips correctOptionIds for STUDENT while preserving full schema for TEACHER', () => {
      const quizSchema = {
        timeLimitSec: 600,
        questions: [
          {
            id: 'q1',
            prompt: 'Which consensus protocol uses leader leases?',
            options: [
              { id: 'a', text: 'Raft' },
              { id: 'b', text: 'BubbleSort' },
            ],
            correctOptionIds: ['a'],
            answerExplanation: 'Raft uses heartbeats/leases',
          },
        ],
      };

      const studentView = sanitizeQuizSchemaForRole(quizSchema, SectionRole.STUDENT);
      const studentQuestions = studentView?.questions as Array<Record<string, unknown>>;
      expect(studentQuestions[0]?.correctOptionIds).toBeUndefined();
      expect(studentQuestions[0]?.answerExplanation).toBeUndefined();
      expect(studentQuestions[0]?.prompt).toBe('Which consensus protocol uses leader leases?');

      const teacherView = sanitizeQuizSchemaForRole(quizSchema, SectionRole.TEACHER);
      const teacherQuestions = teacherView?.questions as Array<Record<string, unknown>>;
      expect(teacherQuestions[0]?.correctOptionIds).toEqual(['a']);
    });
  });
});
