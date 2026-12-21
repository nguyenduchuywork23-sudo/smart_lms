import type { ApiErrorBody } from '@smart-lms/shared';
import type {
  HttpMethod,
  OperationRequestBody,
  OperationSuccessResponse,
  PathMethodOperation,
  paths,
} from '@smart-lms/shared/generated';

export function getPublicApiBaseUrl(): string {
  return (process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000/api/v1').replace(/\/$/, '');
}

import { clearEphemeralGitTokens } from '@/lib/ephemeral-git-tokens';

export class ClientApiError extends Error {
  readonly statusCode: number;
  readonly errorCode: string;
  readonly details?: unknown;

  constructor(body: ApiErrorBody) {
    super(body.message);
    this.name = 'ClientApiError';
    this.statusCode = body.statusCode;
    this.errorCode = body.errorCode;
    this.details = body.details;
  }
}

let inFlightRefreshPromise: Promise<boolean> | null = null;

export async function attemptSilentTokenRefresh(): Promise<boolean> {
  if (inFlightRefreshPromise) {
    return inFlightRefreshPromise;
  }

  inFlightRefreshPromise = (async () => {
    try {
      const res = await fetch(`${getPublicApiBaseUrl()}/auth/refresh`, {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({}),
      });
      return res.ok;
    } catch {
      return false;
    } finally {
      inFlightRefreshPromise = null;
    }
  })();

  return inFlightRefreshPromise;
}

export interface ClientRequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: unknown;
  formData?: FormData;
  skipAutoRefresh?: boolean;
  skipRedirectOn401?: boolean;
}

export async function apiClientRequest<T>(
  endpoint: string,
  options: ClientRequestOptions = {},
): Promise<T> {
  const normalizedEndpoint = endpoint.startsWith('/') ? endpoint : `/${endpoint}`;
  const url = `${getPublicApiBaseUrl()}${normalizedEndpoint}`;

  const executeFetch = async (): Promise<Response> => {
    const headers: Record<string, string> = {
      Accept: 'application/json',
    };
    let serializedBody: BodyInit | undefined;

    if (options.formData) {
      serializedBody = options.formData;
    } else if (options.body !== undefined) {
      headers['Content-Type'] = 'application/json';
      serializedBody = JSON.stringify(options.body);
    }

    return fetch(url, {
      method: options.method ?? 'GET',
      credentials: 'include',
      headers,
      body: serializedBody,
    });
  };

  let res = await executeFetch();

  const isAuthBootstrapEndpoint =
    normalizedEndpoint.startsWith('/auth/login') ||
    normalizedEndpoint.startsWith('/auth/refresh') ||
    normalizedEndpoint.startsWith('/auth/2fa/');

  if (res.status === 401 && !isAuthBootstrapEndpoint && !options.skipAutoRefresh) {
    const refreshed = await attemptSilentTokenRefresh();
    if (refreshed) {
      res = await executeFetch();
    } else if (!options.skipRedirectOn401 && typeof window !== 'undefined') {
      clearEphemeralGitTokens();
      window.location.assign('/login?sessionExpired=1');
    }
  }

  if (res.status === 503 && typeof window !== 'undefined') {
    let parsed503: Partial<ApiErrorBody> | null = null;
    try {
      parsed503 = (await res.clone().json()) as Partial<ApiErrorBody>;
    } catch {
      parsed503 = null;
    }
    if (
      parsed503?.errorCode === 'SYSTEM_UNDER_MAINTENANCE' &&
      !window.location.pathname.startsWith('/sysadmin') &&
      window.location.pathname !== '/maintenance'
    ) {
      window.location.assign('/maintenance');
    }
  }

  if (!res.ok) {
    let parsedErr: Partial<ApiErrorBody> | null = null;
    try {
      parsedErr = (await res.json()) as Partial<ApiErrorBody>;
    } catch {
      parsedErr = null;
    }

    throw new ClientApiError({
      statusCode: parsedErr?.statusCode ?? res.status,
      errorCode: parsedErr?.errorCode ?? 'API_REQUEST_FAILED',
      message:
        typeof parsedErr?.message === 'string'
          ? parsedErr.message
          : Array.isArray(parsedErr?.message)
            ? (parsedErr.message as string[]).join('; ')
            : `Request failed (${res.status})`,
      details: parsedErr?.details,
      path: parsedErr?.path ?? normalizedEndpoint,
      timestamp: parsedErr?.timestamp ?? new Date().toISOString(),
    });
  }

  return (await res.json()) as T;
}

export async function apiClientContract<
  P extends keyof paths,
  M extends HttpMethod,
>(
  fullOpenApiPath: P,
  method: M,
  body?: OperationRequestBody<PathMethodOperation<P, M>>,
): Promise<OperationSuccessResponse<PathMethodOperation<P, M>>> {
  const relativeEndpoint = String(fullOpenApiPath).replace(/^\/api\/v1/, '');
  return apiClientRequest<OperationSuccessResponse<PathMethodOperation<P, M>>>(
    relativeEndpoint,
    {
      method: method.toUpperCase() as ClientRequestOptions['method'],
      body,
    },
  );
}
