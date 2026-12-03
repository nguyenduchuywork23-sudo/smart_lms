import * as React from 'react';
import { apiServerGetContract } from '@/lib/api-server';
import { AccessDeniedBoundary } from '@/components/portal/access-denied-boundary';
import { AdminAnalyticsPanel } from '@/components/admin/admin-analytics-panel';

export default async function AdminOverviewPage(): Promise<React.ReactElement> {
  const res = await apiServerGetContract('/api/v1/admin/analytics/overview');
  if (!res.ok) {
    return (
      <AccessDeniedBoundary
        errorCode={res.error.errorCode}
        message={res.error.message}
        returnHref="/login"
      />
    );
  }

  return <AdminAnalyticsPanel analytics={res.data} />;
}
