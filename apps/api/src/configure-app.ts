import { INestApplication } from '@nestjs/common';
import cookieParser from 'cookie-parser';
import { randomBytes } from 'node:crypto';
import { NextFunction, Request, Response } from 'express';
import { ApiExceptionFilter } from './errors/api-exception.filter';

/** Shared by main.ts and the tests so both run the same HTTP setup. */
export function configureApp(app: INestApplication): void {
  app.setGlobalPrefix('api/v1');
  app.use(cookieParser());
  app.use((_req: Request, res: Response, next: NextFunction) => {
    res.setHeader('X-Request-Id', `req_${randomBytes(8).toString('hex')}`);
    next();
  });
  app.useGlobalFilters(new ApiExceptionFilter());
  const http = app.getHttpAdapter().getInstance();
  if (typeof http.set === 'function') http.set('trust proxy', 'loopback');
}
