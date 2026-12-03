import * as React from 'react';
import Link from 'next/link';
import { ArrowRight, BookOpen, GitBranch, Layers, TrendingUp } from 'lucide-react';
import type { ApiSchemas } from '@smart-lms/shared/generated';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';

interface SectionsDashboardGridProps {
  roleMode: 'TEACHER' | 'STUDENT';
  sections: ApiSchemas['EnrolledSectionResponseDto'][];
}

export function SectionsDashboardGrid({
  roleMode,
  sections,
}: SectionsDashboardGridProps): React.ReactElement {
  const baseHref = roleMode === 'TEACHER' ? '/teacher/sections' : '/student/sections';

  return (
    <div
      className="space-y-6"
      data-testid={`${roleMode.toLowerCase()}-sections-dashboard`}
    >
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-slate-900">
          {roleMode === 'TEACHER'
            ? 'Assigned Course Sections Studio'
            : 'My Enrolled Asynchronous Courses'}
        </h1>
        <p className="text-sm text-muted-foreground">
          {roleMode === 'TEACHER'
            ? 'Scoped strictly to your assigned sections via CourseContextGuard.'
            : 'Sequential self-paced curriculum, multi-modal submissions, and automated telemetry attendance.'}
        </p>
      </div>

      {sections.length === 0 ? (
        <Card>
          <CardContent className="py-12 text-center text-sm text-muted-foreground">
            No active course sections are currently enrolled for your account.
          </CardContent>
        </Card>
      ) : (
        <div className="grid gap-5 md:grid-cols-2 xl:grid-cols-3">
          {sections.map((sec) => (
            <Card
              key={sec.sectionId}
              data-testid={`enrolled-section-card-${sec.sectionCode}`}
              className="flex flex-col justify-between transition-shadow hover:shadow-md"
            >
              <CardHeader className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <Badge variant="default">{sec.term.code}</Badge>
                  <Badge variant="success">{sec.sectionStatus}</Badge>
                </div>
                <CardTitle className="text-lg">
                  {sec.sectionCode}: {sec.course.title}
                </CardTitle>
                <CardDescription>
                  {sec.course.departmentName} • {sec.course.credits} Credits • Role:{' '}
                  <strong>{sec.sectionRole}</strong>
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="grid grid-cols-3 gap-2 rounded-lg bg-slate-50 p-3 text-center text-xs">
                  <div>
                    <p className="font-bold text-slate-900">{sec.moduleCount}</p>
                    <p className="text-[11px] text-muted-foreground">Modules</p>
                  </div>
                  <div>
                    <p className="font-bold text-slate-900">{sec.assignmentCount}</p>
                    <p className="text-[11px] text-muted-foreground">Assignments</p>
                  </div>
                  <div>
                    <p className="font-bold text-emerald-700">
                      {sec.attendanceRate.toFixed(0)}%
                    </p>
                    <p className="text-[11px] text-muted-foreground">Attendance</p>
                  </div>
                </div>

                {roleMode === 'STUDENT' && (
                  <div className="space-y-1">
                    <div className="flex justify-between text-xs">
                      <span className="inline-flex items-center gap-1 text-muted-foreground">
                        <TrendingUp className="h-3.5 w-3.5 text-emerald-600" />
                        Telemetry Attendance Progress
                      </span>
                      <span className="font-semibold">{sec.attendanceRate.toFixed(0)}%</span>
                    </div>
                    <div className="h-2 w-full rounded-full bg-slate-100">
                      <div
                        className="h-2 rounded-full bg-emerald-600"
                        style={{
                          width: `${Math.min(100, Math.max(4, sec.attendanceRate))}%`,
                        }}
                      />
                    </div>
                  </div>
                )}

                {sec.giteaOrgName && (
                  <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
                    <GitBranch className="h-3.5 w-3.5 text-slate-600" />
                    Gitea Org: <code className="font-mono">{sec.giteaOrgName}</code>
                  </div>
                )}

                <Button asChild className="w-full" data-testid={`enter-section-${sec.sectionCode}-btn`}>
                  <Link href={`${baseHref}/${sec.sectionId}`}>
                    {roleMode === 'TEACHER' ? (
                      <>
                        <Layers className="h-4 w-4" />
                        Open Teaching Studio
                      </>
                    ) : (
                      <>
                        <BookOpen className="h-4 w-4" />
                        Enter Course Workspace
                      </>
                    )}
                    <ArrowRight className="ml-auto h-4 w-4" />
                  </Link>
                </Button>
              </CardContent>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
