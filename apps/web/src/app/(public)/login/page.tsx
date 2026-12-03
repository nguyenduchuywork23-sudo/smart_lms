import * as React from 'react';
import { GraduationCap, Shield, Layers, CheckCircle2 } from 'lucide-react';
import type { ApiSchemas } from '@smart-lms/shared/generated';
import { apiServerFetch } from '@/lib/api-server';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { LoginForm } from '@/components/auth/login-form';

export default async function LoginPage(): Promise<React.ReactElement> {
  const statusRes = await apiServerFetch<ApiSchemas['PublicSystemStatusResponseDto']>(
    '/system/public-status',
    { skipAuthRedirect: true },
  );
  const publicStatus = statusRes.ok ? statusRes.data : null;

  return (
    <main className="flex min-h-screen flex-col lg:flex-row">
      <section className="hidden flex-col justify-between bg-slate-900 p-12 text-white lg:flex lg:w-5/12">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-blue-600 shadow-lg">
            <GraduationCap className="h-6 w-6 text-white" />
          </div>
          <div>
            <p className="text-lg font-bold tracking-tight">Smart LMS</p>
            <p className="text-xs text-slate-400">Zero-Contact Asynchronous Academic Engine</p>
          </div>
        </div>

        <div className="space-y-6">
          <h1 className="text-3xl font-bold leading-tight tracking-tight">
            Deterministic Asynchronous Learning &amp; Non-Repudiable Governance.
          </h1>
          <p className="text-sm leading-relaxed text-slate-300">
            Built with strict 4-tier role segregation across SysAdmin infrastructure operations,
            Admin zero-paperwork academic automation, Teacher curriculum studios, and Student
            self-paced mastery.
          </p>
          <ul className="space-y-3 text-sm text-slate-200">
            <li className="flex items-center gap-2.5">
              <Shield className="h-4 w-4 text-blue-400" />
              Mandatory RFC 6238 TOTP 2FA &amp; Rotating Refresh Token Family Protection
            </li>
            <li className="flex items-center gap-2.5">
              <Layers className="h-4 w-4 text-emerald-400" />
              Dual-Layer RBAC + Redis CourseContextGuard Anti-IDOR Isolation
            </li>
            <li className="flex items-center gap-2.5">
              <CheckCircle2 className="h-4 w-4 text-amber-400" />
              PostgreSQL SQLSTATE 55000 Immutable Audit &amp; Submission Integrity
            </li>
          </ul>
        </div>

        <p className="text-xs text-slate-400">
          Smart LMS Enterprise v{publicStatus?.version ?? '1.0.0'} • System Status:{' '}
          <span className="font-semibold text-emerald-400">
            {publicStatus?.status ?? 'operational'}
          </span>
        </p>
      </section>

      <section className="flex flex-1 items-center justify-center p-6 sm:p-12">
        <Card className="w-full max-w-md border-slate-200 shadow-md">
          <CardHeader className="space-y-1.5">
            <div className="mb-2 flex items-center gap-2 lg:hidden">
              <GraduationCap className="h-6 w-6 text-primary" />
              <span className="font-bold">Smart LMS</span>
            </div>
            <CardTitle className="text-2xl font-bold">Sign in to Smart LMS</CardTitle>
            <CardDescription>
              Authenticate with your institutional credentials or verified SSO provider.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <React.Suspense fallback={<div className="py-8 text-sm text-muted-foreground">Loading authentication portal...</div>}>
              <LoginForm publicStatus={publicStatus} />
            </React.Suspense>
          </CardContent>
        </Card>
      </section>
    </main>
  );
}
