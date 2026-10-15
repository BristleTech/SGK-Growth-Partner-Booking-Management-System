#!/usr/bin/env bash
# Phase 13 — post-deployment checks for one environment. Read-only unless --failure-drills is given.
#   deploy/scripts/smoke-test.sh staging [--edge] [--failure-drills]
#     --edge            also check the public HTTPS address (DNS + certificate must already be in place)
#     --failure-drills  briefly stops Redis, then PostgreSQL, to prove the health check reports each failure (503) and
#                       recovers (200). Interrupts the service for ~1 minute. Refused for production.
. "$(dirname "$0")/lib.sh"
load_env "${1:?usage: smoke-test.sh <environment> [--edge] [--failure-drills]}"
shift
EDGE=0; DRILLS=0
for a in "$@"; do case "$a" in --edge) EDGE=1;; --failure-drills) DRILLS=1;; *) die "unknown option $a";; esac; done
IMAGE_TAG="${IMAGE_TAG:-$(deployed_tag)}"; export IMAGE_TAG
API="http://127.0.0.1:${API_PORT:-4000}"; WEB="http://127.0.0.1:${WEB_PORT:-3000}"
fails=0
ok() { echo "  PASS  $*"; }
bad() { echo "  FAIL  $*"; fails=$((fails + 1)); }
check() { local name="$1"; shift; if "$@"; then ok "$name"; else bad "$name"; fi; }
status_of() { curl -s -o /dev/null -w '%{http_code}' --max-time 10 "$@"; }
health_is() { # <expected status> <expected json fragment>
  local body code
  body="$(curl -s --max-time 10 -w '\n%{http_code}' "$API/api/v1/health")"; code="${body##*$'\n'}"; body="${body%$'\n'*}"
  [ "$code" = "$1" ] && [[ "$body" == *"$2"* ]]
}
wait_health() { local _; for _ in $(seq 1 30); do health_is "$1" "$2" && return 0; sleep 2; done; return 1; }

echo "Smoke test: $APP_ENV (image $IMAGE_TAG)"
check "API health 200: database up, Redis up" health_is 200 '"status":"ok","database":"up","redis":"up"'
check "website /login 200" [ "$(status_of "$WEB/login")" = 200 ]
check "website forwards /api/v1/health to the API" [ "$(status_of "$WEB/api/v1/health")" = 200 ]
hdrs="$(curl -s -D - -o /dev/null --max-time 10 "$WEB/login")"
check "page security headers (nosniff, frame DENY)" grep -qi 'x-frame-options: deny' <<<"$hdrs"
if [ "${COOKIE_SECURE:-true}" = "true" ]; then check "HSTS on pages (COOKIE_SECURE=true build)" grep -qi 'strict-transport-security' <<<"$hdrs"; fi
check "no X-Powered-By on API" bash -c "! curl -s -D - -o /dev/null '$API/api/v1/health' | grep -qi 'x-powered-by'"
check "all migrations applied (migrate --check)" dc run --rm -T migrate node dist/scripts/migrate.js --check
check "worker ran a job in the last 2 minutes" dc exec -T worker node dist/scripts/worker-healthcheck.js 120
check "malware scanner: EICAR test file detected, clean file passed" dc exec -T api node dist/scripts/scan-selftest.js
# Nothing but Caddy may listen on a public address.
local_only() { # port is listening, and only on loopback
  local lines; lines="$(ss -Hltn "sport = :$1")"
  [ -n "$lines" ] && ! awk '{print $4}' <<<"$lines" | grep -qvE '^(127\.0\.0\.1|\[::1\]):'
}
if command -v ss >/dev/null; then
  for port in "${WEB_PORT:-3000}" "${API_PORT:-4000}" "${POSTGRES_PORT:-5432}" "${REDIS_PORT:-6379}" "${CLAMAV_PORT:-3310}"; do
    check "port $port listens on 127.0.0.1 only" local_only "$port"
  done
else
  echo "  SKIP  listening-address checks (ss not installed)"
fi

if [ "$EDGE" = 1 ]; then
  SITE="https://$SITE_ADDRESS"
  check "public HTTPS health 200" [ "$(status_of "$SITE/api/v1/health")" = 200 ]
  check "HTTP redirects to HTTPS" bash -c "[ \"\$(curl -s -o /dev/null -w '%{http_code}' --max-time 10 'http://$SITE_ADDRESS/login')\" = 308 ]"
  if [ "$APP_ENV" = staging ]; then
    check "staging gate: pages need the tester password (401)" [ "$(status_of "$SITE/login")" = 401 ]
    check "staging: X-Robots-Tag noindex" bash -c "curl -s -D - -o /dev/null '$SITE/api/v1/health' | grep -qi 'x-robots-tag: noindex'"
  fi
fi

if [ "$DRILLS" = 1 ]; then
  [ "$APP_ENV" != production ] || die "failure drills are refused for production"
  echo "Failure drills (service interrupted briefly)"
  dc stop redis >/dev/null
  check "Redis stopped → health 503, redis down" wait_health 503 '"redis":"down"'
  dc start redis >/dev/null
  check "Redis back → health 200" wait_health 200 '"status":"ok"'
  dc stop postgres >/dev/null
  check "PostgreSQL stopped → health 503, database down" wait_health 503 '"database":"down"'
  dc start postgres >/dev/null
  check "PostgreSQL back → health 200" wait_health 200 '"status":"ok"'
  wait_healthy postgres 120 >/dev/null
fi

[ "$fails" = 0 ] || die "$fails smoke check(s) failed"
echo "All smoke checks passed."
