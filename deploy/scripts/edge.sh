#!/usr/bin/env bash
# Shared HTTPS edge (deploy/edge) for a VPS that runs BOTH staging and production. Run from the production checkout.
#   deploy/scripts/edge.sh validate   check deploy/env/edge.env and `caddy validate` the edge config (changes nothing)
#   deploy/scripts/edge.sh switch     hand ports 80/443 from the staging-only Caddy to the shared edge (a few seconds
#                                     of interruption for staging); if the edge does not come up, staging's own Caddy
#                                     is started again automatically
#   deploy/scripts/edge.sh reload     reload the running edge after a Caddyfile change (no interruption)
#   deploy/scripts/edge.sh rollback   stop the shared edge and start staging's own Caddy again (production offline)
#   deploy/scripts/edge.sh status     which Caddy owns the public ports, plus public checks
# Never prints the gate hash or any other value from the env file.
. "$(dirname "$0")/lib.sh"
load_env edge
CMD="${1:?usage: edge.sh validate|switch|reload|rollback|status}"
EDGE_DIR="$DEPLOY_DIR/edge"
ec() { docker compose -f "$EDGE_DIR/compose.yaml" --env-file "$ENV_FILE" "$@"; }
staging_caddy() { docker ps -aq --filter label=com.docker.compose.project=sgk-staging --filter label=com.docker.compose.service=caddy; }
edge_caddy() { docker ps -q --filter label=com.docker.compose.project=sgk-edge --filter label=com.docker.compose.service=caddy; }
code_of() { curl -s -o /dev/null -w '%{http_code}' --max-time 15 "$@"; }

check_file() {
  local problems=() perm
  perm="$(stat -c '%a' "$ENV_FILE")"; [ "$perm" = 600 ] || [ "$perm" = 400 ] || problems+=("$ENV_FILE must be chmod 600")
  grep -v '^\s*#' "$ENV_FILE" | grep -q CHANGE_ME && problems+=("unfilled values: $(grep -v '^\s*#' "$ENV_FILE" | grep CHANGE_ME | cut -d= -f1 | tr '\n' ' ')")
  [[ "${ACME_EMAIL:-}" =~ ^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,24}$ ]] || problems+=("ACME_EMAIL must be an email address")
  [[ "${PRODUCTION_SITE_ADDRESS:-}" =~ ^[a-z0-9.-]+$ ]] && [[ "${PRODUCTION_SITE_ADDRESS}" != *staging* ]] || problems+=("PRODUCTION_SITE_ADDRESS must be the production host name")
  [[ "${STAGING_SITE_ADDRESS:-}" == *staging* ]] || problems+=("STAGING_SITE_ADDRESS must be the staging host name")
  for v in PRODUCTION_WEB_PORT STAGING_WEB_PORT; do [[ "${!v:-}" =~ ^[0-9]{2,5}$ ]] || problems+=("$v must be a port number"); done
  [ "${PRODUCTION_WEB_PORT:-x}" != "${STAGING_WEB_PORT:-y}" ] || problems+=("PRODUCTION_WEB_PORT and STAGING_WEB_PORT must differ")
  [ -n "${STAGING_GATE_USER:-}" ] || problems+=("STAGING_GATE_USER is required (the staging tester gate stays on)")
  [[ "${STAGING_GATE_HASH:-}" =~ ^\$2[aby]\$[0-9]{2}\$.{53}$ ]] || problems+=("STAGING_GATE_HASH must be the bcrypt hash from the staging env file (single-quoted)")
  if [ "${#problems[@]}" -gt 0 ]; then printf '  - %s\n' "${problems[@]}" >&2; die "$ENV_FILE is not ready"; fi
}
validate() {
  check_file
  ec run --rm --no-deps -T caddy caddy validate --config /etc/caddy/edge/Caddyfile --adapter caddyfile >/dev/null 2>&1 \
    || { ec run --rm --no-deps -T caddy caddy validate --config /etc/caddy/edge/Caddyfile --adapter caddyfile 2>&1 | grep -iv 'hash\|password' | tail -5 >&2; die "edge Caddyfile is not valid"; }
  say "edge configuration valid (production → 127.0.0.1:$PRODUCTION_WEB_PORT, staging → 127.0.0.1:$STAGING_WEB_PORT)"
}
public_checks() {
  local s="https://$STAGING_SITE_ADDRESS" p="https://$PRODUCTION_SITE_ADDRESS" c
  c="$(code_of "$s/api/v1/health")"; echo "  staging    health: $c (expected 200)"
  c="$(code_of "$s/login")"; echo "  staging    /login without tester password: $c (expected 401)"
  c="$(code_of "$p/api/v1/health")"; echo "  production health: $c (expected 200 once DNS points here and production is deployed)"
  c="$(code_of "http://$PRODUCTION_SITE_ADDRESS/login")"; echo "  production plain HTTP: $c (expected 308 redirect to HTTPS)"
}

case "$CMD" in
  validate) validate ;;
  switch)
    validate
    [ -z "$(edge_caddy)" ] || die "the shared edge is already running (use reload)"
    old="$(staging_caddy)"
    if [ -n "$old" ]; then say "stopping staging's own Caddy (container kept for rollback)"; docker stop $old >/dev/null; fi
    say "starting the shared edge"
    if ! ec up -d caddy; then
      [ -n "$old" ] && docker start $old >/dev/null; die "shared edge failed to start; staging's own Caddy restarted"
    fi
    # New certificate storage: Caddy obtains the certificates first (usually seconds); allow up to 90 s.
    for _ in $(seq 1 30); do [ "$(code_of "https://$STAGING_SITE_ADDRESS/api/v1/health")" = 200 ] && break; sleep 3; done
    if [ -z "$(edge_caddy)" ] || [ "$(code_of "https://$STAGING_SITE_ADDRESS/api/v1/health")" != 200 ]; then
      ec logs --tail 30 caddy | grep -iv 'hash' >&2 || true
      ec stop caddy >/dev/null 2>&1 || true
      [ -n "$old" ] && docker start $old >/dev/null
      die "shared edge did not serve staging; switched back to staging's own Caddy"
    fi
    say "shared edge is serving"; public_checks ;;
  reload) validate; [ -n "$(edge_caddy)" ] || die "the shared edge is not running"
    ec exec -T caddy caddy reload --config /etc/caddy/edge/Caddyfile --adapter caddyfile >/dev/null; say "reloaded"; public_checks ;;
  rollback)
    ec stop caddy >/dev/null 2>&1 || true
    old="$(staging_caddy)"; [ -n "$old" ] || die "staging's own Caddy container not found; start it with the staging checkout's compose (--profile edge)"
    docker start $old >/dev/null; say "staging's own Caddy is serving again (production is offline)" ;;
  status)
    echo "  shared edge: $([ -n "$(edge_caddy)" ] && echo running || echo stopped)"
    echo "  staging's own Caddy: $(docker ps -q --filter label=com.docker.compose.project=sgk-staging --filter label=com.docker.compose.service=caddy | grep -q . && echo running || echo stopped)"
    public_checks ;;
  *) die "unknown command $CMD" ;;
esac
