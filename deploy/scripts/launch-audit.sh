#!/usr/bin/env bash
# Pre-launch — READ-ONLY readiness audit of one deployed environment, run on that server by the operator.
#   deploy/scripts/launch-audit.sh staging
#
# What it never does: restart, stop, start or create containers; run migrations; write to PostgreSQL or Redis (the
# database session is read-only and Redis is only asked for counts and settings); change files, firewall, DNS or Caddy;
# send email or one-time codes; sign anyone in.
# What it never prints: environment values, passwords, keys, tokens, one-time codes or raw log lines — only names,
# states, counts and PASS / FAIL / INFO results.
#
# It writes two files and nothing else, both in /tmp and readable only by the operator (mode 600):
#   /tmp/sgk-launch-audit-<environment>-<time>.txt     this report (send it for review)
#   /tmp/sgk-uncommitted-<environment>-<time>.patch    only if the checkout has uncommitted edits to tracked files: a
#                                                      copy of those edits (the files themselves are left untouched)
. "$(dirname "$0")/lib.sh"
load_env "${1:?usage: launch-audit.sh <environment>}"
[ $# -eq 1 ] || die "usage: launch-audit.sh <environment>"
set +e +o pipefail # an audit reports every check; it never stops at the first failure
umask 077
IMAGE_TAG="${IMAGE_TAG:-$(deployed_tag)}"; export IMAGE_TAG
STAMP="$(date +%Y%m%d-%H%M%S)"
OUT="/tmp/sgk-launch-audit-$ENV_NAME-$STAMP.txt"
exec > >(tee "$OUT") 2>&1
SITE_HOST="${SITE_ADDRESS%%/*}"; SITE="https://$SITE_HOST"
fails=0
pass() { echo "  PASS  $*"; }
fail() { echo "  FAIL  $*"; fails=$((fails + 1)); }
info() { echo "  INFO  $*"; }
svc_id() { dc ps -q "$1" 2>/dev/null; }
# Read-only SQL inside the PostgreSQL container (its own credentials stay inside the container; the session refuses writes).
in_pg() {
  local id; id="$(svc_id postgres)"; [ -n "$id" ] || return 1
  docker exec -i -e PGOPTIONS='-c default_transaction_read_only=on' "$id" \
    sh -c 'PGPASSWORD="$POSTGRES_PASSWORD" psql -h 127.0.0.1 -U "$POSTGRES_USER" -d "$POSTGRES_DB" -X -At -v ON_ERROR_STOP=1 -c "$0"' "$1" 2>/dev/null
}
# Redis inside its container; the container's own REDISCLI_AUTH is used, so no password appears on a command line.
in_redis() { local id; id="$(svc_id redis)"; [ -n "$id" ] || return 1; docker exec -i "$id" redis-cli "$@" 2>/dev/null; }
since7='occurred_at > now() - interval '"'"'7 days'"'"''

echo "SGK launch audit — environment $APP_ENV — $(date -u +%Y-%m-%dT%H:%MZ) — host $(hostname)"

echo "1. Code on this server"
info "checked-out commit: $(git -C "$REPO_DIR" rev-parse HEAD) (branch $(git -C "$REPO_DIR" rev-parse --abbrev-ref HEAD))"
info "image tag recorded by the last deploy: $IMAGE_TAG"
tracked="$(git -C "$REPO_DIR" diff --name-only HEAD)"
untracked="$(git -C "$REPO_DIR" ls-files --others --exclude-standard)"
if [ -z "$tracked$untracked" ]; then
  pass "no uncommitted changes in the checkout"
else
  fail "the checkout has uncommitted changes (deploy.sh refuses to deploy until they are committed or set aside)"
  if [ -n "$tracked" ]; then
    PATCH="/tmp/sgk-uncommitted-$ENV_NAME-$STAMP.patch"
    git -C "$REPO_DIR" diff HEAD > "$PATCH"
    info "edited tracked files (copy of the edits saved to $PATCH; the files are untouched):"
    git -C "$REPO_DIR" diff --stat HEAD | sed 's/^/          /'
  fi
  # names only: an untracked file could be anything, so its content is never copied
  [ -n "$untracked" ] && { info "untracked files (names only, content not copied):"; sed 's/^/          /' <<<"$untracked"; }
fi
if [ -f "$REPO_DIR/apps/api/src/security/rate-limit.ts" ]; then pass "request limits (rate limiting) present in this checkout"; else fail "request limits (rate limiting) not in this checkout"; fi

echo "2. Services"
for s in postgres redis api worker web caddy; do
  id="$(svc_id "$s")"
  if [ -z "$id" ]; then fail "$s is not running"; continue; fi
  st="$(docker inspect -f '{{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{else}}(no health check){{end}} restarts={{.RestartCount}} since={{.State.StartedAt}}' "$id")"
  case "$st" in "running healthy"*|"running (no health check)"*) pass "$s: $st";; *) fail "$s: $st";; esac
