'use client';

import * as React from 'react';
import { Download, Eye, Filter, ShieldAlert } from 'lucide-react';
import { GlobalRole } from '@smart-lms/shared';
import type { ApiSchemas } from '@smart-lms/shared/generated';
import { apiClientRequest, ClientApiError, getPublicApiBaseUrl } from '@/lib/api-client';
import { formatDateTime } from '@/lib/utils';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  SheetContent,
} from '@/components/ui/dialog';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { useToast } from '@/components/ui/toast-provider';

interface SysAdminAuditPanelProps {
  initialData: ApiSchemas['PaginatedAuditLogsResponseDto'];
}

function computeChangedKeys(beforeVal: unknown, afterVal: unknown): string[] {
  const beforeObj =
    beforeVal !== null && typeof beforeVal === 'object' && !Array.isArray(beforeVal)
      ? (beforeVal as Record<string, unknown>)
      : {};
  const afterObj =
    afterVal !== null && typeof afterVal === 'object' && !Array.isArray(afterVal)
      ? (afterVal as Record<string, unknown>)
      : {};
  const allKeys = Array.from(new Set([...Object.keys(beforeObj), ...Object.keys(afterObj)]));
  return allKeys.filter(
    (k) => JSON.stringify(beforeObj[k] ?? null) !== JSON.stringify(afterObj[k] ?? null),
  );
}

