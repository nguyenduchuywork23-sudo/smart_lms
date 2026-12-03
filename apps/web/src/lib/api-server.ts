import { cookies } from 'next/headers';
import { redirect } from 'next/navigation';
import {
  AUTH_ACCESS_COOKIE_NAME,
  GlobalRole,
  type ApiErrorBody,
} from '@smart-lms/shared';
import type {
  ApiSchemas,
  OperationSuccessResponse,
  PathMethodOperation,
  paths,
} from '@smart-lms/shared/generated';
import { getRoleDefaultPath } from './auth-edge';

export type ServerApiResult<T> =
  | { ok: true; status: number; data: T }
  | { ok: false; status: number; error: ApiErrorBody };

export function getInternalApiBaseUrl(): string {
  return (
    process.env.INTERNAL_API_URL ??
    process.env.NEXT_PUBLIC_API_URL ??
    'http://localhost:4000/api/v1'
  ).replace(/\/$/, '');
}

function buildFallbackError(status: number, endpoint: string, message: string): ApiErrorBody {
  return {
    statusCode: status,
    errorCode: status === 403 ? 'FORBIDDEN' : status === 401 ? 'UNAUTHORIZED' : 'API_ERROR',
    message,
    path: endpoint,
    timestamp: new Date().toISOString(),
  };
}

export async function apiServerFetch<T>(
  endpoint: string,
  options?: {
    method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
    body?: unknown;
    tags?: string[];
    skipAuthRedirect?: boolean;
  },
): Promise<ServerApiResult<T>> {
  const cookieStore = cookies();
  const accessToken = cookieStore.get(AUTH_ACCESS_COOKIE_NAME)?.value;

  const headers: Record<string, string> = {
    Accept: 'application/json',
  };

  if (options?.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }

  if (accessToken) {
    headers.Authorization = `Bearer ${accessToken}`;
    headers.Cookie = `${AUTH_ACCESS_COOKIE_NAME}=${accessToken}`;
  }

  const normalizedEndpoint = endpoint.startsWith('/') ? endpoint : `/${endpoint}`;
  const url = `${getInternalApiBaseUrl()}${normalizedEndpoint}`;

  let res: Response;
  try {
    res = await fetch(url, {
      method: options?.method ?? 'GET',
      headers,
      body: options?.body !== undefined ? JSON.stringify(options.body) : undefined,
      cache: 'no-store',
      ...(options?.tags ? { next: { tags: options.tags } } : {}),
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Unable to reach Smart LMS API';
    return {
      ok: false,
      status: 503,
      error: buildFallbackError(503, normalizedEndpoint, message),
    };
  }

  if (res.status === 503) {
    let parsed503: Partial<ApiErrorBody> | null = null;
    try {
      parsed503 = (await res.json()) as Partial<ApiErrorBody>;
    } catch {
      parsed503 = null;
    }
    if (
      parsed503?.errorCode === 'SYSTEM_UNDER_MAINTENANCE' &&
      !options?.skipAuthRedirect
    ) {
      redirect('/maintenance');
    }
    return {
      ok: false,
      status: 503,
      error: {
        statusCode: 503,
        errorCode: parsed503?.errorCode ?? 'SERVICE_UNAVAILABLE',
        message: parsed503?.message ?? 'Service temporarily unavailable',
        path: normalizedEndpoint,
        timestamp: parsed503?.timestamp ?? new Date().toISOString(),
      },
    };
  }

  if (!res.ok) {
    let parsedErr: Partial<ApiErrorBody> | null = null;
    try {
      parsedErr = (await res.json()) as Partial<ApiErrorBody>;
    } catch {
      parsedErr = null;
    }

    if (res.status === 401 && !options?.skipAuthRedirect) {
      redirect('/login?sessionExpired=1');
    }

    if (
      res.status === 403 &&
      parsedErr?.errorCode === 'TOTP_2FA_VERIFICATION_REQUIRED' &&
      !options?.skipAuthRedirect
    ) {
      redirect('/2fa/verify');
    }

    return {
      ok: false,
      status: res.status,
      error: {
        statusCode: parsedErr?.statusCode ?? res.status,
        errorCode: parsedErr?.errorCode ?? (res.status === 403 ? 'FORBIDDEN' : 'API_ERROR'),
        message: parsedErr?.message ?? `Request failed with status ${res.status}`,
        details: parsedErr?.details,
        path: parsedErr?.path ?? normalizedEndpoint,
        timestamp: parsedErr?.timestamp ?? new Date().toISOString(),
      },
    };
  }

  const data = (await res.json()) as T;
  return {
    ok: true,
    status: res.status,
    data,
  };
}

export async function apiServerGetContract<P extends keyof paths>(
  fullOpenApiPath: P,
  tags?: string[],
): Promise<ServerApiResult<OperationSuccessResponse<PathMethodOperation<P, 'get'>>>> {
  const relativeEndpoint = String(fullOpenApiPath).replace(/^\/api\/v1/, '');
  return apiServerFetch<OperationSuccessResponse<PathMethodOperation<P, 'get'>>>(
    relativeEndpoint,
    { method: 'GET', tags },
  );
}

export async function requireServerUserProfile(
  expectedRole?: GlobalRole,
): Promise<ApiSchemas['AuthUserProfileDto']> {
  const res = await apiServerFetch<ApiSchemas['AuthUserProfileDto']>('/auth/me');
  if (!res.ok) {
    redirect('/login?sessionExpired=1');
  }

  const profile = res.data;
  const isPrivileged =
    profile.role === GlobalRole.SYSADMIN || profile.role === GlobalRole.ADMIN;

  if ((isPrivileged || profile.totpEnabled) && !profile.tfaVerified) {
    redirect(profile.totpEnabled ? '/2fa/verify' : '/2fa/setup');
  }

  if (expectedRole && profile.role !== expectedRole) {
    const dest = getRoleDefaultPath(profile.role as GlobalRole);
    redirect(`${dest}?forbidden=1`);
  }

  return profile;
}
