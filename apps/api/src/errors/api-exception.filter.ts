import { ArgumentsHost, Catch, ExceptionFilter, HttpException, Logger } from '@nestjs/common';
import { Request, Response } from 'express';
import { ApiError } from './api-error';

/** Every error leaves the API in the Schema V1.2 §23 format. */
@Catch()
export class ApiExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger('ApiError');

  catch(exception: unknown, host: ArgumentsHost): void {
    const res = host.switchToHttp().getResponse<Response>();
    const req = host.switchToHttp().getRequest<Request>();
    const requestId = String(res.getHeader('X-Request-Id') ?? '');
    let status = 500;
    let body: Record<string, unknown> = { code: 'INTERNAL_ERROR', message: 'Something went wrong.' };
    if (exception instanceof ApiError) {
      status = exception.status;
      body = { code: exception.code, message: exception.message, ...(exception.details ? { details: exception.details } : {}) };
    } else if (exception instanceof HttpException) {
      status = exception.getStatus();
      const code = status === 404 ? 'NOT_FOUND' : status === 403 ? 'FORBIDDEN' : status === 413 ? 'FILE_TOO_LARGE' : 'VALIDATION_FAILED';
      body = { code, message: status === 413 ? 'This file is larger than 5 MB.' : exception.message };
      if (status === 413) status = 400;
    } else {
      this.logger.error(`${req.method} ${req.url} ${requestId} ${(exception as Error)?.stack ?? exception}`);
    }
    res.status(status).json({ error: { ...body, requestId } });
  }
}
