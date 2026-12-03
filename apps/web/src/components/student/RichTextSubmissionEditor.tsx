'use client';

import * as React from 'react';
import { Save, Send, ShieldCheck } from 'lucide-react';
import type { ApiSchemas } from '@smart-lms/shared/generated';
import { apiClientRequest } from '@/lib/api-client';
import { extractDraftMarkdown, toNullableString } from '@/lib/curriculum-helpers';
import { formatDateTime } from '@/lib/utils';
import { useToast } from '@/components/ui/toast-provider';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';

export interface RichTextSubmissionEditorProps {
  sectionId: string;
  assignment: ApiSchemas['AssignmentResponseDto'];
  workspace: ApiSchemas['FullSubmissionWorkspaceDto'] | null;
  onWorkspaceRefresh: () => Promise<void>;
}

export function RichTextSubmissionEditor({
  sectionId,
  assignment,
  workspace,
  onWorkspaceRefresh,
}: RichTextSubmissionEditorProps): React.ReactElement {
  const { pushToast } = useToast();

  const initialDraft = extractDraftMarkdown(workspace?.draftContentJson);
  const [content, setContent] = React.useState<string>(initialDraft);
  const [dirty, setDirty] = React.useState<boolean>(false);
  const [draftSavedAt, setDraftSavedAt] = React.useState<string | null>(
    toNullableString(workspace?.draftUpdatedAt),
  );
  const [isSavingDraft, setIsSavingDraft] = React.useState<boolean>(false);
  const [isSubmitting, setIsSubmitting] = React.useState<boolean>(false);

  React.useEffect(() => {
    const nextDraft = extractDraftMarkdown(workspace?.draftContentJson);
    if (nextDraft && !dirty) {
      setContent(nextDraft);
    }
  }, [dirty, workspace?.draftContentJson]);

  const persistDraft = React.useCallback(
    async (markdown: string, silent: boolean): Promise<void> => {
      if (!markdown.trim()) return;
      setIsSavingDraft(true);
      try {
        const res = await apiClientRequest<ApiSchemas['DraftSavedResponseDto']>(
          `/sections/${sectionId}/assignments/${assignment.id}/draft`,
          {
            method: 'PUT',
            body: { richTextMarkdown: markdown },
          },
        );
        setDraftSavedAt(res.draftUpdatedAt);
        setDirty(false);
        if (!silent) {
          pushToast({
            title: 'Draft Saved',
            description: `Attempt count remains #${res.latestAttemptNumber}.`,
            variant: 'success',
          });
        }
      } catch (err: unknown) {
        if (!silent) {
          const msg = err instanceof Error ? err.message : 'Unable to save draft';
          pushToast({ title: 'Draft Save Failed', description: msg, variant: 'destructive' });
        }
      } finally {
        setIsSavingDraft(false);
      }
    },
    [assignment.id, pushToast, sectionId],
  );

  // 10-second debounced auto-save without consuming maxAttempts
  React.useEffect(() => {
    if (!dirty || !content.trim()) return undefined;
    const handle = window.setTimeout(() => {
      void persistDraft(content, true);
    }, 10_000);
    return () => window.clearTimeout(handle);
  }, [content, dirty, persistDraft]);

  const handleSubmitFinal = async (): Promise<void> => {
    if (!content.trim()) return;
    setIsSubmitting(true);
    try {
      const attempt = await apiClientRequest<ApiSchemas['SubmissionAttemptDetailDto']>(
        `/sections/${sectionId}/assignments/${assignment.id}/submit-text`,
        {
          method: 'POST',
          body: { richTextContent: content },
        },
      );
      setDirty(false);
      await onWorkspaceRefresh();
      pushToast({
        title: `Attempt #${attempt.attemptNumber} Committed`,
        description: `SHA-256 receipt recorded (${toNullableString(attempt.sha256)?.slice(0, 12) ?? 'verified'}…).`,
        variant: 'success',
      });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Submission failed';
      pushToast({ title: 'Submit Attempt Failed', description: msg, variant: 'destructive' });
    } finally {
      setIsSubmitting(false);
    }
  };

  const attemptsUsed = workspace?.latestAttemptNumber ?? 0;
  const maxAttemptsReached = attemptsUsed >= assignment.maxAttempts;

  return (
    <div className="space-y-4" data-testid="richtext-submission-editor">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <span className="text-muted-foreground" data-testid="richtext-draft-status">
          {isSavingDraft
            ? 'Auto-saving draft…'
            : draftSavedAt
              ? `Draft auto-saved ${formatDateTime(draftSavedAt)} (does not consume attempts)`
              : 'Auto-saves every 10 seconds while typing'}
        </span>
        <Badge variant={maxAttemptsReached ? 'warning' : 'outline'}>
          Attempts Used: {attemptsUsed} / {assignment.maxAttempts}
        </Badge>
      </div>

      <textarea
        rows={6}
        value={content}
        onChange={(e) => {
          setContent(e.target.value);
          setDirty(true);
        }}
        placeholder="Write your Markdown / Rich-Text response here…"
        data-testid="richtext-editor-textarea"
        className="w-full rounded-xl border border-input bg-background p-3.5 text-sm font-mono focus:outline-none focus:ring-2 focus:ring-ring"
      />

      <div className="flex flex-wrap items-center justify-end gap-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={isSavingDraft || !content.trim()}
          data-testid="richtext-save-draft-btn"
          onClick={() => void persistDraft(content, false)}
        >
          <Save className="mr-1.5 h-3.5 w-3.5" />
          Save Draft
        </Button>
        <Button
          type="button"
          size="sm"
          disabled={isSubmitting || maxAttemptsReached || !content.trim()}
          data-testid="richtext-submit-final-btn"
          onClick={handleSubmitFinal}
        >
          <Send className="mr-1.5 h-3.5 w-3.5" />
          {isSubmitting
            ? 'Committing…'
            : maxAttemptsReached
              ? 'Max Attempts Reached'
              : `Submit Final Attempt #${attemptsUsed + 1}`}
        </Button>
      </div>

      {workspace && workspace.attempts.length > 0 && (
        <div className="space-y-2 rounded-xl border bg-slate-50 p-3.5" data-testid="richtext-attempts-list">
          <p className="text-xs font-semibold text-slate-900">
            Immutable Submission Receipts (SQLSTATE 55000 Protected)
          </p>
          {workspace.attempts.map((att) => {
            const digest = toNullableString(att.sha256);
            return (
              <div
                key={att.id}
                data-testid={`richtext-attempt-receipt-${att.attemptNumber}`}
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-white px-3 py-2 text-xs"
              >
                <div className="flex items-center gap-2">
                  <Badge variant="success">Attempt #{att.attemptNumber}</Badge>
                  <span className="font-mono text-[11px] text-slate-600">
                    SHA-256: {digest ? `${digest.slice(0, 16)}…` : '—'}
                  </span>
                  {att.checksumVerified && (
                    <ShieldCheck className="h-3.5 w-3.5 text-emerald-600" />
                  )}
                </div>
                <div className="text-[11px] text-muted-foreground">
                  {att.isLate ? `Late (-${att.latePenalty}%) • ` : 'On-time • '}
                  {formatDateTime(att.submittedAt)}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
