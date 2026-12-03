import * as React from 'react';
import { GlobalRole } from '@smart-lms/shared';
import { apiServerGetContract, requireServerUserProfile } from '@/lib/api-server';
import { AccountSecurityPanel } from '@/components/portal/account-security-panel';

export default async function AdminSecurityPage(): Promise<React.ReactElement> {
  const profile = await requireServerUserProfile(GlobalRole.ADMIN);
  const sessionsRes = await apiServerGetContract('/api/v1/auth/sessions');

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-slate-900">
          Admin Account Security &amp; Device Sessions
        </h1>
        <p className="text-sm text-muted-foreground">
          Manage mandatory RFC 6238 2FA, linked OAuth2 SSO providers, and active device sessions.
        </p>
      </div>
      <AccountSecurityPanel
        initialProfile={profile}
        initialSessions={sessionsRes.ok ? sessionsRes.data : []}
      />
    </div>
  );
}
