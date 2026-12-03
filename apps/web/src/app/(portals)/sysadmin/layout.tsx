import * as React from 'react';
import { GlobalRole } from '@smart-lms/shared';
import { requireServerUserProfile } from '@/lib/api-server';
import { PortalShell, type PortalNavItem } from '@/components/portal/portal-shell';

const SYSADMIN_NAV_ITEMS: PortalNavItem[] = [
  { label: 'Infrastructure Overview', href: '/sysadmin', icon: 'server' },
  { label: 'System Settings', href: '/sysadmin/settings', icon: 'settings' },
  { label: 'BullMQ 5-Queues', href: '/sysadmin/queues', icon: 'activity', badgeText: '5' },
  { label: 'AuditLog Forensics', href: '/sysadmin/audit-logs', icon: 'shield-alert' },
  { label: 'Maintenance Switch', href: '/sysadmin/maintenance', icon: 'wrench' },
  { label: 'Security & Sessions', href: '/sysadmin/security', icon: 'key-round' },
];

export default async function SysAdminLayout({
  children,
}: {
  children: React.ReactNode;
}): Promise<React.ReactElement> {
  const user = await requireServerUserProfile(GlobalRole.SYSADMIN);

  return (
    <PortalShell
      portalTitle="SysAdmin Governance"
      portalSubtitle="Global Infrastructure Scope"
      accentColorClass="bg-rose-600"
      user={user}
      navItems={SYSADMIN_NAV_ITEMS}
    >
      {children}
    </PortalShell>
  );
}
