import * as React from 'react';
import { GlobalRole } from '@smart-lms/shared';
import { apiServerGetContract, requireServerUserProfile } from '@/lib/api-server';
import { AccountSecurityPanel } from '@/components/portal/account-security-panel';

export default async function TeacherSecurityPage(): Promise<React.ReactElement> {
  const profile = await requireServerUserProfile(GlobalRole.TEACHER);
  const sessionsRes = await apiServerGetContract('/api/v1/auth/sessions');

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-slate-900">
          Teacher Account Security &amp; Device Sessions
        </h1>
        <p className="text-sm text-muted-foreground">
          Configure optional RFC 6238 TOTP 2FA, link institutional OAuth2 SSO accounts, and manage
          active sessions.
        </p>
      </div>
      <AccountSecurityPanel
        initialProfile={profile}
        initialSessions={sessionsRes.ok ? sessionsRes.data : []}
      />
    </div>
  );
}