done
code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 10 "http://127.0.0.1:${API_PORT:-4000}/api/v1/health")"
[ "$code" = 200 ] && pass "API health (local): 200" || fail "API health (local): $code"

echo "3. Network exposure"
local_only() { local lines; lines="$(ss -Hltn "sport = :$1")"; [ -n "$lines" ] && ! awk '{print $4}' <<<"$lines" | grep -qvE '^(127\.0\.0\.1|\[::1\]):'; }
for p in "${WEB_PORT:-3000}" "${API_PORT:-4000}" "${POSTGRES_PORT:-5432}" "${REDIS_PORT:-6379}"; do
  if local_only "$p"; then pass "port $p listens on 127.0.0.1 only"; else fail "port $p is not limited to 127.0.0.1 (or not listening)"; fi
done
public="$(ss -Hltn | awk '{print $4}' | grep -vE '^(127\.|\[::1\]|\[::ffff:127\.)' | sed -E 's/.*:([0-9]+)$/\1/' | sort -un | tr '\n' ' ')"
info "ports open on public addresses: ${public:-none} (expected: 22, 80, 443 only)"
if command -v ufw >/dev/null 2>&1; then info "firewall: $(ufw status 2>/dev/null | head -1 || true)$( [ "$(id -u)" = 0 ] || echo ' (run with sudo to read the firewall)')"; fi

echo "4. Edge (Caddy) and HTTPS"
CF="$DEPLOY_DIR/caddy/Caddyfile.$ENV_NAME"
if grep -qE '^[^#]*trusted_proxies' "$CF"; then fail "Caddyfile sets trusted_proxies: visitors could forge their address"; else pass "Caddyfile trusts no proxy (a visitor's own X-Forwarded-For is replaced)"; fi
if [ "$ENV_NAME" = staging ]; then grep -q basic_auth "$CF" && pass "staging access gate (basic_auth) configured" || fail "staging access gate missing from the Caddyfile"; fi
health_code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 15 "$SITE/api/v1/health")"
[ "$health_code" = 200 ] && pass "public health over HTTPS: 200" || fail "public health over HTTPS: $health_code"
if [ "$ENV_NAME" = staging ]; then
  code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 15 "$SITE/login")"
  [ "$code" = 401 ] && pass "pages need the tester password (401 without it)" || fail "a page without the tester password answered $code (expected 401)"
  code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 15 -X POST -H 'Content-Type: application/json' -d '{}' "$SITE/api/v1/auth/gp/request-otp")"
  [ "$code" = 401 ] && pass "sign-in addresses need the tester password too (401; nothing reaches the API)" || fail "a sign-in address without the tester password answered $code (expected 401)"
fi
hdr="$(curl -s -D - -o /dev/null --max-time 15 "$SITE/api/v1/health")"
if [ "$health_code" != 200 ] || [ -z "$hdr" ]; then
  fail "no healthy HTTPS response, so the edge headers could not be checked"
else
  if grep -qi '^server:' <<<"$hdr"; then fail "Server header present"; else pass "no Server header"; fi
  if [ "$ENV_NAME" = staging ]; then
    if grep -qi 'x-robots-tag: noindex' <<<"$hdr"; then pass "X-Robots-Tag noindex"; else fail "X-Robots-Tag noindex missing"; fi
  fi
