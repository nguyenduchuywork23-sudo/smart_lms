import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { Request, Response } from 'express';
import { ApiErrorBody } from '@smart-lms/shared';

const UPPER_SNAKE_CODE_REGEX = /^[A-Z][A-Z0-9_]{2,}$/;

@Catch()
export class GlobalExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(GlobalExceptionFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const request = ctx.getRequest<Request>();

    const path = request?.originalUrl ?? request?.url ?? '/';
    const timestamp = new Date().toISOString();

    let statusCode = HttpStatus.INTERNAL_SERVER_ERROR;
    let errorCode = 'INTERNAL_SERVER_ERROR';
    let message = 'An unexpected server error occurred';
    let details: unknown;

    if (exception instanceof Prisma.PrismaClientKnownRequestError) {
      if (exception.code === 'P2002') {
        statusCode = HttpStatus.CONFLICT;
        errorCode = 'UNIQUE_CONSTRAINT_VIOLATION';
        const target = Array.isArray(exception.meta?.target)
          ? (exception.meta?.target as string[]).join(', ')
          : typeof exception.meta?.target === 'string'
            ? exception.meta.target
            : 'unique field';
        message = `A record with the same ${target} already exists`;
        details = { prismaCode: 'P2002', target };
      } else if (exception.code === 'P2025') {
        statusCode = HttpStatus.NOT_FOUND;
        errorCode = 'RESOURCE_NOT_FOUND';
        message = 'Requested database record was not found';
        details = { prismaCode: 'P2025' };
      } else if (exception.code === 'P2003') {
        statusCode = HttpStatus.CONFLICT;
        errorCode = 'FOREIGN_KEY_CONSTRAINT_VIOLATION';
        message = 'Operation violates relational foreign key integrity';
        details = { prismaCode: 'P2003' };
      } else {
        statusCode = HttpStatus.BAD_REQUEST;
        errorCode = `DATABASE_ERROR_${exception.code}`;
        message = 'Database request failed validation';
      }
    } else if (
      exception instanceof Prisma.PrismaClientUnknownRequestError &&
      (exception.message.includes('55000') || exception.message.includes('immutable'))
    ) {
      statusCode = HttpStatus.CONFLICT;
      errorCode = 'IMMUTABLE_RECORD_VIOLATION';
      message = 'Immutable audit or submission records cannot be modified or deleted';
    } else if (exception instanceof HttpException) {
      statusCode = exception.getStatus();
      const rawResponse = exception.getResponse();

      if (typeof rawResponse === 'string') {
        const trimmed = rawResponse.trim();
        if (UPPER_SNAKE_CODE_REGEX.test(trimmed)) {
          errorCode = trimmed;
          message = trimmed;
        } else {
          errorCode = this.defaultCodeForStatus(statusCode);
          message = trimmed;
        }
      } else if (rawResponse !== null && typeof rawResponse === 'object') {
        const obj = rawResponse as Record<string, unknown>;
        const explicitCode = typeof obj.errorCode === 'string' ? obj.errorCode : undefined;
        const rawMsg = obj.message;

        if (Array.isArray(rawMsg)) {
          const joined = rawMsg.map((item) => String(item)).join('; ');
          errorCode = explicitCode ?? 'VALIDATION_FAILED';
          message = joined;
          details = rawMsg;
        } else if (typeof rawMsg === 'string') {
          const tokenPrefix = rawMsg.split(':')[0]?.trim() ?? '';
          if (explicitCode) {
            errorCode = explicitCode;
          } else if (UPPER_SNAKE_CODE_REGEX.test(rawMsg.trim())) {
            errorCode = rawMsg.trim();
          } else if (UPPER_SNAKE_CODE_REGEX.test(tokenPrefix)) {
            errorCode = tokenPrefix;
          } else {
            errorCode = this.defaultCodeForStatus(statusCode);
          }
          message = rawMsg;
        } else {
          errorCode = explicitCode ?? this.defaultCodeForStatus(statusCode);
          message = exception.message;
        }

        if (obj.details !== undefined) {
          details = obj.details;
        } else if (obj.errors !== undefined) {
          details = obj.errors;
        } else if (statusCode === HttpStatus.SERVICE_UNAVAILABLE && obj.status !== undefined) {
          details = obj;
        }
      }
    } else if (exception instanceof Error) {
      if (exception.message.includes('55000') || exception.message.includes('strictly immutable')) {
        statusCode = HttpStatus.CONFLICT;
        errorCode = 'IMMUTABLE_RECORD_VIOLATION';
        message = 'Immutable audit or submission records cannot be modified or deleted';
      } else if (process.env.NODE_ENV !== 'test') {
        this.logger.error(`Unhandled exception on ${path}: ${exception.message}`);
      }
    }

    const body: ApiErrorBody = {
      statusCode,
      errorCode,
      message,
      ...(details !== undefined ? { details } : {}),
      path,
      timestamp,
    };

    response.status(statusCode).json(body);
  }

  private defaultCodeForStatus(status: number): string {
    switch (status) {
      case HttpStatus.BAD_REQUEST:
        return 'BAD_REQUEST';
      case HttpStatus.UNAUTHORIZED:
        return 'UNAUTHORIZED';
      case HttpStatus.FORBIDDEN:
        return 'FORBIDDEN';
      case HttpStatus.NOT_FOUND:
        return 'NOT_FOUND';
      case HttpStatus.CONFLICT:
        return 'CONFLICT';
      case HttpStatus.TOO_MANY_REQUESTS:
        return 'RATE_LIMIT_EXCEEDED';
      case HttpStatus.SERVICE_UNAVAILABLE:
        return 'SERVICE_UNAVAILABLE';
      default:
        return `HTTP_${status}`;
    }
  }
}
