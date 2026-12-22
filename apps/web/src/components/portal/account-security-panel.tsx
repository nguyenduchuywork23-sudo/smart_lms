'use client';

import * as React from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  Building2,
  GitBranch,
  Globe,
  Laptop,
  Link2,
  Link2Off,
  RefreshCw,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import { OAuthProvider } from '@smart-lms/shared';
import type { ApiSchemas } from '@smart-lms/shared/generated';
import { apiClientRequest, ClientApiError, getPublicApiBaseUrl } from '@/lib/api-client';
import { formatDateTime } from '@/lib/utils';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { useToast } from '@/components/ui/toast-provider';

interface AccountSecurityPanelProps {
  initialProfile: ApiSchemas['AuthUserProfileDto'];
  initialSessions: ApiSchemas['DeviceSessionItemDto'][];
}

const PROVIDERS: Array<{
  provider: OAuthProvider;
  slug: 'google' | 'gitea' | 'oidc';
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { provider: OAuthProvider.GOOGLE, slug: 'google', label: 'Google Institutional SSO', icon: Globe },
  { provider: OAuthProvider.GITEA, slug: 'gitea', label: 'Gitea Git Server', icon: GitBranch },
  { provider: OAuthProvider.OIDC, slug: 'oidc', label: 'Campus OIDC Identity', icon: Building2 },
];

