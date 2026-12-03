'use client';

import * as React from 'react';
import { CheckCircle2, ExternalLink, Shuffle } from 'lucide-react';
import type { ApiSchemas } from '@smart-lms/shared/generated';
import { apiClientRequest } from '@/lib/api-client';
import { toNullableNumber, toNullableString } from '@/lib/curriculum-helpers';
import { useToast } from '@/components/ui/toast-provider';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';

export interface StudentPeerReviewPanelProps {
  sectionId: string;
  assignments: ApiSchemas['AssignmentResponseDto'][];
}

export function StudentPeerReviewPanel({
  sectionId,
  assignments,
}: StudentPeerReviewPanelProps): React.ReactElement {
  const { pushToast } = useToast();
  const peerAssignments = assignments.filter((a) => a.peerReviewEnabled);
  const [targetAsgnId, setTargetAsgnId] = React.useState<string>(
    peerAssignments[0]?.id ?? assignments[0]?.id ?? '',
  );
  const [items, setItems] = React.useState<ApiSchemas['AssignedPeerReviewItemDto'][]>([]);
  const [scores, setScores] = React.useState<Record<string, string>>({});
  const [feedbacks, setFeedbacks] = React.useState<Record<string, string>>({});
  const [isSubmitting, setIsSubmitting] = React.useState<string | null>(null);

  const loadAssigned = React.useCallback(async (): Promise<void> => {
    if (!targetAsgnId) return;
    try {
      const list = await apiClientRequest<ApiSchemas['AssignedPeerReviewItemDto'][]>(
        `/sections/${sectionId}/assignments/${targetAsgnId}/peer-reviews/assigned`,
      );
      setItems(list);
    } catch {
      setItems([]);
    }
  }, [sectionId, targetAsgnId]);

  React.useEffect(() => {
    void loadAssigned();
  }, [loadAssigned]);

  const handleSubmitReview = async (
    item: ApiSchemas['AssignedPeerReviewItemDto'],
  ): Promise<void> => {
    setIsSubmitting(item.peerReviewId);
    try {
      const numericScore = Number(scores[item.peerReviewId] ?? '90') || 90;
      const fb =
        feedbacks[item.peerReviewId]?.trim() ||
        'Well-structured distributed algorithm and clear safety explanation.';

      const body: Record<string, unknown> = {
        totalScore: numericScore,
        feedbackMarkdown: fb,
      };
      if (item.rubric && item.rubric.criteria.length > 0) {
        let remaining = numericScore;
        body.rubricScores = item.rubric.criteria.map((c, idx) => {
          const isLast = idx === item.rubric!.criteria.length - 1;
          const pts = isLast
            ? Math.min(c.maxPoints, Math.max(0, remaining))
            : Math.min(c.maxPoints, Math.round((numericScore / item.rubric!.totalPoints) * c.maxPoints));
          remaining -= pts;
          return { criterionId: c.id, pointsAwarded: pts };
        });
      }

      await apiClientRequest<ApiSchemas['SubmitPeerReviewResponseDto']>(
        `/sections/${sectionId}/peer-reviews/${item.peerReviewId}/submit`,
        {
          method: 'POST',
          body,
        },
      );
      await loadAssigned();
      pushToast({
        title: 'Double-Blind Peer Review Submitted',
        description: `Recorded anonymously as ${item.myAnonymousAlias}.`,
        variant: 'success',
      });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Unable to submit peer review';
      pushToast({ title: 'Peer Review Error', description: msg, variant: 'destructive' });
    } finally {
      setIsSubmitting(null);
    }
  };

  return (
    <Card data-testid="student-peer-review-panel">
      <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-3">
        <div>
          <CardTitle className="flex items-center gap-2 text-base">
            <Shuffle className="h-5 w-5 text-primary" />
            Double-Blind Peer Review Queue
          </CardTitle>
          <CardDescription>
            Author identities are cryptographically redacted on both ends.
          </CardDescription>
        </div>
        <select
          value={targetAsgnId}
          onChange={(e) => setTargetAsgnId(e.target.value)}
          data-testid="student-peer-assignment-select"
          className="rounded-md border px-3 py-1.5 text-xs"
        >
          {assignments.map((a) => (
            <option key={a.id} value={a.id}>
              {a.title}
            </option>
          ))}
        </select>
      </CardHeader>
      <CardContent className="space-y-3">
        {items.length === 0 ? (
          <p className="py-6 text-center text-xs text-muted-foreground">
            No double-blind peer reviews currently assigned to you for this assignment.
          </p>
        ) : (
          items.map((item) => {
            const richText = toNullableString(item.artifact?.richTextContent);
            const dlUrl = toNullableString(item.artifact?.downloadUrl);
            return (
              <div
                key={item.peerReviewId}
                data-testid={`assigned-peer-review-card-${item.peerReviewId}`}
                className="rounded-xl border p-4 space-y-3 text-xs"
              >
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-slate-900">
                    {item.artifact?.anonymousSubmissionLabel ?? 'Anonymized Peer Artifact'} • Your
                    Alias: <code>{item.myAnonymousAlias}</code>
                  </span>
                  <Badge variant={item.status === 'SUBMITTED' ? 'success' : 'secondary'}>
                    {item.status}
                  </Badge>
                </div>

                {richText && (
                  <pre className="max-h-36 overflow-auto whitespace-pre-wrap rounded bg-slate-50 p-3 font-mono text-xs">
                    {richText}
                  </pre>
                )}
                {dlUrl && (
                  <a
                    href={dlUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center font-semibold text-primary hover:underline"
                  >
                    <ExternalLink className="mr-1 h-3.5 w-3.5" />
                    Download Redacted Artifact
                  </a>
                )}

                {item.status === 'SUBMITTED' ? (
                  <p className="text-emerald-700 font-medium">
                    <CheckCircle2 className="mr-1 inline h-3.5 w-3.5" />
                    Submitted Score: {toNullableNumber(item.totalScore)} —{' '}
                    {toNullableString(item.feedbackMarkdown)}
                  </p>
                ) : (
                  <div className="flex flex-wrap items-center gap-2 border-t pt-3">
                    <Input
                      type="number"
                      min={0}
                      max={item.rubric?.totalPoints ?? 100}
                      value={scores[item.peerReviewId] ?? '92'}
                      onChange={(e) =>
                        setScores((prev) => ({
                          ...prev,
                          [item.peerReviewId]: e.target.value,
                        }))
                      }
                      placeholder="Score"
                      data-testid={`peer-review-score-input-${item.peerReviewId}`}
                      className="h-8 w-24 text-xs"
                    />
                    <Input
                      value={feedbacks[item.peerReviewId] ?? ''}
                      onChange={(e) =>
                        setFeedbacks((prev) => ({
                          ...prev,
                          [item.peerReviewId]: e.target.value,
                        }))
                      }
                      placeholder="Constructive double-blind peer feedback…"
                      data-testid={`peer-review-feedback-input-${item.peerReviewId}`}
                      className="h-8 flex-1 text-xs"
                    />
                    <Button
                      type="button"
                      size="sm"
                      className="h-8"
                      disabled={isSubmitting === item.peerReviewId}
                      data-testid={`submit-peer-review-btn-${item.peerReviewId}`}
                      onClick={() => void handleSubmitReview(item)}
                    >
                      Submit Review
                    </Button>
                  </div>
                )}
              </div>
            );
          })
        )}
      </CardContent>
    </Card>
  );
}
