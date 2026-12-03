import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class DependencyIndicatorDto {
  @ApiProperty({ enum: ['up', 'down'], example: 'up' })
  status: 'up' | 'down';

  @ApiPropertyOptional({ example: 3 })
  latencyMs?: number;

  @ApiPropertyOptional({ example: 'ok' })
  message?: string;

  @ApiPropertyOptional({ example: 4 })
  bucketCount?: number;

  @ApiPropertyOptional({ example: '1.22.0' })
  version?: string;
}

export class HealthDetailsMapDto {
  @ApiProperty({ type: DependencyIndicatorDto })
  database: DependencyIndicatorDto;

  @ApiProperty({ type: DependencyIndicatorDto })
  redis: DependencyIndicatorDto;

  @ApiProperty({ type: DependencyIndicatorDto })
  minio: DependencyIndicatorDto;

  @ApiProperty({ type: DependencyIndicatorDto })
  gitea: DependencyIndicatorDto;
}

export class HealthCheckResponseDto {
  @ApiProperty({ enum: ['ok', 'degraded', 'error'], example: 'ok' })
  status: 'ok' | 'degraded' | 'error';

  @ApiProperty({ type: 'object', additionalProperties: true })
  info: Record<string, DependencyIndicatorDto>;

  @ApiProperty({ type: 'object', additionalProperties: true })
  error: Record<string, DependencyIndicatorDto>;

  @ApiProperty({ type: HealthDetailsMapDto })
  details: HealthDetailsMapDto;
}

export class MaintenanceStatusBannerDto {
  @ApiProperty({ example: false })
  enabled: boolean;

  @ApiPropertyOptional({ nullable: true, example: null })
  reason: string | null;

  @ApiPropertyOptional({ nullable: true, example: null })
  estimatedEndAt: string | null;
}

export class EnabledOAuthProvidersMapDto {
  @ApiProperty({ example: true })
  google: boolean;

  @ApiProperty({ example: true })
  gitea: boolean;

  @ApiProperty({ example: true })
  oidc: boolean;
}

export class PublicSystemStatusResponseDto {
  @ApiProperty({ enum: ['operational', 'maintenance'], example: 'operational' })
  status: 'operational' | 'maintenance';

  @ApiProperty({ type: MaintenanceStatusBannerDto })
  maintenance: MaintenanceStatusBannerDto;

  @ApiProperty({ type: EnabledOAuthProvidersMapDto })
  oauthProviders: EnabledOAuthProvidersMapDto;

  @ApiProperty({ isArray: true, enum: ['google', 'gitea', 'oidc'], example: ['google', 'gitea', 'oidc'] })
  enabledProviders: Array<'google' | 'gitea' | 'oidc'>;

  @ApiProperty({ example: '1.0.0' })
  version: string;

  @ApiProperty({ example: '2026-12-02T09:00:00.000Z' })
  timestamp: string;
}
