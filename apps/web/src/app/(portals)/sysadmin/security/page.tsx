import * as React from 'react';
import { GlobalRole } from '@smart-lms/shared';
import { apiServerGetContract, requireServerUserProfile } from '@/lib/api-server';
import { AccountSecurityPanel } from '@/components/portal/account-security-panel';

export default async function SysAdminSecurityPage(): Promise<React.ReactElement> {
  const profile = await requireServerUserProfile(GlobalRole.SYSADMIN);
  const sessionsRes = await apiServerGetContract('/api/v1/auth/sessions');

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-slate-900">
          SysAdmin Account Security &amp; Device Sessions
        </h1>
        <p className="text-sm text-muted-foreground">
          Manage mandatory RFC 6238 2FA, linked institutional SSO accounts, and active rotating
          device tokens.
        </p>
      </div>
      <AccountSecurityPanel
        initialProfile={profile}
        initialSessions={sessionsRes.ok ? sessionsRes.data : []}
      />
    </div>
  );
}
