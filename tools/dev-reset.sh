#!/usr/bin/env bash
# Phase 12 — reset and reseed a DEVELOPMENT or TEST environment (never staging/production).
# Usage: DATABASE_URL=… REDIS_URL=… FILE_STORAGE_DIR=… FIRST_ADMIN_PASSWORD=… tools/dev-reset.sh [--journeys]
set -euo pipefail
case "${APP_ENV:-development}" in production|staging) echo "Refusing to reset APP_ENV=${APP_ENV}"; exit 1;; esac
: "${DATABASE_URL:?}"; : "${REDIS_URL:?}"; : "${FILE_STORAGE_DIR:?}"; : "${FIRST_ADMIN_PASSWORD:?}"
cd "$(dirname "$0")/.."
DB=$(python3 -c "import os,urllib.parse as u;p=u.urlparse(os.environ['DATABASE_URL']);print(p.path.lstrip('/'))")
ADMIN_URL=$(python3 -c "import os,urllib.parse as u;p=u.urlparse(os.environ['DATABASE_URL']);print(p._replace(path='/postgres').geturl())")
psql "$ADMIN_URL" -qc "DROP DATABASE IF EXISTS \"$DB\" WITH (FORCE)" -c "CREATE DATABASE \"$DB\""
redis-cli -u "$REDIS_URL" flushdb >/dev/null
rm -rf "$FILE_STORAGE_DIR"; mkdir -p "$FILE_STORAGE_DIR"
: > "${OTP_TEST_OUTBOX_FILE:-/tmp/otp-outbox.txt}"
npm run -s db:migrate
npm run -s create-first-admin --workspace apps/api -- --name "Priya Admin" --email admin@sgk.local
for x in "9811122233|Dev Partner A" "9822233344|Dev Partner B" "9833344455|Dev Partner C" "9844455566|Dev Partner D" "9855566677|Dev Partner E"; do
  npm run -s create-test-partner --workspace apps/api -- --mobile "${x%%|*}" --name "${x##*|}" --active
done
echo "Reset complete: 1 Admin (admin@sgk.local), 5 active test partners. Start the API, worker and web, then (optionally) run tools/seed-journeys.py."