fi
end="$(echo | timeout 15 openssl s_client -connect "$SITE_HOST:443" -servername "$SITE_HOST" 2>/dev/null | openssl x509 -noout -enddate 2>/dev/null | cut -d= -f2)"
if [ -n "$end" ]; then days=$(( ( $(date -d "$end" +%s) - $(date +%s) ) / 86400 )); [ "$days" -gt 14 ] && pass "HTTPS certificate valid for $days more days" || fail "HTTPS certificate expires in $days days"; else fail "could not read the HTTPS certificate"; fi
code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 10 "http://$SITE_HOST/")"
case "$code" in 301|302|307|308) pass "plain HTTP redirects to HTTPS ($code)";; *) fail "plain HTTP answered $code (expected a redirect to HTTPS)";; esac

echo "5. Visitor address seen by the API (from existing records only; nothing is sent)"
api="$(svc_id api)"
if [ -n "$api" ] && docker exec "$api" grep -q "'trust proxy', 'loopback'" dist/src/configure-app.js 2>/dev/null; then pass "running API trusts only proxies on this machine (trust proxy = loopback)"; else fail "could not confirm the running API's trust-proxy setting"; fi
visitor_actions="actor_type IN ('PUBLIC', 'GROWTH_PARTNER', 'STAFF') AND $since7"
total="$(in_pg "SELECT count(*) FROM platform.audit_events WHERE $visitor_actions AND ip_address IS NOT NULL")"
loop="$(in_pg "SELECT count(*) FROM platform.audit_events WHERE $visitor_actions AND (host(ip_address) LIKE '127.%' OR host(ip_address) = '::1')")"
distinct="$(in_pg "SELECT count(DISTINCT ip_address) FROM platform.audit_events WHERE $visitor_actions")"
info "visitor actions in the last 7 days: ${total:-?} with an address, ${distinct:-?} distinct addresses"
if [ -n "$total" ] && [ "${total:-0}" -gt 0 ]; then
  [ "${loop:-1}" = 0 ] && pass "no visitor action recorded with a local address (real visitor addresses reach the API)" || fail "${loop} visitor action(s) recorded with a local address: visitors may share one rate-limit counter"
else
  info "no visitor actions yet in the last 7 days; sign in once through HTTPS and run this audit again"
fi

echo "6. Database and Redis (read-only)"
applied="$(in_pg "SELECT count(*) FROM public.schema_migrations")"
files="$(find "$REPO_DIR/apps/api/db/migrations" -maxdepth 1 -name '*.sql' | wc -l)"
latest_db="$(in_pg "SELECT name FROM public.schema_migrations ORDER BY name DESC LIMIT 1")"
latest_repo="$(find "$REPO_DIR/apps/api/db/migrations" -maxdepth 1 -name '*.sql' -printf '%f\n' | sort | tail -1)"
if [ -n "$applied" ] && [ "$applied" = "$files" ] && [ "$latest_db" = "$latest_repo" ]; then pass "all $files migrations applied (latest $latest_db)"; else fail "migrations: $applied applied, $files in the checkout (latest applied: ${latest_db:-?}, latest in checkout: $latest_repo)"; fi
[ "$(in_redis ping)" = PONG ] && pass "Redis answers" || fail "Redis does not answer"
info "Redis: appendonly=$(in_redis config get appendonly | tail -1), maxmemory-policy=$(in_redis config get maxmemory-policy | tail -1) (job queues need noeviction), used=$(in_redis info memory | grep -m1 '^used_memory_human:' | cut -d: -f2 | tr -d '\r')"
info "request-limit counters in Redis now: $(in_redis --scan --pattern 'sgk:rl:v1:*' | wc -l)"
info "request limits reached (RATE_LIMITED audit entries), last 7 days: $(in_pg "SELECT count(*) FROM platform.audit_events WHERE action = 'RATE_LIMITED' AND $since7")"

echo "7. Email (SMTP) — no credentials are used or shown"
for v in SMTP_HOST SMTP_PORT SMTP_USER SMTP_PASSWORD OTP_EMAIL_FROM; do [ -n "${!v:-}" ] && pass "$v is set" || fail "$v is not set"; done
[ "${OTP_DELIVERY_MODE:-}" = email ] && pass "OTP delivery mode is email" || fail "OTP delivery mode is not email"
if [ -n "${SMTP_HOST:-}" ]; then
  if [ "${SMTP_SECURE:-true}" = true ]; then tls="$(echo | timeout 15 openssl s_client -connect "$SMTP_HOST:${SMTP_PORT:-465}" -servername "$SMTP_HOST" -verify_return_error 2>&1)"
  else tls="$(echo | timeout 15 openssl s_client -starttls smtp -connect "$SMTP_HOST:${SMTP_PORT:-587}" -servername "$SMTP_HOST" -verify_return_error 2>&1)"; fi
  grep -q 'Verify return code: 0 (ok)' <<<"$tls" && pass "mail server TLS certificate verifies" || fail "mail server TLS check failed: $(grep -m1 -E 'Verify return code|error|refused|timed out' <<<"$tls" | cut -c1-120)"
