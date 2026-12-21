'use client';

import * as React from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { Loader2, ShieldAlert } from 'lucide-react';
import { AuthChallenge, GlobalRole } from '@smart-lms/shared';
import type { ApiSchemas } from '@smart-lms/shared/generated';
import { apiClientRequest } from '@/lib/api-client';
import { clearEphemeralGitTokens } from '@/lib/ephemeral-git-tokens';
import { getRoleDefaultPath, isValidGlobalRole } from '@/lib/auth-edge';
import { Button } from '@/components/ui/button';

export function OAuthCallbackHandler(): React.ReactElement {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [errorMessage, setErrorMessage] = React.useState<string | null>(null);

  React.useEffect(() => {
    let active = true;
    clearEphemeralGitTokens();

    const completeOAuthFlow = async (): Promise<void> => {
      const explicitError = searchParams.get('error');
      if (explicitError) {
        if (active) setErrorMessage(explicitError);
        return;
      }

      const challenge = searchParams.get('challenge');
      if (challenge === AuthChallenge.TFA_SETUP_REQUIRED) {
        router.replace('/2fa/setup');
        return;
      }
      if (challenge === AuthChallenge.TFA_VERIFY_REQUIRED) {
        router.replace('/2fa/verify');
        return;
      }

      try {
        const profile = await apiClientRequest<ApiSchemas['AuthUserProfileDto']>('/auth/me', {
          skipRedirectOn401: true,
        });
        if (!active) return;

        const isPriv =
          profile.role === GlobalRole.SYSADMIN || profile.role === GlobalRole.ADMIN;
        if ((isPriv || profile.totpEnabled) && !profile.tfaVerified) {
          router.replace(profile.totpEnabled ? '/2fa/verify' : '/2fa/setup');
          return;
        }

        if (isValidGlobalRole(profile.role)) {
          router.replace(getRoleDefaultPath(profile.role));
          return;
        }
        router.replace('/login');
      } catch {
        if (active) {
          setErrorMessage('Could not verify OAuth2 SSO session. Please try signing in again.');
        }
      }
    };

    void completeOAuthFlow();
    return () => {
      active = false;
    };
  }, [router, searchParams]);

  if (errorMessage) {
    return (
      <div className="space-y-4 text-center">
        <ShieldAlert className="mx-auto h-10 w-10 text-red-600" />
        <h2 className="text-lg font-semibold">SSO Authentication Interrupted</h2>
        <p className="text-sm text-muted-foreground">{errorMessage}</p>
        <Button onClick={() => router.replace('/login')}>Return to Sign In</Button>
      </div>
    );
  }

  return (
    <div className="flex flex-col items-center justify-center space-y-3 py-8 text-center">
      <Loader2 className="h-8 w-8 animate-spin text-primary" />
      <p className="text-sm font-medium">Completing Institutional SSO Verification...</p>
      <p className="text-xs text-muted-foreground">
        Checking mandatory TOTP 2FA &amp; role workspace assignments
      </p>
    </div>
  );
}
