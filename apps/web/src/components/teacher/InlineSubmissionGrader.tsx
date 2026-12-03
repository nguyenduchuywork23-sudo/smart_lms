'use client';

import * as React from 'react';
import {
  CheckCircle2,
  ExternalLink,
  MessageSquarePlus,
  Scale,
  Trash2,
} from 'lucide-react';
import type { ApiSchemas } from '@smart-lms/shared/generated';
import { apiClientRequest } from '@/lib/api-client';
import { toNullableNumber, toNullableString } from '@/lib/curriculum-helpers';
import { formatDateTime } from '@/lib/utils';
import { useToast } from '@/components/ui/toast-provider';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';

export interface InlineSubmissionGraderProps {
  sectionId: string;
  submissionId: string;
  maxScore: number;
  onGraded: () => Promise<void>;
}

export function InlineSubmissionGrader({
  sectionId,
  submissionId,
  maxScore,
  onGraded,
}: InlineSubmissionGraderProps): React.ReactElement {
  const { pushToast } = useToast();
  const [workspace, setWorkspace] =
    React.useState<ApiSchemas['FullSubmissionWorkspaceDto'] | null>(null);
  const [isLoading, setIsLoading] = React.useState(true);

  // Annotation pin state
  const [annTargetType, setAnnTargetType] = React.useState<
    'TEXT_RANGE' | 'CODE_LINE' | 'PDF_REGION'
  >('CODE_LINE');
  const [annLineStart, setAnnLineStart] = React.useState<string>('1');
  const [annPageNumber, setAnnPageNumber] = React.useState<string>('1');
  const [annComment, setAnnComment] = React.useState<string>('');
  const [isAddingPin, setIsAddingPin] = React.useState(false);

  // Rubric / Raw Score state
  const [criterionScores, setCriterionScores] = React.useState<Record<string, number>>({});
  const [manualRawScore, setManualRawScore] = React.useState<number>(maxScore);
  const [feedbackMarkdown, setFeedbackMarkdown] = React.useState<string>(
    'Strong distributed systems implementation with clean safety proofs.',
  );
  const [isPublishingGrade, setIsPublishingGrade] = React.useState(false);

  const loadSubmission = React.useCallback(async (): Promise<void> => {
    setIsLoading(true);
    try {
      const data = await apiClientRequest<ApiSchemas['FullSubmissionWorkspaceDto']>(
        `/sections/${sectionId}/submissions/${submissionId}`,
      );
      setWorkspace(data);
      if (data.rubric) {
        const defaults: Record<string, number> = {};
        for (const c of data.rubric.criteria) {
          defaults[c.id] = c.maxPoints;
        }
        setCriterionScores((prev) => (Object.keys(prev).length > 0 ? prev : defaults));
      } else if (data.gradeRecord) {
        setManualRawScore(data.gradeRecord.rawScore);
      }
    } finally {
      setIsLoading(false);
    }
  }, [sectionId, submissionId]);

  React.useEffect(() => {
    void loadSubmission();
  }, [loadSubmission]);

  const latestAttempt = workspace?.attempts[0] ?? null;

  const computedRawScore = React.useMemo(() => {
    if (!workspace?.rubric) return manualRawScore;
    return workspace.rubric.criteria.reduce(
      (sum, c) => sum + (criterionScores[c.id] ?? 0),
      0,
    );
  }, [criterionScores, manualRawScore, workspace?.rubric]);

  const handleAddAnnotation = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    if (!latestAttempt || !annComment.trim()) return;
    setIsAddingPin(true);
    try {
      const body: Record<string, unknown> = {
        targetType: annTargetType,
        commentText: annComment.trim(),
      };
      if (annTargetType === 'CODE_LINE') {
        body.lineStart = Math.max(1, Number(annLineStart) || 1);
        body.lineEnd = Math.max(1, Number(annLineStart) || 1);
      } else if (annTargetType === 'PDF_REGION') {
        body.pageNumber = Math.max(1, Number(annPageNumber) || 1);
        body.boundingBoxJson = { x: 0.15, y: 0.2, width: 0.5, height: 0.1 };
      }

      await apiClientRequest<ApiSchemas['InlineAnnotationResponseDto']>(
        `/sections/${sectionId}/attempts/${latestAttempt.id}/annotations`,
        {
          method: 'POST',
          body,
        },
      );
      setAnnComment('');
      await loadSubmission();
      pushToast({ title: 'Inline Annotation Pin Added', variant: 'success' });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Could not add annotation';
      pushToast({ title: 'Annotation Error', description: msg, variant: 'destructive' });
    } finally {
      setIsAddingPin(false);
    }
  };

  const handleToggleAnnotationResolved = async (
    annotationId: string,
    currentResolved: boolean,
  ): Promise<void> => {
    await apiClientRequest(
      `/sections/${sectionId}/annotations/${annotationId}`,
      {
        method: 'PATCH',
        body: { isResolved: !currentResolved },
      },
    );
    await loadSubmission();
  };

  const handleDeleteAnnotation = async (annotationId: string): Promise<void> => {
    await apiClientRequest(`/sections/${sectionId}/annotations/${annotationId}`, {
      method: 'DELETE',
    });
    await loadSubmission();
  };

  const handlePublishGrade = async (): Promise<void> => {
    if (!workspace) return;
    setIsPublishingGrade(true);
    try {
      const body: Record<string, unknown> = {
        ...(latestAttempt ? { attemptId: latestAttempt.id } : {}),
        rawScore: computedRawScore,
        feedbackMarkdown,
        isPublished: true,
      };
      if (workspace.rubric) {
        body.rubricBreakdown = workspace.rubric.criteria.map((c) => ({
          criterionId: c.id,
          pointsAwarded: criterionScores[c.id] ?? 0,
        }));
      }

      const grade = await apiClientRequest<ApiSchemas['DetailedGradeRecordResponseDto']>(
        `/sections/${sectionId}/submissions/${submissionId}/grade`,
        {
          method: 'POST',
          body,
        },
      );
      await loadSubmission();
      await onGraded();
      pushToast({
        title: `Official Grade Published (${grade.finalScore} / ${maxScore})`,
        description: `Net of ${grade.latePenaltyApplied}% late penalty • AuditLog recorded.`,
        variant: 'success',
      });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to publish grade';
      pushToast({ title: 'Grading Error', description: msg, variant: 'destructive' });
    } finally {
      setIsPublishingGrade(false);
    }
  };

  if (isLoading || !workspace) {
    return (
      <p className="py-8 text-center text-xs text-muted-foreground">
        Loading split-screen submission grader…
      </p>
    );
  }

  return (
    <div
      className="grid gap-4 lg:grid-cols-12"
      data-testid="split-screen-inline-grader"
    >
      {/* LEFT PANE: ARTIFACT PREVIEW + SPATIAL/LINE ANNOTATIONS */}
      <div className="space-y-3 rounded-xl border bg-slate-50 p-4 lg:col-span-7">
        <div className="flex items-center justify-between">
          <span className="text-xs font-semibold text-slate-900">
            Submitted Artifact (Attempt #{latestAttempt?.attemptNumber ?? 0})
          </span>
          <Badge variant="outline">{workspace.status}</Badge>
        </div>

        {latestAttempt ? (
          <div className="space-y-3">
            {toNullableString(latestAttempt.richTextContent) && (
              <pre
                data-testid="grader-artifact-text-preview"
                className="max-h-48 overflow-auto whitespace-pre-wrap rounded-lg border bg-white p-3 text-xs font-mono text-slate-800"
              >
                {toNullableString(latestAttempt.richTextContent)}
              </pre>
            )}

            {toNullableString(latestAttempt.downloadUrl) && (
              <div className="rounded-lg border bg-white p-3 text-xs flex items-center justify-between">
                <span>
                  File: <strong>{toNullableString(latestAttempt.fileName) ?? 'Artifact'}</strong>
                </span>
                <a
                  href={toNullableString(latestAttempt.downloadUrl) ?? '#'}
                  target="_blank"
                  rel="noreferrer"
                  className="inline-flex items-center font-semibold text-primary hover:underline"
                >
                  <ExternalLink className="mr-1 h-3.5 w-3.5" />
                  Open Streamed S3 Artifact
                </a>
              </div>
            )}

            <form
              onSubmit={handleAddAnnotation}
              className="space-y-2 rounded-lg border bg-white p-3"
            >
              <p className="flex items-center gap-1.5 text-xs font-semibold text-slate-900">
                <MessageSquarePlus className="h-3.5 w-3.5 text-primary" />
                Pin Spatial / Line Inline Annotation
              </p>
              <div className="grid grid-cols-3 gap-2">
                <select
                  value={annTargetType}
                  onChange={(e) =>
                    setAnnTargetType(
                      e.target.value as 'TEXT_RANGE' | 'CODE_LINE' | 'PDF_REGION',
                    )
                  }
                  data-testid="annotation-target-type-select"
                  className="rounded-md border px-2 py-1.5 text-xs"
                >
                  <option value="CODE_LINE">CODE_LINE</option>
                  <option value="PDF_REGION">PDF_REGION</option>
                  <option value="TEXT_RANGE">TEXT_RANGE</option>
                </select>
                {annTargetType === 'CODE_LINE' && (
                  <Input
                    type="number"
                    min={1}
                    value={annLineStart}
                    onChange={(e) => setAnnLineStart(e.target.value)}
                    placeholder="Line #"
                    className="h-8 text-xs"
                  />
                )}
                {annTargetType === 'PDF_REGION' && (
                  <Input
                    type="number"
                    min={1}
                    value={annPageNumber}
                    onChange={(e) => setAnnPageNumber(e.target.value)}
                    placeholder="Page #"
                    className="h-8 text-xs"
                  />
                )}
              </div>
              <div className="flex gap-2">
                <Input
                  value={annComment}
                  onChange={(e) => setAnnComment(e.target.value)}
                  placeholder="Write inline feedback pin…"
                  data-testid="annotation-comment-input"
                  className="h-8 text-xs"
                />
                <Button
                  type="submit"
                  size="sm"
                  className="h-8"
                  disabled={isAddingPin || !annComment.trim()}
                  data-testid="annotation-add-pin-btn"
                >
                  Pin
                </Button>
              </div>
            </form>

            {latestAttempt.annotations && latestAttempt.annotations.length > 0 && (
              <div className="space-y-1.5" data-testid="grader-annotations-list">
                {latestAttempt.annotations.map((ann) => (
                  <div
                    key={ann.id}
                    data-testid={`annotation-pin-row-${ann.id}`}
                    className="flex items-center justify-between gap-2 rounded border bg-white px-2.5 py-2 text-xs"
                  >
                    <div>
                      <Badge variant="outline" className="mr-1.5">
                        {ann.targetType}
                        {toNullableNumber(ann.lineStart) !== null
                          ? ` L${toNullableNumber(ann.lineStart)}`
                          : ''}
                        {toNullableNumber(ann.pageNumber) !== null
                          ? ` P${toNullableNumber(ann.pageNumber)}`
                          : ''}
                      </Badge>
                      <span className={ann.isResolved ? 'line-through text-muted-foreground' : ''}>
                        {ann.commentText}
                      </span>
                    </div>
                    <div className="flex items-center gap-1">
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        className="h-7 px-2 text-[11px]"
                        onClick={() =>
                          void handleToggleAnnotationResolved(ann.id, ann.isResolved)
                        }
                      >
                        {ann.isResolved ? 'Reopen' : 'Resolve'}
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        className="h-7 px-2 text-red-600"
                        onClick={() => void handleDeleteAnnotation(ann.id)}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </Button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        ) : (
          <p className="text-xs text-muted-foreground">No attempt submitted yet.</p>
        )}
      </div>

      {/* RIGHT PANE: INTERACTIVE RUBRIC LEVEL PICKER & PUBLISH GRADE */}
      <div className="space-y-3 rounded-xl border bg-white p-4 lg:col-span-5">
        <div className="flex items-center justify-between">
          <span className="flex items-center gap-1.5 text-xs font-semibold text-slate-900">
            <Scale className="h-4 w-4 text-primary" />
            Rubric &amp; Score Calculation
          </span>
          <Badge variant="success" data-testid="grader-computed-rawscore">
            Raw: {computedRawScore} / {maxScore}
          </Badge>
        </div>

        {workspace.rubric ? (
          <div className="space-y-2.5 max-h-56 overflow-y-auto pr-1">
            {workspace.rubric.criteria.map((c, idx) => (
              <div key={c.id} className="rounded-lg border p-2.5 space-y-1.5 text-xs">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-slate-900">{c.title}</span>
                  <span className="text-muted-foreground">max {c.maxPoints} pts</span>
                </div>
                <div className="flex flex-wrap gap-1">
                  {c.levels.map((lvl) => (
                    <button
                      key={lvl.id}
                      type="button"
                      data-testid={`rubric-level-pick-${idx}-${lvl.points}`}
                      onClick={() =>
                        setCriterionScores((prev) => ({ ...prev, [c.id]: lvl.points }))
                      }
                      className={`rounded border px-2 py-1 text-[11px] ${
                        criterionScores[c.id] === lvl.points
                          ? 'border-primary bg-sky-50 font-semibold text-primary'
                          : 'bg-slate-50 hover:bg-slate-100'
                      }`}
                    >
                      {lvl.label} ({lvl.points})
                    </button>
                  ))}
                </div>
                <Input
                  type="number"
                  min={0}
                  max={c.maxPoints}
                  value={criterionScores[c.id] ?? 0}
                  onChange={(e) =>
                    setCriterionScores((prev) => ({
                      ...prev,
                      [c.id]: Math.min(c.maxPoints, Math.max(0, Number(e.target.value) || 0)),
                    }))
                  }
                  data-testid={`grader-criterion-input-${idx}`}
                  className="h-8 text-xs"
                />
              </div>
            ))}
          </div>
        ) : (
          <div className="space-y-1">
            <Label className="text-xs">Raw Score (0–{maxScore})</Label>
            <Input
              type="number"
              min={0}
              max={maxScore}
              value={manualRawScore}
              onChange={(e) => setManualRawScore(Number(e.target.value) || 0)}
              data-testid="grader-manual-rawscore-input"
            />
          </div>
        )}

        <div className="rounded-lg bg-slate-50 p-2.5 text-[11px] text-slate-700 space-y-0.5">
          <div>Late Penalty on Attempt: {latestAttempt?.latePenalty ?? 0}%</div>
          {workspace.gradeRecord && (
            <div className="font-semibold text-emerald-700">
              Published Final Score: {workspace.gradeRecord.finalScore} (
              {formatDateTime(workspace.gradeRecord.gradedAt)})
            </div>
          )}
        </div>

        <div className="space-y-1">
          <Label className="text-xs">Official Instructor Feedback</Label>
          <textarea
            rows={3}
            value={feedbackMarkdown}
            onChange={(e) => setFeedbackMarkdown(e.target.value)}
            data-testid="grader-feedback-input"
            className="w-full rounded-md border p-2 text-xs"
          />
        </div>

        <Button
          type="button"
          className="w-full"
          disabled={isPublishingGrade || !latestAttempt}
          data-testid="publish-grade-submit-btn"
          onClick={handlePublishGrade}
        >
          <CheckCircle2 className="mr-1.5 h-4 w-4" />
          {isPublishingGrade ? 'Publishing Grade…' : 'Publish Official Grade'}
        </Button>
      </div>
    </div>
  );
}