export function AccountSecurityPanel({
  initialProfile,
  initialSessions,
}: AccountSecurityPanelProps): React.ReactElement {
  const router = useRouter();
  const { pushToast } = useToast();
  const [profile, setProfile] = React.useState(initialProfile);
  const [sessions, setSessions] = React.useState(initialSessions);
  const [busyId, setBusyId] = React.useState<string | null>(null);

  const reloadSecurityState = async (): Promise<void> => {
    setBusyId('reload');
    try {
      const [nextProfile, nextSessions] = await Promise.all([
        apiClientRequest<ApiSchemas['AuthUserProfileDto']>('/auth/me'),
        apiClientRequest<ApiSchemas['DeviceSessionItemDto'][]>('/auth/sessions'),
      ]);
      setProfile(nextProfile);
      setSessions(nextSessions);
    } catch (err: unknown) {
      pushToast({
        title: 'Refresh Failed',
        description: err instanceof ClientApiError ? err.message : 'Unable to reload sessions',
        variant: 'destructive',
      });
    } finally {
      setBusyId(null);
    }
  };

  const handleUnlinkProvider = async (slug: 'google' | 'gitea' | 'oidc'): Promise<void> => {
    setBusyId(`unlink-${slug}`);
    try {
      await apiClientRequest(`/auth/oauth/${slug}/unlink`, { method: 'DELETE' });
      pushToast({
        title: 'OAuth2 Provider Unlinked',
        description: `Disconnected ${slug.toUpperCase()} from your account.`,
        variant: 'success',
      });
      await reloadSecurityState();
      router.refresh();
    } catch (err: unknown) {
      pushToast({
        title: 'Cannot Unlink Provider',
        description:
          err instanceof ClientApiError ? err.message : 'Failed to unlink external identity',
        variant: 'destructive',
      });
    } finally {
      setBusyId(null);
    }
  };

  const handleRevokeSession = async (sessionId: string, isCurrent: boolean): Promise<void> => {
    setBusyId(sessionId);
    try {
      await apiClientRequest(`/auth/sessions/${sessionId}`, { method: 'DELETE' });
      if (isCurrent) {
        router.replace('/login');
        return;
      }
      setSessions((prev) => prev.filter((s) => s.id !== sessionId));
      pushToast({
        title: 'Device Session Revoked',
        description: 'Refresh token and Redis session cache invalidated immediately.',
        variant: 'success',
      });
    } catch (err: unknown) {
      pushToast({
        title: 'Revocation Blocked',
        description: err instanceof ClientApiError ? err.message : 'Unable to revoke session',
        variant: 'destructive',
      });
    } finally {
      setBusyId(null);
    }
  };

  const apiBase = getPublicApiBaseUrl();

  return (
    <div className="space-y-6">
      <div className="grid gap-6 md:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <ShieldCheck className="h-5 w-5 text-primary" />
              Two-Factor Authentication (RFC 6238)
            </CardTitle>
            <CardDescription>
              AES-256-GCM encrypted authenticator secrets &amp; single-use recovery codes.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="flex items-center justify-between rounded-lg border border-border bg-slate-50 p-4">
              <div>
                <p className="text-sm font-semibold">TOTP Protection Status</p>
                <p className="text-xs text-muted-foreground">
                  {profile.totpEnabled
                    ? 'Active & enforced on login challenges'
                    : 'Optional opt-in available for your role'}
                </p>
              </div>
              <Badge
                variant={profile.totpEnabled ? 'success' : 'secondary'}
                data-testid="security-totp-badge"
              >
                {profile.totpEnabled ? 'ENABLED' : 'NOT ENROLLED'}
              </Badge>
            </div>

            {!profile.totpEnabled && (
              <Button asChild data-testid="opt-in-2fa-btn">
                <Link href="/2fa/setup">Enable Two-Factor Authentication</Link>
              </Button>
            )}
          </CardContent>
        </Card>

        <Card data-testid="oauth-linked-accounts-card">
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Link2 className="h-5 w-5 text-primary" />
              Institutional OAuth2 SSO Connections
            </CardTitle>
            <CardDescription>
              Link external SSO providers without bypassing mandatory 2FA policies.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            {PROVIDERS.map(({ provider, slug, label, icon: Icon }) => {
              const linked = profile.linkedProviders.find((lp) => lp.provider === provider);
              return (
                <div
                  key={provider}
                  data-testid={`oauth-provider-row-${slug}`}
                  className="flex items-center justify-between rounded-lg border border-border px-3.5 py-2.5"
                >
                  <div className="flex items-center gap-3">
                    <Icon className="h-4 w-4 text-slate-700" />
                    <div>
                      <p className="text-sm font-medium">{label}</p>
                      <p className="text-xs text-muted-foreground">
                        {linked ? `Linked (${linked.providerEmail ?? provider})` : 'Not linked'}
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    {linked ? (
                      <>
                        <Badge variant="success">Linked</Badge>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          disabled={busyId === `unlink-${slug}`}
                          onClick={() => void handleUnlinkProvider(slug)}
                          data-testid={`oauth-unlink-${slug}-btn`}
                        >
                          <Link2Off className="h-3.5 w-3.5" />
                          Unlink
                        </Button>
                      </>
                    ) : (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        asChild
                        data-testid={`oauth-link-${slug}-btn`}
                      >
                        <a href={`${apiBase}/auth/oauth/${slug}?intent=link`}>Link</a>
                      </Button>
                    )}
                  </div>
                </div>
              );
            })}
          </CardContent>
        </Card>
      </div>

      <Card data-testid="active-device-sessions-card">
        <CardHeader className="flex flex-row items-center justify-between space-y-0">
          <div className="space-y-1">
            <CardTitle className="flex items-center gap-2">
              <Laptop className="h-5 w-5 text-primary" />
              Active Device Sessions ({sessions.length})
            </CardTitle>
            <CardDescription>
              Inspect active rotating RefreshTokenSession devices and remotely revoke unfamiliar
              logins.
            </CardDescription>
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={busyId === 'reload'}
            onClick={() => void reloadSecurityState()}
          >
            <RefreshCw className="h-3.5 w-3.5" />
            Refresh
          </Button>
        </CardHeader>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Device &amp; Browser</TableHead>
                <TableHead>IP Address</TableHead>
                <TableHead>Signed In</TableHead>
                <TableHead>Expires</TableHead>
                <TableHead className="text-right">Action</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {sessions.map((session) => (
                <TableRow
                  key={session.id}
                  data-testid={`device-session-row-${session.isCurrent ? 'current' : 'remote'}`}
                >
                  <TableCell>
                    <div className="flex items-center gap-2">
                      <span className="font-medium text-slate-900">
                        {session.deviceInfo ?? 'Browser / API Session'}
                      </span>
                      {session.isCurrent && (
                        <Badge variant="success" data-testid="current-session-badge">
                          Current Session
                        </Badge>
                      )}
                    </div>
                    <p className="max-w-md truncate text-xs text-muted-foreground">
                      {session.userAgent ?? '—'}
                    </p>
                  </TableCell>
                  <TableCell className="font-mono text-xs">{session.ipAddress ?? '—'}</TableCell>
                  <TableCell className="text-xs">{formatDateTime(session.createdAt)}</TableCell>
                  <TableCell className="text-xs">{formatDateTime(session.expiresAt)}</TableCell>
                  <TableCell className="text-right">
                    <Button
                      type="button"
                      variant={session.isCurrent ? 'outline' : 'destructive'}
                      size="sm"
                      disabled={busyId === session.id}
                      onClick={() => void handleRevokeSession(session.id, session.isCurrent)}
                      data-testid={
                        session.isCurrent ? 'revoke-current-session-btn' : 'revoke-remote-session-btn'
                      }
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      {session.isCurrent ? 'Sign Out Here' : 'Revoke'}
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </div>
  );
}
