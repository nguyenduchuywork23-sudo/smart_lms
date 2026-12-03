export function toNullableNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === 'string' && value.trim().length > 0) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) {
      return parsed;
    }
  }
  return null;
}

export function toNullableString(value: unknown): string | null {
  if (typeof value === 'string' && value.length > 0) {
    return value;
  }
  return null;
}

export function toNullableBoolean(value: unknown): boolean | null {
  if (typeof value === 'boolean') {
    return value;
  }
  return null;
}

export interface QuizOptionShape {
  id: string;
  text: string;
}

export interface QuizQuestionShape {
  id: string;
  prompt: string;
  points: number;
  options: QuizOptionShape[];
  correctOptionIds?: string[];
}

export interface QuizSchemaShape {
  timeLimitSec?: number;
  proctoringEnabled?: boolean;
  questions: QuizQuestionShape[];
}

export function parseQuizSchema(raw: unknown): QuizSchemaShape | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null;
  }
  const obj = raw as Record<string, unknown>;
  if (!Array.isArray(obj.questions)) {
    return null;
  }

  const questions: QuizQuestionShape[] = [];
  for (const item of obj.questions) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const q = item as Record<string, unknown>;
    if (typeof q.id !== 'string' || typeof q.prompt !== 'string' || !Array.isArray(q.options)) {
      continue;
    }
    const options: QuizOptionShape[] = [];
    for (const opt of q.options) {
      if (!opt || typeof opt !== 'object' || Array.isArray(opt)) continue;
      const o = opt as Record<string, unknown>;
      if (typeof o.id === 'string' && typeof o.text === 'string') {
        options.push({ id: o.id, text: o.text });
      }
    }
    const correctOptionIds = Array.isArray(q.correctOptionIds)
      ? q.correctOptionIds.filter((c): c is string => typeof c === 'string')
      : undefined;

    questions.push({
      id: q.id,
      prompt: q.prompt,
      points: typeof q.points === 'number' && q.points > 0 ? q.points : 10,
      options,
      correctOptionIds,
    });
  }

  return {
    timeLimitSec: typeof obj.timeLimitSec === 'number' ? obj.timeLimitSec : undefined,
    proctoringEnabled:
      typeof obj.proctoringEnabled === 'boolean' ? obj.proctoringEnabled : undefined,
    questions,
  };
}

export function extractDraftMarkdown(rawDraft: unknown): string {
  if (!rawDraft || typeof rawDraft !== 'object' || Array.isArray(rawDraft)) {
    return '';
  }
  const obj = rawDraft as Record<string, unknown>;
  if (typeof obj.richTextMarkdown === 'string') {
    return obj.richTextMarkdown;
  }
  if (typeof obj.markdown === 'string') {
    return obj.markdown;
  }
  return '';
}

export function formatIsoForDatetimeLocal(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
