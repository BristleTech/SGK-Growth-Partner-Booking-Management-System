/**
 * Server-side recovery command: sets a new password for an existing staff account
 * (for example, an Admin who has forgotten theirs). It also clears any login lockout
 * and signs the account out everywhere. Run it only on the server, by someone with
 * database access. The new password is read from the NEW_STAFF_PASSWORD environment
 * variable so it never appears in the command line.
 *
 *   DATABASE_URL=... NEW_STAFF_PASSWORD=... npm run reset-staff-password -- --email admin@example.com
 *
 * Add --reset-authenticator if the authenticator app was also lost; the account will
 * then be asked to set it up again at the next sign-in.
 */
import { Client } from 'pg';
import { checkPasswordPolicy, hashPassword } from '../src/auth/password';

export async function resetStaffPassword(
  databaseUrl: string,
  email: string,
  password: string,
  opts: { resetAuthenticator?: boolean } = {},
): Promise<string> {
  const client = new Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    await client.query('BEGIN');
    const found = await client.query<{ id: string; is_active: boolean }>(
      'SELECT id, is_active FROM identity.staff_users WHERE lower(email) = lower($1) FOR UPDATE',
      [email.trim()],
    );
    const staff = found.rows[0];
    if (!staff) throw new Error('No staff account has that email address.');
    if (!staff.is_active) throw new Error('That staff account is deactivated. Reactivate it first.');
    const min = (await client.query(`SELECT value FROM platform.system_settings WHERE key = 'staff_password_min_length'`)).rows[0].value as number;
    const problem = checkPasswordPolicy(password, min);
    if (problem) throw new Error(problem);

    await client.query(
      `UPDATE identity.staff_users
          SET password_hash = $2, failed_login_count = 0, locked_until = NULL,
              totp_secret_encrypted = CASE WHEN $3 THEN NULL ELSE totp_secret_encrypted END,
              totp_confirmed_at     = CASE WHEN $3 THEN NULL ELSE totp_confirmed_at END,
              updated_at = now()
        WHERE id = $1`,
      [staff.id, await hashPassword(password), !!opts.resetAuthenticator],
    );
    await client.query(
      `UPDATE identity.sessions SET revoked_at = now(), revoke_reason = 'PASSWORD_RESET'
        WHERE subject_type = 'STAFF' AND subject_id = $1 AND revoked_at IS NULL`,
      [staff.id],
    );
    await client.query(
      `INSERT INTO platform.audit_events (category, actor_type, action, entity_type, entity_id, metadata)
       VALUES ('SECURITY', 'SYSTEM_JOB', 'STAFF_PASSWORD_RESET', 'staff_user', $1, $2)`,
      [staff.id, JSON.stringify({ via: 'reset-staff-password', authenticatorReset: !!opts.resetAuthenticator })],
    );
    await client.query('COMMIT');
    return staff.id;
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    await client.end();
  }
}

function arg(name: string): string {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] ?? '' : '';
}

if (require.main === module) {
  const url = process.env.DATABASE_URL;
  const password = process.env.NEW_STAFF_PASSWORD ?? '';
  if (!url) {
    console.error('DATABASE_URL is not set');
    process.exit(1);
  }
  const resetAuthenticator = process.argv.includes('--reset-authenticator');
  resetStaffPassword(url, arg('email'), password, { resetAuthenticator })
    .then(() =>
      console.log(
        `Password reset. Sign in at /staff/login with the new password${resetAuthenticator ? ' and set up the authenticator app again' : ''}.`,
      ),
    )
    .catch((e) => {
      console.error(e.message);
      process.exit(1);
    });
}
