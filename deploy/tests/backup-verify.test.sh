#!/usr/bin/env bash
# Phase 13 — test of the backup verification (deploy/scripts/backup-verify.sh), run by CI and runnable on any machine
# with PostgreSQL 16 and openssl; no Docker, no root, no network:
#   PG_BIN=/usr/lib/postgresql/16/bin deploy/tests/backup-verify.test.sh
# A throw-away PostgreSQL cluster in a temporary folder (Unix socket only, no TCP port) produces real dumps exactly as
# backup.sh does (pg_dump custom format → openssl → SHA256SUMS). Valid backups must pass; truncated, corrupted,
# incomplete or wrongly encrypted ones must fail with the right message.
HERE="$(cd "$(dirname "$0")" && pwd)"
. "$HERE/../scripts/lib.sh"
. "$HERE/../scripts/backup-verify.sh"
set +e # lib.sh sets -e; the harness must survive expected failures (verify_backup relies on its own "|| die", and pipefail stays on)
PG_BIN="${PG_BIN:-/usr/lib/postgresql/16/bin}"
for b in initdb pg_ctl psql pg_dump pg_restore; do [ -x "$PG_BIN/$b" ] || die "$PG_BIN/$b not found (set PG_BIN)"; done

T="$(mktemp -d)"; chmod 700 "$T"
trap '"$PG_BIN/pg_ctl" -D "$T/pg" -m immediate stop >/dev/null 2>&1 || true; rm -rf "$T"' EXIT
openssl rand -base64 48 > "$T/pass"; openssl rand -base64 48 > "$T/wrong"; chmod 600 "$T/pass" "$T/wrong"
ENC=(openssl enc -aes-256-cbc -pbkdf2 -iter 200000 -salt -pass "file:$T/pass")
DEC=(openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 -pass "file:$T/pass")
pg_read_archive() { "$PG_BIN/pg_restore" -f /dev/null; }  # what backup.sh runs inside the postgres container

say "throw-away PostgreSQL ($("$PG_BIN/pg_restore" --version))"
mkdir "$T/sock"
"$PG_BIN/initdb" -D "$T/pg" -U postgres --auth=trust -E UTF8 --no-locale >/dev/null
"$PG_BIN/pg_ctl" -D "$T/pg" -l "$T/pg.log" -w -o "-c listen_addresses='' -k $T/sock" start >/dev/null
q() { "$PG_BIN/psql" -h "$T/sock" -U postgres -X -q -v ON_ERROR_STOP=1 "$@"; }
q -d postgres -c "CREATE DATABASE big" -c "CREATE DATABASE small"
# big: a few MB of table data, so the compressed dump is far larger than a pipe buffer (64 KB)
q -d big -c "CREATE TABLE t (id int PRIMARY KEY, v text); INSERT INTO t SELECT g, md5(g::text) || md5((g * 7)::text) FROM generate_series(1, 60000) g"
q -d small -c "CREATE TABLE t (id int PRIMARY KEY, v text); INSERT INTO t VALUES (1, 'a'), (2, 'b')"
"$PG_BIN/pg_dump" --format=custom -h "$T/sock" -U postgres -d big > "$T/big.dump"
"$PG_BIN/pg_dump" --format=custom -h "$T/sock" -U postgres -d small > "$T/small.dump"
mkdir -p "$T/files/kyc" "$T/nofiles"; for i in 1 2 3; do openssl rand 20000 > "$T/files/kyc/doc$i.bin"; done
say "dump sizes: big $(du -h "$T/big.dump" | cut -f1), small $(du -h "$T/small.dump" | cut -f1)"

# usage: mkbackup <name> <plain dump file> <files folder>  → a backup folder laid out as backup.sh writes it
mkbackup() {
  local d="$T/b/$1"; mkdir -p "$d"
  "${ENC[@]}" -in "$2" -out "$d/database.dump.enc"
  tar -C "$3" -czf - . | "${ENC[@]}" -out "$d/files.tar.gz.enc"
  resum "$d"; echo "$d"
}
resum() { ( cd "$1" && sha256sum database.dump.enc files.tar.gz.enc > SHA256SUMS ); }
flip() { # usage: flip <file> <offset> <count>   inverts <count> bytes in place
  python3 -I -c 'import sys; f=open(sys.argv[1],"r+b"); o=int(sys.argv[2]); n=int(sys.argv[3]); f.seek(o); b=f.read(n); f.seek(o); f.write(bytes(x ^ 0xFF for x in b))' "$@"
}
half() { echo $(( $(stat -c %s "$1") / 2 )); }

