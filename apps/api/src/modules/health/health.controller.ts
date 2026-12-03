import { Controller, Get, ServiceUnavailableException } from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { ApiErrorResponseDto, Public } from '../../common';
import { HealthCheckResponseDto, PublicSystemStatusResponseDto } from './dto/health.dto';
import { HealthService } from './health.service';

@ApiTags('Health')
@Controller()
export class HealthController {
  constructor(private readonly healthService: HealthService) {}

  @Public()
  @Get('health')
  @ApiOperation({
    summary: 'Liveness & readiness probe across PostgreSQL, Redis, MinIO, and Gitea',
  })
  @ApiResponse({ status: 200, type: HealthCheckResponseDto })
  @ApiResponse({ status: 503, type: ApiErrorResponseDto })
  async getHealth(): Promise<HealthCheckResponseDto> {
    const report = await this.healthService.checkReadiness();
    if (report.status !== 'ok') {
      throw new ServiceUnavailableException(report);
    }
    return report;
  }

  @Public()
  @Get('system/public-status')
  @ApiOperation({
    summary: 'Public maintenance status and enabled OAuth2 SSO providers',
  })
  @ApiResponse({ status: 200, type: PublicSystemStatusResponseDto })
  async getPublicStatus(): Promise<PublicSystemStatusResponseDto> {
    return this.healthService.getPublicStatus();
  }
}
