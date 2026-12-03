'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import {
  AlertCircle,
  CheckCircle2,
  FileSpreadsheet,
  Lock,
  Search,
  Unlock,
  Upload,
} from 'lucide-react';
import { GlobalRole, UserStatus } from '@smart-lms/shared';
import type { ApiSchemas } from '@smart-lms/shared/generated';
import { apiClientRequest, ClientApiError } from '@/lib/api-client';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input, Textarea } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { useToast } from '@/components/ui/toast-provider';

interface AdminUsersCsvPanelProps {
  initialUsersPage: ApiSchemas['PaginatedAdminUsersResponseDto'];
}

export function AdminUsersCsvPanel({
  initialUsersPage,
}: AdminUsersCsvPanelProps): React.ReactElement {
  const router = useRouter();
  const { pushToast } = useToast();
  const [usersPage, setUsersPage] = React.useState(initialUsersPage);
  const [searchTerm, setSearchTerm] = React.useState<string>('');
  const [roleFilter, setRoleFilter] = React.useState<string>('');
  const [csvText, setCsvText] = React.useState<string>(
    'email,fullName,institutionalCode,role,sectionCode\n',
  );
  const [atomicImport, setAtomicImport] = React.useState<boolean>(false);
  const [importing, setImporting] = React.useState<boolean>(false);
  const [importReport, setImportReport] =
    React.useState<ApiSchemas['ImportCsvUsersResponseDto'] | null>(null);
  const [busyUserId, setBusyUserId] = React.useState<string | null>(null);

  const loadUsers = async (querySearch = searchTerm, queryRole = roleFilter): Promise<void> => {
    try {
      const params = new URLSearchParams({ page: '1', limit: '50' });
      if (querySearch.trim()) params.set('search', querySearch.trim());
      if (queryRole) params.set('role', queryRole);
      const data = await apiClientRequest<ApiSchemas['PaginatedAdminUsersResponseDto']>(
        `/admin/users?${params.toString()}`,
      );
      setUsersPage(data);
    } catch (err: unknown) {
      pushToast({
        title: 'User Search Failed',
        description: err instanceof ClientApiError ? err.message : 'Unable to search users',
        variant: 'destructive',
      });
    }
  };

  const handleFileSelected = async (e: React.ChangeEvent<HTMLInputElement>): Promise<void> => {
    const file = e.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    setCsvText(text);
  };

  const executeCsvImport = async (dryRun: boolean): Promise<void> => {
    setImporting(true);
    try {
      const res = await apiClientRequest<ApiSchemas['ImportCsvUsersResponseDto']>(
        '/admin/users/import-csv',
        {
          method: 'POST',
          body: {
            csvContent: csvText,
            dryRun,
            atomic: atomicImport,
          },
        },
      );
      setImportReport(res);
      pushToast({
        title: dryRun ? 'Dry-Run Validation Complete' : 'Cohort CSV Import Completed',
        description: `${res.importedCount} valid / ${res.errors.length} row errors across ${res.totalRows} rows.`,
        variant: res.errors.length === 0 ? 'success' : 'default',
      });
      if (!dryRun) {
        await loadUsers();
        router.refresh();
      }
    } catch (err: unknown) {
      pushToast({
        title: 'CSV Import Blocked',
        description: err instanceof ClientApiError ? err.message : 'CSV import failed',
        variant: 'destructive',
      });
    } finally {
      setImporting(false);
    }
  };

  const handleToggleLock = async (user: ApiSchemas['AdminUserItemDto']): Promise<void> => {
    setBusyUserId(user.id);
    const nextStatus =
      user.status === UserStatus.LOCKED ? UserStatus.ACTIVE : UserStatus.LOCKED;
    try {
      const updated = await apiClientRequest<ApiSchemas['AdminUserItemDto']>(
        `/admin/users/${user.id}/status`,
        {
          method: 'PATCH',
          body: {
            status: nextStatus,
            reason:
              nextStatus === UserStatus.LOCKED
                ? 'Administrative security lock via Admin Portal'
                : 'Administrative account unlock',
          },
        },
      );
      setUsersPage((prev) => ({
        ...prev,
        items: prev.items.map((u) => (u.id === updated.id ? updated : u)),
      }));
      pushToast({
        title:
          nextStatus === UserStatus.LOCKED
            ? `Locked ${updated.email}`
            : `Unlocked ${updated.email}`,
        description:
          nextStatus === UserStatus.LOCKED
            ? 'All active RefreshTokenSessions & Redis JTIs revoked immediately.'
            : 'User account restored to ACTIVE status.',
        variant: 'success',
      });
    } catch (err: unknown) {
      pushToast({
        title: 'Status Change Failed',
        description: err instanceof ClientApiError ? err.message : 'Unable to update status',
        variant: 'destructive',
      });
    } finally {
      setBusyUserId(null);
    }
  };

  return (
    <div className="space-y-6" data-testid="admin-users-csv-panel">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-slate-900">
          Users Directory &amp; Bulk CSV Cohort Provisioning
        </h1>
        <p className="text-sm text-muted-foreground">
          Import hundreds of Teacher and Student accounts with row-by-row Zod validation, section
          auto-enrollment, and instant session lock/unlock controls.
        </p>
      </div>

      <Card data-testid="csv-import-card">
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <CardTitle className="flex items-center gap-2">
                <FileSpreadsheet className="h-5 w-5 text-primary" />
                Bulk CSV Cohort Importer
              </CardTitle>
              <CardDescription>
                Columns: <code>email,fullName,institutionalCode,role,sectionCode</code> (Admin/SysAdmin
                escalation in CSV is strictly blocked with HTTP 403).
              </CardDescription>
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              data-testid="load-sample-csv-btn"
              onClick={() => {
                const stamp = Date.now().toString().slice(-4);
                setCsvText(
                  [
                    'email,fullName,institutionalCode,role,sectionCode',
                    `cohort.stu${stamp}a@lms.edu,Nguyen Minh Khoa,STU-9${stamp}1,STUDENT,CS301-01`,
                    `cohort.stu${stamp}b@lms.edu,Le Hoang Lan,STU-9${stamp}2,STUDENT,CS301-01`,
                  ].join('\n'),
                );
              }}
            >
              Load Sample Cohort CSV
            </Button>
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid gap-4 lg:grid-cols-3">
            <div className="space-y-2 lg:col-span-2">
              <Label htmlFor="csv-textarea">UTF-8 CSV Payload</Label>
              <Textarea
                id="csv-textarea"
                rows={5}
                value={csvText}
                onChange={(e) => setCsvText(e.target.value)}
                data-testid="csv-content-textarea"
                className="font-mono text-xs"
              />
            </div>

            <div className="space-y-4 rounded-lg border border-border bg-slate-50 p-4">
              <div className="space-y-1.5">
                <Label htmlFor="csv-file-upload" className="text-xs">
                  Or Upload .csv File
                </Label>
                <Input
                  id="csv-file-upload"
                  type="file"
                  accept=".csv,text/csv"
                  onChange={(e) => void handleFileSelected(e)}
                  data-testid="csv-file-input"
                />
              </div>

              <div className="flex items-center justify-between">
                <Label htmlFor="atomic-switch" className="text-xs font-medium">
                  Atomic Rollback on Error
                </Label>
                <Switch
                  id="atomic-switch"
                  checked={atomicImport}
                  onCheckedChange={setAtomicImport}
                />
              </div>

              <div className="flex flex-col gap-2 pt-1">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={importing}
                  onClick={() => void executeCsvImport(true)}
                  data-testid="csv-dry-run-btn"
                >
                  Preview / Validate (Dry-Run)
                </Button>
                <Button
                  type="button"
                  size="sm"
                  disabled={importing}
                  onClick={() => void executeCsvImport(false)}
                  data-testid="csv-commit-import-btn"
                >
                  <Upload className="h-3.5 w-3.5" />
                  {importing ? 'Processing...' : 'Commit Cohort Import'}
                </Button>
              </div>
            </div>
          </div>

          {importReport && (
            <div
              data-testid="csv-import-report"
              className="space-y-3 rounded-xl border border-slate-200 bg-slate-50 p-4"
            >
              <div className="flex flex-wrap items-center gap-3 text-xs font-semibold">
                <Badge variant={importReport.dryRun ? 'secondary' : 'success'}>
                  {importReport.dryRun ? 'DRY-RUN PREVIEW' : 'COMMITTED'}
                </Badge>
                <span>Total Rows: {importReport.totalRows}</span>
                <span className="text-emerald-700">
                  <CheckCircle2 className="mr-1 inline h-3.5 w-3.5" />
                  Valid/Imported: {importReport.importedCount}
                </span>
                <span>Auto-Enrolled: {importReport.enrolledCount}</span>
                <span className="text-red-700">Row Errors: {importReport.errors.length}</span>
              </div>

              {importReport.errors.length > 0 && (
                <Table data-testid="csv-validation-errors-table">
                  <TableHeader>
                    <TableRow>
                      <TableHead>CSV Row #</TableHead>
                      <TableHead>Field</TableHead>
                      <TableHead>Diagnostic Reason</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {importReport.errors.map((err, i) => (
                      <TableRow key={`${err.row}-${err.field}-${i}`}>
                        <TableCell className="font-mono text-xs">Row {err.row}</TableCell>
                        <TableCell>
                          <Badge variant="destructive">{err.field}</Badge>
                        </TableCell>
                        <TableCell className="text-xs text-red-800">
                          <AlertCircle className="mr-1 inline h-3.5 w-3.5" />
                          {err.reason}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <CardTitle>Institutional Users ({usersPage.total})</CardTitle>
              <CardDescription>
                Search accounts and manage ACTIVE / LOCKED lifecycle states.
              </CardDescription>
            </div>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void loadUsers();
              }}
              className="flex items-center gap-2"
            >
              <Input
                placeholder="Search email, name, code..."
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                data-testid="admin-user-search-input"
                className="w-60"
              />
              <select
                value={roleFilter}
                onChange={(e) => {
                  setRoleFilter(e.target.value);
                  void loadUsers(searchTerm, e.target.value);
                }}
                className="h-9 rounded-md border border-input bg-card px-2.5 text-xs"
              >
                <option value="">All Roles</option>
                <option value={GlobalRole.TEACHER}>TEACHER</option>
                <option value={GlobalRole.STUDENT}>STUDENT</option>
              </select>
              <Button type="submit" size="sm" variant="outline" data-testid="admin-user-search-btn">
                <Search className="h-3.5 w-3.5" />
                Search
              </Button>
            </form>
          </div>
        </CardHeader>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Institutional Code</TableHead>
                <TableHead>Full Name &amp; Email</TableHead>
                <TableHead>Role</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="text-right">Lifecycle Action</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {usersPage.items.map((u) => {
                const isPriv =
                  u.role === GlobalRole.SYSADMIN || u.role === GlobalRole.ADMIN;
                return (
                  <TableRow key={u.id} data-testid={`admin-user-row-${u.email}`}>
                    <TableCell className="font-mono text-xs">
                      {u.institutionalCode ?? '—'}
                    </TableCell>
                    <TableCell>
                      <p className="font-medium text-slate-900">{u.fullName}</p>
                      <p className="text-xs text-muted-foreground">{u.email}</p>
                    </TableCell>
                    <TableCell>
                      <Badge variant="secondary">{u.role}</Badge>
                    </TableCell>
                    <TableCell>
                      <Badge
                        variant={u.status === UserStatus.ACTIVE ? 'success' : 'destructive'}
                        data-testid={`user-status-badge-${u.email}`}
                      >
                        {u.status}
                      </Badge>
                    </TableCell>
                    <TableCell className="text-right">
                      {!isPriv && (
                        <Button
                          type="button"
                          size="sm"
                          variant={u.status === UserStatus.LOCKED ? 'default' : 'outline'}
                          disabled={busyUserId === u.id}
                          onClick={() => void handleToggleLock(u)}
                          data-testid={`toggle-lock-${u.email}-btn`}
                        >
                          {u.status === UserStatus.LOCKED ? (
                            <>
                              <Unlock className="h-3.5 w-3.5" />
                              Unlock
                            </>
                          ) : (
                            <>
                              <Lock className="h-3.5 w-3.5" />
                              Lock
                            </>
                          )}
                        </Button>
                      )}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </div>
  );
}
