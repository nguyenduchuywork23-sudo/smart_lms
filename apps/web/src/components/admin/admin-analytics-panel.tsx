import * as React from 'react';
import {
  BarChart3,
  BookOpen,
  CheckCircle2,
  GraduationCap,
  TicketCheck,
  TrendingUp,
  Users,
} from 'lucide-react';
import type { ApiSchemas } from '@smart-lms/shared/generated';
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

interface AdminAnalyticsPanelProps {
  analytics: ApiSchemas['AdminAnalyticsOverviewResponseDto'];
}

export function AdminAnalyticsPanel({
  analytics,
}: AdminAnalyticsPanelProps): React.ReactElement {
  const gradeEntries = Object.entries(analytics.gradeDistribution ?? {});
  const maxGradeCount = Math.max(1, ...gradeEntries.map(([, c]) => Number(c) || 0));

  return (
    <div className="space-y-6" data-testid="admin-analytics-overview">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-slate-900">
          Institution-Wide Asynchronous Operations &amp; Analytics
        </h1>
        <p className="text-sm text-muted-foreground">
          Zero-paperwork cohort engagement, telemetry attendance rates, on-time submission KPIs,
          and escalated academic governance metrics.
        </p>
      </div>

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Card data-testid="kpi-active-learners">
          <CardHeader className="pb-2">
            <CardTitle className="flex items-center justify-between text-sm font-medium text-muted-foreground">
              <span>Active Institution Users</span>
              <Users className="h-4 w-4 text-blue-600" />
            </CardTitle>
          </CardHeader>
          <CardContent>
            <p className="text-2xl font-bold text-slate-900">{analytics.totalActiveUsers}</p>
            <p className="mt-1 text-xs text-muted-foreground">
              {analytics.totalActiveStudents} Students • {analytics.totalActiveTeachers} Teachers
            </p>
          </CardContent>
        </Card>

        <Card data-testid="kpi-active-sections">
          <CardHeader className="pb-2">
            <CardTitle className="flex items-center justify-between text-sm font-medium text-muted-foreground">
              <span>Active Course Sections</span>
              <BookOpen className="h-4 w-4 text-indigo-600" />
            </CardTitle>
          </CardHeader>
          <CardContent>
            <p className="text-2xl font-bold text-slate-900">{analytics.totalActiveSections}</p>
            <p className="mt-1 text-xs text-muted-foreground">
              Auto-provisioned Gitea org namespaces
            </p>
          </CardContent>
        </Card>

        <Card data-testid="kpi-attendance-rate">
          <CardHeader className="pb-2">
            <CardTitle className="flex items-center justify-between text-sm font-medium text-muted-foreground">
              <span>Telemetry Attendance Rate</span>
              <TrendingUp className="h-4 w-4 text-emerald-600" />
            </CardTitle>
          </CardHeader>
          <CardContent>
            <p className="text-2xl font-bold text-emerald-700">
              {analytics.overallAttendanceRate.toFixed(1)}%
            </p>
            <p className="mt-1 text-xs text-muted-foreground">
              Verified via S3 video playback heartbeats
            </p>
          </CardContent>
        </Card>

        <Card data-testid="kpi-ontime-rate">
          <CardHeader className="pb-2">
            <CardTitle className="flex items-center justify-between text-sm font-medium text-muted-foreground">
              <span>On-Time Submission Rate</span>
              <CheckCircle2 className="h-4 w-4 text-amber-600" />
            </CardTitle>
          </CardHeader>
          <CardContent>
            <p className="text-2xl font-bold text-slate-900">
              {analytics.submissionOnTimeRate.toFixed(1)}%
            </p>
            <p className="mt-1 text-xs text-muted-foreground">
              Server UTC append-only attempts
            </p>
          </CardContent>
        </Card>
      </div>

      <div className="grid gap-6 lg:grid-cols-3">
        <Card className="lg:col-span-2">
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <GraduationCap className="h-5 w-5 text-primary" />
              Department Asynchronous Engagement Matrix
            </CardTitle>
            <CardDescription>
              Aggregated telemetry attendance and active enrollments across academic departments.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Department</TableHead>
                  <TableHead>Sections</TableHead>
                  <TableHead>Active Enrollments</TableHead>
                  <TableHead>Avg Attendance</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {analytics.departmentBreakdown.map((dept) => (
                  <TableRow key={dept.departmentId}>
                    <TableCell>
                      <span className="font-semibold">{dept.departmentCode}</span>
                      <span className="ml-2 text-xs text-muted-foreground">
                        {dept.departmentName}
                      </span>
                    </TableCell>
                    <TableCell>{dept.sectionCount}</TableCell>
                    <TableCell>{dept.activeEnrollments}</TableCell>
                    <TableCell>
                      <Badge variant="success">
                        {dept.averageAttendanceRate.toFixed(1)}%
                      </Badge>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>

        <div className="space-y-6">
          <Card data-testid="kpi-tickets-card">
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-base">
                <TicketCheck className="h-4 w-4 text-primary" />
                Academic Ticket Governance
              </CardTitle>
            </CardHeader>
            <CardContent className="grid grid-cols-2 gap-3 text-center text-xs">
              <div className="rounded-lg border bg-amber-50 p-3">
                <p className="text-xl font-bold text-amber-800">
                  {analytics.tickets.escalatedAdminCount}
                </p>
                <p className="text-amber-900">Escalated Admin</p>
              </div>
              <div className="rounded-lg border bg-slate-50 p-3">
                <p className="text-xl font-bold text-slate-900">{analytics.tickets.openCount}</p>
                <p className="text-muted-foreground">Open Teacher</p>
              </div>
              <div className="rounded-lg border bg-emerald-50 p-3">
                <p className="text-xl font-bold text-emerald-800">
                  {analytics.tickets.approvedCount}
                </p>
                <p className="text-emerald-900">Approved</p>
              </div>
              <div className="rounded-lg border bg-red-50 p-3">
                <p className="text-xl font-bold text-red-800">
                  {analytics.tickets.rejectedCount}
                </p>
                <p className="text-red-900">Rejected</p>
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-base">
                <BarChart3 className="h-4 w-4 text-primary" />
                Grade Distribution
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-2.5 text-xs">
              {gradeEntries.length === 0 ? (
                <p className="text-muted-foreground">No published grades yet.</p>
              ) : (
                gradeEntries.map(([letter, count]) => {
                  const num = Number(count) || 0;
                  const widthPct = Math.round((num / maxGradeCount) * 100);
                  return (
                    <div key={letter} className="space-y-1">
                      <div className="flex justify-between font-medium">
                        <span>Grade {letter}</span>
                        <span>{num}</span>
                      </div>
                      <div className="h-2 w-full rounded-full bg-slate-100">
                        <div
                          className="h-2 rounded-full bg-primary"
                          style={{ width: `${Math.max(6, widthPct)}%` }}
                        />
                      </div>
                    </div>
                  );
                })
              )}
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  );
}
