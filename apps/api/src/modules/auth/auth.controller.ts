import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiParam,
  ApiQuery,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { Response } from 'express';
import { AUTH_REFRESH_COOKIE_NAME } from '@smart-lms/shared';
import {
  AllowPre2fa,
  ApiErrorResponseDto,
  AuthenticatedRequest,
  AuthenticatedUser,
  CurrentUser,
  Public,
} from '../../common';
import {
  clearDualAuthCookies,
  clearOAuthStateCookie,
  OAUTH_STATE_COOKIE_NAME,
  setDualAuthCookies,
  setOAuthStateCookie,
} from './auth-cookie.util';
import { AuthService } from './auth.service';
import {
  AuthTokenResponseDto,
  AuthUserProfileDto,
  DeviceSessionItemDto,
  EnableTotpRequestDto,
  EnableTotpResponseDto,
  LoginRequestDto,
  LogoutResponseDto,
  OAuthRedirectResponseDto,
  RefreshTokenRequestDto,
  RevokeSessionResponseDto,
  TotpSetupResponseDto,
  UnlinkOAuthResponseDto,
  VerifyTotpRequestDto,
  VerifyTotpResponseDto,
} from './dto/auth.dto';
import { OAuthLinkingService, VerifiedOAuthProfile } from './oauth-linking.service';
import { SessionService } from './session.service';
import { RequestClientMeta, TokenRotationService } from './token-rotation.service';
import { TotpService } from './totp.service';

interface RequestWithOptionalOAuthMock extends AuthenticatedRequest {
  oauthProfile?: VerifiedOAuthProfile;
}

function extractClientMeta(req: AuthenticatedRequest): RequestClientMeta {
  const forwarded = req.headers['x-forwarded-for'];
  const ipAddress =
    (typeof forwarded === 'string' ? forwarded.split(',')[0]?.trim() : undefined) ??
    req.ip ??
    null;
  const userAgent =
    typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : null;
  return {
    ipAddress,
    userAgent,
    deviceInfo: null,
  };
}

@ApiTags('Auth')
@Controller('auth')
export class AuthController {
  constructor(
    private readonly authService: AuthService,
    private readonly tokenRotationService: TokenRotationService,
    private readonly totpService: TotpService,
    private readonly oauthLinkingService: OAuthLinkingService,
    private readonly sessionService: SessionService,
  ) {}