fi
info "code emails, last 7 days: sent=$(in_pg "SELECT count(*) FROM platform.audit_events WHERE action = 'OTP_EMAIL_SENT' AND $since7"), failed=$(in_pg "SELECT count(*) FROM platform.audit_events WHERE action = 'OTP_DELIVERY_FAILED' AND $since7")"
info "failure reasons, last 7 days: $(in_pg "SELECT coalesce(string_agg(r || ' x' || n, ', '), 'none') FROM (SELECT metadata->>'reason' r, count(*) n FROM platform.audit_events WHERE action = 'OTP_DELIVERY_FAILED' AND $since7 GROUP BY 1) t")"
info "inbox delivery cannot be proven from the server: send one code to an SGK test inbox and confirm it lands in the Inbox (not Spam)"

echo "8. Backups and files holding secrets"
perm="$(stat -c '%a %U' "$ENV_FILE")"; [[ "$perm" == 600* ]] && pass "environment file mode $perm" || fail "environment file mode $perm (expected 600)"
if [ -n "${BACKUP_DIR:-}" ] && [ -d "$BACKUP_DIR" ]; then
  last="$(find "$BACKUP_DIR" -mindepth 1 -maxdepth 1 -type d -printf '%T@ %p\n' 2>/dev/null | sort -n | tail -1 | cut -d' ' -f2-)"
  if [ -n "$last" ]; then age=$(( ( $(date +%s) - $(stat -c %Y "$last") ) / 3600 )); [ "$age" -le 26 ] && pass "newest backup is $age hour(s) old" || fail "newest backup is $age hour(s) old (expected daily)"; else fail "no backup found in the backup folder"; fi
else fail "backup folder missing"; fi
if [ -f "${BACKUP_PASSPHRASE_FILE:-/nonexistent}" ]; then [ "$(stat -c %a "$BACKUP_PASSPHRASE_FILE")" = 600 ] && pass "backup passphrase file present, mode 600" || fail "backup passphrase file is not mode 600"; else fail "backup passphrase file missing"; fi
crontab -l 2>/dev/null | grep -q 'backup.sh' && pass "daily backup scheduled (crontab of $(id -un))" || fail "no backup.sh entry in the crontab of $(id -un)"

echo "9. Logs, last 24 hours (counts only)"
for s in api worker web caddy; do
  id="$(svc_id "$s")"; [ -z "$id" ] && continue
  logs="$(docker logs --since 24h "$id" 2>&1)"
  info "$s: error lines=$(grep -ciE '\bERROR\b' <<<"$logs") warning lines=$(grep -ciE '\bWARN' <<<"$logs")"
done
api_logs="$(docker logs --since 24h "$(svc_id api)" 2>&1)"
cats="$(grep -oE 'OTP email not sent for challenge [0-9a-f-]+: [A-Z_]+( [0-9]+)?' <<<"$api_logs" | sed -E 's/.*: //' | sort | uniq -c | awk '{print $2 ($3 ? " " $3 : "") " x" $1}' | paste -sd, -)"
info "code-email failures by reason: ${cats:-none}"
info "request-limit fallback warnings (Redis unavailable): $(grep -c 'request limits use this instance' <<<"$api_logs")"
leak="$(grep -ciE 'TEST MODE|OTP for \+91' <<<"$api_logs")"
[ "$leak" = 0 ] && pass "no one-time codes in the API log" || fail "$leak API log line(s) look like they contain a one-time code — review privately"

echo
if [ "$fails" = 0 ]; then echo "Launch audit: all checks passed"; else echo "Launch audit: $fails check(s) FAILED"; fi
echo "Report saved to $OUT${PATCH:+ (uncommitted edits copied to $PATCH)}"
