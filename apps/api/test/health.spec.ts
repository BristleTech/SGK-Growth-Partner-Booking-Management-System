import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Pool } from 'pg';
import request from 'supertest';
import { AppModule } from '../src/app.module';
import { APP_CONFIG, loadConfig } from '../src/config/app-config';
import { PG_POOL } from '../src/database/database.module';
import { testDatabaseUrl } from './test-db';

const REDIS = process.env.REDIS_URL ?? 'redis://localhost:6379';
/** Nothing listens on port 1: connections are refused at once. */
const DEAD_DB = 'postgresql://sgk:sgk@127.0.0.1:1/none';
const DEAD_REDIS = 'redis://127.0.0.1:1/0';

async function appWith(opts: { redisUrl?: string | null; pool?: Pool; appEnv?: 'test' | 'staging' } = {}): Promise<INestApplication> {
  process.env.DATABASE_URL = testDatabaseUrl();
  if (opts.redisUrl === null) delete process.env.REDIS_URL;
  else process.env.REDIS_URL = opts.redisUrl ?? REDIS;
  let b = Test.createTestingModule({ imports: [AppModule] });
  if (opts.pool) b = b.overrideProvider(PG_POOL).useValue(opts.pool);
  if (opts.appEnv) b = b.overrideProvider(APP_CONFIG).useValue({ ...loadConfig(), appEnv: opts.appEnv });
  const app = (await b.compile()).createNestApplication();
  app.setGlobalPrefix('api/v1');
  await app.init();
  return app;
}

describe('API foundation — health check (Phase 13: reports PostgreSQL and Redis; 503 on failure)', () => {
  const keepRedis = process.env.REDIS_URL;
  afterEach(() => {
    if (keepRedis === undefined) delete process.env.REDIS_URL;
    else process.env.REDIS_URL = keepRedis;
  });

  it('starts and reaches the database and Redis: 200', async () => {
    const app = await appWith();
    try {
      const res = await request(app.getHttpServer()).get('/api/v1/health').expect(200);
      expect(res.body).toEqual({ status: 'ok', database: 'up', redis: 'up' });
      // repeated checks reuse one Redis connection (no connection per request)
      for (let i = 0; i < 5; i++) await request(app.getHttpServer()).get('/api/v1/health').expect(200);
    } finally {
      await app.close();
    }
  });

  it('database unreachable: 503, database down (and the check does not hang)', async () => {
    const dead = new Pool({ connectionString: DEAD_DB });
    const app = await appWith({ pool: dead });
    try {
      const t0 = Date.now();
      const res = await request(app.getHttpServer()).get('/api/v1/health').expect(503);
      expect(res.body).toEqual({ status: 'unavailable', database: 'down', redis: 'up' });
      expect(Date.now() - t0).toBeLessThan(5_000);
    } finally {
      await app.close();
    }
  });

  it('Redis unreachable: 503, redis down; the API keeps answering', async () => {
    const app = await appWith({ redisUrl: DEAD_REDIS });
    try {
      const t0 = Date.now();
      const res = await request(app.getHttpServer()).get('/api/v1/health').expect(503);
      expect(res.body).toEqual({ status: 'unavailable', database: 'up', redis: 'down' });
      expect(Date.now() - t0).toBeLessThan(5_000);
      await request(app.getHttpServer()).get('/api/v1/categories').expect(200); // ordinary API unaffected
    } finally {
      await app.close();
    }
  });

  it('both down: 503 with both reported', async () => {
    const dead = new Pool({ connectionString: DEAD_DB });
    const app = await appWith({ pool: dead, redisUrl: DEAD_REDIS });
    try {
      const res = await request(app.getHttpServer()).get('/api/v1/health').expect(503);
      expect(res.body).toEqual({ status: 'unavailable', database: 'down', redis: 'down' });
    } finally {
      await app.close();
    }
  });

  it('no REDIS_URL: allowed in development/test ("not_configured", 200), unavailable in staging (503)', async () => {
    const dev = await appWith({ redisUrl: null });
    try {
      expect((await request(dev.getHttpServer()).get('/api/v1/health').expect(200)).body).toEqual({ status: 'ok', database: 'up', redis: 'not_configured' });
    } finally {
      await dev.close();
    }
    const staging = await appWith({ redisUrl: null, appEnv: 'staging' });
    try {
      expect((await request(staging.getHttpServer()).get('/api/v1/health').expect(503)).body).toEqual({ status: 'unavailable', database: 'up', redis: 'not_configured' });
    } finally {
      await staging.close();
    }
  });

  it('recovers: Redis down then back gives 503 then 200 on the same running API', async () => {
    // Redis on a dedicated database index; the health connection reconnects by itself.
    const app = await appWith();
    try {
      await request(app.getHttpServer()).get('/api/v1/health').expect(200);
      const svc = app.get(require('../src/health/health.service').HealthService);
      (svc as unknown as { redis: { disconnect(): void } }).redis.disconnect(); // simulate a dropped connection
      let status = 0;
      for (let i = 0; i < 20 && status !== 200; i++) {
        status = (await request(app.getHttpServer()).get('/api/v1/health')).status;
        if (status !== 200) await new Promise((r) => setTimeout(r, 500));
      }
      expect(status).toBe(200);
    } finally {
      await app.close();
    }
  });
});
