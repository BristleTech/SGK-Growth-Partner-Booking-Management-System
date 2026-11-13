import { Pool } from 'pg';
import { createFirstAdmin } from '../scripts/create-first-admin';
import { createTestPartner } from '../scripts/create-test-partner';
import { resetStaffPassword } from '../scripts/reset-staff-password';
import { verifyPassword } from '../src/auth/password';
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

  it('resets a forgotten staff password, clears the lockout and the authenticator on request, and signs out everywhere', async () => {
    const { rows: [s] } = await pool.query(
      `INSERT INTO identity.staff_users (full_name, email, password_hash, second_factor_required, failed_login_count, locked_until, totp_confirmed_at)
       VALUES ('Forgetful Admin', 'forgetful@sgk.test', '$argon2id$placeholder', true, 3, now() + interval '15 minutes', now()) RETURNING id`,
    );
    await pool.query(
      `INSERT INTO identity.sessions (subject_type, subject_id, refresh_token_hash, expires_at) VALUES ('STAFF', $1, 'reset-test-hash', now() + interval '1 day')`,
      [s.id],
    );
    await expect(resetStaffPassword(testDatabaseUrl(), 'nobody@sgk.test', 'Twelve-chars-ok')).rejects.toThrow(/No staff account/);
    await expect(resetStaffPassword(testDatabaseUrl(), 'forgetful@sgk.test', 'short')).rejects.toThrow(/12 characters/);
    await resetStaffPassword(testDatabaseUrl(), 'Forgetful@SGK.test', 'New-password-ok', { resetAuthenticator: true });
    const { rows: [u] } = await pool.query('SELECT * FROM identity.staff_users WHERE id = $1', [s.id]);
    expect(await verifyPassword(u.password_hash, 'New-password-ok')).toBe(true);
    expect(u.failed_login_count).toBe(0);
    expect(u.locked_until).toBeNull();
    expect(u.totp_confirmed_at).toBeNull();
    const { rows: open } = await pool.query(`SELECT 1 FROM identity.sessions WHERE subject_id = $1 AND revoked_at IS NULL`, [s.id]);
    expect(open).toHaveLength(0);
    const { rows: audit } = await pool.query(`SELECT category FROM platform.audit_events WHERE entity_id = $1 AND action = 'STAFF_PASSWORD_RESET'`, [s.id]);
    expect(audit[0].category).toBe('SECURITY');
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
