/**
 * One-time setup command (P2-7): creates the first Admin account.
 * Refuses to run if any Admin already exists. The password is read from the
 * FIRST_ADMIN_PASSWORD environment variable so it never appears in the command line.
 *
 *   DATABASE_URL=... FIRST_ADMIN_PASSWORD=... npm run create-first-admin -- --name "Full Name" --email admin@example.com
 */
import { Client } from 'pg';
import { checkPasswordPolicy, hashPassword } from '../src/auth/password';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export async function createFirstAdmin(databaseUrl: string, name: string, email: string, password: string): Promise<string> {
  const client = new Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    await client.query('BEGIN');
    await client.query('LOCK TABLE identity.staff_user_roles IN EXCLUSIVE MODE');
    const existing = await client.query(
      `SELECT 1 FROM identity.staff_user_roles ur JOIN identity.roles r ON r.id = ur.role_id WHERE r.code = 'ADMIN' LIMIT 1`,
    );
    if (existing.rows[0]) throw new Error('An Admin already exists. This command only creates the first Admin.');
    if (!name.trim()) throw new Error('--name is required');
    if (!EMAIL_RE.test(email)) throw new Error('--email must be a valid email address');
    const min = (await client.query(`SELECT value FROM platform.system_settings WHERE key = 'staff_password_min_length'`)).rows[0].value as number;
    const problem = checkPasswordPolicy(password, min);
    if (problem) throw new Error(problem);
    const roles = (await client.query(`SELECT value FROM platform.system_settings WHERE key = 'staff_second_factor_roles'`)).rows[0].value as string[];
    const u = await client.query<{ id: string }>(
      `INSERT INTO identity.staff_users (full_name, email, password_hash, second_factor_required) VALUES ($1, $2, $3, $4) RETURNING id`,
      [name.trim(), email.trim(), await hashPassword(password), roles.includes('ADMIN')],
    );
    await client.query(
      `INSERT INTO identity.staff_user_roles (staff_user_id, role_id, granted_by) SELECT $1, id, NULL FROM identity.roles WHERE code = 'ADMIN'`,
      [u.rows[0].id],
    );
    await client.query(
      `INSERT INTO platform.audit_events (category, actor_type, action, entity_type, entity_id, after_state, metadata)
       VALUES ('BUSINESS', 'SYSTEM_JOB', 'STAFF_CREATED', 'staff_user', $1, $2, '{"via": "create-first-admin"}')`,
      [u.rows[0].id, JSON.stringify({ fullName: name.trim(), email: email.trim(), role: 'ADMIN', isActive: true })],
    );
    await client.query('COMMIT');
    return u.rows[0].id;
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
  const password = process.env.FIRST_ADMIN_PASSWORD ?? '';
  if (!url) {
    console.error('DATABASE_URL is not set');
    process.exit(1);
  }
  createFirstAdmin(url, arg('name'), arg('email'), password)
    .then((id) => console.log(`First Admin created (${id}). Sign in at /staff/login and set up the authenticator app.`))
    .catch((e) => {
      console.error(e.message);
      process.exit(1);
    });
}
