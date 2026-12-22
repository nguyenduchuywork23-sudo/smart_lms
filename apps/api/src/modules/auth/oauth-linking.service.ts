import * as crypto from 'crypto';
import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import {
  OAuthProvider as PrismaOAuthProvider,
  UserStatus as PrismaUserStatus,
} from '@prisma/client';
import axios from 'axios';
import {
  AuthTokenScope,
  GlobalRole,
  OAuthProvider,
  OAuthProviderSlug,
} from '@smart-lms/shared';
import {
  AuditService,
  AuthenticatedUser,
  constantTimeEqualHex,
  encryptAes256Gcm,
  RedisService,
  resolveSettingsEncryptionKey,
  sha256Hex,
} from '../../common';
import { PrismaService } from '../../prisma';
import { OAuthRedirectResponseDto, UnlinkOAuthResponseDto } from './dto/auth.dto';
import { OAUTH_STATE_TTL_SECONDS } from './auth-cookie.util';
import {
  IssuedSessionBundle,
  RequestClientMeta,
  TokenRotationService,
} from './token-rotation.service';

export interface VerifiedOAuthProfile {
  providerAccountId: string;
  email: string;
  emailVerified: boolean;
  fullName?: string;
  accessToken?: string;
  refreshToken?: string;
}

export type OAuthFlowIntent = 'login' | 'link';

interface StoredOAuthState {
  provider: OAuthProvider;
  intent: OAuthFlowIntent;
  browserNonceHash: string;
  linkUserId?: string;
  createdAt: number;
}

export interface OAuthAuthorizationRedirectBundle extends OAuthRedirectResponseDto {
  browserNonce: string;
  intent: OAuthFlowIntent;
}

@Injectable()
export class OAuthProviderClientService {
  async exchangeCodeForProfile(
    provider: OAuthProvider,
    code: string,
  ): Promise<VerifiedOAuthProfile> {
    if (!code || code.trim().length === 0) {
      throw new BadRequestException({
        errorCode: 'OAUTH_CODE_MISSING',
        message: 'Authorization code is required on OAuth2 callback',
      });
    }

    if (provider === OAuthProvider.GOOGLE) {
      const tokenRes = await axios.post<{ access_token: string; refresh_token?: string }>(
        'https://oauth2.googleapis.com/token',
        {
          code,
          client_id: process.env.GOOGLE_CLIENT_ID ?? '',
          client_secret: process.env.GOOGLE_CLIENT_SECRET ?? '',
          redirect_uri:
            process.env.GOOGLE_CALLBACK_URL ??
            'http://localhost:4000/api/v1/auth/oauth/google/callback',
          grant_type: 'authorization_code',
        },
        { timeout: 5000 },
      );

      const userInfo = await axios.get<{
        sub: string;
        email: string;
        email_verified: boolean;
        name?: string;
      }>('https://www.googleapis.com/oauth2/v3/userinfo', {
        headers: { Authorization: `Bearer ${tokenRes.data.access_token}` },
        timeout: 5000,
      });

      return {
        providerAccountId: userInfo.data.sub,
        email: userInfo.data.email,
        emailVerified: Boolean(userInfo.data.email_verified),
        fullName: userInfo.data.name,
        accessToken: tokenRes.data.access_token,
        refreshToken: tokenRes.data.refresh_token,
      };
    }

    if (provider === OAuthProvider.GITEA) {
      const giteaBase = (
        process.env.GITEA_INTERNAL_URL ??
        process.env.GITEA_URL ??
        'http://localhost:3002'
      ).replace(/\/$/, '');

      const tokenRes = await fetch(`${giteaBase}/login/oauth/access_token`, {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          code,
          client_id: process.env.GITEA_OAUTH_CLIENT_ID ?? '',
          client_secret: process.env.GITEA_OAUTH_CLIENT_SECRET ?? '',
          redirect_uri:
            process.env.GITEA_OAUTH_CALLBACK_URL ??
            'http://localhost:4000/api/v1/auth/oauth/gitea/callback',
          grant_type: 'authorization_code',
        }),
        signal: AbortSignal.timeout(5000),
      });

      const tokenJson = (await tokenRes.json()) as {
        access_token: string;
        refresh_token?: string;
      };

