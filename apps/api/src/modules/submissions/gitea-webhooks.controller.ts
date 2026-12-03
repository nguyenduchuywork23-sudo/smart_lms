import {
  Controller,
  Headers,
  HttpCode,
  HttpStatus,
  Post,
  Req,
} from '@nestjs/common';
import {
  ApiBody,
  ApiHeader,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { ApiErrorResponseDto, AuthenticatedRequest, Public } from '../../common';
import {
  GiteaWebhookAcceptedResponseDto,
  GiteaWebhookPushDocDto,
} from './dto/submissions.dto';
import { SubmissionsService } from './submissions.service';

interface RawBodyAuthenticatedRequest extends AuthenticatedRequest {
  rawBody?: Buffer;
}

@ApiTags('Webhooks')
@Controller('webhooks')
export class GiteaWebhooksController {
  constructor(private readonly submissionsService: SubmissionsService) {}

  @Public()
  @Post('gitea')
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiHeader({
    name: 'X-Gitea-Signature',
    required: true,
    description: 'Hex HMAC-SHA256 signature computed over raw request bytes',
  })
  @ApiHeader({
    name: 'X-Gitea-Event',
    required: false,
    description: 'Gitea webhook event name (push, ping)',
  })
  @ApiBody({ type: GiteaWebhookPushDocDto })
  @ApiOperation({
    summary: 'Consume HMAC-SHA256 verified Gitea push event and enqueue gitea-autograde job',
  })
  @ApiResponse({ status: 202, type: GiteaWebhookAcceptedResponseDto })
  @ApiResponse({ status: 401, type: ApiErrorResponseDto })
  async handleGiteaWebhook(
    @Req() req: RawBodyAuthenticatedRequest,
    @Headers('x-gitea-signature') signatureHeader: string | undefined,
    @Headers('x-gitea-event') eventHeader: string | undefined,
  ): Promise<GiteaWebhookAcceptedResponseDto> {
    const fallbackBuffer =
      !req.rawBody && req.body && typeof req.body === 'object'
        ? Buffer.from(JSON.stringify(req.body), 'utf8')
        : req.rawBody;

    return this.submissionsService.handleGiteaPushWebhook(
      fallbackBuffer,
      signatureHeader,
      eventHeader,
      req.body,
    );
  }
}
