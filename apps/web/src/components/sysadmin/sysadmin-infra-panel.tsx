'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import {
  CheckCircle2,
  Database,
  GitBranch,
  HardDrive,
  RefreshCw,
  Server,
  UploadCloud,
  Wrench,
} from 'lucide-react';
import type { ApiSchemas } from '@smart-lms/shared/generated';
import { apiClientRequest, ClientApiError } from '@/lib/api-client';
import { formatBytes, formatDateTime } from '@/lib/utils';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { useToast } from '@/components/ui/toast-provider';

interface SysAdminInfraPanelProps {
  initialOverview: ApiSchemas['InfrastructureOverviewResponseDto'];
}

export function SysAdminInfraPanel({
  initialOverview,
}: SysAdminInfraPanelProps): React.ReactElement {
  const router = useRouter();
  const { pushToast } = useToast();
  const [overview, setOverview] = React.useState(initialOverview);
  const [triggeringBackup, setTriggeringBackup] = React.useState<boolean>(false);
  const [refreshing, setRefreshing] = React.useState<boolean>(false);
  const [lastBackup, setLastBackup] = React.useState<ApiSchemas['BackupTriggerResponseDto'] | null>(
    null,
  );
  const [backupJobStatus, setBackupJobStatus] =
    React.useState<ApiSchemas['BackupJobStatusResponseDto'] | null>(null);
  const [pollingBackup, setPollingBackup] = React.useState<boolean>(false);

  const pollBackupStatus = React.useCallback(async (jobId: string): Promise<void> => {
    setPollingBackup(true);
    try {
      const status = await apiClientRequest<ApiSchemas['BackupJobStatusResponseDto']>(
        `/sysadmin/backups/${encodeURIComponent(jobId)}`,
      );
      setBackupJobStatus(status);
    } catch {
      // Keep last known trigger status if transient poll fails
    } finally {
      setPollingBackup(false);
    }
  }, []);

  const handleRefresh = async (): Promise<void> => {
    setRefreshing(true);
    try {
      const latest = await apiClientRequest<ApiSchemas['InfrastructureOverviewResponseDto']>(
        '/sysadmin/infrastructure/overview',
      );
      setOverview(latest);
      router.refresh();
    } catch (err: unknown) {
      pushToast({
        title: 'Probe Failed',
        description: err instanceof ClientApiError ? err.message : 'Could not refresh status',
        variant: 'destructive',
      });
    } finally {
      setRefreshing(false);
    }
  };

  const handleTriggerBackup = async (): Promise<void> => {
    setTriggeringBackup(true);
    try {
      const res = await apiClientRequest<ApiSchemas['BackupTriggerResponseDto']>(
        '/sysadmin/backups/trigger',
        { method: 'POST', body: {} },
      );
      setLastBackup(res);
      setBackupJobStatus(null);
      pushToast({
        title: `Metadata Snapshot Backup ${res.status}`,
        description: `Job ${res.jobId} queued on ${res.queueName} -> ${res.bucket}/${res.objectKey}`,
        variant: 'success',
      });
      await pollBackupStatus(res.jobId);
      await handleRefresh();
    } catch (err: unknown) {
      pushToast({
        title: 'Backup Trigger Failed',
        description: err instanceof ClientApiError ? err.message : 'Could not trigger backup',
        variant: 'destructive',
      });
    } finally {
      setTriggeringBackup(false);
    }
  };

  return (
    <div className="space-y-6" data-testid="sysadmin-infra-overview">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">
            Infrastructure &amp; Backing Services Overview
          </h1>
          <p className="text-sm text-muted-foreground">
            Live readiness telemetry across PostgreSQL 16, Redis 7, MinIO S3, and Gitea. Last
            checked: {formatDateTime(overview.checkedAt)}
          </p>
        </div>

        <div className="flex items-center gap-2.5">
          <Button
            type="button"
            variant="outline"
            onClick={() => void handleRefresh()}
            disabled={refreshing}
          >
            <RefreshCw className="h-4 w-4" />
            Refresh Probes
          </Button>
          <Button
            type="button"
            onClick={() => void handleTriggerBackup()}
            disabled={triggeringBackup}
            data-testid="trigger-backup-btn"
          >
            <UploadCloud className="h-4 w-4" />
            {triggeringBackup ? 'Snapshotting...' : 'Trigger Snapshot Backup'}
          </Button>
        </div>
      </div>

      {overview.maintenance.enabled && (
        <div className="flex items-center justify-between rounded-xl border border-amber-300 bg-amber-50 p-4 text-amber-950">
          <div className="flex items-center gap-3">
            <Wrench className="h-5 w-5 text-amber-600" />
            <div className="text-sm">
              <strong>Emergency Maintenance Mode is ACTIVE:</strong>{' '}
              {overview.maintenance.reason ?? 'Non-SysAdmin routes are locked with HTTP 503.'}
            </div>
          </div>
          <Badge variant="warning">503 Lockout Active</Badge>
        </div>
      )}

      {lastBackup && (
        <div
          data-testid="backup-result-banner"
          className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs text-emerald-900"
        >
          <div>
            <CheckCircle2 className="mr-1.5 inline h-4 w-4 text-emerald-600" />
            Snapshot Backup <code>{lastBackup.backupId}</code> (
            <strong>{backupJobStatus?.status ?? lastBackup.status}</strong> • Job{' '}
            <code>{lastBackup.jobId}</code> on <code>{lastBackup.queueName}</code>) → MinIO{' '}
            <code>
              {backupJobStatus?.artifactKey ?? `${lastBackup.bucket}/${lastBackup.objectKey}`}
            </code>
            {(() => {
              const bytes = Number(backupJobStatus?.sizeBytes ?? lastBackup.sizeBytes ?? 0);
              return Number.isFinite(bytes) && bytes > 0 ? ` (${formatBytes(bytes)})` : '';
            })()}
            {backupJobStatus?.failedReason ? ` — Error: ${backupJobStatus.failedReason}` : ''}.
          </div>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={pollingBackup}
            data-testid="refresh-backup-status-btn"
            onClick={() => void pollBackupStatus(lastBackup.jobId)}
          >
            {pollingBackup ? 'Checking...' : 'Check Job Status'}
          </Button>
        </div>
      )}

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Card data-testid="infra-card-postgres">
          <CardHeader className="pb-2">
            <div className="flex items-center justify-between">
              <CardTitle className="flex items-center gap-2 text-sm font-semibold">
                <Database className="h-4 w-4 text-blue-600" />
                PostgreSQL 16
              </CardTitle>
              <Badge
                variant={overview.postgres.healthy ? 'success' : 'destructive'}
                data-testid="badge-postgres-health"
              >
                {overview.postgres.healthy ? 'Healthy' : 'Degraded'}
              </Badge>
            </div>
          </CardHeader>
          <CardContent className="space-y-1 text-xs text-muted-foreground">
            <p className="text-lg font-bold text-slate-900">{overview.postgres.latencyMs} ms</p>
            <p className="truncate">{overview.postgres.version}</p>
            <p>SQLSTATE 55000 Triggers Active</p>
          </CardContent>
        </Card>

        <Card data-testid="infra-card-redis">
          <CardHeader className="pb-2">
            <div className="flex items-center justify-between">
              <CardTitle className="flex items-center gap-2 text-sm font-semibold">
                <Server className="h-4 w-4 text-rose-600" />
                Redis 7 Cache &amp; Broker
              </CardTitle>
              <Badge
                variant={overview.redis.healthy ? 'success' : 'destructive'}
                data-testid="badge-redis-health"
              >
                {overview.redis.healthy ? 'Healthy' : 'Degraded'}
              </Badge>
            </div>
          </CardHeader>
          <CardContent className="space-y-1 text-xs text-muted-foreground">
            <p className="text-lg font-bold text-slate-900">{overview.redis.usedMemoryHuman}</p>
            <p>Latency: {overview.redis.latencyMs} ms</p>
            <p>Connected Clients: {overview.redis.connectedClients}</p>
          </CardContent>
        </Card>

        <Card data-testid="infra-card-minio">
          <CardHeader className="pb-2">
            <div className="flex items-center justify-between">
              <CardTitle className="flex items-center gap-2 text-sm font-semibold">
                <HardDrive className="h-4 w-4 text-amber-600" />
                MinIO Object Storage
              </CardTitle>
              <Badge
                variant={overview.minio.healthy ? 'success' : 'destructive'}
                data-testid="badge-minio-health"
              >
                {overview.minio.healthy ? 'Healthy' : 'Degraded'}
              </Badge>
            </div>
          </CardHeader>
          <CardContent className="space-y-1 text-xs text-muted-foreground">
            <p className="text-lg font-bold text-slate-900">
              {overview.minio.buckets.length} Buckets
            </p>
            <p className="truncate">{overview.minio.endpoint}</p>
            <p>Pre-Signed S3 Pipeline Ready</p>
          </CardContent>
        </Card>

        <Card data-testid="infra-card-gitea">
          <CardHeader className="pb-2">
            <div className="flex items-center justify-between">
              <CardTitle className="flex items-center gap-2 text-sm font-semibold">
                <GitBranch className="h-4 w-4 text-emerald-600" />
                Gitea Git Engine
              </CardTitle>
              <Badge
                variant={overview.gitea.healthy ? 'success' : 'destructive'}
                data-testid="badge-gitea-health"
              >
                {overview.gitea.healthy ? 'Healthy' : 'Degraded'}
              </Badge>
            </div>
          </CardHeader>
          <CardContent className="space-y-1 text-xs text-muted-foreground">
            <p className="text-lg font-bold text-slate-900">
              v{overview.gitea.version ?? '1.22'}
            </p>
            <p className="truncate">{overview.gitea.url}</p>
            <p>HMAC-SHA256 Webhooks Ready</p>
          </CardContent>
        </Card>
      </div>

      <Card data-testid="minio-buckets-table-card">
        <CardHeader>
          <CardTitle>MinIO S3 Bucket Segmentation Matrix</CardTitle>
          <CardDescription>
            Private isolated buckets enforcing pre-signed PUT/GET policies and SHA-256 verification.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Bucket Name</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Objects Stored</TableHead>
                <TableHead>Total Volume</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {overview.minio.buckets.map((bucket) => (
                <TableRow key={bucket.name} data-testid={`minio-bucket-row-${bucket.name}`}>
                  <TableCell className="font-mono text-xs font-semibold">{bucket.name}</TableCell>
                  <TableCell>
                    <Badge variant={bucket.exists ? 'success' : 'destructive'}>
                      {bucket.exists ? 'Provisioned' : 'Missing'}
                    </Badge>
                  </TableCell>
                  <TableCell>{bucket.objectCount}</TableCell>
                  <TableCell>{formatBytes(bucket.totalBytes)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </div>
  );
}
