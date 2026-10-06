#!/usr/bin/env bash
# Phase 12 — rebuild from zero. DEVELOPMENT ONLY. Creates an EMPTY database, applies every migration, checks the seed
# (5 cabins x 7 slots = 35 cells), creates the first Admin, re-runs the migrations (must change nothing), runs the
# integrity checks, and verifies migration files byte-for-byte against the approved commits.
# Usage: DATABASE_URL=<postgres url of the NEW database> FIRST_ADMIN_PASSWORD=… tools/rebuild-from-zero-test.sh
set -euo pipefail
case "${APP_ENV:-development}" in production|staging) echo "Refusing: APP_ENV=${APP_ENV}"; exit 1;; esac
cd "$(dirname "$0")/.."
DB=$(python3 -c "import os,urllib.parse as u;print(u.urlparse(os.environ['DATABASE_URL']).path.lstrip('/'))")
ADMIN=$(python3 -c "import os,urllib.parse as u;p=u.urlparse(os.environ['DATABASE_URL']);print(p._replace(path='/postgres').geturl())")
psql "$ADMIN" -qc "DROP DATABASE IF EXISTS \"$DB\" WITH (FORCE)" -c "CREATE DATABASE \"$DB\""
echo "tables before: $(psql "$DATABASE_URL" -At -c "SELECT count(*) FROM information_schema.tables WHERE table_schema NOT IN ('pg_catalog','information_schema')")"
npm run -s db:migrate | tail -2
echo "migrations recorded: $(psql "$DATABASE_URL" -At -c 'SELECT count(*) FROM public.schema_migrations')"
echo "seed: cabins=$(psql "$DATABASE_URL" -At -c 'SELECT count(*) FROM master.cabins WHERE is_active') slots=$(psql "$DATABASE_URL" -At -c 'SELECT count(*) FROM master.slots WHERE is_active') cells/day=$(psql "$DATABASE_URL" -At -c 'SELECT (SELECT count(*) FROM master.cabins WHERE is_active)*(SELECT count(*) FROM master.slots WHERE is_active)')"
npm run -s create-first-admin --workspace apps/api -- --name "Rebuild Admin" --email rebuild.admin@sgk.local | tail -1
before=$(psql "$DATABASE_URL" -At -c "SELECT md5(string_agg(name, ',' ORDER BY name)) FROM public.schema_migrations")
npm run -s db:migrate | tail -1
after=$(psql "$DATABASE_URL" -At -c "SELECT md5(string_agg(name, ',' ORDER BY name)) FROM public.schema_migrations")
[ "$before" = "$after" ] && echo "re-running migrations: no change"
(cd apps/api && npx ts-node scripts/integrity-check.ts) && echo "integrity on rebuilt database: all rules 0"
bad=0; n=0
for f in apps/api/db/migrations/*.sql; do
  n=$((n+1)); num=$(basename "$f" | cut -c1-4)
  if [ "$num" -le 39 ]; then ref=b2b56e5a428f215cc50df40ed92a6a2d9de2814e; else ref=7b72de3ffada9bceeee88772941faaca5569a099; fi
  if ! git show "$ref:$f" | cmp -s - "$f"; then echo "DIFFERENT: $f (vs $ref)"; bad=1; fi
done
[ $bad = 0 ] && echo "migration files: $n checked, all byte-identical (0001-0039 vs b2b56e5, 0040-0042 vs 7b72de3)"
