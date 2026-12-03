import * as React from 'react';
import { apiServerGetContract } from '@/lib/api-server';
import { AccessDeniedBoundary } from '@/components/portal/access-denied-boundary';
import { SysAdminSettingsPanel } from '@/components/sysadmin/sysadmin-settings-panel';

export default async function SysAdminSettingsPage(): Promise<React.ReactElement> {
  const res = await apiServerGetContract('/api/v1/sysadmin/settings');
  if (!res.ok) {
    return (
      <AccessDeniedBoundary
        errorCode={res.error.errorCode}
        message={res.error.message}
        returnHref="/sysadmin"
      />
    );
  }

  return <SysAdminSettingsPanel initialSettings={res.data} />;
}
