import * as React from 'react';
import type { ApiSchemas } from '@smart-lms/shared/generated';
import { apiServerFetch, apiServerGetContract } from '@/lib/api-server';
import { AccessDeniedBoundary } from '@/components/portal/access-denied-boundary';
import { AdminEnrollmentsPanel } from '@/components/admin/admin-enrollments-panel';

export default async function AdminEnrollmentsPage(): Promise<React.ReactElement> {
  const [sectionsRes, usersRes] = await Promise.all([
    apiServerGetContract('/api/v1/admin/sections'),
    apiServerFetch<ApiSchemas['PaginatedAdminUsersResponseDto']>('/admin/users?page=1&limit=200'),
  ]);

  if (!sectionsRes.ok) {
    return (
      <AccessDeniedBoundary
        errorCode={sectionsRes.error.errorCode}
        message={sectionsRes.error.message}
        returnHref="/admin"
      />
    );
  }

  return (
    <AdminEnrollmentsPanel
      initialSections={sectionsRes.data}
      availableUsers={usersRes.ok ? usersRes.data.items : []}
    />
  );
}