export function SysAdminAuditPanel({
  initialData,
}: SysAdminAuditPanelProps): React.ReactElement {
  const { pushToast } = useToast();
  const [logsPage, setLogsPage] = React.useState(initialData);
  const [actionFilter, setActionFilter] = React.useState<string>('');
  const [roleFilter, setRoleFilter] = React.useState<string>('');
  const [entityFilter, setEntityFilter] = React.useState<string>('');
  const [ipFilter, setIpFilter] = React.useState<string>('');
  const [loading, setLoading] = React.useState<boolean>(false);
  const [selectedRecord, setSelectedRecord] = React.useState<ApiSchemas['AuditLogItemDto'] | null>(
    null,
  );

  const buildFilterQueryString = (extra?: Record<string, string>): string => {
    const params = new URLSearchParams();
    if (actionFilter.trim()) params.set('action', actionFilter.trim());
    if (roleFilter.trim()) params.set('actorRole', roleFilter.trim());
    if (entityFilter.trim()) params.set('targetEntity', entityFilter.trim());
    if (ipFilter.trim()) params.set('ipAddress', ipFilter.trim());
    if (extra) {
      for (const [k, v] of Object.entries(extra)) {
        params.set(k, v);
      }
    }
    return params.toString();
  };

  const handleSearch = async (page = 1): Promise<void> => {
    setLoading(true);
    try {
      const qs = buildFilterQueryString({ page: String(page), limit: '25' });
      const res = await apiClientRequest<ApiSchemas['PaginatedAuditLogsResponseDto']>(
        `/sysadmin/audit-logs?${qs}`,
      );
      setLogsPage(res);
    } catch (err: unknown) {
      pushToast({
        title: 'Audit Query Failed',
        description: err instanceof ClientApiError ? err.message : 'Unable to query AuditLog',
        variant: 'destructive',
      });
    } finally {
      setLoading(false);
    }
  };

  const handleExport = async (format: 'csv' | 'json'): Promise<void> => {
    try {
      const qs = buildFilterQueryString({ format });
      const res = await fetch(`${getPublicApiBaseUrl()}/sysadmin/audit-logs/export?${qs}`, {
        credentials: 'include',
      });
      if (!res.ok) {
        throw new Error(`Export returned ${res.status}`);
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `smart-lms-audit-logs.${format}`;
      a.click();
      URL.revokeObjectURL(url);
      pushToast({
        title: `Audit Trail Exported (${format.toUpperCase()})`,
        variant: 'success',
      });
    } catch {
      pushToast({
        title: 'Export Failed',
        description: 'Could not download compliance audit export.',
        variant: 'destructive',
      });
    }
  };

  const changedKeys = selectedRecord
    ? computeChangedKeys(selectedRecord.beforeJson, selectedRecord.afterJson)
    : [];

  return (
    <div className="space-y-6" data-testid="sysadmin-audit-explorer">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">
            Immutable AuditLog Forensics Explorer
          </h1>
          <p className="text-sm text-muted-foreground">
            Protected by PostgreSQL trigger <code>prevent_audit_log_mutation</code> (SQLSTATE{' '}
            <code>55000</code>). Zero update or delete operations exist.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => void handleExport('csv')}
            data-testid="audit-export-csv-btn"
          >
            <Download className="h-3.5 w-3.5" />
            Export CSV
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => void handleExport('json')}
            data-testid="audit-export-json-btn"
          >
            <Download className="h-3.5 w-3.5" />
            Export JSON
          </Button>
        </div>
      </div>

      <Card>
        <CardHeader className="pb-4">
          <CardTitle className="flex items-center gap-2 text-base">
            <Filter className="h-4 w-4 text-primary" />
            Multi-Attribute Forensics Filter
          </CardTitle>
        </CardHeader>
        <CardContent>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void handleSearch(1);
            }}
            className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5"
          >
            <div className="space-y-1">
              <Label htmlFor="audit-action-input" className="text-xs">
                Action Code
              </Label>
              <Input
                id="audit-action-input"
                placeholder="e.g. SYSADMIN_SETTING_UPDATED"
                value={actionFilter}
                onChange={(e) => setActionFilter(e.target.value)}
                data-testid="audit-filter-action-input"
              />
            </div>

            <div className="space-y-1">
              <Label htmlFor="audit-role-select" className="text-xs">
                Actor Role
              </Label>
              <select
                id="audit-role-select"
                value={roleFilter}
                onChange={(e) => setRoleFilter(e.target.value)}
                data-testid="audit-filter-role-select"
                className="flex h-9 w-full rounded-md border border-input bg-card px-3 text-sm"
              >
                <option value="">All Roles</option>
                <option value={GlobalRole.SYSADMIN}>SYSADMIN</option>
                <option value={GlobalRole.ADMIN}>ADMIN</option>
                <option value={GlobalRole.TEACHER}>TEACHER</option>
                <option value={GlobalRole.STUDENT}>STUDENT</option>
              </select>
            </div>

            <div className="space-y-1">
              <Label htmlFor="audit-entity-input" className="text-xs">
                Target Entity
              </Label>
              <Input
                id="audit-entity-input"
                placeholder="e.g. SystemSetting, User"
                value={entityFilter}
                onChange={(e) => setEntityFilter(e.target.value)}
                data-testid="audit-filter-entity-input"
              />
            </div>

            <div className="space-y-1">
              <Label htmlFor="audit-ip-input" className="text-xs">
                IP Address
              </Label>
              <Input
                id="audit-ip-input"
                placeholder="e.g. 127.0.0.1"
                value={ipFilter}
                onChange={(e) => setIpFilter(e.target.value)}
              />
            </div>

            <div className="flex items-end gap-2">
              <Button
                type="submit"
                disabled={loading}
                className="flex-1"
                data-testid="audit-filter-submit-btn"
              >
                {loading ? 'Filtering...' : 'Apply Filter'}
              </Button>
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  setActionFilter('');
                  setRoleFilter('');
                  setEntityFilter('');
                  setIpFilter('');
                  setLogsPage(initialData);
                }}
              >
                Reset
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center justify-between">
            <span>Audit Trail Records ({logsPage.total})</span>
            <Badge variant="outline" className="gap-1">
              <ShieldAlert className="h-3.5 w-3.5 text-emerald-600" />
              Append-Only Verified
            </Badge>
          </CardTitle>
          <CardDescription>
            Page {logsPage.page} of {Math.max(1, logsPage.totalPages)}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Timestamp</TableHead>
                <TableHead>Actor</TableHead>
                <TableHead>Action</TableHead>
                <TableHead>Target</TableHead>
                <TableHead>IP</TableHead>
                <TableHead className="text-right">Forensics</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {logsPage.items.map((row) => (
                <TableRow key={row.id} data-testid={`audit-log-row-${row.action}`}>
                  <TableCell className="whitespace-nowrap text-xs">
                    {formatDateTime(row.createdAt)}
                  </TableCell>
                  <TableCell>
                    <div className="flex items-center gap-1.5">
                      <Badge variant="secondary">{row.actorRole}</Badge>
                      <span className="text-xs text-slate-700">{row.actorEmail ?? 'System'}</span>
                    </div>
                  </TableCell>
                  <TableCell>
                    <code className="rounded bg-slate-100 px-2 py-0.5 font-mono text-xs font-semibold text-slate-900">
                      {row.action}
                    </code>
                  </TableCell>
                  <TableCell className="text-xs">
                    <span className="font-medium">{row.targetEntity}</span>
                    {row.targetId && (
                      <span className="ml-1 font-mono text-muted-foreground">
                        ({row.targetId.slice(0, 24)})
                      </span>
                    )}
                  </TableCell>
                  <TableCell className="font-mono text-xs">{row.ipAddress ?? '—'}</TableCell>
                  <TableCell className="text-right">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => setSelectedRecord(row)}
                      data-testid="audit-inspect-diff-btn"
                    >
                      <Eye className="h-3.5 w-3.5" />
                      Inspect Diff
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>

          <div className="flex items-center justify-end gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={logsPage.page <= 1 || loading}
              onClick={() => void handleSearch(logsPage.page - 1)}
            >
              Previous
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={logsPage.page >= logsPage.totalPages || loading}
              onClick={() => void handleSearch(logsPage.page + 1)}
            >
              Next
            </Button>
          </div>
        </CardContent>
      </Card>

      <Dialog
        open={selectedRecord !== null}
        onOpenChange={(open) => !open && setSelectedRecord(null)}
      >
        <SheetContent data-testid="audit-diff-sheet">
          <DialogHeader>
            <DialogTitle className="font-mono text-base">
              {selectedRecord?.action}
            </DialogTitle>
            <DialogDescription>
              Record ID: {selectedRecord?.id} • {formatDateTime(selectedRecord?.createdAt)}
            </DialogDescription>
          </DialogHeader>

          {selectedRecord && (
            <div className="space-y-4 text-xs">
              <div className="grid grid-cols-2 gap-2 rounded-lg border bg-slate-50 p-3">
                <div>
                  <span className="text-muted-foreground">Actor:</span>{' '}
                  <strong>
                    {selectedRecord.actorEmail ?? 'System'} ({selectedRecord.actorRole})
                  </strong>
                </div>
                <div>
                  <span className="text-muted-foreground">Target:</span>{' '}
                  <strong>
                    {selectedRecord.targetEntity} / {selectedRecord.targetId ?? '—'}
                  </strong>
                </div>
              </div>

              {changedKeys.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="font-semibold text-slate-700">Modified Fields:</span>
                  {changedKeys.map((k) => (
                    <Badge key={k} variant="warning">
                      {k}
                    </Badge>
                  ))}
                </div>
              )}

              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <p className="font-semibold text-red-700">beforeJson (Previous State)</p>
                  <pre
                    data-testid="audit-before-json"
                    className="min-h-[160px] overflow-auto rounded-lg border border-red-200 bg-red-50/60 p-3 font-mono text-[11px] text-red-950"
                  >
                    {JSON.stringify(selectedRecord.beforeJson ?? null, null, 2)}
                  </pre>
                </div>
                <div className="space-y-1.5">
                  <p className="font-semibold text-emerald-700">afterJson (Committed State)</p>
                  <pre
                    data-testid="audit-after-json"
                    className="min-h-[160px] overflow-auto rounded-lg border border-emerald-200 bg-emerald-50/60 p-3 font-mono text-[11px] text-emerald-950"
                  >
                    {JSON.stringify(selectedRecord.afterJson ?? null, null, 2)}
                  </pre>
                </div>
              </div>
            </div>
          )}
        </SheetContent>
      </Dialog>
    </div>
  );
}
