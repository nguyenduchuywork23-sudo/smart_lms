import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  AuthChallenge,
  GlobalRole,
  OAuthProvider,
  UserStatus,
} from '@smart-lms/shared';
import {
  IsEmail,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
  MinLength,
} from 'class-validator';

export class LoginRequestDto {
  @ApiProperty({ example: 'student1@lms.edu', description: 'Institutional user email' })
  @IsEmail()
  @MaxLength(255)
  email: string;

  @ApiProperty({ example: 'SmartLms@2026!', minLength: 8, maxLength: 128 })
  @IsString()
  @MinLength(8)
  @MaxLength(128)
  password: string;
}

export class RefreshTokenRequestDto {
  @ApiPropertyOptional({
    description: 'Optional fallback refresh token when HttpOnly cookie is not used',
  })
  @IsOptional()
  @IsString()
  refreshToken?: string;
}

export class LinkedOAuthProviderDto {
  @ApiProperty({ enum: OAuthProvider, example: OAuthProvider.GOOGLE })
  provider: OAuthProvider;

  @ApiPropertyOptional({ nullable: true, example: 'user@lms.edu' })
  providerEmail: string | null;

  @ApiProperty({ example: '2026-12-02T09:00:00.000Z' })
  linkedAt: string;
}

export class AuthUserProfileDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiProperty({ example: 'student1@lms.edu' })
  email: string;

  @ApiProperty({ example: 'Tran Thu Ha' })
  fullName: string;

  @ApiPropertyOptional({ nullable: true, example: 'STU-2026001' })
  institutionalCode: string | null;

  @ApiPropertyOptional({ nullable: true, example: 'student1-lms' })
  giteaUsername: string | null;

  @ApiProperty({ enum: GlobalRole, example: GlobalRole.STUDENT })
  role: GlobalRole;

  @ApiProperty({ enum: UserStatus, example: UserStatus.ACTIVE })
  status: UserStatus;

  @ApiProperty({ example: false })
  totpEnabled: boolean;

  @ApiProperty({ example: false })
  tfaVerified: boolean;

  @ApiProperty({ example: true })
  hasPassword: boolean;

  @ApiProperty({ type: [LinkedOAuthProviderDto] })
  linkedProviders: LinkedOAuthProviderDto[];

  @ApiPropertyOptional({ nullable: true, example: '2026-12-02T09:00:00.000Z' })
  lastLoginAt: string | null;
}

export class AuthTokenResponseDto {
  @ApiProperty({ enum: AuthChallenge, example: AuthChallenge.NONE })
  challenge: AuthChallenge;

  @ApiProperty({ description: '15-minute signed JWT access token' })
  accessToken: string;

  @ApiPropertyOptional({
    description: 'Pre-2FA token returned when challenge is TFA_SETUP_REQUIRED or TFA_VERIFY_REQUIRED',
  })
  preAuthToken?: string;

  @ApiProperty({ example: 900 })
  expiresIn: number;

  @ApiProperty({ type: AuthUserProfileDto })
  user: AuthUserProfileDto;
}

export class LogoutResponseDto {
  @ApiProperty({ example: true })
  loggedOut: boolean;
}

export class TotpSetupResponseDto {
  @ApiProperty({ example: 'JBSWY3DPEHPK3PXP' })
  secret: string;

  @ApiProperty({ example: 'otpauth://totp/SmartLMS:sysadmin%40lms.edu?secret=JBSWY3DPEHPK3PXP&issuer=SmartLMS' })
  otpauthUrl: string;

  @ApiProperty({ description: 'Base64 PNG QR code data URL' })
  qrCodeDataUrl: string;

  @ApiProperty({ example: 'SmartLMS' })
  issuer: string;

  @ApiProperty({ example: 'sysadmin@lms.edu' })
  accountName: string;
}

export class EnableTotpRequestDto {
  @ApiProperty({ example: '123456', description: '6-digit RFC 6238 TOTP code' })
  @IsString()
  @Matches(/^\d{6}$/, { message: 'TOTP code must be an exact 6-digit number' })
  code: string;
}

export class EnableTotpResponseDto {
  @ApiProperty({ example: true })
  enabled: boolean;

  @ApiProperty({ description: 'Upgraded JWT access token with tfaVerified=true' })
  accessToken: string;

  @ApiProperty({ example: 900 })
  expiresIn: number;

  @ApiProperty({
    type: [String],
    description: '10 single-use plaintext recovery codes (shown only once)',
  })
  recoveryCodes: string[];

  @ApiProperty({ type: AuthUserProfileDto })
  user: AuthUserProfileDto;
}

export class VerifyTotpRequestDto {
  @ApiProperty({
    example: '123456',
    description: '6-digit RFC 6238 TOTP code or single-use recovery code',
  })
  @IsString()
  @MinLength(6)
  @MaxLength(32)
  code: string;
}

export class VerifyTotpResponseDto {
  @ApiProperty({ example: true })
  verified: boolean;

  @ApiProperty({ enum: AuthChallenge, example: AuthChallenge.NONE })
  challenge: AuthChallenge;

  @ApiProperty({ description: 'Upgraded JWT access token with tfaVerified=true' })
  accessToken: string;

  @ApiProperty({ example: 900 })
  expiresIn: number;

  @ApiProperty({ type: AuthUserProfileDto })
  user: AuthUserProfileDto;
}

export class OAuthRedirectResponseDto {
  @ApiProperty({ enum: ['google', 'gitea', 'oidc'], example: 'google' })
  provider: 'google' | 'gitea' | 'oidc';

  @ApiProperty({ example: 'https://accounts.google.com/o/oauth2/v2/auth?...' })
  authorizationUrl: string;

  @ApiProperty({ example: '9f4e2a...' })
  state: string;
}

export class UnlinkOAuthResponseDto {
  @ApiProperty({ example: true })
  unlinked: boolean;

  @ApiProperty({ enum: OAuthProvider, example: OAuthProvider.GOOGLE })
  provider: OAuthProvider;
}

export class DeviceSessionItemDto {
  @ApiProperty({ format: 'uuid' })
  id: string;

  @ApiPropertyOptional({ nullable: true, example: 'Chrome on Windows' })
  deviceInfo: string | null;

  @ApiPropertyOptional({ nullable: true, example: '127.0.0.1' })
  ipAddress: string | null;

  @ApiPropertyOptional({ nullable: true, example: 'Mozilla/5.0...' })
  userAgent: string | null;

  @ApiProperty({ example: '2026-12-02T09:00:00.000Z' })
  createdAt: string;

  @ApiProperty({ example: '2026-12-09T09:00:00.000Z' })
  expiresAt: string;

  @ApiProperty({ example: true })
  isCurrent: boolean;
}

export class RevokeSessionResponseDto {
  @ApiProperty({ example: true })
  revoked: boolean;

  @ApiProperty({ format: 'uuid' })
  sessionId: string;
}
