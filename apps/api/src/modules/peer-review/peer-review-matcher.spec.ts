import { AuditService, RedisService } from '../../common';
import { PrismaService } from '../../prisma';
import { StorageService } from '../storage/storage.service';
import { buildDoubleBlindPeerReviewPairs } from './peer-review-matcher.util';
import { PeerReviewService } from './peer-review.service';

describe('PeerReviewModule & Derangement Matcher (US-027 Double-Blind Peer Review)', () => {
  it('constructs derangement graphs for N = 2..100 (K = 1..3) with 100% zero self-reviews', () => {
    for (const n of [2, 3, 4, 15, 100]) {
      const candidates = Array.from({ length: n }, (_, idx) => ({
        submissionId: `sub-${idx + 1}`,
        studentId: `stu-${idx + 1}`,
      }));

      for (const k of [1, 2, 3]) {
        const pairs = buildDoubleBlindPeerReviewPairs(candidates, k);
        const expectedPerStudent = Math.min(k, n - 1);
        expect(pairs).toHaveLength(n * expectedPerStudent);

        const subOwnerMap = new Map(candidates.map((c) => [c.submissionId, c.studentId]));
        for (const pair of pairs) {
          const authorId = subOwnerMap.get(pair.submissionId);
          expect(authorId).toBeDefined();
          expect(pair.reviewerStudentId).not.toBe(authorId);
          expect(pair.anonymousAlias).toMatch(/^Reviewer #[0-9A-F]{4,6}$/);
        }
      }
    }

    // Fallback when N < 2
    expect(
      buildDoubleBlindPeerReviewPairs([{ submissionId: 'sub-1', studentId: 'stu-1' }], 2),
    ).toEqual([]);
  });

  it('redacts author identity fields completely in GET .../peer-reviews/assigned', async () => {
    const mockPrisma = {
      assignment: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'asgn-1',
          sectionId: 'sec-1',
          rubric: null,
        }),
      },
      peerReviewAssignment: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'pr-1',
            assignmentId: 'asgn-1',
            submissionId: 'secret-sub-id-999',
            reviewerStudentId: 'reviewer-stu-1',
            anonymousAlias: 'Reviewer #A1B2',
            status: 'ASSIGNED',
            assignedAt: new Date('2026-11-01T10:00:00Z'),
            submittedAt: null,
            totalScore: null,
            feedbackMarkdown: null,
            rubricScoresJson: null,
            submission: {
              id: 'secret-sub-id-999',
              studentId: 'secret-author-stu-2',
              giteaRepoOwner: 'secret-owner',
              attempts: [
                {
                  mode: 'FILE_UPLOAD',
                  richTextContent: null,
                  minioKey: 'sec-1/submission/secret-author-stu-2/essay-john-doe.pdf',
                  fileName: 'essay-john-doe.pdf',
                  mimeType: 'application/pdf',
                  fileSize: 4096,
                  submittedAt: new Date('2026-10-31T08:00:00Z'),
                },
              ],
            },
          },
        ]),
      },
    } as unknown as PrismaService;

    const mockStorage = {
      createPresignedDownloadUrl: jest.fn().mockResolvedValue({
        downloadUrl: 'http://localhost:9000/lms-submissions/signed-blob',
      }),
    } as unknown as StorageService;

    const service = new PeerReviewService(
      mockPrisma,
      {} as unknown as RedisService,
      {} as unknown as AuditService,
      mockStorage,
    );

    const serialized = await service.listAssignedPeerReviewsForStudent(
      'sec-1',
      'asgn-1',
      'reviewer-stu-1',
    );
    const jsonPayload = JSON.stringify(serialized);

    expect(jsonPayload).not.toContain('secret-author-stu-2');
    expect(jsonPayload).not.toContain('secret-sub-id-999');
    expect(jsonPayload).not.toContain('secret-owner');
    expect(jsonPayload).not.toContain('john-doe');
    expect(serialized[0]?.myAnonymousAlias).toBe('Reviewer #A1B2');
    expect(serialized[0]?.artifact?.fileName).toBe('peer-artifact-1.pdf');
  });
});
