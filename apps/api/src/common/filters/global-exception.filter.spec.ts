import { ArgumentsHost, ConflictException, ForbiddenException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { GlobalExceptionFilter } from './global-exception.filter';

describe('GlobalExceptionFilter', () => {
  const filter = new GlobalExceptionFilter();

  function createMockHost(url = '/api/v1/admin/courses'): {
    host: ArgumentsHost;
    statusMock: jest.Mock;
    jsonMock: jest.Mock;
  } {
    const jsonMock = jest.fn();
    const statusMock = jest.fn().mockReturnValue({ json: jsonMock });

    const host = {
      switchToHttp: () => ({
        getResponse: () => ({ status: statusMock }),
        getRequest: () => ({ originalUrl: url, url }),
      }),
    } as unknown as ArgumentsHost;

    return { host, statusMock, jsonMock };
  }

  it('maps Prisma P2002 unique violation to 409 Conflict without leaking stack traces', () => {
    const { host, statusMock, jsonMock } = createMockHost('/api/v1/admin/departments');
    const p2002 = new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
      code: 'P2002',
      clientVersion: '5.22.0',
      meta: { target: ['code'] },
    });

    filter.catch(p2002, host);

    expect(statusMock).toHaveBeenCalledWith(409);
    expect(jsonMock).toHaveBeenCalledTimes(1);
    const body = jsonMock.mock.calls[0][0] as Record<string, unknown>;
    expect(body.statusCode).toBe(409);
    expect(body.errorCode).toBe('UNIQUE_CONSTRAINT_VIOLATION');
    expect(body.path).toBe('/api/v1/admin/departments');
    expect(body.stack).toBeUndefined();
  });

  it('maps Prisma P2025 missing record to 404 Not Found', () => {
    const { host, statusMock, jsonMock } = createMockHost('/api/v1/admin/terms/123');
    const p2025 = new Prisma.PrismaClientKnownRequestError('Record not found', {
      code: 'P2025',
      clientVersion: '5.22.0',
    });

    filter.catch(p2025, host);

    expect(statusMock).toHaveBeenCalledWith(404);
    const body = jsonMock.mock.calls[0][0] as Record<string, unknown>;
    expect(body.errorCode).toBe('RESOURCE_NOT_FOUND');
  });

  it('maps PostgreSQL SQLSTATE 55000 immutability trigger error to 409 Conflict', () => {
    const { host, statusMock, jsonMock } = createMockHost('/api/v1/sysadmin/audit-logs');
    const triggerErr = new Error('ERROR: 55000: AuditLog records are strictly immutable');

    filter.catch(triggerErr, host);

    expect(statusMock).toHaveBeenCalledWith(409);
    const body = jsonMock.mock.calls[0][0] as Record<string, unknown>;
    expect(body.errorCode).toBe('IMMUTABLE_RECORD_VIOLATION');
  });

  it('preserves explicit domain errorCode from HttpException', () => {
    const { host, statusMock, jsonMock } = createMockHost('/api/v1/sysadmin/settings');
    const forbidden = new ForbiddenException({
      errorCode: 'TOTP_2FA_VERIFICATION_REQUIRED',
      message: 'Privileged 2FA required',
    });

    filter.catch(forbidden, host);

    expect(statusMock).toHaveBeenCalledWith(403);
    const body = jsonMock.mock.calls[0][0] as Record<string, unknown>;
    expect(body.errorCode).toBe('TOTP_2FA_VERIFICATION_REQUIRED');
    expect(body.message).toBe('Privileged 2FA required');
  });

  it('extracts UPPER_SNAKE_CASE code when HttpException string is thrown', () => {
    const { host, statusMock, jsonMock } = createMockHost('/api/v1/admin/sections');
    filter.catch(new ConflictException('SECTION_CAPACITY_EXCEEDED'), host);

    expect(statusMock).toHaveBeenCalledWith(409);
    const body = jsonMock.mock.calls[0][0] as Record<string, unknown>;
    expect(body.errorCode).toBe('SECTION_CAPACITY_EXCEEDED');
  });
});
