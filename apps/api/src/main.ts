import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { configureApp } from './configure-app';

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create(AppModule);
  configureApp(app);
  app.enableShutdownHooks();
  // Phase 13: API_HOST lets a server bind the API to 127.0.0.1 only (reachable just through the website on the same
  // machine). Unset keeps the previous behaviour (all interfaces), as in development and CI.
  const host = process.env.API_HOST;
  if (host) await app.listen(Number(process.env.API_PORT ?? 4000), host);
  else await app.listen(Number(process.env.API_PORT ?? 4000));
}

bootstrap();
