import * as React from 'react';
import { apiServerGetContract } from '@/lib/api-server';
import { AccessDeniedBoundary } from '@/components/portal/access-denied-boundary';
import { SectionsDashboardGrid } from '@/components/portal/sections-dashboard-grid';

export default async function TeacherDashboardPage(): Promise<React.ReactElement> {
  const res = await apiServerGetContract('/api/v1/sections');
  if (!res.ok) {
    return (
      <AccessDeniedBoundary
        errorCode={res.error.errorCode}
        message={res.error.message}
        returnHref="/login"
      />
    );
  }

  return <SectionsDashboardGrid roleMode="TEACHER" sections={res.data} />;
}
