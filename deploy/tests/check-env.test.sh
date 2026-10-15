#!/usr/bin/env bash
# Tests deploy/scripts/check-env.sh for production: a complete production env file passes; each unsafe or
# non-isolated setting is refused, and no secret value is ever printed. Runs on a temporary copy of deploy/.
#   deploy/tests/check-env.test.sh
set -euo pipefail
SRC="$(cd "$(dirname "$0")/.." && pwd)"
T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT
git init -q "$T/repo"; cp -r "$SRC" "$T/repo/deploy"; rm -f "$T/repo/deploy/env/"*.env
D="$T/repo/deploy"; E="$D/env/production.env"
pass=0; fail=0
ok() { echo "  PASS  $*"; pass=$((pass + 1)); }
bad() { echo "  FAIL  $*"; fail=$((fail + 1)); }

fresh() {
  cp "$D/env/production.env.example" "$E"; chmod 600 "$E"
  "$D/scripts/generate-secrets.sh" "$E" >/dev/null
  SECRET_SMTP="smtp-$(openssl rand -hex 12)"
  sed -i "s|^ACME_EMAIL=.*|ACME_EMAIL=admin@example.test|; s|^SMTP_HOST=.*|SMTP_HOST=smtp.example.test|; s|^SMTP_USER=.*|SMTP_USER=otp@example.test|; \
s|^SMTP_PASSWORD=.*|SMTP_PASSWORD='$SECRET_SMTP'|; s|^OTP_EMAIL_FROM=.*|OTP_EMAIL_FROM='SGK <otp@example.test>'|; \
s|^FIRST_ADMIN_NAME=.*|FIRST_ADMIN_NAME='Test Admin'|; s|^FIRST_ADMIN_EMAIL=.*|FIRST_ADMIN_EMAIL=admin@example.test|; \
s|^FIRST_ADMIN_PASSWORD=.*|FIRST_ADMIN_PASSWORD=$(openssl rand -hex 12)|; s|^BACKUP_OFFSITE_TARGET=.*|BACKUP_OFFSITE_TARGET=sgk@backup.example.test:/backups/sgk|" "$E"
  rm -f "$D/env/staging.env"
}
set_kv() { if grep -q "^$1=" "$E"; then sed -i "s|^$1=.*|$1=$2|" "$E"; else echo "$1=$2" >> "$E"; fi; }
run() { "$D/scripts/check-env.sh" production 2>&1; }
expect_ok() { local out; if out="$(run)"; then ok "$1"; else bad "$1: $out"; fi; }
expect_refused() { # <name> <message fragment>
  local out; if out="$(run)"; then bad "$1: accepted"; elif grep -qF "$2" <<<"$out"; then ok "$1"; else bad "$1: wrong message: $out"; fi
  if grep -qF "$SECRET_SMTP" <<<"$out"; then bad "$1: printed a secret"; fi
}

echo "check-env.sh — production"
fresh; expect_ok "complete production env file is accepted"
fresh; touch "$D/env/staging.env"; expect_refused "staging env file in the same checkout" "need separate checkouts"
fresh; set_kv REDIS_PORT 5433; expect_refused "two services on one port" "must all differ"
if command -v ss >/dev/null && docker info >/dev/null 2>&1 && command -v python3 >/dev/null; then
  fresh; set_kv WEB_PORT 39100
  python3 -c 'import socket,time; s=socket.socket(); s.bind(("127.0.0.1",39100)); s.listen(); time.sleep(20)' & LP=$!; sleep 1
  expect_refused "port already used by another service (e.g. staging)" "WEB_PORT 39100 is already in use"
  kill "$LP" 2>/dev/null || true
else echo "  SKIP  port-in-use check (needs ss, docker, python3)"; fi
fresh; set_kv BACKUP_OFFSITE_TARGET DEFERRED; expect_ok "off-server copy deferred by the owner (warning only)"
out="$(run 2>&1 || true)"; grep -q "WARNING: off-server backup copy is DEFERRED" <<<"$out" && ok "deferral prints a warning" || bad "deferral warning missing"
fresh; set_kv SITE_ADDRESS growthpartner-staging.example.test; set_kv PUBLIC_WEB_URL https://growthpartner-staging.example.test
expect_refused "staging hostname" "production SITE_ADDRESS must not be a staging hostname"
fresh; set_kv POSTGRES_DB sgk_staging; expect_refused "staging database name" "production POSTGRES_DB must not contain 'staging'"
fresh; set_kv BACKUP_DIR /var/backups/sgk-staging; expect_refused "staging backup folder" "production backups must not use staging paths"
fresh; set_kv STAGING_GATE_USER tester; expect_refused "access gate set in production" "must be empty in production"
fresh; set_kv UPLOAD_SCAN_MODE none; expect_refused "malware scanning switched off" "UPLOAD_SCAN_MODE must be clamav"
fresh; set_kv OTP_DELIVERY_MODE test; expect_refused "test OTP mode" "OTP_DELIVERY_MODE must be email"
fresh; set_kv COOKIE_SECURE false; expect_refused "insecure cookies" "COOKIE_SECURE must be true"
fresh; set_kv BACKUP_OFFSITE_TARGET ''; expect_refused "no off-server backup target" "BACKUP_OFFSITE_TARGET must be user@host:/path"
fresh; set_kv BACKUP_OFFSITE_TARGET CHANGE_ME; expect_refused "unfilled value" "unfilled values"
fresh; set_kv SMTP_TLS_REJECT_UNAUTHORIZED false; expect_refused "unchecked SMTP certificate" "SMTP_TLS_REJECT_UNAUTHORIZED"
fresh; chmod 644 "$E"; expect_refused "env file readable by others" "must be chmod 600"

echo "$pass passed, $fail failed"
[ "$fail" = 0 ]
