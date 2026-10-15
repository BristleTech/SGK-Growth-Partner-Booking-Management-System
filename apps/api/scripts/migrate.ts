/**
 * Minimal, version-controlled migration runner (TS §39: never edit a database by hand).
 * Applies db/migrations/*.sql in name order, each inside its own transaction,
 * and records what was applied in public.schema_migrations.
 *
 * Phase 13 (deployment):
 * - The SQL folder is found both when run with ts-node (scripts/ → ../db/migrations) and when run compiled
 *   (dist/scripts/ → ../../db/migrations), or from MIGRATIONS_DIR. A missing or empty folder is an error, never
 *   "nothing to do".
 * - A PostgreSQL advisory lock serialises runners: two deploys (or a retried deploy) running at once cannot apply the
 *   same migration twice; the second waits and then finds nothing left to apply.
 * - `--check` applies nothing: it lists pending migrations and exits 3 if any are pending (used after a deploy).
 * The migration files themselves are unchanged.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { Client } from 'pg';

/** Fixed advisory-lock key, used only by this migration runner. */
export const MIGRATION_LOCK_KEY = 5_347_475_782;

/** Where the SQL migrations are: MIGRATIONS_DIR, else next to scripts/ (ts-node) or two levels up (compiled dist/). */
export function resolveMigrationsDir(scriptDir: string = __dirname, env: NodeJS.ProcessEnv = process.env): string {
  const candidates = env.MIGRATIONS_DIR
    ? [resolve(env.MIGRATIONS_DIR)]
    : [join(scriptDir, '..', 'db', 'migrations'), join(scriptDir, '..', '..', 'db', 'migrations')];
  for (const dir of candidates) {
    if (existsSync(dir) && statSync(dir).isDirectory() && readdirSync(dir).some((f) => f.endsWith('.sql'))) return dir;
  }
  throw new Error(`No migration files found (looked in: ${candidates.join(', ')})`);
}

function migrationFiles(dir: string): string[] {
  return readdirSync(dir).filter((f) => f.endsWith('.sql')).sort();
}

async function ensureTable(client: Client): Promise<void> {
  await client.query(`CREATE TABLE IF NOT EXISTS public.schema_migrations (
    name varchar(200) PRIMARY KEY,
    applied_at timestamptz NOT NULL DEFAULT now()
  )`);
}

async function appliedNames(client: Client): Promise<Set<string>> {
  const exists = (await client.query<{ t: string | null }>(`SELECT to_regclass('public.schema_migrations') AS t`)).rows[0].t;
  if (!exists) return new Set();
  return new Set((await client.query<{ name: string }>('SELECT name FROM public.schema_migrations')).rows.map((r) => r.name));
}

/** Migrations in the folder that the database has not applied yet (read-only). */
export async function pendingMigrations(databaseUrl: string, dir: string = resolveMigrationsDir()): Promise<string[]> {
  const client = new Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    const done = await appliedNames(client);
    return migrationFiles(dir).filter((f) => !done.has(f));
  } finally {
    await client.end();
  }
}

export async function migrate(databaseUrl: string, log: (m: string) => void = console.log, dir: string = resolveMigrationsDir()): Promise<string[]> {
  const files = migrationFiles(dir);
  const client = new Client({ connectionString: databaseUrl });
  await client.connect();
  const applied: string[] = [];
  try {
    await client.query('SELECT pg_advisory_lock($1)', [MIGRATION_LOCK_KEY]);
    try {
      await ensureTable(client);
      const done = await appliedNames(client);
      for (const file of files) {
        if (done.has(file)) continue;
        const sql = readFileSync(join(dir, file), 'utf8');
        await client.query('BEGIN');
        try {
          await client.query(sql);
          await client.query('INSERT INTO public.schema_migrations (name) VALUES ($1)', [file]);
          await client.query('COMMIT');
          applied.push(file);
          log(`applied ${file}`);
        } catch (err) {
          await client.query('ROLLBACK');
          throw new Error(`Migration ${file} failed: ${(err as Error).message}`);
        }
      }
      if (applied.length === 0) log('database already up to date');
      return applied;
    } finally {
      await client.query('SELECT pg_advisory_unlock($1)', [MIGRATION_LOCK_KEY]).catch(() => undefined);
    }
  } finally {
    await client.end();
  }
}

if (require.main === module) {
  const url = process.env.DATABASE_URL;
  if (!url) {
    console.error('DATABASE_URL is not set');
    process.exit(1);
  }
  const check = process.argv.includes('--check');
  (async () => {
    const dir = resolveMigrationsDir();
    if (check) {
      const pending = await pendingMigrations(url, dir);
      console.log(pending.length ? `pending: ${pending.join(', ')}` : `up to date (${migrationFiles(dir).length} migrations)`);
      process.exit(pending.length ? 3 : 0);
    }
    await migrate(url, console.log, dir);
  })().catch((err) => {
    console.error((err as Error).message);
    process.exit(1);
  });
}
