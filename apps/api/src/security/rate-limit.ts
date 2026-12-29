import { CanActivate, ExecutionContext, Global, Inject, Injectable, Logger, Module, OnApplicationShutdown, SetMetadata } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { createHmac } from 'node:crypto';
import { isIPv6 } from 'node:net';
import { Request, Response } from 'express';
import Redis from 'ioredis';
import { APP_CONFIG, AppConfig } from '../config/app-config';
import { AuditService } from '../audit/audit.service';
import { normaliseIndianMobile } from '../common/mobile';
import { ApiError } from '../errors/api-error';

/**
 * Pre-launch hardening — request limits for the public sign-in and registration addresses.
 *
 * Each request is counted per client network address (IPv6: per /64 network) and, where the request names one, per
 * mobile number or email address. The address is Express's `req.ip`: with `trust proxy = loopback` (configure-app.ts) it is the visitor address
 * that Caddy put in X-Forwarded-For (Caddy has no trusted proxies, so it replaces anything the visitor sends), and a
 * forged X-Forwarded-For, X-Real-IP or Forwarded header cannot change it.
 *
 * Counters live in Redis (one atomic script per check), so the limits hold across several API instances. If Redis is
 * unreachable each instance falls back to its own in-memory counters, so sign-in keeps working and is still limited;
 * the per-account rules (OTP cooldown, attempts and lockout; staff lockout) apply in every case.
 *
 * These limits sit on top of, and never replace, the approved per-account rules.
 */

export type RateLimitDimension = 'ip' | 'mobile' | 'email';
export interface RateLimit { dimension: RateLimitDimension; limit: number; windowSeconds: number }

/** The limits per address. Mobile / email limits apply only when the request body carries a valid value. */
export const RATE_LIMIT_RULES = {
  /** Partner login: ask for a code. */
  'gp-otp-request': [
    { dimension: 'ip', limit: 20, windowSeconds: 15 * 60 },
    { dimension: 'mobile', limit: 8, windowSeconds: 60 * 60 },
  ],
  /** Partner login: enter a code (each code still allows 5 attempts). */
  'gp-otp-verify': [{ dimension: 'ip', limit: 30, windowSeconds: 15 * 60 }],
  /** Investor sign-in (IRM): ask for a code, and enter it. Same limits as partners. */
  'investor-otp-request': [
    { dimension: 'ip', limit: 20, windowSeconds: 15 * 60 },
    { dimension: 'mobile', limit: 8, windowSeconds: 60 * 60 },
  ],
  'investor-otp-verify': [{ dimension: 'ip', limit: 30, windowSeconds: 15 * 60 }],
  /** Registration: ask for a code (sent to the email address entered). */
  'registration-otp': [
    { dimension: 'ip', limit: 10, windowSeconds: 15 * 60 },
    { dimension: 'mobile', limit: 5, windowSeconds: 60 * 60 },
    { dimension: 'email', limit: 5, windowSeconds: 60 * 60 },
  ],
  /** Registration: submit the form with its files (checked before any file is read). */
  'registration-submit': [{ dimension: 'ip', limit: 10, windowSeconds: 60 * 60 }],
  /** Staff password step. */
  'staff-login': [
    { dimension: 'ip', limit: 20, windowSeconds: 15 * 60 },
    { dimension: 'email', limit: 10, windowSeconds: 15 * 60 },
  ],
  /** Staff authenticator step and its set-up. */
  'staff-second-factor': [{ dimension: 'ip', limit: 20, windowSeconds: 15 * 60 }],
  /** A signed-in staff member changing their own password. */
  'staff-change-password': [{ dimension: 'ip', limit: 10, windowSeconds: 15 * 60 }],
  /** Staff "Forgot password": asking for a reset code, and using it. */
  'staff-password-reset-request': [
    { dimension: 'ip', limit: 10, windowSeconds: 15 * 60 },
    { dimension: 'email', limit: 5, windowSeconds: 60 * 60 },
  ],
  'staff-password-reset': [{ dimension: 'ip', limit: 20, windowSeconds: 15 * 60 }],
  /** Session renewal (normal use renews about every 15 minutes per open tab). */
  'session-refresh': [{ dimension: 'ip', limit: 300, windowSeconds: 15 * 60 }],
} satisfies Record<string, RateLimit[]>;

