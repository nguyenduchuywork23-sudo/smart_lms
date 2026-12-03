import * as React from 'react';
import { ShieldCheck } from 'lucide-react';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { TotpVerifyCard } from '@/components/auth/totp-verify-card';

export default function TwoFactorVerifyPage(): React.ReactElement {
  return (
    <main className="flex min-h-screen items-center justify-center bg-slate-100 p-6">
      <Card className="w-full max-w-md shadow-lg">
        <CardHeader className="space-y-2">
          <Badge variant="default" className="w-fit gap-1">
            <ShieldCheck className="h-3.5 w-3.5" />
            Step-Up 2FA Gate
          </Badge>
          <CardTitle className="text-2xl font-bold">Two-Factor Verification</CardTitle>
          <CardDescription>
            Enter the current 6-digit RFC 6238 code from your authenticator app or a single-use
            recovery code to unlock your workspace.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <TotpVerifyCard />
        </CardContent>
      </Card>
    </main>
  );
}
