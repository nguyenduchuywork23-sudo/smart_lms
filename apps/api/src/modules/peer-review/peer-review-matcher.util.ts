import * as crypto from 'crypto';

export interface PeerReviewCandidate {
  readonly submissionId: string;
  readonly studentId: string;
}

export interface GeneratedPeerReviewPair {
  readonly submissionId: string;
  readonly reviewerStudentId: string;
  readonly anonymousAlias: string;
}

/**
 * Constructs a balanced double-blind derangement graph across `N >= 2` submitting students
 * (`K = min(reviewsPerStudent, N - 1)`), guaranteeing zero self-reviews (`submission.studentId !== reviewerStudentId`).
 */
export function buildDoubleBlindPeerReviewPairs(
  candidates: readonly PeerReviewCandidate[],
  reviewsPerStudent: number,
): GeneratedPeerReviewPair[] {
  const deduplicated: PeerReviewCandidate[] = [];
  const seenStudents = new Set<string>();
  for (const c of candidates) {
    if (!seenStudents.has(c.studentId)) {
      seenStudents.add(c.studentId);
      deduplicated.push(c);
    }
  }

  if (deduplicated.length < 2 || reviewsPerStudent <= 0) {
    return [];
  }

  // Deterministic/cryptographic shuffle so author order cannot be inferred from submission timestamps
  const pool = [...deduplicated];
  for (let i = pool.length - 1; i > 0; i -= 1) {
    const randIndex = crypto.randomInt(0, i + 1);
    const tmp = pool[i];
    pool[i] = pool[randIndex];
    pool[randIndex] = tmp;
  }

  const effectiveK = Math.min(Math.max(1, Math.floor(reviewsPerStudent)), pool.length - 1);
  const pairs: GeneratedPeerReviewPair[] = [];
  const usedAliases = new Set<string>();

  const nextAlias = (): string => {
    for (let tries = 0; tries < 20; tries += 1) {
      const hex = crypto.randomBytes(2).toString('hex').toUpperCase();
      const alias = `Reviewer #${hex}`;
      if (!usedAliases.has(alias)) {
        usedAliases.add(alias);
        return alias;
      }
    }
    return `Reviewer #${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
  };

  for (let i = 0; i < pool.length; i += 1) {
    const reviewer = pool[i];
    for (let offset = 1; offset <= effectiveK; offset += 1) {
      const target = pool[(i + offset) % pool.length];
      if (target.studentId !== reviewer.studentId) {
        pairs.push({
          submissionId: target.submissionId,
          reviewerStudentId: reviewer.studentId,
          anonymousAlias: nextAlias(),
        });
      }
    }
  }

  return pairs;
}