export type RateLimitRule = keyof typeof RATE_LIMIT_RULES;
const RULE_KEY = 'sgk:rateLimitRule';
/** Applies the named limits to a route (see RATE_LIMIT_RULES). */
export const RateLimited = (rule: RateLimitRule) => SetMetadata(RULE_KEY, rule);

/** Fixed window: count, start the window on the first hit, return [count, milliseconds left]. Atomic in Redis. */
const HIT_SCRIPT = `
local c = redis.call('INCR', KEYS[1])
local ttl = redis.call('PTTL', KEYS[1])
if c == 1 or ttl < 0 then redis.call('PEXPIRE', KEYS[1], ARGV[1]); ttl = tonumber(ARGV[1]) end
return {c, ttl}`;

export interface Hit { count: number; resetInMs: number }

/** The client network address as Express resolved it (never a raw forwarding header). IPv4-mapped IPv6 is folded. */
export function clientAddress(req: Pick<Request, 'ip' | 'socket'>): string {
  const ip = req.ip || req.socket?.remoteAddress || 'unknown';
  return ip.startsWith('::ffff:') ? ip.slice(7) : ip;
}

/**
 * What an address limit is counted on. IPv4: the address. IPv6: its /64 network — one subscriber usually holds a whole
 * /64, so counting single IPv6 addresses would let a visitor rotate through millions of them.
 */
export function limitSubject(ip: string): string {
  if (!isIPv6(ip)) return ip;
  const [head, tail = ''] = ip.toLowerCase().split('::');
  const h = head ? head.split(':') : [];
  const t = tail ? tail.split(':') : [];
  const groups = ip.includes('::') ? [...h, ...Array(Math.max(0, 8 - h.length - t.length)).fill('0'), ...t] : h;
  return `${groups.slice(0, 4).map((g) => (parseInt(g, 16) || 0).toString(16)).join(':')}::/64`;
}

/** The value a mobile / email limit is counted on, normalised so spelling variants count together. */
export function identityValue(dimension: RateLimitDimension, body: unknown): string | null {
  const b = (body ?? {}) as Record<string, unknown>;
  if (dimension === 'mobile') return normaliseIndianMobile(b.mobile);
  if (dimension === 'email') {
    // Staff log in with `login` (email or mobile number); older clients send `email`.
    const v = typeof b.email === 'string' && b.email.trim() ? b.email : typeof b.login === 'string' && b.login.trim() ? b.login : null;
    if (!v) return null;
    return v.includes('@') ? v.trim().toLowerCase() : normaliseIndianMobile(v) ?? v.trim().toLowerCase();
  }
  return null;
}

@Injectable()
export class RateLimitService implements OnApplicationShutdown {
  private readonly logger = new Logger('RateLimit');
  private redis: Redis | null = null;
  private readonly local = new Map<string, { count: number; resetAt: number }>();
  private lastFallbackLog = 0;
  private lastPrune = 0;

  constructor(@Inject(APP_CONFIG) private readonly config: AppConfig) {
    const url = process.env.REDIS_URL;
    if (url) {
      this.redis = new Redis(url, {
        enableOfflineQueue: false,       // never queue: a check either runs now or falls back
        maxRetriesPerRequest: 0,
        commandTimeout: 500,
        connectTimeout: 2_000,
        retryStrategy: (times) => Math.min(times * 500, 5_000), // keep reconnecting in the background
      });
      this.redis.on('error', () => undefined); // reported through the fallback log, never with the connection URL
    }
  }

  /** Hashed key, so Redis never holds a mobile number, email or address in clear. */
  key(rule: string, dimension: RateLimitDimension, value: string): string {
    const h = createHmac('sha256', this.config.otpHmacKey).update(`${rule}|${dimension}|${value}`).digest('hex').slice(0, 32);
    return `sgk:rl:v1:${rule}:${dimension}:${h}`;
  }

