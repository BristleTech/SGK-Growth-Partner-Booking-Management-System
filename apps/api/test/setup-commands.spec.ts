import { Pool } from 'pg';
import { createFirstAdmin } from '../scripts/create-first-admin';
import { createTestPartner } from '../scripts/create-test-partner';
import { loadConfig } from '../src/config/app-config';
import { testDatabaseUrl, testPool } from './test-db';

describe('Phase 2 — setup commands and start-up checks', () => {
  let pool: Pool;
  beforeAll(() => {
    pool = testPool();
  });
  afterAll(() => pool.end());

  it('creates the first Admin once, with the authenticator required, and refuses a second time', async () => {
    // Start from "no Admin yet" for this check.
    await pool.query(`DELETE FROM identity.staff_user_roles WHERE role_id = (SELECT id FROM identity.roles WHERE code = 'ADMIN')`);
    await expect(createFirstAdmin(testDatabaseUrl(), 'First Admin', 'first.admin@sgk.test', 'short')).rejects.toThrow(/12 characters/);
    const id = await createFirstAdmin(testDatabaseUrl(), 'First Admin', 'first.admin@sgk.test', 'Twelve-chars-ok');
    const { rows } = await pool.query('SELECT second_factor_required, password_hash FROM identity.staff_users WHERE id = $1', [id]);
    expect(rows[0].second_factor_required).toBe(true);
    expect(rows[0].password_hash).toMatch(/^\$argon2id\$/);
    await expect(createFirstAdmin(testDatabaseUrl(), 'Second', 'second@sgk.test', 'Twelve-chars-ok')).rejects.toThrow(/already exists/);
  });

  it('creates test partners only outside staging and production', async () => {
    const prev = process.env.APP_ENV;
    try {
      process.env.APP_ENV = 'production';
      await expect(createTestPartner(testDatabaseUrl(), '9123456780', 'X', true)).rejects.toThrow(/cannot be created in production/);
      process.env.APP_ENV = 'staging';
      await expect(createTestPartner(testDatabaseUrl(), '9123456780', 'X', true)).rejects.toThrow(/staging/);
      process.env.APP_ENV = 'test';
      const id = await createTestPartner(testDatabaseUrl(), '9123456780', 'Test', true);
      const { rows } = await pool.query('SELECT gp_id, status FROM partner.growth_partners WHERE id = $1', [id]);
      expect(rows[0].status).toBe('ACTIVE');
      expect(rows[0].gp_id).toMatch(/^SGP-GP-\d{6}$/);
    } finally {
      process.env.APP_ENV = prev;
    }
  });

  it('refuses to start in production with test OTP delivery (codes would appear in the log)', () => {
    const prev = process.env.APP_ENV;
    process.env.APP_ENV = 'production';
    try {
      expect(() => loadConfig()).toThrow(/OTP_DELIVERY_MODE=test is not allowed in production/);
    } finally {
      process.env.APP_ENV = prev;
    }
  });

  it('refuses to start without its secret keys', () => {
    const prev = process.env.SESSION_SIGNING_KEY;
    delete process.env.SESSION_SIGNING_KEY;
    try {
      expect(() => loadConfig()).toThrow(/SESSION_SIGNING_KEY/);
    } finally {
      process.env.SESSION_SIGNING_KEY = prev;
    }
  });
});
