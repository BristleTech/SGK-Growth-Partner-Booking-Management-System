import { Pool } from 'pg';

export function testDatabaseUrl(): string {
  const url = process.env.TEST_DATABASE_URL;
  if (!url) throw new Error('TEST_DATABASE_URL is not set (see .env.example)');
  return url;
}

export function testPool(): Pool {
  return new Pool({ connectionString: testDatabaseUrl() });
}
