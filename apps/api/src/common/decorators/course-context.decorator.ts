import { SetMetadata } from '@nestjs/common';
import { SectionRole } from '@smart-lms/shared';

export const COURSE_CONTEXT_KEY = 'courseContext';

export type CourseContextIdSource =
  | 'sectionId'
  | 'moduleId'
  | 'lessonId'
  | 'ruleId'
  | 'assignmentId'
  | 'submissionId'
  | 'attemptId'
  | 'ticketId'
  | 'threadId'
  | 'annotationId'
  | 'peerReviewId';

export interface CourseContextOptions {
  idSource: CourseContextIdSource;
  paramName?: string;
  sectionRoles?: SectionRole[];
  checkOwnership?: boolean;
  allowAdminRead?: boolean;
}

export const CourseContext = (
  options: CourseContextOptions,
): MethodDecorator & ClassDecorator => SetMetadata(COURSE_CONTEXT_KEY, options);
