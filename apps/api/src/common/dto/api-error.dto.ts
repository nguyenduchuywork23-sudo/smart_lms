import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class ApiErrorResponseDto {
  @ApiProperty({ example: 403, description: 'HTTP status code' })
  statusCode: number;

  @ApiProperty({ example: 'TOTP_2FA_VERIFICATION_REQUIRED', description: 'Machine-readable error code' })
  errorCode: string;

  @ApiProperty({ example: 'Mandatory TOTP 2FA verification required', description: 'Human-readable message' })
  message: string;

  @ApiPropertyOptional({ description: 'Structured field validation or domain error metadata' })
  details?: Record<string, unknown> | Array<Record<string, unknown>> | string[];

  @ApiProperty({ example: '/api/v1/sysadmin/settings', description: 'Request path' })
  path: string;

  @ApiProperty({ example: '2026-12-02T09:00:00.000Z', description: 'UTC ISO-8601 error timestamp' })
  timestamp: string;
}
