import { z } from 'zod';
import { GlobalRole, OAuthProvider, UserStatus } from '../enums';

export const AUTH_ACCESS_COOKIE_NAME = 'slms_at' as const;
export const AUTH_REFRESH_COOKIE_NAME = 'slms_rt' as const;
export const AUTH_ACCESS_MAX_AGE_SEC = 900 as const;
export const AUTH_REFRESH_MAX_AGE_SEC = 604800 as const;

export const AuthChallenge = {
  NONE: 'NONE',
  TFA_SETUP_REQUIRED: 'TFA_SETUP_REQUIRED',
  TFA_VERIFY_REQUIRED: 'TFA_VERIFY_REQUIRED',
} as const;
export type AuthChallenge = (typeof AuthChallenge)[keyof typeof AuthChallenge];

export const AuthTokenScope = {
  FULL: 'full',
  TFA_SETUP: '2fa_setup',
  TFA_VERIFY: '2fa_verify',
} as const;
export type AuthTokenScope = (typeof AuthTokenScope)[keyof typeof AuthTokenScope];

export interface JwtAccessPayload {
  sub: string;
  email: string;
  role: GlobalRole;
  tfaEnabled: boolean;
  tfaVerified: boolean;
  sessionId: string;
  jti: string;
  scope?: AuthTokenScope;
  iat?: number;
  exp?: number;
}

export interface ApiErrorBody {
  statusCode: number;
  errorCode: string;
  message: string;
  details?: unknown;
  path: string;
  timestamp: string;
}

export const LoginSchema = z.object({
  email: z.string().trim().email('Invalid email format').max(255),
  password: z.string().min(8, 'Password must be at least 8 characters').max(128),
});
export type LoginInput = z.infer<typeof LoginSchema>;

export const TotpCodeSchema = z.object({
  code: z
    .string()
    .trim()
    .regex(/^\d{6}$/, 'TOTP code must be an exact 6-digit numeric code'),
});
export type TotpCodeInput = z.infer<typeof TotpCodeSchema>;

export const VerifyTwoFactorSchema = z.object({
  code: z
    .string()
    .trim()
    .min(6, 'Verification code must be at least 6 characters')
    .max(32, 'Verification code must not exceed 32 characters'),
});
export type VerifyTwoFactorInput = z.infer<typeof VerifyTwoFactorSchema>;

export const OAuthProviderParamSchema = z.enum(['google', 'gitea', 'oidc']);
export type OAuthProviderSlug = z.infer<typeof OAuthProviderParamSchema>;

export interface LinkedOAuthProviderSummary {
  provider: OAuthProvider;
  providerEmail: string | null;
  linkedAt: string;
}

export interface AuthUserProfile {
  id: string;
  email: string;
  fullName: string;
  institutionalCode: string | null;
  giteaUsername: string | null;
  role: GlobalRole;
  status: UserStatus;
  totpEnabled: boolean;
  tfaVerified: boolean;
  hasPassword: boolean;
  linkedProviders: LinkedOAuthProviderSummary[];
  lastLoginAt: string | null;
}

export interface AuthLoginResponse {
  challenge: AuthChallenge;
  accessToken: string;
  preAuthToken?: string;
  expiresIn: number;
  user: AuthUserProfile;
}

export interface TotpSetupResponse {
  secret: string;
  otpauthUrl: string;
  qrCodeDataUrl: string;
  issuer: string;
  accountName: string;
}

export interface TotpEnableResponse {
  enabled: boolean;
  accessToken: string;
  expiresIn: number;
  recoveryCodes: string[];
  user: AuthUserProfile;
}

export interface DeviceSessionSummary {
  id: string;
  deviceInfo: string | null;
  ipAddress: string | null;
  userAgent: string | null;
  createdAt: string;
  expiresAt: string;
  isCurrent: boolean;
}
