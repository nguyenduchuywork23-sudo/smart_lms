'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { AlertTriangle, ShieldBan, Wrench } from 'lucide-react';
import type { ApiSchemas } from '@smart-lms/shared/generated';
import { apiClientRequest, ClientApiError } from '@/lib/api-client';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { useToast } from '@/components/ui/toast-provider';

const MaintenanceFormSchema = z.object({
  enabled: z.boolean(),
  reason: z.string().trim().max(500).optional(),
  estimatedEndAt: z.string().trim().optional(),
});
type MaintenanceFormInput = z.infer<typeof MaintenanceFormSchema>;

interface SysAdminMaintenancePanelProps {
  initialState: {
    enabled: boolean;
    reason: string | null;
    estimatedEndAt: string | null;
  };
}

export function SysAdminMaintenancePanel({
  initialState,
}: SysAdminMaintenancePanelProps): React.ReactElement {
  const router = useRouter();
  const { pushToast } = useToast();
  const [current, setCurrent] = React.useState(initialState);

  const {
    register,
    handleSubmit,
    watch,
    setValue,
    formState: { isSubmitting },
  } = useForm<MaintenanceFormInput>({
    resolver: zodResolver(MaintenanceFormSchema),
    defaultValues: {
      enabled: initialState.enabled,
      reason: initialState.reason ?? 'Scheduled database security patching',
      estimatedEndAt: initialState.estimatedEndAt ?? '',
    },
  });

  const enabledWatched = watch('enabled');

  const onSubmit = async (values: MaintenanceFormInput): Promise<void> => {
    try {
      const isoEnd =
        values.estimatedEndAt && values.estimatedEndAt.length > 0
          ? new Date(values.estimatedEndAt).toISOString()
          : null;

      const updated = await apiClientRequest<ApiSchemas['MaintenanceModeResponseDto']>(
        '/sysadmin/maintenance',
        {
          method: 'POST',
          body: {
            enabled: values.enabled,
            reason: values.enabled ? values.reason ?? 'Scheduled emergency maintenance' : null,
            estimatedEndAt: values.enabled ? isoEnd : null,
          },
        },
      );
      setCurrent({
        enabled: updated.enabled,
        reason: updated.reason ?? null,
        estimatedEndAt: updated.estimatedEndAt ?? null,
      });
      pushToast({
        title: updated.enabled
          ? 'Emergency Maintenance Mode ENABLED'
          : 'Emergency Maintenance Mode DISABLED',
        description: updated.enabled
          ? 'Redis sys:maintenance=1 set; non-SysAdmin endpoints now return 503.'
          : 'Normal academic operations restored.',
        variant: updated.enabled ? 'default' : 'success',
      });
      router.refresh();
    } catch (err: unknown) {
      pushToast({
        title: 'Maintenance Toggle Failed',
        description: err instanceof ClientApiError ? err.message : 'Could not toggle maintenance',
        variant: 'destructive',
      });
    }
  };

  return (
    <div className="space-y-6" data-testid="sysadmin-maintenance-panel">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-slate-900">
          Emergency Maintenance Mode &amp; Academic Guardrails
        </h1>
        <p className="text-sm text-muted-foreground">
          Atomically lock non-SysAdmin traffic via Redis <code>sys:maintenance</code> while
          preserving strict academic non-interference.
        </p>
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <div className="flex items-center justify-between">
              <CardTitle className="flex items-center gap-2">
                <Wrench className="h-5 w-5 text-amber-600" />
                Global Maintenance Lockout Switch
              </CardTitle>
              <Badge
                variant={current.enabled ? 'warning' : 'success'}
                data-testid="maintenance-current-badge"
              >
                {current.enabled ? 'LOCKOUT ACTIVE (503)' : 'OPERATIONAL'}
              </Badge>
            </div>
            <CardDescription>
              When enabled, Admin, Teacher, and Student portals display the maintenance banner and
              receive HTTP 503 on protected API mutations.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <form onSubmit={handleSubmit(onSubmit)} className="space-y-5">
              <div className="flex items-center justify-between rounded-lg border border-border bg-slate-50 p-4">
                <div className="space-y-0.5">
                  <Label htmlFor="maintenance-switch" className="text-sm font-semibold">
                    Enable Emergency Maintenance Lock
                  </Label>
                  <p className="text-xs text-muted-foreground">
                    SysAdmin recovery &amp; <code>/api/v1/health</code> remain accessible.
                  </p>
                </div>
                <Switch
                  id="maintenance-switch"
                  checked={enabledWatched}
                  onCheckedChange={(checked) => setValue('enabled', checked)}
                  data-testid="maintenance-toggle-switch"
                />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="maint-reason">Public Banner Reason</Label>
                <Input
                  id="maint-reason"
                  placeholder="Database security patching"
                  data-testid="maintenance-reason-input"
                  {...register('reason')}
                />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="maint-end">Estimated Completion (ISO UTC Optional)</Label>
                <Input
                  id="maint-end"
                  placeholder="2026-12-03T02:00:00.000Z"
                  {...register('estimatedEndAt')}
                />
              </div>

              <Button
                type="submit"
                disabled={isSubmitting}
                variant={enabledWatched ? 'destructive' : 'default'}
                data-testid="maintenance-save-btn"
              >
                {isSubmitting
                  ? 'Applying...'
                  : enabledWatched
                    ? 'Activate Maintenance Lockout'
                    : 'Save / Restore Normal Operations'}
              </Button>
            </form>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <ShieldBan className="h-5 w-5 text-primary" />
              Academic Non-Interference Governance
            </CardTitle>
            <CardDescription>
              Enforced structurally by <code>RolesGuard</code> &amp; <code>CourseContextGuard</code>
              .
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3 text-sm text-slate-700">
            <div className="rounded-lg border border-amber-200 bg-amber-50 p-3.5 text-xs text-amber-950">
              <AlertTriangle className="mr-1.5 inline h-4 w-4 text-amber-600" />
              <strong>SYSADMIN_ACADEMIC_NON_INTERFERENCE:</strong> Even with 2FA-verified global
              infrastructure privileges, SysAdmin accounts are mathematically blocked (HTTP 403)
              from reading or modifying curriculum trees, student submissions, rubric grades, or
              course enrollments.
            </div>
            <ul className="list-disc space-y-1.5 pl-5 text-xs text-muted-foreground">
              <li>All maintenance toggles record before/after snapshots in AuditLog.</li>
              <li>Redis flag updates propagate across API instances in under 2ms.</li>
            </ul>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
