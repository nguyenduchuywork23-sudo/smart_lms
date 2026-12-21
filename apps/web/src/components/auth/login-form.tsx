'use client';

import * as React from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import {
  AlertTriangle,
  Building2,
  GitBranch,
  Globe,
  KeyRound,
  Lock,
  ShieldCheck,
} from 'lucide-react';
import {
  AuthChallenge,
  GlobalRole,
  LoginSchema,
  type LoginInput,
} from '@smart-lms/shared';
import type { ApiSchemas } from '@smart-lms/shared/generated';
import { apiClientRequest, ClientApiError, getPublicApiBaseUrl } from '@/lib/api-client';
import { clearEphemeralGitTokens } from '@/lib/ephemeral-git-tokens';
import { getRoleDefaultPath } from '@/lib/auth-edge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { useToast } from '@/components/ui/toast-provider';

interface LoginFormProps {
  publicStatus: ApiSchemas['PublicSystemStatusResponseDto'] | null;
}

export function LoginForm({ publicStatus }: LoginFormProps): React.ReactElement {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { pushToast } = useToast();
  const [serverError, setServerError] = React.useState<string | null>(null);

  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<LoginInput>({
    resolver: zodResolver(LoginSchema),
    defaultValues: {
      email: '',
      password: '',
    },
  });

  const onSubmit = async (values: LoginInput): Promise<void> => {
    setServerError(null);
    clearEphemeralGitTokens();
    try {
      const result = await apiClientRequest<ApiSchemas['AuthTokenResponseDto']>(
        '/auth/login',
        {
          method: 'POST',
          body: values,
          skipAutoRefresh: true,
        },
      );

      if (result.challenge === AuthChallenge.TFA_SETUP_REQUIRED) {
        pushToast({
          title: 'Mandatory 2FA Setup Required',
          description: 'Privileged accounts must enroll RFC 6238 TOTP before portal access.',
        });
        router.replace('/2fa/setup');
        router.refresh();
        return;
      }

      if (result.challenge === AuthChallenge.TFA_VERIFY_REQUIRED) {
        pushToast({
          title: 'Two-Factor Verification Required',
          description: 'Enter your 6-digit authenticator or recovery code.',
        });
        router.replace('/2fa/verify');
        router.refresh();
        return;
      }

      const nextDestination = getRoleDefaultPath(result.user.role as GlobalRole);
      pushToast({
        title: 'Signed in',
        description: `Welcome back, ${result.user.fullName}`,
        variant: 'success',
      });
      router.replace(nextDestination);
      router.refresh();
    } catch (err: unknown) {
      if (err instanceof ClientApiError) {
        setServerError(err.message);
      } else {
        setServerError('Authentication failed. Please check your credentials and try again.');
      }
    }
  };

  const maintenanceActive = publicStatus?.maintenance?.enabled === true;
  const sessionExpired = searchParams.get('sessionExpired') === '1';
  const oauthApiBase = getPublicApiBaseUrl();

  return (
    <div className="space-y-6">
      {maintenanceActive && (
        <div
          data-testid="login-maintenance-banner"
          className="rounded-lg border border-amber-300 bg-amber-50 p-4 text-amber-950"
        >
          <div className="flex items-start gap-3">
            <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-600" />
            <div className="space-y-1 text-xs">
              <p className="font-semibold">Emergency Maintenance Active</p>
              <p>
                {publicStatus?.maintenance.reason ??
                  'Platform access is temporarily restricted to SysAdmin recovery accounts.'}
              </p>
            </div>
          </div>
        </div>
      )}

      {sessionExpired && (
        <div className="rounded-lg border border-slate-200 bg-slate-50 px-4 py-3 text-xs text-slate-700">
          Your device session has expired or was remotely revoked. Please sign in again.
        </div>
      )}

      {serverError && (
        <div
          role="alert"
          data-testid="login-error-alert"
          className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800"
        >
          {serverError}
        </div>
      )}

      <form onSubmit={handleSubmit(onSubmit)} className="space-y-4" noValidate>
        <div className="space-y-1.5">
          <Label htmlFor="email">Institutional Email</Label>
          <Input
            id="email"
            type="email"
            autoComplete="email"
            placeholder="name@lms.edu"
            data-testid="login-email-input"
            {...register('email')}
          />
          {errors.email && (
            <p className="text-xs font-medium text-red-600">{errors.email.message}</p>
          )}
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="password">Password</Label>
          <Input
            id="password"
            type="password"
            autoComplete="current-password"
            placeholder="••••••••••••"
            data-testid="login-password-input"
            {...register('password')}
          />
          {errors.password && (
            <p className="text-xs font-medium text-red-600">{errors.password.message}</p>
          )}
        </div>

        <Button
          type="submit"
          className="w-full"
          size="lg"
          disabled={isSubmitting}
          data-testid="login-submit-button"
        >
          <Lock className="h-4 w-4" />
          {isSubmitting ? 'Authenticating...' : 'Sign In to Workspace'}
        </Button>
      </form>

      <div className="relative">
        <div className="absolute inset-0 flex items-center">
          <span className="w-full border-t border-border" />
        </div>
        <div className="relative flex justify-center text-xs uppercase">
          <span className="bg-card px-2 text-muted-foreground">Institutional Single Sign-On</span>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3" data-testid="oauth-sso-buttons">
        <Button
          type="button"
          variant="outline"
          asChild
          data-testid="oauth-google-btn"
          className="w-full text-xs"
        >
          <a href={`${oauthApiBase}/auth/oauth/google`}>
            <Globe className="h-4 w-4 text-blue-600" />
            Google SSO
          </a>
        </Button>

        <Button
          type="button"
          variant="outline"
          asChild
          data-testid="oauth-gitea-btn"
          className="w-full text-xs"
        >
          <a href={`${oauthApiBase}/auth/oauth/gitea`}>
            <GitBranch className="h-4 w-4 text-emerald-600" />
            Gitea Git
          </a>
        </Button>

        <Button
          type="button"
          variant="outline"
          asChild
          data-testid="oauth-oidc-btn"
          className="w-full text-xs"
        >
          <a href={`${oauthApiBase}/auth/oauth/oidc`}>
            <Building2 className="h-4 w-4 text-indigo-600" />
            Campus OIDC
          </a>
        </Button>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-slate-50 px-3 py-2.5 text-xs text-muted-foreground">
        <span className="inline-flex items-center gap-1.5 font-medium text-slate-700">
          <ShieldCheck className="h-4 w-4 text-primary" />
          Zero-Trust 4-Tier RBAC
        </span>
        <Badge variant="outline" className="gap-1 text-[11px]">
          <KeyRound className="h-3 w-3" />
          RFC 6238 TOTP Protected
        </Badge>
      </div>
    </div>
  );
}
