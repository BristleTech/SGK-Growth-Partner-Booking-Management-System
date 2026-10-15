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
    // Phase 12 (TS §37 "secure HTTP headers"): baseline headers on every API response. The KYC file viewer sets its own
    // stricter Content-Security-Policy and allows same-site framing for the Admin viewer.
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    if (process.env.COOKIE_SECURE === 'true') res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    next();
  });
  app.useGlobalFilters(new ApiExceptionFilter());
  const http = app.getHttpAdapter().getInstance();
  if (typeof http.set === 'function') http.set('trust proxy', 'loopback');
  if (typeof http.disable === 'function') http.disable('x-powered-by'); // Phase 12 (D-02): don't reveal the server framework
}
