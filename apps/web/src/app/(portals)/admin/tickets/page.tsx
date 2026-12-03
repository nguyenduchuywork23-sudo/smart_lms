import * as React from 'react';
import { apiServerGetContract } from '@/lib/api-server';
import { AccessDeniedBoundary } from '@/components/portal/access-denied-boundary';
import { AdminTicketsPanel } from '@/components/admin/admin-tickets-panel';

export default async function AdminTicketsPage(): Promise<React.ReactElement> {
  const res = await apiServerGetContract('/api/v1/admin/tickets');
  if (!res.ok) {
    return (
      <AccessDeniedBoundary
        errorCode={res.error.errorCode}
        message={res.error.message}
        returnHref="/admin"
      />
    );
  }

  return <AdminTicketsPanel initialTickets={res.data} />;
}
