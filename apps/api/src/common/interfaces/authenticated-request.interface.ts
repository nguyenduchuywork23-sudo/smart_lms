import { Request } from 'express';
import { AuthTokenScope, GlobalRole, JwtAccessPayload, SectionRole } from '@smart-lms/shared';

export interface AuthenticatedUser extends JwtAccessPayload {
  id: string;
  sub: string;
  email: string;
  role: GlobalRole;
  tfaEnabled: boolean;
  tfaVerified: boolean;
  sessionId: string;
  jti: string;
  scope?: AuthTokenScope;
}

export interface ResolvedCourseContext {
  sectionId: string;
  sectionRole: SectionRole;
}

export interface AuthenticatedRequest extends Request {
  user?: AuthenticatedUser;
  cookies: Record<string, string | undefined>;
  courseContext?: ResolvedCourseContext;
  rawBody?: Buffer;
}
