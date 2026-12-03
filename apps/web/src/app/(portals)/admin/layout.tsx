import * as React from 'react';
import { GlobalRole } from '@smart-lms/shared';
import { requireServerUserProfile } from '@/lib/api-server';
import { PortalShell, type PortalNavItem } from '@/components/portal/portal-shell';

const ADMIN_NAV_ITEMS: PortalNavItem[] = [
  { label: 'Institution Analytics', href: '/admin', icon: 'bar-chart' },
  { label: 'Academic Catalog', href: '/admin/catalog', icon: 'folder-kanban' },
  { label: 'Users & CSV Import', href: '/admin/users', icon: 'file-spreadsheet' },
  { label: 'Section Enrollments', href: '/admin/enrollments', icon: 'users' },
  { label: 'Escalated Tickets', href: '/admin/tickets', icon: 'ticket-check' },
  { label: 'Security & Sessions', href: '/admin/security', icon: 'key-round' },
];

export default async function AdminLayout({
  children,
}: {
  children: React.ReactNode;
}): Promise<React.ReactElement> {
  const user = await requireServerUserProfile(GlobalRole.ADMIN);

  return (
    <PortalShell
      portalTitle="Admin Academic Ops"
      portalSubtitle="Organization & Catalog Scope"
      accentColorClass="bg-indigo-600"
      user={user}
      navItems={ADMIN_NAV_ITEMS}
    >
      {children}
    </PortalShell>
  );
}
