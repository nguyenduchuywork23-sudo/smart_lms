import * as React from 'react';
import { FileCode2, ShieldCheck } from 'lucide-react';
import type { ApiSchemas } from '@smart-lms/shared/generated';
import { apiServerFetch } from '@/lib/api-server';
import { toNullableNumber, toNullableString } from '@/lib/curriculum-helpers';
import { formatDateTime } from '@/lib/utils';
import { AccessDeniedBoundary } from '@/components/portal/access-denied-boundary';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';

export default async function StudentSubmissionDetailPage({
  params,
}: {
  params: { sectionId: string; submissionId: string };
}): Promise<React.ReactElement> {
  const res = await apiServerFetch<ApiSchemas['FullSubmissionWorkspaceDto']>(
    `/sections/${params.sectionId}/submissions/${params.submissionId}`,
  );

  if (!res.ok) {
    return (
      <AccessDeniedBoundary
        errorCode={res.error.errorCode}
        message={res.error.message}
        returnHref={`/student/sections/${params.sectionId}`}
        returnLabel="Return to Section Workspace"
      />
    );
  }

  const sub = res.data;
  const finalScore = toNullableNumber(sub.finalScore);

  return (
    <div className="space-y-6" data-testid="student-submission-detail">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">
            Personal Submission Record
          </h1>
          <p className="text-sm text-muted-foreground">
            Append-only non-repudiable attempt history protected by SQLSTATE 55000 trigger.
          </p>
        </div>
        <Badge variant="success">{sub.status}</Badge>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <FileCode2 className="h-5 w-5 text-primary" />
            Attempt History ({sub.attempts.length})
          </CardTitle>
          <CardDescription>
            Final Score: {finalScore !== null ? `${finalScore}` : 'Pending Grading'}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Attempt #</TableHead>
                <TableHead>Mode</TableHead>
                <TableHead>SHA-256 Digest</TableHead>
                <TableHead>Late Penalty</TableHead>
                <TableHead>Submitted UTC</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {sub.attempts.map((att) => {
                const sha = toNullableString(att.sha256);
                return (
                  <TableRow key={att.id}>
                    <TableCell className="font-semibold">Attempt #{att.attemptNumber}</TableCell>
                    <TableCell>
                      <Badge variant="outline">{att.mode}</Badge>
                    </TableCell>
                    <TableCell className="font-mono text-xs">
                      {sha ? `${sha.slice(0, 16)}…` : '—'}
                      {att.checksumVerified && (
                        <ShieldCheck className="ml-1 inline h-3.5 w-3.5 text-emerald-600" />
                      )}
                    </TableCell>
                    <TableCell>{att.latePenalty}%</TableCell>
                    <TableCell className="text-xs">{formatDateTime(att.submittedAt)}</TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </div>
  );
}
