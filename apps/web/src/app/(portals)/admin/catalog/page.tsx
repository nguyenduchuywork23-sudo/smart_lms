import * as React from 'react';
import { apiServerGetContract } from '@/lib/api-server';
import { AccessDeniedBoundary } from '@/components/portal/access-denied-boundary';
import { AdminCatalogPanel } from '@/components/admin/admin-catalog-panel';

export default async function AdminCatalogPage(): Promise<React.ReactElement> {
  const [termsRes, deptsRes, coursesRes, sectionsRes] = await Promise.all([
    apiServerGetContract('/api/v1/admin/terms'),
    apiServerGetContract('/api/v1/admin/departments'),
    apiServerGetContract('/api/v1/admin/courses'),
    apiServerGetContract('/api/v1/admin/sections'),
  ]);

  if (!termsRes.ok) {
    return (
      <AccessDeniedBoundary
        errorCode={termsRes.error.errorCode}
        message={termsRes.error.message}
        returnHref="/admin"
      />
    );
  }

  return (
    <AdminCatalogPanel
      initialTerms={termsRes.data}
      initialDepartments={deptsRes.ok ? deptsRes.data : []}
      initialCourses={coursesRes.ok ? coursesRes.data : []}
      initialSections={sectionsRes.ok ? sectionsRes.data : []}
    />
  );
}
