import * as React from 'react';
import { ShieldAlert } from 'lucide-react';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { TotpSetupCard } from '@/components/auth/totp-setup-card';

export default function TwoFactorSetupPage(): React.ReactElement {
  return (
    <main className="flex min-h-screen items-center justify-center bg-slate-100 p-6">
      <Card className="w-full max-w-xl shadow-lg">
        <CardHeader className="space-y-2">
          <div className="flex items-center justify-between">
            <Badge variant="warning" className="gap-1">
              <ShieldAlert className="h-3.5 w-3.5" />
              RFC 6238 TOTP Enrollment
            </Badge>
            <span className="text-xs text-muted-foreground">AES-256-GCM Protected</span>
          </div>
          <CardTitle className="text-2xl font-bold">
            Configure Two-Factor Authentication
          </CardTitle>
          <CardDescription>
            SysAdmin and Admin accounts require active RFC 6238 TOTP protection prior to accessing
            administrative endpoints. Teachers and Students may also enable 2FA for enhanced
            security.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <TotpSetupCard />
        </CardContent>
      </Card>
    </main>
  );
}
