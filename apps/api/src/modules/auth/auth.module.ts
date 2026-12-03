import { Module } from '@nestjs/common';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { OAuthLinkingService, OAuthProviderClientService } from './oauth-linking.service';
import { SessionService } from './session.service';
import { TokenRotationService } from './token-rotation.service';
import { TotpService } from './totp.service';

@Module({
  controllers: [AuthController],
  providers: [
    AuthService,
    TokenRotationService,
    TotpService,
    OAuthProviderClientService,
    OAuthLinkingService,
    SessionService,
  ],
  exports: [
    AuthService,
    TokenRotationService,
    TotpService,
    OAuthProviderClientService,
    OAuthLinkingService,
    SessionService,
  ],
})
export class AuthModule {}
