import { AddressInfo, Server, Socket, createServer } from 'node:net';
import { INestApplication } from '@nestjs/common';
import { Pool } from 'pg';
import { loadConfig } from '../src/config/app-config';
import { FILE_STORAGE, FileStorage } from '../src/files/file-storage';
import { ClamdUploadScanner, ScannerUnavailableError, parseReply } from '../src/files/upload-scanner';
import { eicar, selfTest } from '../scripts/scan-selftest';
import { JPEG, PDF, register } from './fixtures';
import { createTestApp } from './helpers';
import { testPool } from './test-db';

/**
 * P3-20 — malware scanning of uploads (ClamAV clamd, INSTREAM over TCP). A stand-in clamd here speaks the real wire
 * protocol; CI also scans the EICAR test file with a real ClamAV (deploy/tests/clamav-eicar.mjs).
 */

// Marker the stand-in treats as malware (the real EICAR string is used only against real ClamAV in CI).
const MARKER = Buffer.from('SGK-TEST-MALWARE-MARKER');
type Mode = 'scan' | 'hang' | 'error' | 'close';

class FakeClamd {
  mode: Mode = 'scan';
  received: Buffer[] = [];
  private server!: Server;
  port = 0;

  async start(): Promise<void> {
    this.server = createServer((s) => this.handle(s));
    await new Promise<void>((r) => this.server.listen(0, '127.0.0.1', () => r()));
    this.port = (this.server.address() as AddressInfo).port;
  }
  stop(): Promise<void> {
    return new Promise((r) => this.server.close(() => r()));
  }

  private handle(s: Socket): void {
    let buf = Buffer.alloc(0);
    let commandSeen = false;
    const chunks: Buffer[] = [];
    s.on('error', () => undefined);
    s.on('data', (d) => {
      buf = Buffer.concat([buf, d]);
      if (!commandSeen) {
        const z = buf.indexOf(0);
        if (z < 0) return;
        if (buf.subarray(0, z).toString() !== 'zINSTREAM') { s.end('UNKNOWN COMMAND\0'); return; }
        commandSeen = true;
        buf = buf.subarray(z + 1);
      }
      while (buf.length >= 4) {
        const n = buf.readUInt32BE(0);
        if (buf.length < 4 + n) return;
        if (n === 0) {
          const file = Buffer.concat(chunks);
          this.received.push(file);
          if (this.mode === 'hang') return;
          if (this.mode === 'close') { s.destroy(); return; }
          if (this.mode === 'error') { s.end('INSTREAM size limit exceeded. ERROR\0'); return; }
          s.end(file.includes(MARKER) ? 'stream: Sgk.Test.Marker FOUND\0' : 'stream: OK\0');
          return;
        }
        chunks.push(buf.subarray(4, 4 + n));
        buf = buf.subarray(4 + n);
      }
    });
  }
}

