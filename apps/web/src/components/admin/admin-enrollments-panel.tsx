'use client';

import * as React from 'react';
import { useRouter } from 'next/navigation';
import { Trash2, UserPlus, Users } from 'lucide-react';
import { GlobalRole, SectionRole } from '@smart-lms/shared';
import type { ApiSchemas } from '@smart-lms/shared/generated';
import { apiClientRequest, ClientApiError } from '@/lib/api-client';
import { formatDateTime } from '@/lib/utils';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  SheetContent,
} from '@/components/ui/dialog';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { useToast } from '@/components/ui/toast-provider';

interface AdminEnrollmentsPanelProps {
  initialSections: ApiSchemas['CourseSectionResponseDto'][];
  availableUsers: ApiSchemas['AdminUserItemDto'][];
}

export function AdminEnrollmentsPanel({
  initialSections,
  availableUsers,
}: AdminEnrollmentsPanelProps): React.ReactElement {
  const router = useRouter();
  const { pushToast } = useToast();
  const [sections, setSections] = React.useState(initialSections);
  const [selectedSectionId, setSelectedSectionId] = React.useState<string>(
    initialSections[0]?.id ?? '',
  );
  const [drawerOpen, setDrawerOpen] = React.useState<boolean>(false);
  const [targetRole, setTargetRole] = React.useState<SectionRole>(SectionRole.STUDENT);
  const [selectedUserIds, setSelectedUserIds] = React.useState<string[]>([]);
  const [overrideCapacity, setOverrideCapacity] = React.useState<boolean>(false);
  const [submitting, setSubmitting] = React.useState<boolean>(false);

  const activeSection = sections.find((s) => s.id === selectedSectionId) ?? sections[0];

  const reloadSections = async (): Promise<void> => {
    const latest = await apiClientRequest<ApiSchemas['CourseSectionResponseDto'][]>(
      '/admin/sections',
    );
    setSections(latest);
  };

  const eligibleUsers = availableUsers.filter((u) => {
    if (targetRole === SectionRole.TEACHER) {
      return u.role === GlobalRole.TEACHER;
    }
    if (targetRole === SectionRole.STUDENT) {
      return u.role === GlobalRole.STUDENT;
    }
    return u.role === GlobalRole.TEACHER || u.role === GlobalRole.STUDENT;
  });

  const handleAssignEnrollments = async (): Promise<void> => {
    if (!activeSection || selectedUserIds.length === 0) return;
    setSubmitting(true);
    try {
      const res = await apiClientRequest<ApiSchemas['CreateSectionEnrollmentsResponseDto']>(
        `/admin/sections/${activeSection.id}/enrollments`,
        {
          method: 'POST',
          body: {
            userIds: selectedUserIds,
            sectionRole: targetRole,
            overrideCapacity,
          },
        },
      );
      await reloadSections();
      setDrawerOpen(false);
      setSelectedUserIds([]);
      pushToast({
        title: `Assigned ${res.enrolledCount} Enrollment(s)`,
        description: 'Redis CourseContextGuard cache invalidated instantaneously.',
        variant: 'success',
      });
      router.refresh();
    } catch (err: unknown) {
      pushToast({
        title: 'Enrollment Rejected',
        description: err instanceof ClientApiError ? err.message : 'Unable to assign enrollments',
        variant: 'destructive',
      });
    } finally {
      setSubmitting(false);
    }
  };

  const handleRemoveEnrollment = async (enrollmentId: string): Promise<void> => {
    if (!activeSection) return;
    try {
      await apiClientRequest(
        `/admin/sections/${activeSection.id}/enrollments/${enrollmentId}`,
        { method: 'DELETE' },
      );
      await reloadSections();
      pushToast({
        title: 'Enrollment Removed',
        description: 'Redis ctx:enroll key flushed immediately.',
        variant: 'success',
      });
      router.refresh();
    } catch (err: unknown) {
      pushToast({
        title: 'Remove Failed',
        description: err instanceof ClientApiError ? err.message : 'Unable to remove enrollment',
        variant: 'destructive',
      });
    }
  };

  return (
    <div className="space-y-6" data-testid="admin-enrollments-panel">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">
            Section Roster &amp; Enrollment Automation
          </h1>
          <p className="text-sm text-muted-foreground">
            Assign Teachers, TAs, and Students with capacity enforcement and zero-stale-window Redis
            context cache invalidation.
          </p>
        </div>

        <div className="flex items-center gap-3">
          <select
            value={selectedSectionId}
            onChange={(e) => setSelectedSectionId(e.target.value)}
            data-testid="enrollment-section-selector"
            className="h-9 rounded-md border border-input bg-card px-3 text-sm font-medium"
          >
            {sections.map((s) => (
              <option key={s.id} value={s.id}>
                {s.sectionCode} ({s.termCode}) — {s.studentCount}/{s.capacity}
              </option>
            ))}
          </select>

          <Button
            type="button"
            onClick={() => setDrawerOpen(true)}
            disabled={!activeSection}
            data-testid="open-enrollment-drawer-btn"
          >
            <UserPlus className="h-4 w-4" />
            Assign Members
          </Button>
        </div>
      </div>

      {activeSection && (
        <Card>
          <CardHeader>
            <div className="flex items-center justify-between">
              <div>
                <CardTitle className="flex items-center gap-2">
                  <Users className="h-5 w-5 text-primary" />
                  {activeSection.sectionCode} — {activeSection.courseTitle}
                </CardTitle>
                <CardDescription>
                  Instructors: {activeSection.teacherCount} • Students:{' '}
                  <strong data-testid="section-roster-counts">
                    {activeSection.studentCount} / {activeSection.capacity}
                  </strong>
                </CardDescription>
              </div>
              <Badge variant="outline">{activeSection.giteaOrgName ?? 'No Gitea Org'}</Badge>
            </div>
          </CardHeader>
          <CardContent>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Member</TableHead>
                  <TableHead>Institutional Code</TableHead>
                  <TableHead>Section Role</TableHead>
                  <TableHead>Attendance Rate</TableHead>
                  <TableHead>Enrolled At</TableHead>
                  <TableHead className="text-right">Action</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {activeSection.enrollments.map((enr) => (
                  <TableRow key={enr.id} data-testid={`enrollment-row-${enr.userEmail}`}>
                    <TableCell>
                      <p className="font-medium">{enr.userFullName ?? enr.userId}</p>
                      <p className="text-xs text-muted-foreground">{enr.userEmail}</p>
                    </TableCell>
                    <TableCell className="font-mono text-xs">
                      {enr.institutionalCode ?? '—'}
                    </TableCell>
                    <TableCell>
                      <Badge
                        variant={enr.sectionRole === SectionRole.TEACHER ? 'default' : 'secondary'}
                      >
                        {enr.sectionRole}
                      </Badge>
                    </TableCell>
                    <TableCell>{enr.attendanceRate.toFixed(0)}%</TableCell>
                    <TableCell className="text-xs">{formatDateTime(enr.enrolledAt)}</TableCell>
                    <TableCell className="text-right">
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => void handleRemoveEnrollment(enr.id)}
                        data-testid={`remove-enrollment-${enr.userEmail}-btn`}
                      >
                        <Trash2 className="h-3.5 w-3.5 text-red-600" />
                        Remove
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      )}

      <Dialog open={drawerOpen} onOpenChange={setDrawerOpen}>
        <SheetContent data-testid="enrollment-assign-drawer">
          <DialogHeader>
            <DialogTitle>Assign Enrollments to {activeSection?.sectionCode}</DialogTitle>
            <DialogDescription>
              Select section role and institutional accounts to enroll immediately.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4">
            <div className="space-y-1.5">
              <Label>Section Role</Label>
              <select
                value={targetRole}
                onChange={(e) => {
                  setTargetRole(e.target.value as SectionRole);
                  setSelectedUserIds([]);
                }}
                data-testid="enrollment-role-select"
                className="flex h-9 w-full rounded-md border border-input bg-card px-3 text-sm"
              >
                <option value={SectionRole.STUDENT}>STUDENT</option>
                <option value={SectionRole.TEACHER}>TEACHER</option>
                <option value={SectionRole.TA}>TA</option>
              </select>
            </div>

            <div className="flex items-center justify-between rounded-lg border bg-slate-50 p-3">
              <Label htmlFor="override-cap" className="text-xs">
                Override Section Capacity Ceiling ({activeSection?.capacity})
              </Label>
              <Switch
                id="override-cap"
                checked={overrideCapacity}
                onCheckedChange={setOverrideCapacity}
              />
            </div>

            <div className="space-y-2">
              <Label>Select Users ({selectedUserIds.length} chosen)</Label>
              <div className="max-h-72 space-y-1.5 overflow-y-auto rounded-lg border p-2.5">
                {eligibleUsers.map((u) => {
                  const checked = selectedUserIds.includes(u.id);
                  return (
                    <label
                      key={u.id}
                      className="flex cursor-pointer items-center justify-between rounded px-2.5 py-2 text-xs hover:bg-slate-50"
                    >
                      <div>
                        <p className="font-medium text-slate-900">{u.fullName}</p>
                        <p className="text-muted-foreground">{u.email}</p>
                      </div>
                      <input
                        type="checkbox"
                        checked={checked}
                        data-testid={`enroll-checkbox-${u.email}`}
                        onChange={(e) => {
                          if (e.target.checked) {
                            setSelectedUserIds((prev) => [...prev, u.id]);
                          } else {
                            setSelectedUserIds((prev) => prev.filter((id) => id !== u.id));
                          }
                        }}
                      />
                    </label>
                  );
                })}
              </div>
            </div>
          </div>

          <DialogFooter>
            <Button
              type="button"
              disabled={submitting || selectedUserIds.length === 0}
              onClick={() => void handleAssignEnrollments()}
              data-testid="submit-enrollments-btn"
            >
              {submitting ? 'Enrolling...' : `Confirm Enrollment (${selectedUserIds.length})`}
            </Button>
          </DialogFooter>
        </SheetContent>
      </Dialog>
    </div>
  );
}
