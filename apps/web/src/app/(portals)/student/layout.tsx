import * as React from 'react';
import { GlobalRole } from '@smart-lms/shared';
import { requireServerUserProfile } from '@/lib/api-server';
import { PortalShell, type PortalNavItem } from '@/components/portal/portal-shell';

const STUDENT_NAV_ITEMS: PortalNavItem[] = [
  { label: 'My Courses', href: '/student/dashboard', icon: 'book-open' },
  { label: 'Security & Sessions', href: '/student/security', icon: 'key-round' },
];

export default async function StudentLayout({
  children,
}: {
  children: React.ReactNode;
}): Promise<React.ReactElement> {
  const user = await requireServerUserProfile(GlobalRole.STUDENT);

  return (
    <PortalShell
      portalTitle="Learner Workspace"
      portalSubtitle="Self-Paced Asynchronous Scope"
      accentColorClass="bg-blue-600"
      user={user}
      navItems={STUDENT_NAV_ITEMS}
    >
      {children}
    </PortalShell>
  );
}