describe('P3-20 — malware scanning of uploads', () => {
  let app: INestApplication;
  let pool: Pool;
  const clamd = new FakeClamd();
  const keep = { ...process.env };
  let puts: jest.SpyInstance;

  beforeAll(async () => {
    await clamd.start();
    Object.assign(process.env, { UPLOAD_SCAN_MODE: 'clamav', CLAMAV_HOST: '127.0.0.1', CLAMAV_PORT: String(clamd.port), CLAMAV_TIMEOUT_MS: '1500' });
    app = await createTestApp();
    pool = testPool();
    puts = jest.spyOn(app.get<FileStorage>(FILE_STORAGE), 'put');
  });
  afterAll(async () => {
    process.env = keep;
    await app.close();
    await pool.end();
    await clamd.stop();
  });
  beforeEach(() => {
    clamd.mode = 'scan';
    clamd.received = [];
    puts.mockClear();
  });

  const partnerRows = async (mobile: string) =>
    (await pool.query('SELECT id FROM partner.growth_partners WHERE mobile_e164 = $1', [`+91${mobile}`])).rows.length;

  it('scans every file (profile picture, each KYC document, bank proof and signature, byte for byte) before storing it', async () => {
    const big = Buffer.concat([PDF, Buffer.alloc(3 * 1024 * 1024, 7)]); // several 64 KB INSTREAM chunks
    const { res } = await register(app, { kyc: { AADHAAR: { buf: big, name: 'a.pdf' }, PAN: { buf: JPEG, name: 'p.jpg' } } });
    expect(res.status).toBe(201);
    expect(clamd.received).toHaveLength(5);
    expect(clamd.received.some((b) => b.equals(big))).toBe(true);
    expect(clamd.received.some((b) => b.equals(JPEG))).toBe(true);
    expect(puts).toHaveBeenCalledTimes(5);
  });

  it('malware: the request is refused with a field message, nothing is stored, and the security log records it', async () => {
    const infected = Buffer.concat([PDF, MARKER]);
    const { res, mobile } = await register(app, { kyc: { AADHAAR: { buf: infected, name: 'aadhaar<x>.pdf' }, PAN: { buf: JPEG, name: 'p.jpg' } } });
    expect(res.status).toBe(400);
    expect(res.body.error.details.fields.kyc_AADHAAR).toBe('This file did not pass our security check. Upload a different file.');
    expect(JSON.stringify(res.body)).not.toContain('Sgk.Test.Marker'); // the signature is for SGK, not the uploader
    expect(await partnerRows(mobile)).toBe(0);
    expect(puts).not.toHaveBeenCalled();
    const a = (await pool.query(
      `SELECT category, actor_type, metadata, host(ip_address) AS ip FROM platform.audit_events
        WHERE action = 'UPLOAD_MALWARE_BLOCKED' AND metadata->>'filename' = 'aadhaar_x_.pdf' ORDER BY occurred_at DESC LIMIT 1`)).rows[0];
    expect(a).toMatchObject({ category: 'SECURITY', actor_type: 'PUBLIC' });
    expect(a.metadata).toMatchObject({ field: 'kyc_AADHAAR', signature: 'Sgk.Test.Marker' });
    expect(a.metadata.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(a.ip).toBeTruthy();
  });

  it.each<[Mode, string]>([
    ['close', 'connection closed'],
    ['error', 'scanner error reply'],
    ['hang', 'no verdict before the time limit'],
  ])('fails closed (%s: %s): 503, nothing stored, no account created', async (mode) => {
    clamd.mode = mode;
    const { res, mobile } = await register(app);
    expect(res.status).toBe(503);
    expect(res.body.error).toMatchObject({ code: 'UPLOAD_SCAN_UNAVAILABLE' });
    expect(res.body.error.message).toMatch(/Nothing was saved/);
    expect(await partnerRows(mobile)).toBe(0);
    expect(puts).not.toHaveBeenCalled();
  });

  it('fails closed when the scanner is not running at all', async () => {
    const s = new ClamdUploadScanner('127.0.0.1', 1, 1000); // nothing listens on port 1
    await expect(s.scan(PDF)).rejects.toBeInstanceOf(ScannerUnavailableError);
  });

  it('server self-test (smoke test / launch audit) passes only when EICAR is detected and a clean file passes', async () => {
    const detects = { scan: async (b: Buffer) => (b.equals(eicar()) ? { clean: false, signature: 'Eicar-Test-Signature' } : { clean: true }) };
    await expect(selfTest(detects)).resolves.toMatchObject({ ok: true });
    await expect(selfTest({ scan: async () => ({ clean: true }) })).resolves.toMatchObject({ ok: false, detail: 'EICAR test file was NOT detected' });
    await expect(selfTest({ scan: async () => ({ clean: false, signature: 'x' }) })).resolves.toMatchObject({ ok: false });
    expect(eicar().toString()).toHaveLength(68);
  });

  it('accepts a file only on an explicit OK from clamd', () => {
    expect(parseReply('stream: OK\0')).toEqual({ clean: true });
    expect(parseReply('stream: Win.Test.EICAR_HDB-1 FOUND\0')).toEqual({ clean: false, signature: 'Win.Test.EICAR_HDB-1' });
    for (const bad of ['', 'stream: \0', 'INSTREAM size limit exceeded. ERROR\0', 'stream: OKAY\0', 'garbage']) expect(parseReply(bad)).toBeNull();
  });
});

describe('P3-20 / production — configuration', () => {
  const server = {
    PUBLIC_WEB_URL: 'https://growthpartner.example.test', OTP_DELIVERY_MODE: 'email', NOTIFY_SMS_DRIVER: 'none', NOTIFY_WHATSAPP_DRIVER: 'none', NOTIFY_EMAIL_DRIVER: 'none',
    SMTP_HOST: 'smtp.example.test', SMTP_PORT: '465', SMTP_SECURE: 'true', SMTP_USER: 'otp@example.test', SMTP_PASSWORD: 'cfg-secret-41aa', OTP_EMAIL_FROM: 'SGK <otp@example.test>',
  };
  function withEnv(extra: Record<string, string | undefined>, fn: () => void) {
    const keep = { ...process.env };
    try {
      Object.assign(process.env, server);
      for (const k of ['RATE_LIMIT_SCALE', 'UPLOAD_SCAN_MODE', 'CLAMAV_HOST', 'CLAMAV_PORT', 'CLAMAV_TIMEOUT_MS', 'OTP_TEST_OUTBOX_FILE', 'COOKIE_SECURE']) delete process.env[k];
      for (const [k, v] of Object.entries(extra)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
      fn();
    } finally {
      process.env = keep;
    }
  }
  const err = (extra: Record<string, string | undefined>): string => {
    let msg = '';
    withEnv(extra, () => { try { loadConfig(); } catch (e) { msg = (e as Error).message; } });
    return msg;
  };

  it('production starts with email OTP, secure cookies and ClamAV scanning on 127.0.0.1:3310 by default', () => {
    withEnv({ APP_ENV: 'production' }, () => {
      const c = loadConfig();
      expect(c).toMatchObject({ appEnv: 'production', otpDeliveryMode: 'email', cookieSecure: true, rateLimitScale: 1 });
      expect(c.uploadScan).toEqual({ mode: 'clamav', host: '127.0.0.1', port: 3310, timeoutMs: 30_000 });
    });
  });

  it('production and staging refuse: no scanning, test OTP, outbox files, raised limits, insecure cookies, http links', () => {
    for (const env of ['production', 'staging']) {
      expect(err({ APP_ENV: env, UPLOAD_SCAN_MODE: 'none' })).toMatch(new RegExp(`UPLOAD_SCAN_MODE=none is not allowed in ${env}`));
      expect(err({ APP_ENV: env, OTP_DELIVERY_MODE: 'test' })).toMatch(new RegExp(`OTP_DELIVERY_MODE=test is not allowed in ${env}`));
      expect(err({ APP_ENV: env, OTP_TEST_OUTBOX_FILE: '/tmp/x' })).toMatch(/OTP_TEST_OUTBOX_FILE is not allowed/);
      expect(err({ APP_ENV: env, RATE_LIMIT_SCALE: '50' })).toMatch(/RATE_LIMIT_SCALE is not allowed/);
      expect(err({ APP_ENV: env, COOKIE_SECURE: 'false' })).toMatch(new RegExp(`COOKIE_SECURE=false is not allowed in ${env}`));
      expect(err({ APP_ENV: env, PUBLIC_WEB_URL: 'http://x.test' })).toMatch(/must use https/);
      expect(err({ APP_ENV: env, SMTP_TLS_REJECT_UNAUTHORIZED: 'false' })).toMatch(/not allowed/);
    }
    expect(err({ APP_ENV: 'production', UPLOAD_SCAN_MODE: 'maybe' })).toMatch(/must be "clamav" or "none"/);
    expect(err({ APP_ENV: 'production', CLAMAV_PORT: '0' })).toMatch(/CLAMAV_PORT must be a port number/);
  });

  it('development and test may run without a scanner', () => {
    withEnv({ APP_ENV: 'test', OTP_DELIVERY_MODE: 'test', PUBLIC_WEB_URL: 'http://localhost:3000' }, () => expect(loadConfig().uploadScan).toEqual({ mode: 'none' }));
  });
});
