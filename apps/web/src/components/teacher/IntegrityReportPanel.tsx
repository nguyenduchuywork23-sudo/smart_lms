'use client';

import * as React from 'react';
import { Camera, RefreshCw, ShieldAlert } from 'lucide-react';
import type { ApiSchemas } from '@smart-lms/shared/generated';
import { apiClientRequest } from '@/lib/api-client';
import { toNullableString } from '@/lib/curriculum-helpers';
import { formatDateTime } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';

export interface IntegrityReportPanelProps {
  sectionId: string;
}

export function IntegrityReportPanel({
  sectionId,
}: IntegrityReportPanelProps): React.ReactElement {
  const [severityFilter, setSeverityFilter] = React.useState<string>('ALL');
  const [report, setReport] =
    React.useState<ApiSchemas['IntegritySectionReportsResponseDto'] | null>(null);
  const [isLoading, setIsLoading] = React.useState(false);

  const loadReports = React.useCallback(async (): Promise<void> => {
    setIsLoading(true);
    try {
      const qs = severityFilter !== 'ALL' ? `?severity=${severityFilter}` : '';
      const res = await apiClientRequest<ApiSchemas['IntegritySectionReportsResponseDto']>(
        `/sections/${sectionId}/integrity/reports${qs}`,
      );
      setReport(res);
    } finally {
      setIsLoading(false);
    }
  }, [sectionId, severityFilter]);

  React.useEffect(() => {
    void loadReports();
  }, [loadReports]);

  return (
    <Card data-testid="integrity-report-panel">
      <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-3">
        <div>
          <CardTitle className="flex items-center gap-2 text-base">
            <ShieldAlert className="h-5 w-5 text-amber-600" />
            Remote Exam Proctoring &amp; Integrity Forensics
          </CardTitle>
          <CardDescription>
            Ranked risk sessions, chronological tab-switch timelines, and 300s TTL pre-signed
            webcam evidence.
          </CardDescription>
        </div>
        <div className="flex items-center gap-2">
          <select
            value={severityFilter}
            onChange={(e) => setSeverityFilter(e.target.value)}
            data-testid="integrity-severity-filter"
            className="rounded-md border px-3 py-1.5 text-xs"
          >
            <option value="ALL">All Severities ({report?.totalSessions ?? 0})</option>
            <option value="CRITICAL">CRITICAL</option>
            <option value="HIGH">HIGH</option>
            <option value="MEDIUM">MEDIUM</option>
            <option value="LOW">LOW</option>
          </select>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={isLoading}
            data-testid="refresh-integrity-reports-btn"
            onClick={() => void loadReports()}
          >
            <RefreshCw className="mr-1 h-3.5 w-3.5" />
            Refresh
          </Button>
        </div>
      </CardHeader>

      <CardContent className="space-y-4">
        {!report || report.sessions.length === 0 ? (
          <p className="py-6 text-center text-xs text-muted-foreground">
            No proctoring telemetry sessions recorded for the selected severity filter.
          </p>
        ) : (
          report.sessions.map((sess) => (
            <div
              key={sess.sessionToken}
              data-testid={`integrity-session-card-${sess.studentEmail}`}
              className="rounded-xl border p-4 space-y-3 text-xs"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <span className="font-semibold text-slate-900">{sess.studentName}</span>{' '}
                  <span className="text-muted-foreground">({sess.studentEmail})</span>
                </div>
                <div className="flex items-center gap-2">
                  <Badge
                    variant={
                      sess.peakSeverity === 'CRITICAL' || sess.peakSeverity === 'HIGH'
                        ? 'destructive'
                        : sess.peakSeverity === 'MEDIUM'
                          ? 'warning'
                          : 'secondary'
                    }
                    data-testid={`integrity-peak-severity-${sess.studentEmail}`}
                  >
                    Peak: {sess.peakSeverity}
                  </Badge>
                  <Badge variant="outline">Tab Switches: {sess.maxTabSwitchCount}</Badge>
                  <Badge variant="outline">Snapshots: {sess.snapshotCount}</Badge>
                </div>
              </div>

              <div className="flex flex-wrap gap-2">
                {sess.events.map((ev) => {
                  const snapUrl = toNullableString(ev.snapshotDownloadUrl);
                  return (
                    <div
                      key={ev.id}
                      className="rounded-lg border bg-slate-50 px-3 py-2 space-y-1.5"
                    >
                      <div className="flex items-center gap-1.5">
                        <Badge variant="outline">{ev.eventType}</Badge>
                        <span className="text-[11px] text-muted-foreground">
                          #{ev.tabSwitchCount} • {formatDateTime(ev.occurredAt)}
                        </span>
                      </div>
                      {snapUrl && (
                        <a
                          href={snapUrl}
                          target="_blank"
                          rel="noreferrer"
                          data-testid="integrity-snapshot-link"
                          className="inline-flex items-center text-[11px] font-medium text-primary hover:underline"
                        >
                          <Camera className="mr-1 h-3 w-3" />
                          View S3 Webcam Snapshot
                        </a>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          ))
        )}
      </CardContent>
    </Card>
  );
}
