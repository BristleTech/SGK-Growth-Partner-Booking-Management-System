import { Inject, Injectable, OnApplicationShutdown } from '@nestjs/common';
import Redis from 'ioredis';
import { Pool } from 'pg';
import { APP_CONFIG, AppConfig } from '../config/app-config';
import { PG_POOL } from '../database/database.module';

export type DependencyState = 'up' | 'down';
export interface HealthReport {
  status: 'ok' | 'unavailable';
  database: DependencyState;
  redis: DependencyState | 'not_configured';
}

/** Each dependency check gives up after this long, so the health address never hangs when a dependency is unreachable. */
export const HEALTH_CHECK_TIMEOUT_MS = 2_000;

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('health check timed out')), ms);
    p.then((v) => { clearTimeout(t); resolve(v); }, (e) => { clearTimeout(t); reject(e); });
  });
}

/**
 * Phase 13 — dependency health for deployment checks (TS §40). Reports PostgreSQL and Redis separately; the HTTP status
 * is 503 when either is down so a load balancer, uptime monitor or deploy script sees the failure from the status code.
 *
 * Redis: the API itself does not use Redis (only the background worker does), but a deployment without a reachable Redis
 * has no hold expiry, notification dispatch or reconciliation, so it is reported here. One shared, long-lived connection
 * is used (never one per request), with no offline queue, so a burst of health requests cannot open Redis connections.
 * Without REDIS_URL, development and test report "not_configured"; staging and production treat that as unavailable.
 */
@Injectable()
export class HealthService implements OnApplicationShutdown {
  private redis: Redis | null = null;

  constructor(@Inject(PG_POOL) private readonly pool: Pool, @Inject(APP_CONFIG) private readonly config: AppConfig) {}

  private connecting: Promise<void> | null = null;

  private redisClient(url: string): Redis {
    if (!this.redis) {
      this.redis = new Redis(url, {
        lazyConnect: true,
        enableOfflineQueue: false,
        maxRetriesPerRequest: 0,
        connectTimeout: HEALTH_CHECK_TIMEOUT_MS,
        retryStrategy: () => null, // no background reconnect loop: the next health check reconnects
      });
      this.redis.on('error', () => undefined); // reported through check(); never logged with the connection URL
    }
    return this.redis;
  }

  /** One shared connection attempt at a time, however many health requests arrive together. */
  private ensureConnected(client: Redis): Promise<void> {
    if (client.status === 'ready') return Promise.resolve();
    if (!this.connecting) {
      const attempt = client.status === 'wait' || client.status === 'end' ? client.connect() : new Promise<void>((resolve, reject) => {
        client.once('ready', () => resolve());
        client.once('end', () => reject(new Error('redis connection ended')));
      });
      this.connecting = withTimeout(attempt.then(() => undefined), HEALTH_CHECK_TIMEOUT_MS).finally(() => { this.connecting = null; });
    }
    return this.connecting;
  }

  private async database(): Promise<DependencyState> {
    try {
      await withTimeout(this.pool.query('SELECT 1'), HEALTH_CHECK_TIMEOUT_MS);
      return 'up';
    } catch {
      return 'down';
    }
  }

  private async redisState(): Promise<HealthReport['redis']> {
    const url = process.env.REDIS_URL;
    if (!url) return 'not_configured';
    try {
      const client = this.redisClient(url);
      await this.ensureConnected(client);
      const pong = await withTimeout(client.ping(), HEALTH_CHECK_TIMEOUT_MS);
      return pong === 'PONG' ? 'up' : 'down';
    } catch {
      // Drop the failed connection (and its timers); the next health check starts a fresh attempt.
      if (this.redis && this.redis.status !== 'ready') this.redis.disconnect();
      return 'down';
    }
  }

  async check(): Promise<HealthReport> {
    const [database, redis] = await Promise.all([this.database(), this.redisState()]);
    const redisRequired = this.config.appEnv === 'staging' || this.config.appEnv === 'production';
    const ok = database === 'up' && redis !== 'down' && !(redis === 'not_configured' && redisRequired);
    return { status: ok ? 'ok' : 'unavailable', database, redis };
  }

  async onApplicationShutdown(): Promise<void> {
    if (this.redis) this.redis.disconnect();
  }
}
