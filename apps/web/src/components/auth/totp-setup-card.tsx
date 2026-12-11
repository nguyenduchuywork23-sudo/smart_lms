'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import {
  CheckCircle2,
  Copy,
  Download,
  KeyRound,
  Loader2,
  QrCode,
  ShieldCheck,
} from 'lucide-react';
import {
  GlobalRole,
  TotpCodeSchema,
  type TotpCodeInput,
} from '@smart-lms/shared';
import type { ApiSchemas } from '@smart-lms/shared/generated';
import { apiClientRequest, ClientApiError } from '@/lib/api-client';
import { getRoleDefaultPath } from '@/lib/auth-edge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { useToast } from '@/components/ui/toast-provider';

export function TotpSetupCard(): React.ReactElement {
  const router = useRouter();
  const { pushToast } = useToast();
  const [setupData, setSetupData] = React.useState<ApiSchemas['TotpSetupResponseDto'] | null>(null);
  const [loadingSetup, setLoadingSetup] = React.useState<boolean>(true);
  const [errorMsg, setErrorMsg] = React.useState<string | null>(null);
  const [recoveryModal, setRecoveryModal] = React.useState<{
    codes: string[];
    role: GlobalRole;
  } | null>(null);

  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
  } = useForm<TotpCodeInput>({
    resolver: zodResolver(TotpCodeSchema),
    defaultValues: { code: '' },
  });

  const setupInitiatedRef = React.useRef<boolean>(false);
  const isMountedRef = React.useRef<boolean>(true);

  const initSetup = React.useCallback(async (): Promise<void> => {
    setLoadingSetup(true);
    setErrorMsg(null);
    try {
      const res = await apiClientRequest<ApiSchemas['TotpSetupResponseDto']>(
        '/auth/2fa/setup',
        {
          method: 'POST',
          body: {},
          skipAutoRefresh: true,
        },
      );
      if (isMountedRef.current) {
        setSetupData(res);
      }
    } catch (err: unknown) {
      if (isMountedRef.current) {
        setErrorMsg(
          err instanceof ClientApiError
            ? err.message
            : 'Failed to initialize TOTP 2FA secret.',
        );
      }
    } finally {
      if (isMountedRef.current) {
        setLoadingSetup(false);
      }
    }
  }, []);

  React.useEffect(() => {
    isMountedRef.current = true;
    if (!setupInitiatedRef.current) {
      setupInitiatedRef.current = true;
      void initSetup();
    }
    return () => {
      isMountedRef.current = false;
    };
  }, [initSetup]);

  const onEnableSubmit = async (values: TotpCodeInput): Promise<void> => {
    setErrorMsg(null);
    try {
      const enabled = await apiClientRequest<ApiSchemas['EnableTotpResponseDto']>(
        '/auth/2fa/enable',
        {
          method: 'POST',
          body: { code: values.code },
          skipAutoRefresh: true,
        },
      );
      pushToast({
        title: 'RFC 6238 TOTP 2FA Activated',
        description: 'Save your 10 single-use recovery codes before continuing.',
        variant: 'success',
      });
      setRecoveryModal({
        codes: enabled.recoveryCodes,
        role: enabled.user.role as GlobalRole,
      });
    } catch (err: unknown) {
      setErrorMsg(
        err instanceof ClientApiError
          ? err.message
          : 'Invalid 6-digit TOTP code. Ensure your device clock is synced.',
      );
    }
  };

  const handleCopyCodes = async (): Promise<void> => {
    if (!recoveryModal) return;
    await navigator.clipboard.writeText(recoveryModal.codes.join('\n'));
    pushToast({
      title: 'Recovery Codes Copied',
      description: '10 single-use recovery codes copied to clipboard.',
      variant: 'success',
    });
  };

  const handleDownloadCodes = (): void => {
    if (!recoveryModal) return;
    const content = [
      'Smart LMS — Single-Use RFC 6238 2FA Recovery Codes',
      `Generated: ${new Date().toISOString()}`,
      '--------------------------------------------------',
      ...recoveryModal.codes,
    ].join('\n');
    const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'smart-lms-recovery-codes.txt';
    link.click();
    URL.revokeObjectURL(url);
  };

  const handleContinueToPortal = (): void => {
    if (!recoveryModal) return;
    const target = getRoleDefaultPath(recoveryModal.role);
    router.replace(target);
    router.refresh();
  };

  if (loadingSetup) {
    return (
      <div className="flex flex-col items-center justify-center space-y-3 py-10">
        <Loader2 className="h-8 w-8 animate-spin text-primary" />
        <p className="text-sm text-muted-foreground">
          Generating AES-256-GCM encrypted TOTP secret...
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {errorMsg && (
        <div
          role="alert"
          data-testid="totp-setup-error"
          className="flex items-center justify-between gap-3 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800"
        >
          <span>{errorMsg}</span>
          {!setupData && (
            <Button
              type="button"
              size="sm"
              variant="outline"
              data-testid="totp-retry-setup-btn"
              onClick={() => void initSetup()}
            >
              Retry
            </Button>
          )}
        </div>
      )}

      {setupData && (
        <div className="space-y-5">
          <div className="flex flex-col items-center gap-4 rounded-xl border border-border bg-slate-50 p-5 sm:flex-row">
            <div className="shrink-0 rounded-lg border bg-white p-2 shadow-sm">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={setupData.qrCodeDataUrl}
                alt="RFC 6238 TOTP QR Code"
                data-testid="totp-qr-image"
                className="h-40 w-40"
              />
            </div>
            <div className="space-y-2 text-xs">
              <Badge variant="outline" className="gap-1">
                <QrCode className="h-3.5 w-3.5" />
                {setupData.issuer} • {setupData.accountName}
              </Badge>
              <p className="text-slate-600">
                Scan this QR code with Google Authenticator, 1Password, or Authy, or enter the
                Base32 secret key manually:
              </p>
              <div className="flex items-center gap-2">
                <code
                  data-testid="totp-manual-secret"
                  className="select-all rounded border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs font-semibold tracking-wider text-slate-900"
                >
                  {setupData.secret}
                </code>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    void navigator.clipboard.writeText(setupData.secret);
                    pushToast({ title: 'Secret copied to clipboard' });
                  }}
                >
                  <Copy className="h-3.5 w-3.5" />
                </Button>
              </div>
            </div>
          </div>

          <form onSubmit={handleSubmit(onEnableSubmit)} className="space-y-4" noValidate>
            <div className="space-y-1.5">
              <Label htmlFor="totp-code">6-Digit Authenticator Verification Code</Label>
              <Input
                id="totp-code"
                type="text"
                inputMode="numeric"
                maxLength={6}
                placeholder="123456"
                data-testid="totp-setup-code-input"
                className="font-mono text-lg tracking-[0.35em]"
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
              data-testid="totp-enable-submit-btn"
            >
              <ShieldCheck className="h-4 w-4" />
              {isSubmitting ? 'Verifying & Encrypting...' : 'Verify & Enable Two-Factor Auth'}
            </Button>
          </form>
        </div>
      )}

      <Dialog open={recoveryModal !== null}>
        <DialogContent
          className="max-w-lg"
          data-testid="recovery-codes-modal"
          onPointerDownOutside={(e) => e.preventDefault()}
        >
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <KeyRound className="h-5 w-5 text-emerald-600" />
              Save Your One-Time Recovery Codes
            </DialogTitle>
            <DialogDescription>
              Each recovery code can be used <strong>once</strong> if you lose access to your
              authenticator device. These codes are hashed in PostgreSQL and will never be shown
              again.
            </DialogDescription>
          </DialogHeader>

          <div
            data-testid="recovery-codes-list"
            className="grid grid-cols-2 gap-2 rounded-lg border border-slate-200 bg-slate-50 p-4 font-mono text-xs font-semibold text-slate-900"
          >
            {recoveryModal?.codes.map((rc) => (
              <div
                key={rc}
                data-testid="recovery-code-item"
                className="rounded border border-slate-200 bg-white px-2.5 py-1.5 text-center"
              >
                {rc}
              </div>
            ))}
          </div>

          <DialogFooter className="flex-col gap-2 sm:flex-row sm:justify-between">
            <div className="flex gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => void handleCopyCodes()}
                data-testid="copy-recovery-codes-btn"
              >
                <Copy className="h-3.5 w-3.5" />
                Copy All
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={handleDownloadCodes}
                data-testid="download-recovery-codes-btn"
              >
                <Download className="h-3.5 w-3.5" />
                Download .txt
              </Button>
            </div>
            <Button
              type="button"
              onClick={handleContinueToPortal}
              data-testid="continue-to-portal-btn"
            >
              <CheckCircle2 className="h-4 w-4" />
              Continue to Workspace
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
