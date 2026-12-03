'use client';

import * as React from 'react';
import { Award, CheckCircle2, MessageSquare, Pin, Reply, Send } from 'lucide-react';
import type { ApiSchemas } from '@smart-lms/shared/generated';
import { apiClientRequest } from '@/lib/api-client';
import { toNullableString } from '@/lib/curriculum-helpers';
import { formatDateTime } from '@/lib/utils';
import { useToast } from '@/components/ui/toast-provider';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';

export interface ContextualForumPanelProps {
  sectionId: string;
  lessonId?: string;
  assignmentId?: string;
  canModerate: boolean;
  contextLabel?: string;
}

export function ContextualForumPanel({
  sectionId,
  lessonId,
  assignmentId,
  canModerate,
  contextLabel = 'Section Discussion',
}: ContextualForumPanelProps): React.ReactElement {
  const { pushToast } = useToast();
  const [threads, setThreads] = React.useState<ApiSchemas['ContextualThreadNodeDto'][]>([]);
  const [title, setTitle] = React.useState('');
  const [bodyMarkdown, setBodyMarkdown] = React.useState('');
  const [replyDrafts, setReplyDrafts] = React.useState<Record<string, string>>({});
  const [isPosting, setIsPosting] = React.useState(false);

  const loadThreads = React.useCallback(async (): Promise<void> => {
    const params = new URLSearchParams();
    if (lessonId) params.set('lessonId', lessonId);
    if (assignmentId) params.set('assignmentId', assignmentId);
    const qs = params.toString();
    const list = await apiClientRequest<ApiSchemas['ContextualThreadNodeDto'][]>(
      `/sections/${sectionId}/threads${qs ? `?${qs}` : ''}`,
    );
    setThreads(list);
  }, [assignmentId, lessonId, sectionId]);

  React.useEffect(() => {
    void loadThreads();
  }, [loadThreads]);

  const handleCreateQuestion = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    if (!bodyMarkdown.trim()) return;
    setIsPosting(true);
    try {
      await apiClientRequest<ApiSchemas['ContextualThreadNodeDto']>(
        `/sections/${sectionId}/threads`,
        {
          method: 'POST',
          body: {
            ...(lessonId ? { lessonId } : {}),
            ...(assignmentId ? { assignmentId } : {}),
            ...(title.trim() ? { title: title.trim() } : {}),
            bodyMarkdown: bodyMarkdown.trim(),
          },
        },
      );
      setTitle('');
      setBodyMarkdown('');
      await loadThreads();
      pushToast({ title: 'Question Posted', variant: 'success' });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Unable to post thread';
      pushToast({ title: 'Forum Error', description: msg, variant: 'destructive' });
    } finally {
      setIsPosting(false);
    }
  };

  const handleReply = async (parentId: string): Promise<void> => {
    const text = replyDrafts[parentId]?.trim();
    if (!text) return;
    try {
      await apiClientRequest<ApiSchemas['ContextualThreadNodeDto']>(
        `/sections/${sectionId}/threads`,
        {
          method: 'POST',
          body: {
            parentId,
            ...(lessonId ? { lessonId } : {}),
            ...(assignmentId ? { assignmentId } : {}),
            bodyMarkdown: text,
          },
        },
      );
      setReplyDrafts((prev) => ({ ...prev, [parentId]: '' }));
      await loadThreads();
      pushToast({ title: 'Reply Posted', variant: 'success' });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Unable to post reply';
      pushToast({ title: 'Reply Error', description: msg, variant: 'destructive' });
    }
  };

  const handleModerate = async (
    threadId: string,
    patch: { isInstructorEndorsed?: boolean; isResolved?: boolean; isPinned?: boolean },
  ): Promise<void> => {
    try {
      await apiClientRequest<ApiSchemas['ContextualThreadNodeDto']>(
        `/sections/${sectionId}/threads/${threadId}/moderate`,
        {
          method: 'PATCH',
          body: patch,
        },
      );
      await loadThreads();
      pushToast({ title: 'Thread Moderation Updated', variant: 'success' });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Moderation failed';
      pushToast({ title: 'Moderation Error', description: msg, variant: 'destructive' });
    }
  };

  return (
    <div className="space-y-4 rounded-xl border bg-card p-4" data-testid="contextual-forum-panel">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <MessageSquare className="h-4 w-4 text-primary" />
          <h4 className="text-sm font-semibold text-slate-900">
            Contextual Q&amp;A — {contextLabel}
          </h4>
        </div>
        <Badge variant="outline">{threads.length} Threads</Badge>
      </div>

      <form onSubmit={handleCreateQuestion} className="space-y-2 rounded-lg border bg-slate-50 p-3">
        <Input
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="Question title (e.g., Clarification on Raft Term Increment)"
          data-testid="forum-question-title-input"
          className="bg-white text-xs"
        />
        <div className="flex gap-2">
          <Input
            value={bodyMarkdown}
            onChange={(e) => setBodyMarkdown(e.target.value)}
            placeholder="Ask a contextual question or share technical insight…"
            data-testid="forum-question-body-input"
            className="bg-white text-xs"
          />
          <Button
            type="submit"
            size="sm"
            disabled={isPosting || !bodyMarkdown.trim()}
            data-testid="forum-post-question-btn"
          >
            <Send className="mr-1 h-3.5 w-3.5" />
            Post
          </Button>
        </div>
      </form>

      {threads.length === 0 ? (
        <p className="py-3 text-center text-xs text-muted-foreground">
          No questions posted in this context yet.
        </p>
      ) : (
        <div className="space-y-3">
          {threads.map((t) => {
            const threadTitle = toNullableString(t.title);
            return (
              <div
                key={t.id}
                data-testid={`forum-thread-card-${t.id}`}
                className="rounded-lg border bg-white p-3 space-y-2 text-xs"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    {threadTitle && (
                      <p className="font-semibold text-slate-900">{threadTitle}</p>
                    )}
                    <p className="text-slate-700 mt-0.5">{t.bodyMarkdown}</p>
                    <p className="text-[11px] text-muted-foreground mt-1">
                      {t.author.fullName} ({t.author.role}) • {formatDateTime(t.createdAt)}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {t.isPinned && (
                      <Badge variant="secondary" data-testid={`thread-pinned-badge-${t.id}`}>
                        <Pin className="mr-1 h-3 w-3" />
                        Pinned
                      </Badge>
                    )}
                    {t.isResolved && (
                      <Badge variant="success" data-testid={`thread-resolved-badge-${t.id}`}>
                        <CheckCircle2 className="mr-1 h-3 w-3" />
                        Resolved
                      </Badge>
                    )}
                    {t.isInstructorEndorsed && (
                      <Badge variant="success" data-testid={`thread-endorsed-badge-${t.id}`}>
                        <Award className="mr-1 h-3 w-3" />
                        Instructor Endorsed
                      </Badge>
                    )}
                  </div>
                </div>

                {canModerate && (
                  <div className="flex flex-wrap gap-1.5 border-t pt-2">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="h-7 text-[11px]"
                      data-testid={`forum-pin-btn-${t.id}`}
                      onClick={() => void handleModerate(t.id, { isPinned: !t.isPinned })}
                    >
                      {t.isPinned ? 'Unpin' : 'Pin'}
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="h-7 text-[11px]"
                      data-testid={`forum-resolve-btn-${t.id}`}
                      onClick={() => void handleModerate(t.id, { isResolved: !t.isResolved })}
                    >
                      {t.isResolved ? 'Reopen' : 'Mark Resolved'}
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="h-7 text-[11px]"
                      data-testid={`forum-endorse-btn-${t.id}`}
                      onClick={() =>
                        void handleModerate(t.id, {
                          isInstructorEndorsed: !t.isInstructorEndorsed,
                        })
                      }
                    >
                      {t.isInstructorEndorsed ? 'Remove Endorsement' : 'Endorse'}
                    </Button>
                  </div>
                )}

                {t.replies.length > 0 && (
                  <div className="ml-4 space-y-1.5 border-l-2 border-slate-200 pl-3 pt-1">
                    {t.replies.map((rep) => (
                      <div key={rep.id} className="rounded bg-slate-50 p-2">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-medium text-slate-900">
                            {rep.author.fullName} ({rep.author.role})
                          </span>
                          <div className="flex items-center gap-1">
                            {rep.isInstructorEndorsed && (
                              <Badge variant="success">Endorsed</Badge>
                            )}
                            {canModerate && (
                              <button
                                type="button"
                                className="text-[11px] text-primary hover:underline"
                                onClick={() =>
                                  void handleModerate(rep.id, {
                                    isInstructorEndorsed: !rep.isInstructorEndorsed,
                                  })
                                }
                              >
                                {rep.isInstructorEndorsed ? 'Unendorse' : 'Endorse Answer'}
                              </button>
                            )}
                          </div>
                        </div>
                        <p className="text-slate-700 mt-0.5">{rep.bodyMarkdown}</p>
                      </div>
                    ))}
                  </div>
                )}

                <div className="flex gap-2 pt-1">
                  <Input
                    value={replyDrafts[t.id] ?? ''}
                    onChange={(e) =>
                      setReplyDrafts((prev) => ({ ...prev, [t.id]: e.target.value }))
                    }
                    placeholder="Write a reply…"
                    data-testid={`forum-reply-input-${t.id}`}
                    className="h-8 text-xs"
                  />
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    className="h-8"
                    data-testid={`forum-reply-submit-${t.id}`}
                    onClick={() => void handleReply(t.id)}
                  >
                    <Reply className="mr-1 h-3 w-3" />
                    Reply
                  </Button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
