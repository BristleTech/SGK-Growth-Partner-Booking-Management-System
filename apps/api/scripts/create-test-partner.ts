/**
 * DEVELOPMENT / TEST ONLY (P2-1 = A): inserts a test Growth Partner so partner OTP login can be tried
 * before registration exists (Phase 3). Refuses to run when APP_ENV is staging or production.
 * Phase 13: its placeholder address (test+<mobile>@example.invalid, a reserved domain) is marked verified so test-mode
 * login works; staging accounts are made through the real registration flow instead (DEPLOYMENT-GUIDE §11).
 *
 *   DATABASE_URL=... npm run create-test-partner -- --mobile 9876543210 --name "Test Partner" [--active]
 */
import { Client } from 'pg';
import { normaliseIndianMobile } from '../src/common/mobile';

export async function createTestPartner(databaseUrl: string, mobileInput: string, name: string, active: boolean): Promise<string> {
  const env = process.env.APP_ENV ?? 'development';
  if (env === 'staging' || env === 'production') throw new Error(`Test partners cannot be created in ${env}`);
  const mobile = normaliseIndianMobile(mobileInput);
  if (!mobile) throw new Error('--mobile must be a valid Indian mobile number');
  const client = new Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    const n = active ? (await client.query(`SELECT nextval('partner.gp_number_seq') AS n`)).rows[0].n : null;
    const { rows } = await client.query<{ id: string }>(
      `INSERT INTO partner.growth_partners
         (full_name, mobile_e164, email, age, gender, category_id, profile_image_key, status, kyc_status, gp_number, gp_id, activated_at,
          email_verified_at)
       VALUES ($1, $2, $3, 35, 'PREFER_NOT_TO_SAY', 19, 'test/profile-placeholder', $4, $5, $6,
               CASE WHEN $6::bigint IS NULL THEN NULL ELSE 'SGP-GP-' || lpad($6::text, 6, '0') END,
               CASE WHEN $6::bigint IS NULL THEN NULL ELSE now() END,
               now())
       RETURNING id`,
      [name || 'Test Partner', mobile, `test+${mobile.slice(3)}@example.invalid`, active ? 'ACTIVE' : 'PENDING_ACTIVATION',
       active ? 'VERIFIED' : 'SUBMITTED_AWAITING_REVIEW', n],
    );
    return rows[0].id;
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
  if (!url) {
    console.error('DATABASE_URL is not set');
    process.exit(1);
  }
  createTestPartner(url, arg('mobile'), arg('name'), process.argv.includes('--active'))
    .then((id) => console.log(`Test partner created (${id}).`))
    .catch((e) => {
      console.error(e.message);
      process.exit(1);
    });
}
