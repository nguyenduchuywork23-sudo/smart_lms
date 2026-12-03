import * as React from 'react';
import type { ApiSchemas } from '@smart-lms/shared/generated';
import { apiServerFetch } from '@/lib/api-server';
import { AccessDeniedBoundary } from '@/components/portal/access-denied-boundary';
import { SysAdminAuditPanel } from '@/components/sysadmin/sysadmin-audit-panel';

export default async function SysAdminAuditLogsPage(): Promise<React.ReactElement> {
  const res = await apiServerFetch<ApiSchemas['PaginatedAuditLogsResponseDto']>(
    '/sysadmin/audit-logs?page=1&limit=25',
  );
  if (!res.ok) {
    return (
      <AccessDeniedBoundary
        errorCode={res.error.errorCode}
        message={res.error.message}
        returnHref="/sysadmin"
      />
    );
  }

  return <SysAdminAuditPanel initialData={res.data} />;
}
