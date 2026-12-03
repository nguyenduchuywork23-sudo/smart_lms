import * as crypto from 'crypto';

export interface LatePenaltyCalculationInput {
  readonly submittedAt: Date;
  readonly dueDate: Date;
  readonly hardCutOffDate: Date;
  readonly effectiveDueDate?: Date | null;
  readonly latePenaltyPerDayPercent: number;
  readonly maxLatePenaltyPercent: number;
}

export interface LatePenaltyCalculationResult {
  readonly exceededHardCutoff: boolean;
  readonly isLate: boolean;
  readonly lateDurationMinutes: number;
  readonly lateDays: number;
  readonly latePenaltyPercent: number;
  readonly effectiveDeadline: Date;
  readonly effectiveHardCutoff: Date;
}

const MS_PER_MINUTE = 60_000;
const MS_PER_DAY = 86_400_000;

/**
 * Deterministic server-UTC late submission calculator implementing ARCHITECTURE_SPEC.md Section 5.2:
 * - `deadline = effectiveDueDate ?? dueDate`
 * - `hardCutoff = max(hardCutOffDate, effectiveDueDate)` when an approved extension extends past original cutoff
 * - `lateDays = ceil((submittedAt - deadline) / 86_400_000)`
 * - `latePenalty = min(maxLatePenaltyPercent, lateDays * latePenaltyPerDayPercent)`
 */
export function calculateLateSubmissionPenalty(
  input: LatePenaltyCalculationInput,
): LatePenaltyCalculationResult {
  const effectiveDeadline = input.effectiveDueDate ?? input.dueDate;
  const effectiveHardCutoff =
    input.effectiveDueDate && input.effectiveDueDate.getTime() > input.hardCutOffDate.getTime()
      ? input.effectiveDueDate
      : input.hardCutOffDate;

  const submittedMs = input.submittedAt.getTime();
  const deadlineMs = effectiveDeadline.getTime();
  const cutoffMs = effectiveHardCutoff.getTime();

  if (submittedMs > cutoffMs) {
    const rawOverdueMs = Math.max(0, submittedMs - deadlineMs);
    const lateDays = rawOverdueMs > 0 ? Math.ceil(rawOverdueMs / MS_PER_DAY) : 0;
    return {
      exceededHardCutoff: true,
      isLate: submittedMs > deadlineMs,
      lateDurationMinutes: rawOverdueMs > 0 ? Math.ceil(rawOverdueMs / MS_PER_MINUTE) : 0,
      lateDays,
      latePenaltyPercent: Math.min(
        input.maxLatePenaltyPercent,
        Number((lateDays * input.latePenaltyPerDayPercent).toFixed(2)),
      ),
      effectiveDeadline,
      effectiveHardCutoff,
    };
  }

  if (submittedMs <= deadlineMs) {
    return {
      exceededHardCutoff: false,
      isLate: false,
      lateDurationMinutes: 0,
      lateDays: 0,
      latePenaltyPercent: 0,
      effectiveDeadline,
      effectiveHardCutoff,
    };
  }

  const diffMs = submittedMs - deadlineMs;
  const lateDurationMinutes = Math.ceil(diffMs / MS_PER_MINUTE);
  const lateDays = Math.ceil(diffMs / MS_PER_DAY);
  const uncappedPenalty = lateDays * input.latePenaltyPerDayPercent;
  const latePenaltyPercent = Number(
    Math.min(input.maxLatePenaltyPercent, Math.max(0, uncappedPenalty)).toFixed(2),
  );

  return {
    exceededHardCutoff: false,
    isLate: true,
    lateDurationMinutes,
    lateDays,
    latePenaltyPercent,
    effectiveDeadline,
    effectiveHardCutoff,
  };
}

export function applyLatePenaltyToScore(rawScore: number, latePenaltyPercent: number): number {
  const clampedPenalty = Math.min(100, Math.max(0, latePenaltyPercent));
  return Math.max(0, Number((rawScore * (1 - clampedPenalty / 100)).toFixed(2)));
}

/**
 * Sanitizes student Rich-Text / Markdown content against XSS vectors (`<script>`, `<iframe>`,
 * inline `on*=` event handlers, `javascript:` URIs) and computes normalized UTF-8 SHA-256 digest.
 */
export function sanitizeAndHashRichText(rawContent: string): {
  readonly sanitizedContent: string;
  readonly sha256: string;
} {
  const normalizedLineEndings = rawContent.replace(/\r\n/g, '\n');

  const sanitizedContent = normalizedLineEndings
    .replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, '')
    .replace(/<(iframe|object|embed|applet|meta|link)\b[^>]*>([\s\S]*?<\/\1>)?/gi, '')
    .replace(/\son[a-z]+\s*=\s*(['"]).*?\1/gi, '')
    .replace(/\son[a-z]+\s*=\s*[^\s>]+/gi, '')
    .replace(/javascript\s*:/gi, 'blocked:');

  const sha256 = crypto
    .createHash('sha256')
    .update(Buffer.from(sanitizedContent, 'utf8'))
    .digest('hex')
    .toLowerCase();

  return {
    sanitizedContent,
    sha256,
  };
}
