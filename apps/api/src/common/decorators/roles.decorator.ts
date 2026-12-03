import { SetMetadata } from '@nestjs/common';
import { GlobalRole } from '@smart-lms/shared';

export const ROLES_KEY = 'roles';
export const Roles = (...roles: GlobalRole[]): MethodDecorator & ClassDecorator =>
  SetMetadata(ROLES_KEY, roles);
