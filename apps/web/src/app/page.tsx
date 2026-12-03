import { redirect } from 'next/navigation';
import { cookies } from 'next/headers';
import { AUTH_ACCESS_COOKIE_NAME } from '@smart-lms/shared';
import {
  getRoleDefaultPath,
  getTwoFactorGatePath,
  requiresTwoFactorGate,
  verifyEdgeAccessToken,
} from '@/lib/auth-edge';

export default async function HomePage(): Promise<never> {
  const token = cookies().get(AUTH_ACCESS_COOKIE_NAME)?.value;
  const claims = await verifyEdgeAccessToken(token);

  if (!claims) {
    redirect('/login');
  }

  if (requiresTwoFactorGate(claims)) {
    redirect(getTwoFactorGatePath(claims));
  }

  redirect(getRoleDefaultPath(claims.role));
}
