'use client';

import * as React from 'react';
import { Copy, GitBranch, RefreshCw, Terminal } from 'lucide-react';
import type { ApiSchemas } from '@smart-lms/shared/generated';
import { apiClientRequest } from '@/lib/api-client';
import { toNullableNumber, toNullableString } from '@/lib/curriculum-helpers';
import { formatDateTime } from '@/lib/utils';
import { useToast } from '@/components/ui/toast-provider';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';

export interface GiteaWorkspacePanelProps {
  sectionId: string;
  assignment: ApiSchemas['AssignmentResponseDto'];
  workspace: ApiSchemas['FullSubmissionWorkspaceDto'] | null;
  onWorkspaceRefresh: () => Promise<void>;
}

export function GiteaWorkspacePanel({
  sectionId,
  assignment,
  workspace,
  onWorkspaceRefresh,
}: GiteaWorkspacePanelProps): React.ReactElement {
  const { pushToast } = useToast();
  const [isProvisioning, setIsProvisioning] = React.useState<boolean>(false);
  const [isRefreshing, setIsRefreshing] = React.useState<boolean>(false);
  const [provisionedInfo, setProvisionedInfo] =
    React.useState<ApiSchemas['ProvisionGiteaWorkspaceResponseDto'] | null>(null);

  const cloneUrl =
    provisionedInfo?.cloneUrl ?? toNullableString(workspace?.giteaCloneUrl);
  const repoOwner =
    provisionedInfo?.repoOwner ?? toNullableString(workspace?.giteaRepoOwner);
  const repoName =
    provisionedInfo?.repoName ?? toNullableString(workspace?.giteaRepoName);

  const handleProvision = async (): Promise<void> => {
    setIsProvisioning(true);
    try {
      const res = await apiClientRequest<ApiSchemas['ProvisionGiteaWorkspaceResponseDto']>(
        `/sections/${sectionId}/assignments/${assignment.id}/gitea/provision`,
        {
          method: 'POST',
          body: {},
        },
      );
      setProvisionedInfo(res);
      await onWorkspaceRefresh();
      pushToast({
        title: 'Private Gitea Workspace Provisioned',
        description: `${res.repoOwner}/${res.repoName} ready with HMAC push webhook.`,
        variant: 'success',
      });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Unable to provision Gitea repository';
      pushToast({ title: 'Provision Failed', description: msg, variant: 'destructive' });
    } finally {
      setIsProvisioning(false);
    }
  };

  const handleRefresh = async (): Promise<void> => {
    setIsRefreshing(true);
    try {
      await onWorkspaceRefresh();
    } finally {
      setIsRefreshing(false);
    }
  };

  return (
    <div className="space-y-4" data-testid="gitea-workspace-panel">
      {!cloneUrl ? (
        <div className="rounded-xl border bg-slate-50 p-5 text-center space-y-3">
          <GitBranch className="mx-auto h-8 w-8 text-primary" />
          <div>
            <p className="text-sm font-semibold text-slate-900">
              Dedicated Private Git Repository &amp; Sandboxed Auto-Grader
            </p>
            <p className="text-xs text-muted-foreground">
              Starter Template:{' '}
              <code>
                {toNullableString(assignment.giteaTemplateOwner) ?? 'lms-templates'}/
                {toNullableString(assignment.giteaTemplateRepo) ?? 'cs301-starter'}
              </code>
            </p>
          </div>
          <Button
            type="button"
            disabled={isProvisioning}
            data-testid="provision-gitea-workspace-btn"
            onClick={handleProvision}
          >
            <GitBranch className="mr-1.5 h-4 w-4" />
            {isProvisioning ? 'Provisioning Repository…' : 'Provision Git Workspace'}
          </Button>
        </div>
      ) : (
        <div className="rounded-xl border bg-slate-950 p-4 text-slate-100 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <GitBranch className="h-4 w-4 text-emerald-400" />
              <span className="text-sm font-semibold">
                {repoOwner}/{repoName}
              </span>
              <Badge variant="success">PROVISIONED</Badge>
            </div>
            <Button
              type="button"
              size="sm"
              variant="secondary"
              disabled={isRefreshing}
              data-testid="refresh-gitea-status-btn"
              onClick={handleRefresh}
            >
              <RefreshCw className="mr-1.5 h-3.5 w-3.5" />
              {isRefreshing ? 'Refreshing…' : 'Refresh Auto-Grader'}
            </Button>
          </div>

          <div className="flex items-center justify-between gap-2 rounded-lg bg-slate-900 px-3 py-2 font-mono text-xs">
            <span className="truncate" data-testid="gitea-clone-url">
              git clone {cloneUrl}
            </span>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="text-slate-200 hover:text-white"
              onClick={() => {
                void navigator.clipboard?.writeText(`git clone ${cloneUrl}`);
                pushToast({ title: 'Clone command copied', variant: 'success' });
              }}
            >
              <Copy className="h-3.5 w-3.5" />
            </Button>
          </div>
          <p className="text-[11px] text-slate-400">
            Every <code>git push</code> triggers an HMAC-SHA256 verified webhook and runs the
            sandboxed BullMQ test runner automatically.
          </p>
        </div>
      )}

      {workspace && workspace.attempts.length > 0 && (
        <div className="space-y-2.5 rounded-xl border bg-slate-50 p-3.5" data-testid="gitea-attempts-list">
          <div className="flex items-center justify-between">
            <p className="text-xs font-semibold text-slate-900">
              Git Push Attempts &amp; Auto-Grader Verdicts
            </p>
            {toNullableNumber(workspace.finalScore) !== null && (
              <Badge variant="success" data-testid="gitea-final-score-badge">
                Final Score: {toNullableNumber(workspace.finalScore)} / {assignment.maxScore}
              </Badge>
            )}
          </div>

          {workspace.attempts.map((att) => {
            const commitSha = toNullableString(att.giteaCommitSha);
            const autoScore = toNullableNumber(att.autogradeScore);
            const logObj =
              att.autogradeLogJson && typeof att.autogradeLogJson === 'object'
                ? (att.autogradeLogJson as Record<string, unknown>)
                : null;
            const stdoutExcerpt =
              logObj && typeof logObj.stdout === 'string' ? logObj.stdout : null;
            const stderrExcerpt =
              logObj && typeof logObj.stderr === 'string' ? logObj.stderr : null;

            return (
              <div
                key={att.id}
                data-testid={`gitea-attempt-card-${att.attemptNumber}`}
                className="rounded-lg border bg-white p-3 space-y-2 text-xs"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Badge variant="outline">Attempt #{att.attemptNumber}</Badge>
                    <code className="rounded bg-slate-100 px-1.5 py-0.5 text-[11px]">
                      {commitSha ? commitSha.slice(0, 10) : 'HEAD'}
                    </code>
                    <Badge
                      variant={
                        att.autogradeStatus === 'PASSED'
                          ? 'success'
                          : att.autogradeStatus === 'FAILED' ||
                              att.autogradeStatus === 'SYSTEM_ERROR'
                            ? 'destructive'
                            : 'secondary'
                      }
                      data-testid={`gitea-autograde-status-${att.attemptNumber}`}
                    >
                      {att.autogradeStatus}
                    </Badge>
                    {autoScore !== null && (
                      <span className="font-semibold text-slate-900">
                        Score: {autoScore} pts
                      </span>
                    )}
                  </div>
                  <span className="text-[11px] text-muted-foreground">
                    {formatDateTime(att.submittedAt)}
                  </span>
                </div>

                {(stdoutExcerpt || stderrExcerpt) && (
                  <pre className="max-h-32 overflow-auto rounded bg-slate-950 p-2.5 text-[11px] text-emerald-300 font-mono">
                    <Terminal className="mr-1 inline h-3 w-3" />
                    {stdoutExcerpt ?? ''}
                    {stderrExcerpt ? `\n${stderrExcerpt}` : ''}
                  </pre>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
