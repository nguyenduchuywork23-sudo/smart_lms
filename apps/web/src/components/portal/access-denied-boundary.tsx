import * as React from 'react';
import Link from 'next/link';
import { ShieldOff, ArrowLeft } from 'lucide-react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';

interface AccessDeniedBoundaryProps {
  errorCode?: string;
  message?: string;
  returnHref: string;
  returnLabel?: string;
}

export function AccessDeniedBoundary({
  errorCode = 'COURSE_CONTEXT_ACCESS_DENIED',
  message = 'You do not have permission or ownership rights to view this academic resource.',
  returnHref,
  returnLabel = 'Return to Workspace',
}: AccessDeniedBoundaryProps): React.ReactElement {
  return (
    <div
      data-testid="access-denied-boundary"
      className="mx-auto my-12 max-w-xl"
    >
      <Card className="border-red-200 shadow-md">
        <CardHeader className="space-y-2">
          <div className="flex items-center justify-between">
            <Badge variant="destructive">HTTP 403 Access Denied</Badge>
            <code
              data-testid="access-denied-code"
              className="rounded bg-red-50 px-2 py-0.5 font-mono text-xs text-red-800"
            >
              {errorCode}
            </code>
          </div>
          <CardTitle className="flex items-center gap-2 text-xl font-bold text-slate-900">
            <ShieldOff className="h-6 w-6 text-red-600" />
            403 Access Denied — Anti-IDOR Boundary
          </CardTitle>
          <CardDescription className="text-slate-700">{message}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <p className="rounded-lg bg-slate-50 p-3 text-xs text-muted-foreground">
            Dual-Layer Authorization (<code>RolesGuard</code> + Redis-cached{' '}
            <code>CourseContextGuard</code>) blocked this request and recorded an immutable
            security audit entry.
          </p>
          <Button asChild>
            <Link href={returnHref}>
              <ArrowLeft className="h-4 w-4" />
              {returnLabel}
            </Link>
          </Button>
        </CardContent>
      </Card>
    </div>
  );
}
