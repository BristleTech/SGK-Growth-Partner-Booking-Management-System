#!/usr/bin/env bash
# Phase 13 — refuses an environment file that is unsafe to deploy. Read-only; prints problems, never values.
#   deploy/scripts/check-env.sh staging
set -euo pipefail
. "$(dirname "$0")/lib.sh"
load_env "${1:?usage: check-env.sh <staging|production>}"

problems=()
p() { problems+=("$1"); }

# File safety
perm="$(stat -c '%a' "$ENV_FILE")"
[ "$perm" = "600" ] || [ "$perm" = "400" ] || p "$ENV_FILE must be chmod 600 (is $perm)"
if git -C "$REPO_DIR" ls-files --error-unmatch "$ENV_FILE" >/dev/null 2>&1; then p "$ENV_FILE is tracked by Git — remove it from the repository"; fi
if grep -v '^\s*#' "$ENV_FILE" | grep -q 'CHANGE_ME'; then
  p "unfilled values: $(grep -v '^\s*#' "$ENV_FILE" | grep 'CHANGE_ME' | cut -d= -f1 | tr '\n' ' ')"
fi

# Environment rules
case "${APP_ENV:-}" in
  staging) ;;
  production) ;;
  *) p "APP_ENV must be staging or production (is '${APP_ENV:-}')";;
