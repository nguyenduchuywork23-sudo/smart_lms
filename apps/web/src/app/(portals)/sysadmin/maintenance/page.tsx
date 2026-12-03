import * as React from 'react';
import { apiServerGetContract } from '@/lib/api-server';
import { AccessDeniedBoundary } from '@/components/portal/access-denied-boundary';
import { SysAdminMaintenancePanel } from '@/components/sysadmin/sysadmin-maintenance-panel';

export default async function SysAdminMaintenancePage(): Promise<React.ReactElement> {
  const res = await apiServerGetContract('/api/v1/sysadmin/infrastructure/overview');
  if (!res.ok) {
    return (
      <AccessDeniedBoundary
        errorCode={res.error.errorCode}
        message={res.error.message}
        returnHref="/sysadmin"
      />
    );
  }

  return (
    <SysAdminMaintenancePanel
      initialState={{
        enabled: res.data.maintenance.enabled,
        reason: res.data.maintenance.reason ?? null,
        estimatedEndAt: res.data.maintenance.estimatedEndAt ?? null,
      }}
    />
  );
}
