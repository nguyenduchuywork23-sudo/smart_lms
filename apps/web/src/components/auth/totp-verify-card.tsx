'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { KeyRound, ShieldCheck } from 'lucide-react';
import {
  GlobalRole,
  VerifyTwoFactorSchema,
  type VerifyTwoFactorInput,
} from '@smart-lms/shared';
import type { ApiSchemas } from '@smart-lms/shared/generated';
import { apiClientRequest, ClientApiError } from '@/lib/api-client';
import { getRoleDefaultPath } from '@/lib/auth-edge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useToast } from '@/components/ui/toast-provider';

export function TotpVerifyCard(): React.ReactElement {
  const router = useRouter();
  const { pushToast } = useToast();
  const [errorMsg, setErrorMsg] = React.useState<string | null>(null);
  const [useRecoveryMode, setUseRecoveryMode] = React.useState<boolean>(false);

  const {
    register,
    handleSubmit,
    reset,
    formState: { errors, isSubmitting },
  } = useForm<VerifyTwoFactorInput>({
    resolver: zodResolver(VerifyTwoFactorSchema),
    defaultValues: { code: '' },
  });

  const onSubmit = async (values: VerifyTwoFactorInput): Promise<void> => {
    setErrorMsg(null);
    try {
      const res = await apiClientRequest<ApiSchemas['VerifyTotpResponseDto']>(
        '/auth/2fa/verify',
        {
          method: 'POST',
          body: { code: values.code.trim() },
          skipAutoRefresh: true,
        },
      );
      pushToast({
        title: '2FA Challenge Verified',
        description: `Session upgraded for ${res.user.email}`,
        variant: 'success',
      });
      const dest = getRoleDefaultPath(res.user.role as GlobalRole);
      router.replace(dest);
      router.refresh();
    } catch (err: unknown) {
      setErrorMsg(
        err instanceof ClientApiError
          ? err.message
          : 'Verification code rejected or replayed within current 30s window.',
      );
    }
  };

  return (
    <div className="space-y-5">
      {errorMsg && (
        <div
          role="alert"
          data-testid="totp-verify-error"
          className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800"
        >
          {errorMsg}
        </div>
      )}

      <form onSubmit={handleSubmit(onSubmit)} className="space-y-4" noValidate>
        <div className="space-y-1.5">
          <Label htmlFor="verify-code">
            {useRecoveryMode ? 'Single-Use Recovery Code' : '6-Digit Authenticator Code'}
          </Label>
          <Input
            id="verify-code"
            type="text"
            placeholder={useRecoveryMode ? 'XXXX-XXXX' : '123456'}
            data-testid="totp-verify-code-input"
            className="font-mono text-base tracking-widest"
            {...register('code')}
          />
          {errors.code && (
            <p className="text-xs font-medium text-red-600">{errors.code.message}</p>
          )}
        </div>

        <Button
          type="submit"
          className="w-full"
          size="lg"
          disabled={isSubmitting}
          data-testid="totp-verify-submit-btn"
        >
          <ShieldCheck className="h-4 w-4" />
          {isSubmitting ? 'Verifying...' : 'Verify & Enter Workspace'}
        </Button>
      </form>

      <div className="flex items-center justify-between border-t border-border pt-4 text-xs">
        <button
          type="button"
          data-testid="toggle-recovery-mode-btn"
          className="inline-flex items-center gap-1.5 font-medium text-primary hover:underline"
          onClick={() => {
            setUseRecoveryMode((prev) => !prev);
            reset({ code: '' });
            setErrorMsg(null);
          }}
        >
          <KeyRound className="h-3.5 w-3.5" />
          {useRecoveryMode
            ? 'Use 6-digit authenticator code instead'
            : 'Use a single-use recovery code'}
        </button>
      </div>
    </div>
  );
}