fails=0; n=0
expect() { # usage: expect pass|fail <message part or -> <description> <command…>
  local want="$1" msg="$2" what="$3"; shift 3; n=$((n + 1))
  local out rc; out="$("$@" 2>&1)"; rc=$?
  if { [ "$want" = pass ] && [ $rc = 0 ]; } || { [ "$want" = fail ] && [ $rc != 0 ] && { [ "$msg" = - ] || grep -qF "$msg" <<<"$out"; }; }; then
    echo "  ok    $what"
  else
    echo "  FAIL  $what (expected $want${msg:+ / $msg}, exit $rc): $(tail -1 <<<"$out")"; fails=$((fails + 1))
  fi
}
verify() { ( verify_backup "$1" ); }
old_verify_db() { "${DEC[@]}" -in "$1/database.dump.enc" | "$PG_BIN/pg_restore" --list >/dev/null; }  # pre-fix check

good="$(mkbackup good "$T/big.dump" "$T/files")"
expect pass - "valid backup, large database (dump > pipe buffer) is read in full" verify "$good"
expect pass - "valid backup, small database" verify "$(mkbackup small "$T/small.dump" "$T/files")"
expect pass - "valid backup, empty KYC store" verify "$(mkbackup nofiles "$T/small.dump" "$T/nofiles")"
expect fail - "root cause: the previous check (pg_restore --list) wrongly fails the valid large backup" old_verify_db "$good"

d="$(mkbackup tampered "$T/big.dump" "$T/files")"; flip "$d/database.dump.enc" 5000 1
expect fail "checksum mismatch" "file changed after the backup (checksums not updated)" verify "$d"

d="$(mkbackup trunc-enc "$T/big.dump" "$T/files")"; truncate -s "$(half "$d/database.dump.enc")" "$d/database.dump.enc"; resum "$d"
expect fail "database dump" "encrypted dump cut in half (checksums rewritten)" verify "$d"

head -c "$(half "$T/big.dump")" "$T/big.dump" > "$T/big-half.dump"
d="$(mkbackup trunc-dump "$T/big-half.dump" "$T/files")"
expect fail "database dump" "incomplete dump, correctly encrypted (pg_dump stopped half-way)" verify "$d"

d="$(mkbackup corrupt-enc "$T/big.dump" "$T/files")"; flip "$d/database.dump.enc" "$(half "$d/database.dump.enc")" 16; resum "$d"
expect fail "database dump" "16 bytes corrupted in the middle of the encrypted dump (checksums rewritten)" verify "$d"

cp "$T/big.dump" "$T/big-bad.dump"; flip "$T/big-bad.dump" "$(half "$T/big-bad.dump")" 64
d="$(mkbackup corrupt-dump "$T/big-bad.dump" "$T/files")"
expect fail "database dump" "table data corrupted inside the dump, correctly encrypted" verify "$d"

d="$(mkbackup trunc-files "$T/small.dump" "$T/files")"; truncate -s "$(half "$d/files.tar.gz.enc")" "$d/files.tar.gz.enc"; resum "$d"
expect fail "file archive" "encrypted file archive cut in half (checksums rewritten)" verify "$d"

d="$(mkbackup wrong-key "$T/big.dump" "$T/files")"
expect fail "database dump" "wrong passphrase" bash -c '. "$1/../scripts/lib.sh"; . "$1/../scripts/backup-verify.sh"
  DEC=(openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 -pass "file:$2"); pg_read_archive() { "$3/pg_restore" -f /dev/null; }
  verify_backup "$4"' _ "$HERE" "$T/wrong" "$PG_BIN" "$d"

d="$(mkbackup missing "$T/big.dump" "$T/files")"; rm "$d/database.dump.enc"
expect fail "checksum mismatch" "dump file missing" verify "$d"

echo
[ "$fails" = 0 ] && { echo "backup verification tests: all $n passed"; exit 0; }
echo "backup verification tests: $fails of $n FAILED"; exit 1
