import * as React from 'react';
import type { ApiSchemas } from '@smart-lms/shared/generated';
import { apiServerFetch } from '@/lib/api-server';
import { AccessDeniedBoundary } from '@/components/portal/access-denied-boundary';
import { TeacherSectionStudio } from '@/components/teacher/teacher-section-studio';

export default async function TeacherSectionDetailPage({
  params,
}: {
  params: { sectionId: string };
}): Promise<React.ReactElement> {
  const [curriculumRes, assignmentsRes, attendanceRes, ticketsRes, gradebookRes] =
    await Promise.all([
      apiServerFetch<ApiSchemas['CurriculumTreeResponseDto']>(
        `/sections/${params.sectionId}/curriculum`,
      ),
      apiServerFetch<ApiSchemas['AssignmentResponseDto'][]>(
        `/sections/${params.sectionId}/assignments`,
      ),
      apiServerFetch<ApiSchemas['SectionAttendanceMatrixResponseDto']>(
        `/sections/${params.sectionId}/telemetry/attendance`,
      ),
      apiServerFetch<ApiSchemas['TicketItemResponseDto'][]>(
        `/sections/${params.sectionId}/tickets`,
      ),
      apiServerFetch<ApiSchemas['SectionGradebookResponseDto']>(
        `/sections/${params.sectionId}/gradebook`,
      ),
    ]);

  if (!curriculumRes.ok) {
    return (
      <AccessDeniedBoundary
        errorCode={curriculumRes.error.errorCode}
        message={curriculumRes.error.message}
        returnHref="/teacher"
        returnLabel="Back to Assigned Sections"
      />
    );
  }

  return (
    <TeacherSectionStudio
      sectionId={params.sectionId}
      initialTree={curriculumRes.data}
      initialAssignments={assignmentsRes.ok ? assignmentsRes.data : []}
      initialAttendance={attendanceRes.ok ? attendanceRes.data : null}
      initialTickets={ticketsRes.ok ? ticketsRes.data : []}
      initialGradebook={gradebookRes.ok ? gradebookRes.data : null}
    />
  );
}
