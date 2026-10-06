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
    } else if ((exception as { type?: string })?.type === 'entity.too.large') {
      // Phase 12 (D-03): an oversized request body is a client error, not a server error.
      status = 413;
      body = { code: 'REQUEST_TOO_LARGE', message: 'The request is too large.' };
    } else if ((exception as { type?: string })?.type === 'entity.parse.failed') {
      status = 400;
      body = { code: 'VALIDATION_FAILED', message: 'The request body is not valid JSON.' };
    } else {
      // TS §37 "never log": signed file tokens in the address are redacted before logging (Phase 12, D-04).
      const url = String(req.url ?? '').replace(/(\/files\/)[^/?#]+/, '$1[redacted]');
      this.logger.error(`${req.method} ${url} ${requestId} ${(exception as Error)?.stack ?? exception}`);
    }
    res.status(status).json({ error: { ...body, requestId } });
  }
}
