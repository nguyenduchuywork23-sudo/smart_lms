import * as React from 'react';
import Link from 'next/link';
import { AlertOctagon, Clock, ShieldCheck, Wrench } from 'lucide-react';
import type { ApiSchemas } from '@smart-lms/shared/generated';
import { apiServerFetch } from '@/lib/api-server';
import { formatDateTime } from '@/lib/utils';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { MaintenanceSignOutButton } from '@/components/portal/maintenance-sign-out-button';

export default async function MaintenancePage(): Promise<React.ReactElement> {
  const res = await apiServerFetch<ApiSchemas['PublicSystemStatusResponseDto']>(
    '/system/public-status',
    { skipAuthRedirect: true },
  );
  const status = res.ok ? res.data : null;
  const maintenance = status?.maintenance;

  return (
    <main
      data-testid="maintenance-status-screen"
      className="flex min-h-screen items-center justify-center bg-slate-950 p-6 text-slate-100"
    >
      <Card className="w-full max-w-xl border-amber-500/40 bg-slate-900 text-slate-100 shadow-2xl">
        <CardHeader className="space-y-3">
          <div className="flex items-center justify-between">
            <Badge variant="warning" className="gap-1.5 px-3 py-1">
              <Wrench className="h-3.5 w-3.5" />
              {maintenance?.enabled ? 'SYSTEM_UNDER_MAINTENANCE' : 'OPERATIONAL'}
            </Badge>
            <span className="text-xs text-slate-400">HTTP 503 Guard Active</span>
          </div>
          <CardTitle className="flex items-center gap-2.5 text-2xl font-bold text-white">
            <AlertOctagon className="h-7 w-7 text-amber-400" />
            Scheduled Platform Maintenance
          </CardTitle>
          <CardDescription className="text-slate-300">
            Smart LMS academic portals (Admin, Teacher, and Student) are temporarily paused to
            protect transactional submission and grading integrity.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-5">
          <div className="rounded-lg border border-slate-800 bg-slate-950/70 p-4 space-y-2">
            <p className="text-xs font-semibold uppercase tracking-wider text-amber-400">
              Maintenance Reason
            </p>
            <p data-testid="maintenance-reason-text" className="text-sm text-slate-100">
              {maintenance?.reason ?? 'Scheduled infrastructure maintenance and security patching.'}
            </p>
            {maintenance?.estimatedEndAt && (
              <p className="flex items-center gap-1.5 pt-2 text-xs text-slate-400">
                <Clock className="h-3.5 w-3.5" />
                Estimated Completion: {formatDateTime(maintenance.estimatedEndAt)}
              </p>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
            <div className="flex items-center gap-2 text-xs text-slate-400">
              <ShieldCheck className="h-4 w-4 text-emerald-400" />
              SysAdmin recovery access remains operational
            </div>
            <div className="flex items-center gap-2">
              <MaintenanceSignOutButton />
              <Button variant="outline" asChild className="border-slate-700 bg-slate-800 text-white hover:bg-slate-700">
                <Link href="/login">SysAdmin Sign In</Link>
              </Button>
            </div>
          </div>
        </CardContent>
      </Card>
    </main>
  );
}
