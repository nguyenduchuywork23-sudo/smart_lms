import * as React from 'react';
import type { ApiSchemas } from '@smart-lms/shared/generated';
import { apiServerFetch } from '@/lib/api-server';
import { AccessDeniedBoundary } from '@/components/portal/access-denied-boundary';
import { AdminUsersCsvPanel } from '@/components/admin/admin-users-csv-panel';

export default async function AdminUsersPage(): Promise<React.ReactElement> {
  const res = await apiServerFetch<ApiSchemas['PaginatedAdminUsersResponseDto']>(
    '/admin/users?page=1&limit=50',
  );
  if (!res.ok) {
    return (
      <AccessDeniedBoundary
        errorCode={res.error.errorCode}
        message={res.error.message}
        returnHref="/admin"
      />
    );
  }

  return <AdminUsersCsvPanel initialUsersPage={res.data} />;
}
