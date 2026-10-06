#!/usr/bin/env bash
# Phase 12 (T6) — backup and restore test. DEVELOPMENT ONLY (refuses staging/production).
# Backs up a database (pg_dump custom format) and the encrypted KYC file store, restores both into a NEW database and
# directory, then compares every table (row counts + content checksums) and sequences, and runs the integrity checks.
# Usage: DATABASE_URL=<source> FILE_STORAGE_DIR=<source files> tools/backup-restore-test.sh <restore-db-name> <restore-files-dir> <work-dir>
set -euo pipefail
case "${APP_ENV:-development}" in production|staging) echo "Refusing: APP_ENV=${APP_ENV}"; exit 1;; esac
RDB="$1"; RFILES="$2"; WORK="$3"; mkdir -p "$WORK"
SRC="$DATABASE_URL"
DST=$(python3 -c "import os,sys,urllib.parse as u;p=u.urlparse(os.environ['DATABASE_URL']);print(p._replace(path='/'+sys.argv[1]).geturl())" "$RDB")
ADMIN=$(python3 -c "import os,urllib.parse as u;p=u.urlparse(os.environ['DATABASE_URL']);print(p._replace(path='/postgres').geturl())")
t0=$(date +%s)
pg_dump --format=custom --file="$WORK/sgk.dump" "$SRC"
tar -C "$FILE_STORAGE_DIR" -czf "$WORK/kyc-files.tgz" .
t1=$(date +%s)
sha256sum "$WORK/sgk.dump" "$WORK/kyc-files.tgz" > "$WORK/backup.sha256"
psql "$ADMIN" -qc "DROP DATABASE IF EXISTS \"$RDB\" WITH (FORCE)" -c "CREATE DATABASE \"$RDB\""
pg_restore --exit-on-error --dbname="$DST" "$WORK/sgk.dump"
rm -rf "$RFILES"; mkdir -p "$RFILES"; tar -C "$RFILES" -xzf "$WORK/kyc-files.tgz"
t2=$(date +%s)
echo "backup_seconds=$((t1-t0)) restore_seconds=$((t2-t1)) dump_bytes=$(stat -c%s "$WORK/sgk.dump") files_bytes=$(stat -c%s "$WORK/kyc-files.tgz")"
compare() {  # per-table row count + md5 of all rows ordered, for every table in the application schemas
  psql "$1" -At -c "SELECT table_schema||'.'||table_name FROM information_schema.tables WHERE table_type='BASE TABLE' AND table_schema IN ('master','identity','partner','guest','booking','platform','public') ORDER BY 1" |
  while read -r t; do echo "$t $(psql "$1" -At -c "SELECT count(*)||' '||coalesce(md5(string_agg(x::text, '|' ORDER BY x::text)),'-') FROM $t x")"; done
}
compare "$SRC" > "$WORK/source-tables.txt"; compare "$DST" > "$WORK/restored-tables.txt"
if cmp -s "$WORK/source-tables.txt" "$WORK/restored-tables.txt"; then echo "tables: IDENTICAL ($(wc -l < "$WORK/source-tables.txt") tables)"; else echo "tables: DIFFERENT"; diff "$WORK/source-tables.txt" "$WORK/restored-tables.txt" | head; exit 1; fi
seqs() { psql "$1" -At -c "SELECT schemaname||'.'||sequencename||'='||coalesce(last_value::text,'unused') FROM pg_sequences ORDER BY 1"; }
if [ "$(seqs "$SRC")" = "$(seqs "$DST")" ]; then echo "sequences: IDENTICAL"; seqs "$DST"; else echo "sequences: DIFFERENT"; exit 1; fi
(cd "$(dirname "$0")/../apps/api" && DATABASE_URL="$DST" npx ts-node scripts/integrity-check.ts) && echo "integrity on restored database: all rules 0"
( cd "$RFILES" && find . -type f | sort | xargs sha256sum ) > "$WORK/restored-files.sha"; ( cd "$FILE_STORAGE_DIR" && find . -type f | sort | xargs sha256sum ) > "$WORK/source-files.sha"
cmp -s "$WORK/source-files.sha" "$WORK/restored-files.sha" && echo "KYC file store: IDENTICAL ($(wc -l < "$WORK/source-files.sha") files)"
