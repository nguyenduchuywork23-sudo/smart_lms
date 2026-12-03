import * as React from 'react';
import type { ApiSchemas } from '@smart-lms/shared/generated';
import { apiServerFetch } from '@/lib/api-server';
import { AccessDeniedBoundary } from '@/components/portal/access-denied-boundary';
import { StudentSectionWorkspace } from '@/components/student/StudentSectionWorkspace';

export default async function StudentSectionDetailPage({
  params,
}: {
  params: { sectionId: string };
}): Promise<React.ReactElement> {
  const [curriculumRes, assignmentsRes, gradebookRes] = await Promise.all([
    apiServerFetch<ApiSchemas['CurriculumTreeResponseDto']>(
      `/sections/${params.sectionId}/curriculum`,
    ),
    apiServerFetch<ApiSchemas['AssignmentResponseDto'][]>(
      `/sections/${params.sectionId}/assignments`,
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
        returnHref="/student/dashboard"
        returnLabel="Back to My Courses"
      />
    );
  }

  return (
    <StudentSectionWorkspace
      sectionId={params.sectionId}
      initialTree={curriculumRes.data}
      initialAssignments={assignmentsRes.ok ? assignmentsRes.data : []}
      initialGradebook={gradebookRes.ok ? gradebookRes.data : null}
    />
  );
}