      const userRes = await fetch(`${giteaBase}/api/v1/user`, {
        method: 'GET',
        headers: { Authorization: `token ${tokenJson.access_token}` },
        signal: AbortSignal.timeout(5000),
      });

      const userJson = (await userRes.json()) as {
        id: number;
        email: string;
        active?: boolean;
        full_name?: string;
      };

      return {
        providerAccountId: String(userJson.id),
        email: userJson.email,
        emailVerified: userJson.active !== false && Boolean(userJson.email),
        fullName: userJson.full_name,
        accessToken: tokenJson.access_token,
        refreshToken: tokenJson.refresh_token,
      };
    }

    const issuer = (process.env.OIDC_ISSUER_URL ?? 'https://idp.lms.edu').replace(/\/$/, '');
    const tokenRes = await axios.post<{ access_token: string; refresh_token?: string }>(
      `${issuer}/token`,
      {
        code,
        client_id: process.env.OIDC_CLIENT_ID ?? '',
        client_secret: process.env.OIDC_CLIENT_SECRET ?? '',
        redirect_uri:
          process.env.OIDC_CALLBACK_URL ??
          'http://localhost:4000/api/v1/auth/oauth/oidc/callback',
        grant_type: 'authorization_code',
      },
      { timeout: 5000 },
    );

    const userInfo = await axios.get<{
      sub: string;
      email: string;
      email_verified?: boolean;
      name?: string;
    }>(`${issuer}/userinfo`, {
      headers: { Authorization: `Bearer ${tokenRes.data.access_token}` },
      timeout: 5000,
    });

    return {
      providerAccountId: userInfo.data.sub,
      email: userInfo.data.email,
      emailVerified: Boolean(userInfo.data.email_verified),
      fullName: userInfo.data.name,
      accessToken: tokenRes.data.access_token,
      refreshToken: tokenRes.data.refresh_token,
    };
  }
}

