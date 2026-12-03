import * as React from 'react';
import { apiServerGetContract } from '@/lib/api-server';
import { AccessDeniedBoundary } from '@/components/portal/access-denied-boundary';
import { SysAdminQueuesPanel } from '@/components/sysadmin/sysadmin-queues-panel';

export default async function SysAdminQueuesPage(): Promise<React.ReactElement> {
  const res = await apiServerGetContract('/api/v1/sysadmin/queues');
  if (!res.ok) {
    return (
      <AccessDeniedBoundary
        errorCode={res.error.errorCode}
        message={res.error.message}
        returnHref="/sysadmin"
      />
    );
  }

  return <SysAdminQueuesPanel initialQueues={res.data} />;
}
