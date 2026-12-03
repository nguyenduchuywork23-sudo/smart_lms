import { SetMetadata } from '@nestjs/common';

export const ALLOW_PRE_2FA_KEY = 'allowPre2fa';
export const AllowPre2fa = (): MethodDecorator & ClassDecorator =>
  SetMetadata(ALLOW_PRE_2FA_KEY, true);
