import { Client } from 'pg';
import { migrate } from '../scripts/migrate';
import { testDatabaseUrl } from './test-db';

/** Rebuilds the TEST database from the migrations before every test run. Never points at dev or production. */
export default async function globalSetup(): Promise<void> {
  const url = testDatabaseUrl();
  if (!/sgk_test|_test\b|test/.test(url)) throw new Error('Refusing to reset a database whose name is not a test database');
  const client = new Client({ connectionString: url });
  await client.connect();
  for (const schema of ['irm', 'prm', 'reporting', 'booking', 'guest', 'platform', 'partner', 'identity', 'master']) await client.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
  await client.query('DROP TABLE IF EXISTS public.schema_migrations');
  await client.end();
  await migrate(url, () => undefined);
  // Lets the audit test switch to the least-privilege application role.
  const c2 = new Client({ connectionString: url });
  await c2.connect();
  await c2.query('GRANT sgk_app_role TO CURRENT_USER');
  await c2.end();
}
