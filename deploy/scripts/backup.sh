#!/usr/bin/env bash
# Phase 13 — encrypted backup of one environment: the PostgreSQL database (pg_dump custom format) and the private
# KYC / profile-picture store (already encrypted by the application; encrypted again here). Both are encrypted with
# AES-256 (openssl, PBKDF2) using the passphrase FILE named in the env file. Checksums are written beside them.
#   deploy/scripts/backup.sh staging            take a backup, then verify it can be decrypted and read
#   deploy/scripts/backup.sh staging --verify <dir>   verify an existing backup folder only
# Copy each backup folder OFF the server (the guide lists where). Restore steps: docs/phase13/DEPLOYMENT-GUIDE.md §9.
. "$(dirname "$0")/lib.sh"
load_env "${1:?usage: backup.sh <environment> [--verify <dir>]}"
IMAGE_TAG="${IMAGE_TAG:-$(deployed_tag)}"; export IMAGE_TAG
PASS="${BACKUP_PASSPHRASE_FILE:?BACKUP_PASSPHRASE_FILE is not set}"
[ -s "$PASS" ] || die "passphrase file $PASS is missing or empty (create it: openssl rand -base64 48 > $PASS; chmod 600 $PASS)"
[ "$(stat -c '%a' "$PASS")" = "600" ] || [ "$(stat -c '%a' "$PASS")" = "400" ] || die "$PASS must be chmod 600"
ENC=(openssl enc -aes-256-cbc -pbkdf2 -iter 200000 -salt -pass "file:$PASS")
DEC=(openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 -pass "file:$PASS")

verify() {
  local dir="$1"
  ( cd "$dir" && sha256sum -c --quiet SHA256SUMS ) || die "checksum mismatch in $dir"
  "${DEC[@]}" -in "$dir/database.dump.enc" | dc exec -T postgres pg_restore --list >/dev/null \
    || die "database dump in $dir cannot be decrypted or read"
  "${DEC[@]}" -in "$dir/files.tar.gz.enc" | tar -tzf - >/dev/null || die "file archive in $dir cannot be decrypted or read"
  say "backup $dir verified: checksums OK, database dump readable ($(du -h "$dir/database.dump.enc" | cut -f1)), file archive readable ($("${DEC[@]}" -in "$dir/files.tar.gz.enc" | tar -tzf - | grep -vc '/$') files)"
}

if [ "${2:-}" = "--verify" ]; then verify "${3:?--verify needs a backup folder}"; exit 0; fi

umask 077
stamp="$(date -u +%Y%m%dT%H%M%SZ)"
dir="${BACKUP_DIR:?}/$stamp"
mkdir -p "$dir"
say "database → $dir/database.dump.enc"
PGPASSWORD="$POSTGRES_OWNER_PASSWORD" dc exec -T -e PGPASSWORD postgres \
  pg_dump --format=custom -h 127.0.0.1 -U "$POSTGRES_OWNER_USER" -d "$POSTGRES_DB" | "${ENC[@]}" -out "$dir/database.dump.enc"
say "KYC / profile files → $dir/files.tar.gz.enc"
dc run --rm --no-deps -T --entrypoint tar ops -C /data/files -czf - . | "${ENC[@]}" -out "$dir/files.tar.gz.enc"
( cd "$dir" && sha256sum database.dump.enc files.tar.gz.enc > SHA256SUMS )
printf 'environment=%s\nrunning_image_tag=%s\ncreated_utc=%s\n' "$APP_ENV" "$(cat "$DEPLOY_DIR/.deployed-$ENV_NAME" 2>/dev/null || echo none)" "$stamp" > "$dir/BACKUP-INFO"
verify "$dir"
if [ -n "${BACKUP_KEEP_DAYS:-}" ]; then
  find "$BACKUP_DIR" -mindepth 1 -maxdepth 1 -type d -name '20*Z' -mtime "+$BACKUP_KEEP_DAYS" -print -exec rm -rf {} + | sed 's/^/removed old backup: /'
fi
echo "$dir"