@Injectable()
export class OAuthLinkingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly redisService: RedisService,
    private readonly auditService: AuditService,
    private readonly tokenRotationService: TokenRotationService,
    private readonly providerClient: OAuthProviderClientService,
  ) {}

  parseProviderSlug(rawProvider: string): {
    slug: OAuthProviderSlug;
    enumValue: OAuthProvider;
  } {
    const normalized = rawProvider.trim().toLowerCase();
    if (normalized === 'google') {
      return { slug: 'google', enumValue: OAuthProvider.GOOGLE };
    }
    if (normalized === 'gitea') {
      return { slug: 'gitea', enumValue: OAuthProvider.GITEA };
    }
    if (normalized === 'oidc') {
      return { slug: 'oidc', enumValue: OAuthProvider.OIDC };
    }
    throw new BadRequestException({
      errorCode: 'UNSUPPORTED_OAUTH_PROVIDER',
      message: `Unsupported OAuth2 provider '${rawProvider}'. Allowed: google, gitea, oidc`,
    });
  }

  parseIntent(rawIntent?: string): OAuthFlowIntent {
    if (!rawIntent || rawIntent.trim().length === 0) {
      return 'login';
    }
    const normalized = rawIntent.trim().toLowerCase();
    if (normalized === 'login' || normalized === 'link') {
      return normalized;
    }
    throw new BadRequestException({
      errorCode: 'INVALID_OAUTH_INTENT',
      message: `Unsupported OAuth2 intent '${rawIntent}'. Allowed: login, link`,
    });
  }

  async buildAuthorizationRedirect(
    rawProvider: string,
    currentUser?: AuthenticatedUser,
    rawIntent?: string,
  ): Promise<OAuthAuthorizationRedirectBundle> {
    const { slug, enumValue } = this.parseProviderSlug(rawProvider);
    const intent = this.parseIntent(rawIntent);

    if (intent === 'link') {
      if (!currentUser?.sub) {
        throw new UnauthorizedException({
          errorCode: 'AUTH_REQUIRED_FOR_OAUTH_LINK',
          message: 'Active authenticated session is required to link an external OAuth2 account',
        });
      }
      const requiresVerified2fa =
        currentUser.role === GlobalRole.SYSADMIN ||
        currentUser.role === GlobalRole.ADMIN ||
        currentUser.tfaEnabled;
      if (
        currentUser.scope !== AuthTokenScope.FULL ||
        (requiresVerified2fa && !currentUser.tfaVerified)
      ) {
        throw new ForbiddenException({
          errorCode: 'TOTP_2FA_VERIFICATION_REQUIRED',
          message: 'Complete TOTP 2FA verification before linking an external OAuth2 provider',
        });
      }
    }

    const state = crypto.randomBytes(24).toString('hex');
    const browserNonce = crypto.randomBytes(24).toString('hex');

    const statePayload: StoredOAuthState = {
      provider: enumValue,
      intent,
      browserNonceHash: sha256Hex(browserNonce),
      ...(intent === 'link' && currentUser?.sub ? { linkUserId: currentUser.sub } : {}),
      createdAt: Date.now(),
    };
    await this.redisService.set(
      `oauth:state:${state}`,
      JSON.stringify(statePayload),
      OAUTH_STATE_TTL_SECONDS,
    );

    let authorizationUrl: string;
    if (slug === 'google') {
      const params = new URLSearchParams({
        client_id: process.env.GOOGLE_CLIENT_ID ?? 'mock-google-client-id',
        redirect_uri:
          process.env.GOOGLE_CALLBACK_URL ??
          'http://localhost:4000/api/v1/auth/oauth/google/callback',
        response_type: 'code',
        scope: 'openid email profile',
        state,
      });
      authorizationUrl = `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`;
    } else if (slug === 'gitea') {
      const giteaPublic = (
        process.env.GITEA_PUBLIC_URL ??
        process.env.GITEA_URL ??
        'http://localhost:3002'
      ).replace(/\/$/, '');
      const params = new URLSearchParams({
        client_id: process.env.GITEA_OAUTH_CLIENT_ID ?? 'mock-gitea-oauth-client-id',
        redirect_uri:
          process.env.GITEA_OAUTH_CALLBACK_URL ??
          'http://localhost:4000/api/v1/auth/oauth/gitea/callback',
        response_type: 'code',
        state,
      });
      authorizationUrl = `${giteaPublic}/login/oauth/authorize?${params.toString()}`;
    } else {
      const issuer = (process.env.OIDC_ISSUER_URL ?? 'https://idp.lms.edu').replace(/\/$/, '');
      const params = new URLSearchParams({
        client_id: process.env.OIDC_CLIENT_ID ?? 'mock-oidc-client-id',
        redirect_uri:
          process.env.OIDC_CALLBACK_URL ??
          'http://localhost:4000/api/v1/auth/oauth/oidc/callback',
        response_type: 'code',
        scope: 'openid email profile',
        state,
      });
      authorizationUrl = `${issuer}/authorize?${params.toString()}`;
    }

    return {
      provider: slug,
      authorizationUrl,
      state,
      browserNonce,
      intent,
    };
  }

  async handleCallback(
    rawProvider: string,
    code: string,
    state: string | undefined,
    meta: RequestClientMeta,
    currentUser?: AuthenticatedUser,
    preResolvedProfile?: VerifiedOAuthProfile,
    browserNonce?: string,
  ): Promise<IssuedSessionBundle> {
    const { enumValue } = this.parseProviderSlug(rawProvider);

    const trimmedState = state?.trim();
    if (!trimmedState) {
      throw new UnauthorizedException({
        errorCode: 'OAUTH_STATE_MISSING',
        message: 'OAuth2 state parameter is required',
      });
    }

    const trimmedNonce = browserNonce?.trim();
    if (!trimmedNonce) {
      throw new UnauthorizedException({
        errorCode: 'OAUTH_STATE_COOKIE_MISSING',
        message: 'OAuth2 browser session state cookie is missing or expired',
      });
    }

    // Atomic single-use state consumption via Redis GETDEL (prevents concurrent callback race)
    const stateKey = `oauth:state:${trimmedState}`;
    const storedState = await this.redisService.getdel(stateKey);
    if (!storedState) {
      throw new UnauthorizedException({
        errorCode: 'OAUTH_STATE_INVALID_OR_EXPIRED',
        message: 'OAuth2 state token is invalid, expired, or already consumed',
      });
    }

    let parsed: StoredOAuthState;
    try {
      parsed = JSON.parse(storedState) as StoredOAuthState;
    } catch {
      throw new UnauthorizedException({
        errorCode: 'OAUTH_STATE_INVALID_OR_EXPIRED',
        message: 'OAuth2 state payload is malformed',
      });
    }

    if (
      typeof parsed.createdAt !== 'number' ||
      Date.now() - parsed.createdAt > OAUTH_STATE_TTL_SECONDS * 1000
    ) {
      throw new UnauthorizedException({
        errorCode: 'OAUTH_STATE_INVALID_OR_EXPIRED',
        message: 'OAuth2 state token has expired',
      });
    }

    if (parsed.provider !== enumValue) {
      throw new UnauthorizedException({
        errorCode: 'OAUTH_STATE_MISMATCH',
        message: 'OAuth2 state parameter does not match provider',
      });
    }

    if (
      typeof parsed.browserNonceHash !== 'string' ||
      !constantTimeEqualHex(sha256Hex(trimmedNonce), parsed.browserNonceHash)
    ) {
      throw new UnauthorizedException({
        errorCode: 'OAUTH_STATE_SESSION_MISMATCH',
        message: 'OAuth2 state does not match the initiating browser session',
      });
    }

    let explicitLinkUserId: string | undefined;
    if (parsed.intent === 'link') {
      const linkRequiresVerified2fa =
        currentUser?.role === GlobalRole.SYSADMIN ||
        currentUser?.role === GlobalRole.ADMIN ||
        Boolean(currentUser?.tfaEnabled);
      if (
        !parsed.linkUserId ||
        !currentUser?.sub ||
        currentUser.sub !== parsed.linkUserId ||
        currentUser.scope !== AuthTokenScope.FULL ||
        (linkRequiresVerified2fa && !currentUser.tfaVerified)
      ) {
        throw new ForbiddenException({
          errorCode: 'OAUTH_LINK_SESSION_MISMATCH',
          message:
            'Authenticated account does not match the account that initiated OAuth2 linking',
        });
      }
      explicitLinkUserId = parsed.linkUserId;
    } else if (parsed.intent !== 'login') {
      throw new UnauthorizedException({
        errorCode: 'OAUTH_STATE_INVALID_OR_EXPIRED',
        message: 'OAuth2 state intent is invalid',
      });
    }

    const profile =
      preResolvedProfile ??
      (await this.providerClient.exchangeCodeForProfile(enumValue, code));

    return this.linkAndIssueSession(enumValue, profile, meta, explicitLinkUserId);
  }

  async linkAndIssueSession(
    provider: OAuthProvider,
    profile: VerifiedOAuthProfile,
    meta: RequestClientMeta,
    explicitLinkUserId?: string,
  ): Promise<IssuedSessionBundle> {
    if (!profile.email || profile.emailVerified !== true) {
      throw new ForbiddenException({
        errorCode: 'OAUTH_EMAIL_NOT_VERIFIED',
        message: 'External OAuth2 identity email must be verified before linking',
      });
    }

    const normalizedEmail = profile.email.trim().toLowerCase();
    const encKey = resolveSettingsEncryptionKey();

    const accessTokenEnc = profile.accessToken
      ? JSON.stringify(encryptAes256Gcm(profile.accessToken, encKey))
      : null;
    const refreshTokenEnc = profile.refreshToken
      ? JSON.stringify(encryptAes256Gcm(profile.refreshToken, encKey))
      : null;

    const existingOAuth = await this.prisma.oAuthAccount.findUnique({
      where: {
        provider_providerAccountId: {
          provider: provider as PrismaOAuthProvider,
          providerAccountId: profile.providerAccountId,
        },
      },
      include: {
        user: {
          include: { oauthAccounts: true },
        },
      },
    });

    let targetUserId: string;

    if (existingOAuth) {
      if (explicitLinkUserId && existingOAuth.userId !== explicitLinkUserId) {
        throw new ForbiddenException({
          errorCode: 'OAUTH_ACCOUNT_ALREADY_LINKED',
          message: 'This external OAuth2 account is already linked to another user',
        });
      }
      targetUserId = existingOAuth.userId;
      await this.prisma.oAuthAccount.update({
        where: { id: existingOAuth.id },
        data: {
          providerEmail: normalizedEmail,
          accessTokenEnc,
          refreshTokenEnc,
        },
      });
    } else {
      const candidateUser = explicitLinkUserId
        ? await this.prisma.user.findUnique({
            where: { id: explicitLinkUserId },
            include: { oauthAccounts: true },
          })
        : await this.prisma.user.findUnique({
            where: { email: normalizedEmail },
            include: { oauthAccounts: true },
          });

      if (!candidateUser) {
        throw new ForbiddenException({
          errorCode: 'OAUTH_USER_NOT_PROVISIONED',
          message:
            'No active institutional LMS account matches this OAuth2 identity; self-registration is disabled',
        });
      }

      if (candidateUser.status !== PrismaUserStatus.ACTIVE) {
        throw new ForbiddenException({
          errorCode: 'ACCOUNT_NOT_ACTIVE',
          message: `Account status is ${candidateUser.status}`,
        });
      }

      const existingSameProvider = (candidateUser.oauthAccounts ?? []).find(
        (acc) => acc.provider === (provider as PrismaOAuthProvider),
      );
      if (existingSameProvider) {
        throw new ForbiddenException({
          errorCode: 'OAUTH_PROVIDER_ALREADY_LINKED',
          message: `Provider ${provider} is already linked to a different external account for this user`,
        });
      }

      targetUserId = candidateUser.id;
      await this.prisma.oAuthAccount.create({
        data: {
          userId: candidateUser.id,
          provider: provider as PrismaOAuthProvider,
          providerAccountId: profile.providerAccountId,
          providerEmail: normalizedEmail,
          accessTokenEnc,
          refreshTokenEnc,
        },
      });
    }

    const user = await this.prisma.user.update({
      where: { id: targetUserId },
      data: { lastLoginAt: new Date() },
      include: { oauthAccounts: true },
    });

    if (user.status !== PrismaUserStatus.ACTIVE) {
      throw new ForbiddenException({
        errorCode: 'ACCOUNT_NOT_ACTIVE',
        message: `Account status is ${user.status}`,
      });
    }

    // Strictly enforce mandatory 2FA gate for SYSADMIN & ADMIN (and any user with totpEnabled=true)!
    const bundle = await this.tokenRotationService.issueNewSession(user, meta);

    await this.auditService.record({
      actorId: user.id,
      actorRole: user.role as GlobalRole,
      action: 'AUTH_OAUTH_AUTHENTICATED',
      targetEntity: 'OAuthAccount',
      targetId: `${provider}:${profile.providerAccountId}`,
      afterJson: {
        provider,
        challenge: bundle.challenge,
        tfaVerified: bundle.user.tfaVerified,
      },
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
    });

    return bundle;
  }

  async unlinkProvider(
    userId: string,
    rawProvider: string,
    meta: RequestClientMeta,
  ): Promise<UnlinkOAuthResponseDto> {
    const { enumValue } = this.parseProviderSlug(rawProvider);

    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      include: { oauthAccounts: true },
    });

    if (!user) {
      throw new NotFoundException({
        errorCode: 'USER_NOT_FOUND',
        message: 'User was not found',
      });
    }

    const targetAccount = user.oauthAccounts.find((acc) => acc.provider === enumValue);
    if (!targetAccount) {
      throw new NotFoundException({
        errorCode: 'OAUTH_LINK_NOT_FOUND',
        message: `Provider ${enumValue} is not linked to this account`,
      });
    }

    if (!user.passwordHash && user.oauthAccounts.length <= 1) {
      throw new BadRequestException({
        errorCode: 'CANNOT_UNLINK_LAST_AUTH_FACTOR',
        message:
          'CANNOT_UNLINK_LAST_AUTH_FACTOR: Cannot unlink your only login factor while no password is set',
      });
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.oAuthAccount.delete({
        where: { id: targetAccount.id },
      });

      await this.auditService.record(
        {
          actorId: user.id,
          actorRole: user.role as GlobalRole,
          action: 'AUTH_OAUTH_UNLINKED',
          targetEntity: 'OAuthAccount',
          targetId: targetAccount.id,
          beforeJson: { provider: enumValue, providerEmail: targetAccount.providerEmail },
          afterJson: null,
          ipAddress: meta.ipAddress,
          userAgent: meta.userAgent,
        },
        tx,
      );
    });

    return {
      unlinked: true,
      provider: enumValue,
    };
  }
}
