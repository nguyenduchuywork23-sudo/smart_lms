'use client';

import * as React from 'react';
import { Activity, AlertCircle, RefreshCw, RotateCcw } from 'lucide-react';
import type { ApiSchemas } from '@smart-lms/shared/generated';
import { apiClientRequest, ClientApiError } from '@/lib/api-client';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { useToast } from '@/components/ui/toast-provider';

interface SysAdminQueuesPanelProps {
  initialQueues: ApiSchemas['BullQueueStatsItemDto'][];
}

export function SysAdminQueuesPanel({
  initialQueues,
}: SysAdminQueuesPanelProps): React.ReactElement {
  const { pushToast } = useToast();
  const [queues, setQueues] = React.useState(initialQueues);
  const [busyKey, setBusyKey] = React.useState<string | null>(null);

  const refreshQueues = async (): Promise<void> => {
    setBusyKey('refresh');
    try {
      const data = await apiClientRequest<ApiSchemas['BullQueueStatsItemDto'][]>(
        '/sysadmin/queues',
      );
      setQueues(data);
    } catch (err: unknown) {
      pushToast({
        title: 'Queue Telemetry Error',
        description: err instanceof ClientApiError ? err.message : 'Unable to fetch BullMQ stats',
        variant: 'destructive',
      });
    } finally {
      setBusyKey(null);
    }
  };

  const handleRetryJob = async (queueName: string, jobId: string): Promise<void> => {
    const key = `${queueName}:${jobId}`;
    setBusyKey(key);
    try {
      await apiClientRequest(`/sysadmin/queues/${queueName}/jobs/${jobId}/retry`, {
        method: 'POST',
        body: {},
      });
      pushToast({
        title: 'BullMQ Job Re-Queued',
        description: `Job ${jobId} in ${queueName} moved out of failed state and logged to AuditLog.`,
        variant: 'success',
      });
      await refreshQueues();
    } catch (err: unknown) {
      pushToast({
        title: 'Retry Failed',
        description: err instanceof ClientApiError ? err.message : 'Could not retry job',
        variant: 'destructive',
      });
    } finally {
      setBusyKey(null);
    }
  };

  return (
    <div className="space-y-6" data-testid="sysadmin-queues-panel">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">
            BullMQ 5-Queue Asynchronous Telemetry
          </h1>
          <p className="text-sm text-muted-foreground">
            Monitor isolated Redis db-1 background workers and recover failed jobs with full audit
            traceability.
          </p>
        </div>
        <Button
          type="button"
          variant="outline"
          disabled={busyKey === 'refresh'}
          onClick={() => void refreshQueues()}
        >
          <RefreshCw className="h-4 w-4" />
          Refresh Telemetry
        </Button>
      </div>

      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {queues.map((q) => (
          <Card key={q.queueName} data-testid={`queue-card-${q.queueName}`}>
            <CardHeader className="pb-3">
              <div className="flex items-center justify-between">
                <CardTitle className="flex items-center gap-2 font-mono text-sm">
                  <Activity className="h-4 w-4 text-primary" />
                  {q.queueName}
                </CardTitle>
                <Badge variant={q.failed > 0 ? 'destructive' : 'success'}>
                  {q.paused ? 'Paused' : q.failed > 0 ? `${q.failed} Failed` : 'Active'}
                </Badge>
              </div>
              <CardDescription>Redis DB 1 • BullMQ Consumer</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="grid grid-cols-5 gap-2 rounded-lg bg-slate-50 p-2.5 text-center text-xs">
                <div>
                  <p className="font-bold text-slate-900">{q.waiting}</p>
                  <p className="text-[10px] text-muted-foreground">Wait</p>
                </div>
                <div>
                  <p className="font-bold text-blue-600">{q.active}</p>
                  <p className="text-[10px] text-muted-foreground">Active</p>
                </div>
                <div>
                  <p className="font-bold text-emerald-600">{q.completed}</p>
                  <p className="text-[10px] text-muted-foreground">Done</p>
                </div>
                <div>
                  <p className="font-bold text-red-600">{q.failed}</p>
                  <p className="text-[10px] text-muted-foreground">Failed</p>
                </div>
                <div>
                  <p className="font-bold text-amber-600">{q.delayed}</p>
                  <p className="text-[10px] text-muted-foreground">Delay</p>
                </div>
              </div>

              {q.failedJobs.length > 0 ? (
                <div className="space-y-2">
                  <p className="text-xs font-semibold text-red-700">Failed Job Excerpts</p>
                  {q.failedJobs.map((fj) => (
                    <div
                      key={fj.id}
                      data-testid={`failed-job-${fj.id}`}
                      className="space-y-2 rounded-lg border border-red-200 bg-red-50/70 p-3 text-xs"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono font-semibold text-red-950">
                          #{fj.id} ({fj.name})
                        </span>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          disabled={busyKey === `${q.queueName}:${fj.id}`}
                          onClick={() => void handleRetryJob(q.queueName, fj.id)}
                          data-testid={`retry-job-${fj.id}-btn`}
                        >
                          <RotateCcw className="h-3 w-3" />
                          Retry Job
                        </Button>
                      </div>
                      <p className="text-red-800">
                        <AlertCircle className="mr-1 inline h-3.5 w-3.5" />
                        {fj.failedReason}
                      </p>
                      {fj.stacktraceExcerpt && (
                        <pre className="max-h-24 overflow-auto rounded bg-slate-900 p-2 font-mono text-[10px] text-slate-200">
                          {fj.stacktraceExcerpt}
                        </pre>
                      )}
                    </div>
                  ))}
                </div>
              ) : (
                <p className="text-xs text-muted-foreground">Zero failed jobs in queue.</p>
              )}
            </CardContent>
          </Card>
        ))}
      </div>
    </div>
  );
}
