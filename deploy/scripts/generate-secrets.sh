#!/usr/bin/env bash
# Phase 13 — fills every secret that is still CHANGE_ME in an environment file with a NEW random value, in place.
# Never prints a secret. Values already set are left alone (safe to re-run). Sets the file to chmod 600.
#   deploy/scripts/generate-secrets.sh deploy/env/staging.env
set -euo pipefail
FILE="${1:?usage: generate-secrets.sh <env file>}"
[ -f "$FILE" ] || { echo "ERROR: $FILE not found" >&2; exit 1; }
case "$FILE" in *.example) echo "ERROR: refusing to write secrets into a template ($FILE)" >&2; exit 1;; esac
command -v openssl >/dev/null || { echo "ERROR: openssl is required" >&2; exit 1; }

hex() { openssl rand -hex "$1"; }            # URL-safe: used inside database / Redis URLs
b64_32() { openssl rand -base64 32 | tr -d '\n'; }

umask 077
tmp="$(mktemp "${FILE}.XXXXXX")"
trap 'rm -f "$tmp"' EXIT
filled=()
while IFS= read -r line || [ -n "$line" ]; do
  key="${line%%=*}"; val="${line#*=}"
  if [[ "$line" =~ ^[A-Z_]+= ]] && [[ "$val" == "CHANGE_ME" || "$val" == "'CHANGE_ME'" ]]; then
    case "$key" in
      POSTGRES_OWNER_PASSWORD|POSTGRES_APP_PASSWORD|REDIS_PASSWORD) line="$key=$(hex 24)"; filled+=("$key");;
      OTP_HMAC_KEY|SESSION_SIGNING_KEY) line="$key=$(hex 32)"; filled+=("$key");;
      TOTP_ENCRYPTION_KEY|FILE_ENCRYPTION_KEY) line="$key=$(b64_32)"; filled+=("$key");;
      QR_SIGNING_KEYS) line="$key=1:$(b64_32)"; filled+=("$key");;
    esac
  fi
  printf '%s\n' "$line" >> "$tmp"
done < "$FILE"
chmod 600 "$tmp"
mv "$tmp" "$FILE"
trap - EXIT
echo "Generated: ${filled[*]:-nothing (all secrets already set)}"
left="$(grep -v '^[[:space:]]*#' "$FILE" | grep 'CHANGE_ME' | cut -d= -f1 | tr '\n' ' ' || true)"
echo "Still to fill by hand: ${left:-none}"
