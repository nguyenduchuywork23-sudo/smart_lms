import * as React from 'react';
import { GlobalRole } from '@smart-lms/shared';
import { requireServerUserProfile } from '@/lib/api-server';
import { PortalShell, type PortalNavItem } from '@/components/portal/portal-shell';

const TEACHER_NAV_ITEMS: PortalNavItem[] = [
  { label: 'Assigned Sections', href: '/teacher', icon: 'layers' },
  { label: 'Curriculum Studio', href: '/teacher/sections', icon: 'book-open' },
  { label: 'Security & Sessions', href: '/teacher/security', icon: 'key-round' },
];

export default async function TeacherLayout({
  children,
}: {
  children: React.ReactNode;
}): Promise<React.ReactElement> {
  const user = await requireServerUserProfile(GlobalRole.TEACHER);

  return (
    <PortalShell
      portalTitle="Teacher Studio"
      portalSubtitle="Course-Context Scope"
      accentColorClass="bg-emerald-600"
      user={user}
      navItems={TEACHER_NAV_ITEMS}
    >
      {children}
    </PortalShell>
  );
}