esac
[[ "${PUBLIC_WEB_URL:-}" == https://* ]] || p "PUBLIC_WEB_URL must start with https://"
[ "${PUBLIC_WEB_URL:-}" = "https://${SITE_ADDRESS:-}" ] || p "PUBLIC_WEB_URL must be https://SITE_ADDRESS"
[ "${COOKIE_SECURE:-}" = "true" ] || p "COOKIE_SECURE must be true"
[ -z "${OTP_TEST_OUTBOX_FILE:-}" ] || p "OTP_TEST_OUTBOX_FILE must not be set on a server"
[ -z "${NOTIFY_TEST_OUTBOX_FILE:-}" ] || p "NOTIFY_TEST_OUTBOX_FILE must not be set on a server"
# Phase 13: partner OTP by email over TLS (the application enforces the same rules at start-up)
[ "${OTP_DELIVERY_MODE:-}" = "email" ] || p "OTP_DELIVERY_MODE must be email on a server (test mode writes codes to the log)"
[[ "${SMTP_HOST:-}" =~ ^[A-Za-z0-9.-]+$ ]] || p "SMTP_HOST must be the mail server host name"
[[ "${SMTP_PORT:-}" =~ ^[0-9]{2,5}$ ]] || p "SMTP_PORT must be a port number (465 or 587)"
case "${SMTP_SECURE:-true}" in true|false) ;; *) p "SMTP_SECURE must be true or false";; esac
[ "${SMTP_SECURE:-true}" = "false" ] && [ "${SMTP_PORT:-}" = "465" ] && p "SMTP_PORT 465 needs SMTP_SECURE=true"
[ "${SMTP_REQUIRE_TLS:-true}" = "true" ] || p "SMTP_REQUIRE_TLS must not be false on a server"
[ "${SMTP_TLS_REJECT_UNAUTHORIZED:-true}" = "true" ] || p "SMTP_TLS_REJECT_UNAUTHORIZED must not be false on a server"
[ -n "${SMTP_USER:-}" ] || p "SMTP_USER is required"
[ -n "${SMTP_PASSWORD:-}" ] || p "SMTP_PASSWORD is required"
[[ "${OTP_EMAIL_FROM:-}" =~ ^([^\<\>@,\;\"]{1,100}\ \<)?[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,24}\>?$ ]] || p "OTP_EMAIL_FROM must be one sender address, optionally 'Name <address>'"
for v in NOTIFY_SMS_DRIVER NOTIFY_WHATSAPP_DRIVER NOTIFY_EMAIL_DRIVER; do [ "${!v:-none}" = "none" ] || p "$v must be none (no provider approved)"; done
[ "${UPLOAD_SCAN_MODE:-clamav}" = "clamav" ] || p "UPLOAD_SCAN_MODE must be clamav on a server (uploads are scanned for malware)"
[[ "${ACME_EMAIL:-}" =~ ^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,24}$ ]] || p "ACME_EMAIL must be an email address (certificate expiry notices)"
[ -n "${BACKUP_DIR:-}" ] || p "BACKUP_DIR is required"
[ -n "${BACKUP_PASSPHRASE_FILE:-}" ] || p "BACKUP_PASSPHRASE_FILE is required"

# Isolation: staging and production may share one VPS, but never a checkout, env file, database, Redis, scanner,
# storage volume, port, secret or backup folder. (Docker Compose keeps containers, networks and volumes apart per
# project: sgk-staging_* / sgk-production_*.)
other="$([ "${APP_ENV:-}" = production ] && echo staging || echo production)"
[ ! -e "$DEPLOY_DIR/env/$other.env" ] || p "deploy/env/$other.env is in this checkout: $APP_ENV and $other need separate checkouts (e.g. /opt/sgk-$APP_ENV/app)"
ports=("${WEB_PORT:-}" "${API_PORT:-}" "${POSTGRES_PORT:-}" "${REDIS_PORT:-}" "${CLAMAV_PORT:-3310}")
[ "$(printf '%s\n' "${ports[@]}" | sort -u | wc -l)" = 5 ] || p "WEB_PORT, API_PORT, POSTGRES_PORT, REDIS_PORT and CLAMAV_PORT must all differ"
# A port already in use on this server must belong to this environment's own containers (re-deploy), never to the other's.
if command -v ss >/dev/null && command -v docker >/dev/null && docker info >/dev/null 2>&1; then
  own_running() { docker ps -q --filter "label=com.docker.compose.project=sgk-$APP_ENV" --filter "label=com.docker.compose.service=$1" | grep -q .; }
  for pair in "WEB_PORT:web" "API_PORT:api" "POSTGRES_PORT:postgres" "REDIS_PORT:redis" "CLAMAV_PORT:clamav"; do
    v="${pair%%:*}"; svc="${pair#*:}"; port="${!v:-}"; [ "$v" = CLAMAV_PORT ] && port="${CLAMAV_PORT:-3310}"
    [ -n "$(ss -Hltn "sport = :$port" 2>/dev/null)" ] || continue
    owner="$(docker ps --filter "publish=$port" --format '{{.Label "com.docker.compose.project"}}' | head -1)"
    if [ -n "$owner" ]; then [ "$owner" = "sgk-$APP_ENV" ] || p "$v $port is already used by ${owner}: choose a free port"
    else own_running "$svc" || p "$v $port is already in use on this server by something else: choose a free port"; fi
  done
fi
if [ "${APP_ENV:-}" = "production" ]; then
  [[ "${SITE_ADDRESS:-}" != *staging* ]] || p "production SITE_ADDRESS must not be a staging hostname"
  [[ "${POSTGRES_DB:-}" != *staging* ]] || p "production POSTGRES_DB must not contain 'staging'"
  [[ "${BACKUP_DIR:-}${BACKUP_PASSPHRASE_FILE:-}" != *staging* ]] || p "production backups must not use staging paths"
  [ -z "${STAGING_GATE_USER:-}${STAGING_GATE_HASH:-}" ] || p "STAGING_GATE_USER / STAGING_GATE_HASH must be empty in production"
  if [ "${BACKUP_OFFSITE_TARGET:-}" = DEFERRED ]; then
    echo "WARNING: off-server backup copy is DEFERRED (owner decision): backups stay on this VPS only until it is configured" >&2
  else
    [[ "${BACKUP_OFFSITE_TARGET:-}" =~ ^[A-Za-z0-9._-]+@[A-Za-z0-9.-]+:/[A-Za-z0-9._/-]+$ ]] || p "BACKUP_OFFSITE_TARGET must be user@host:/path (off-server backup copy), or DEFERRED"
    [ -n "${BACKUP_OFFSITE_SSH_KEY:-}" ] && [ -n "${BACKUP_OFFSITE_KNOWN_HOSTS:-}" ] || p "BACKUP_OFFSITE_SSH_KEY and BACKUP_OFFSITE_KNOWN_HOSTS are required in production"
  fi
fi
if [ "${APP_ENV:-}" = "staging" ]; then
  [[ "${SITE_ADDRESS:-}" == *staging* ]] || p "staging SITE_ADDRESS must be the staging hostname"
  [[ "${POSTGRES_DB:-}" == *staging* ]] || p "staging POSTGRES_DB must contain 'staging'"
  [ -n "${STAGING_GATE_USER:-}" ] || p "STAGING_GATE_USER is required on staging"
  [[ "${STAGING_GATE_HASH:-}" =~ ^\$2[aby]\$[0-9]{2}\$.{53}$ ]] || p "STAGING_GATE_HASH must be a bcrypt hash from 'caddy hash-password' (single-quoted)"
fi

# Secret strength (format only)
for v in POSTGRES_OWNER_PASSWORD POSTGRES_APP_PASSWORD REDIS_PASSWORD; do
  [[ "${!v:-}" =~ ^[A-Za-z0-9]{24,}$ ]] || p "$v must be at least 24 letters/digits (URL-safe)"
done
[ "${POSTGRES_OWNER_PASSWORD:-x}" != "${POSTGRES_APP_PASSWORD:-y}" ] || p "owner and application database passwords must differ"
[ "${POSTGRES_OWNER_USER:-}" != "${POSTGRES_APP_USER:-}" ] || p "owner and application database users must differ"
for v in OTP_HMAC_KEY SESSION_SIGNING_KEY; do val="${!v:-}"; [ "${#val}" -ge 32 ] || p "$v must be at least 32 characters"; done
[ "${OTP_HMAC_KEY:-}" != "${SESSION_SIGNING_KEY:-}" ] || p "OTP_HMAC_KEY and SESSION_SIGNING_KEY must differ"
for v in TOTP_ENCRYPTION_KEY FILE_ENCRYPTION_KEY; do
  n="$(printf %s "${!v:-}" | base64 -d 2>/dev/null | wc -c || echo 0)"
  [ "$n" = "32" ] || p "$v must be 32 random bytes, base64"
done
[ "${TOTP_ENCRYPTION_KEY:-}" != "${FILE_ENCRYPTION_KEY:-}" ] || p "TOTP_ENCRYPTION_KEY and FILE_ENCRYPTION_KEY must differ"
[[ "${QR_SIGNING_KEYS:-}" =~ ^[0-9]+:[A-Za-z0-9+/=]{43,}(,[0-9]+:[A-Za-z0-9+/=]{43,})*$ ]] || p "QR_SIGNING_KEYS must be version:base64key pairs (≥ 32 bytes each)"
[[ ",${QR_SIGNING_KEYS:-}" == *",${QR_SIGNING_ACTIVE_VERSION:-1}:"* ]] || p "QR_SIGNING_ACTIVE_VERSION has no key in QR_SIGNING_KEYS"
for v in WEB_PORT API_PORT POSTGRES_PORT REDIS_PORT; do [[ "${!v:-}" =~ ^[0-9]{2,5}$ ]] || p "$v must be a port number"; done
[[ "${CLAMAV_PORT:-3310}" =~ ^[0-9]{2,5}$ ]] || p "CLAMAV_PORT must be a port number"

if [ "${#problems[@]}" -gt 0 ]; then
  echo "Environment file $ENV_FILE is NOT ready:" >&2
  for x in "${problems[@]}"; do echo "  - $x" >&2; done
  exit 1
fi
echo "Environment file $ENV_FILE: OK for $APP_ENV ($SITE_ADDRESS)"
