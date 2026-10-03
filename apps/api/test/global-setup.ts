import { Client } from 'pg';
import { migrate } from '../scripts/migrate';
import { testDatabaseUrl } from './test-db';

/** Rebuilds the TEST database from the migrations before every test run. Never points at dev or production. */
export default async function globalSetup(): Promise<void> {
  const url = testDatabaseUrl();
  if (!/sgk_test|_test\b|test/.test(url)) throw new Error('Refusing to reset a database whose name is not a test database');
  const client = new Client({ connectionString: url });
  await client.connect();
  await client.query('DROP SCHEMA IF EXISTS master CASCADE');
  await client.query('DROP TABLE IF EXISTS public.schema_migrations');
  await client.end();
  await migrate(url, () => undefined);
}