  /** Limits after RATE_LIMIT_SCALE (1 in staging and production). */
  limitFor(l: RateLimit): number {
    return Math.max(1, Math.ceil(l.limit * this.config.rateLimitScale));
  }

  async hit(key: string, windowMs: number): Promise<Hit & { store: 'redis' | 'memory' }> {
    if (this.redis && this.redis.status === 'ready') {
      try {
        const [count, ttl] = (await this.redis.eval(HIT_SCRIPT, 1, key, String(windowMs))) as [number, number];
        return { count: Number(count), resetInMs: Math.max(0, Number(ttl)), store: 'redis' };
      } catch (e) {
        this.fallbackNotice((e as { name?: string })?.name ?? 'error');
      }
    } else if (this.redis) {
      this.fallbackNotice(this.redis.status);
    }
    return { ...this.hitLocal(key, windowMs), store: 'memory' };
  }

  private hitLocal(key: string, windowMs: number): Hit {
    const now = Date.now();
    if (now - this.lastPrune > 60_000) {
      for (const [k, v] of this.local) if (v.resetAt <= now) this.local.delete(k);
      this.lastPrune = now;
    }
    let e = this.local.get(key);
    if (!e || e.resetAt <= now) {
      e = { count: 0, resetAt: now + windowMs };
      this.local.set(key, e);
    }
    e.count++;
    return { count: e.count, resetInMs: e.resetAt - now };
  }

  private fallbackNotice(reason: string): void {
    if (Date.now() - this.lastFallbackLog < 60_000) return;
    this.lastFallbackLog = Date.now();
    this.logger.warn(`Redis unavailable (${reason}); request limits use this instance's own counters until it returns`);
  }

  onApplicationShutdown(): void {
    this.redis?.disconnect();
  }
}

@Injectable()
export class RateLimitGuard implements CanActivate {
  constructor(private readonly reflector: Reflector, private readonly limits: RateLimitService, private readonly audit: AuditService) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const rule = this.reflector.get<RateLimitRule | undefined>(RULE_KEY, ctx.getHandler());
    if (!rule) return true;
    const req = ctx.switchToHttp().getRequest<Request>();
    const res = ctx.switchToHttp().getResponse<Response>();
    const ip = clientAddress(req);
    let blocked: { limit: RateLimit; resetInMs: number; first: boolean } | null = null;
    for (const l of RATE_LIMIT_RULES[rule] as RateLimit[]) {
      const value = l.dimension === 'ip' ? limitSubject(ip) : identityValue(l.dimension, req.body);
      if (!value) continue;
      const max = this.limits.limitFor(l);
      const h = await this.limits.hit(this.limits.key(rule, l.dimension, value), l.windowSeconds * 1000);
      if (h.count > max && (!blocked || h.resetInMs > blocked.resetInMs)) blocked = { limit: l, resetInMs: h.resetInMs, first: h.count === max + 1 };
    }
    if (!blocked) return true;
    const retryAfter = Math.max(1, Math.ceil(blocked.resetInMs / 1000));
    res.setHeader('Retry-After', String(retryAfter));
    // One audit entry per address and window (when the limit is first passed), so a flood does not flood the log.
    if (blocked.first) {
      await this.audit.record({
        category: 'SECURITY', actorType: 'PUBLIC', action: 'RATE_LIMITED', entityType: 'request',
        metadata: { rule, dimension: blocked.limit.dimension, windowSeconds: blocked.limit.windowSeconds },
        ip, userAgent: req.header('user-agent') ?? null, requestId: String(res.getHeader('X-Request-Id') ?? '') || null,
      }).catch(() => undefined);
    }
    throw new ApiError('RATE_LIMITED', { retryAfterSeconds: retryAfter });
  }
}

@Global()
@Module({ providers: [RateLimitService, RateLimitGuard], exports: [RateLimitService, RateLimitGuard] })
export class SecurityModule {}
