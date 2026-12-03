import * as React from 'react';
import { apiServerGetContract } from '@/lib/api-server';
import { AccessDeniedBoundary } from '@/components/portal/access-denied-boundary';
import { SysAdminInfraPanel } from '@/components/sysadmin/sysadmin-infra-panel';

export default async function SysAdminOverviewPage(): Promise<React.ReactElement> {
  const res = await apiServerGetContract('/api/v1/sysadmin/infrastructure/overview');
  if (!res.ok) {
    return (
      <AccessDeniedBoundary
        errorCode={res.error.errorCode}
        message={res.error.message}
        returnHref="/login"
      />
    );
  }

  return <SysAdminInfraPanel initialOverview={res.data} />;
}