  @Public()
  @Post('login')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Authenticate credentials and issue dual cookies (JWT or 2FA challenge)',
  })
  @ApiResponse({ status: 200, type: AuthTokenResponseDto })
  @ApiResponse({ status: 401, type: ApiErrorResponseDto })
  async login(
    @Body() dto: LoginRequestDto,
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) res: Response,
  ): Promise<AuthTokenResponseDto> {
    const bundle = await this.authService.loginWithCredentials(dto, extractClientMeta(req));
    setDualAuthCookies(res, bundle.accessToken, bundle.refreshTokenCookie);
    return {
      challenge: bundle.challenge,
      accessToken: bundle.accessToken,
      ...(bundle.preAuthToken ? { preAuthToken: bundle.preAuthToken } : {}),
      expiresIn: bundle.expiresIn,
      user: bundle.user,
    };
  }

  @Public()
  @Post('refresh')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Rotate HttpOnly refresh token with Token Family Reuse Detection',
  })
  @ApiResponse({ status: 200, type: AuthTokenResponseDto })
  @ApiResponse({ status: 401, type: ApiErrorResponseDto })
  async refresh(
    @Body() body: RefreshTokenRequestDto,
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) res: Response,
  ): Promise<AuthTokenResponseDto> {
    const rawCookie = req.cookies?.[AUTH_REFRESH_COOKIE_NAME] ?? body?.refreshToken;
    try {
      const bundle = await this.tokenRotationService.rotateRefreshToken(
        rawCookie,
        extractClientMeta(req),
      );
      setDualAuthCookies(res, bundle.accessToken, bundle.refreshTokenCookie);
      return {
        challenge: bundle.challenge,
        accessToken: bundle.accessToken,
        ...(bundle.preAuthToken ? { preAuthToken: bundle.preAuthToken } : {}),
        expiresIn: bundle.expiresIn,
        user: bundle.user,
      };
    } catch (err: unknown) {
      clearDualAuthCookies(res);
      throw err;
    }
  }

  @AllowPre2fa()
  @Post('logout')
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth('access-token')
  @ApiOperation({
    summary: 'Revoke refresh session, blacklist active JWT jti, and clear auth cookies',
  })
  @ApiResponse({ status: 200, type: LogoutResponseDto })
  async logout(
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) res: Response,
  ): Promise<LogoutResponseDto> {
    const rawRefreshCookie = req.cookies?.[AUTH_REFRESH_COOKIE_NAME];
    const result = await this.authService.logout(
      user,
      rawRefreshCookie,
      extractClientMeta(req),
    );
    clearDualAuthCookies(res);
    return result;
  }

  @AllowPre2fa()
  @Get('me')
  @ApiBearerAuth('access-token')
  @ApiOperation({
    summary: 'Return current user profile, global role, and TOTP 2FA verification state',
  })
  @ApiResponse({ status: 200, type: AuthUserProfileDto })
  async getMe(@CurrentUser() user: AuthenticatedUser): Promise<AuthUserProfileDto> {
    return this.authService.getMe(user);
  }

  @Public()
  @Get('oauth/:provider')
  @ApiOperation({
    summary: 'Initiate OAuth2 SSO redirect (google, gitea, oidc) with browser-bound state cookie',
  })
  @ApiParam({ name: 'provider', enum: ['google', 'gitea', 'oidc'] })
  @ApiQuery({ name: 'mode', required: false, enum: ['redirect', 'json'] })
  @ApiQuery({ name: 'intent', required: false, enum: ['login', 'link'] })
  @ApiResponse({ status: 200, type: OAuthRedirectResponseDto })
  @ApiResponse({ status: 302, description: 'Redirect to external OAuth2 provider' })
  async startOAuth(
    @Param('provider') provider: string,
    @Query('mode') mode: string | undefined,
    @Query('intent') intent: string | undefined,
    @Req() req: AuthenticatedRequest,
    @Res() res: Response,
  ): Promise<void> {
    const redirectBundle = await this.oauthLinkingService.buildAuthorizationRedirect(
      provider,
      req.user,
      intent,
    );
    setOAuthStateCookie(res, redirectBundle.browserNonce);

    if (mode === 'json' || req.headers.accept?.includes('application/json')) {
      res.status(HttpStatus.OK).json({
        provider: redirectBundle.provider,
        authorizationUrl: redirectBundle.authorizationUrl,
        state: redirectBundle.state,
      });
      return;
    }
    res.redirect(HttpStatus.FOUND, redirectBundle.authorizationUrl);
  }

  @Public()
  @Get('oauth/:provider/callback')
  @ApiOperation({
    summary: 'Handle OAuth2 SSO callback, validate single-use browser-bound state, link verified account, and enforce 2FA gate',
  })
  @ApiParam({ name: 'provider', enum: ['google', 'gitea', 'oidc'] })
  @ApiQuery({ name: 'code', required: false, type: String })
  @ApiQuery({ name: 'state', required: false, type: String })
  @ApiQuery({ name: 'format', required: false, enum: ['redirect', 'json'] })
  @ApiResponse({ status: 200, type: AuthTokenResponseDto })
  @ApiResponse({ status: 302, description: 'Redirect to Next.js /oauth/callback with dual cookies' })
  async handleOAuthCallback(
    @Param('provider') provider: string,
    @Query('code') code: string | undefined,
    @Query('state') state: string | undefined,
    @Query('format') format: string | undefined,
    @Req() req: RequestWithOptionalOAuthMock,
    @Res() res: Response,
  ): Promise<void> {
    const browserNonce =
      typeof req.cookies?.[OAUTH_STATE_COOKIE_NAME] === 'string'
        ? req.cookies[OAUTH_STATE_COOKIE_NAME]
        : undefined;
    clearOAuthStateCookie(res);

    const bundle = await this.oauthLinkingService.handleCallback(
      provider,
      code ?? '',
      state,
      extractClientMeta(req),
      req.user,
      req.oauthProfile,
      browserNonce,
    );

    setDualAuthCookies(res, bundle.accessToken, bundle.refreshTokenCookie);

    const wantsJson =
      format === 'json' ||
      (typeof req.headers.accept === 'string' &&
        req.headers.accept.includes('application/json') &&
        !req.headers.accept.includes('text/html'));

    if (wantsJson) {
      res.status(HttpStatus.OK).json({
        challenge: bundle.challenge,
        accessToken: bundle.accessToken,
        ...(bundle.preAuthToken ? { preAuthToken: bundle.preAuthToken } : {}),
        expiresIn: bundle.expiresIn,
        user: bundle.user,
      });
      return;
    }

    const frontendBase = (process.env.FRONTEND_URL ?? 'http://localhost:3000').replace(
      /\/$/,
      '',
    );
    const params = new URLSearchParams({
      challenge: bundle.challenge,
      role: bundle.user.role,
    });
    res.redirect(HttpStatus.FOUND, `${frontendBase}/oauth/callback?${params.toString()}`);
  }

  @Delete('oauth/:provider/unlink')
  @ApiBearerAuth('access-token')
  @ApiOperation({
    summary: 'Unlink an OAuth2 provider (blocks unlinking sole auth factor without password)',
  })
  @ApiParam({ name: 'provider', enum: ['google', 'gitea', 'oidc'] })
  @ApiResponse({ status: 200, type: UnlinkOAuthResponseDto })
  @ApiResponse({ status: 400, type: ApiErrorResponseDto })
  async unlinkOAuth(
    @Param('provider') provider: string,
    @CurrentUser() user: AuthenticatedUser,
    @Req() req: AuthenticatedRequest,
  ): Promise<UnlinkOAuthResponseDto> {
    return this.oauthLinkingService.unlinkProvider(
      user.sub,
      provider,
      extractClientMeta(req),
    );
  }

  @AllowPre2fa()
  @Post('2fa/setup')
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth('access-token')
  @ApiOperation({
    summary: 'Generate AES-256-GCM encrypted RFC 6238 TOTP secret and QR code data URL',
  })
  @ApiResponse({ status: 200, type: TotpSetupResponseDto })
  async setupTotp(@CurrentUser() user: AuthenticatedUser): Promise<TotpSetupResponseDto> {
    return this.totpService.setupTotp(user);
  }

  @AllowPre2fa()
  @Post('2fa/enable')
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth('access-token')
  @ApiOperation({
    summary: 'Verify initial 6-digit TOTP code, activate 2FA, issue 10 recovery codes & full JWT',
  })
  @ApiResponse({ status: 200, type: EnableTotpResponseDto })
  @ApiResponse({ status: 400, type: ApiErrorResponseDto })
  async enableTotp(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: EnableTotpRequestDto,
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) res: Response,
  ): Promise<EnableTotpResponseDto> {
    const { bundle, recoveryCodes } = await this.totpService.enableTotp(
      user,
      dto.code,
      extractClientMeta(req),
    );
    setDualAuthCookies(res, bundle.accessToken, bundle.refreshTokenCookie);
    return {
      enabled: true,
      accessToken: bundle.accessToken,
      expiresIn: bundle.expiresIn,
      recoveryCodes,
      user: bundle.user,
    };
  }

  @AllowPre2fa()
  @Post('2fa/verify')
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth('access-token')
  @ApiOperation({
    summary: 'Verify 6-digit TOTP or single-use recovery code to mint tfaVerified=true JWT',
  })
  @ApiResponse({ status: 200, type: VerifyTotpResponseDto })
  @ApiResponse({ status: 401, type: ApiErrorResponseDto })
  async verifyTotp(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: VerifyTotpRequestDto,
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) res: Response,
  ): Promise<VerifyTotpResponseDto> {
    const bundle = await this.totpService.verifyTotpOrRecoveryCode(
      user,
      dto.code,
      extractClientMeta(req),
    );
    setDualAuthCookies(res, bundle.accessToken, bundle.refreshTokenCookie);
    return {
      verified: true,
      challenge: bundle.challenge,
      accessToken: bundle.accessToken,
      expiresIn: bundle.expiresIn,
      user: bundle.user,
    };
  }

  @Get('sessions')
  @ApiBearerAuth('access-token')
  @ApiOperation({
    summary: 'List all active RefreshTokenSession devices for current user',
  })
  @ApiResponse({ status: 200, type: [DeviceSessionItemDto] })
  async listSessions(
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<DeviceSessionItemDto[]> {
    return this.sessionService.listActiveSessions(user);
  }

  @Delete('sessions/:sessionId')
  @ApiBearerAuth('access-token')
  @ApiOperation({
    summary: 'Remotely revoke an active device session owned by current user',
  })
  @ApiParam({ name: 'sessionId', format: 'uuid' })
  @ApiResponse({ status: 200, type: RevokeSessionResponseDto })
  @ApiResponse({ status: 403, type: ApiErrorResponseDto })
  async revokeSession(
    @CurrentUser() user: AuthenticatedUser,
    @Param('sessionId', ParseUUIDPipe) sessionId: string,
    @Req() req: AuthenticatedRequest,
  ): Promise<RevokeSessionResponseDto> {
    return this.sessionService.revokeDeviceSession(
      user,
      sessionId,
      extractClientMeta(req),
    );
  }
}
