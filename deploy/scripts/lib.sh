#!/usr/bin/env bash
# Phase 13 — shared helpers for the deployment scripts. Sourced, never run directly.
set -euo pipefail

DEPLOY_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
REPO_DIR="$(cd "$DEPLOY_DIR/.." && pwd)"

die() { echo "ERROR: $*" >&2; exit 1; }
say() { echo "==> $*"; }

# usage: load_env <environment>   (staging | production | any name with deploy/env/<name>.env)
load_env() {
  local env_name="$1"
  [[ "$env_name" =~ ^[a-z][a-z0-9-]*$ ]] || die "invalid environment name: $env_name"
  export ENV_NAME="$env_name"
  ENV_FILE="${SGK_ENV_FILE:-$DEPLOY_DIR/env/$env_name.env}"
  [ -f "$ENV_FILE" ] || die "missing $ENV_FILE (copy deploy/env/$env_name.env.example and fill it in)"
  # Parsed, not executed: KEY=value lines; one pair of surrounding single or double quotes is removed (as Docker
  # Compose does). Comments and blank lines are skipped; no inline comments.
  local line key val n=0
  while IFS= read -r line || [ -n "$line" ]; do
    n=$((n + 1))
    [[ "$line" =~ ^[[:space:]]*(#|$) ]] && continue
    [[ "$line" =~ ^([A-Za-z_][A-Za-z0-9_]*)=(.*)$ ]] || die "$ENV_FILE line $n is not KEY=value"
    key="${BASH_REMATCH[1]}"; val="${BASH_REMATCH[2]}"
    if [[ "$val" =~ ^\'(.*)\'$ ]] || [[ "$val" =~ ^\"(.*)\"$ ]]; then val="${BASH_REMATCH[1]}"; fi
    [ "$key" = IMAGE_TAG ] && continue # deployment state, not configuration (set by deploy.sh)
    export "$key=$val"
  done < "$ENV_FILE"
  [ "${APP_ENV:-}" = "$env_name" ] || [ -n "${SGK_ENV_FILE:-}" ] || die "APP_ENV in $ENV_FILE is '${APP_ENV:-}', expected '$env_name'"
}

# docker compose for the loaded environment. IMAGE_TAG must be exported by the caller.
dc() {
  docker compose -f "$DEPLOY_DIR/compose.yaml" --env-file "$ENV_FILE" "$@"
}

# Waits until a compose service reports "healthy" (or fails after $2 seconds).
wait_healthy() {
  local svc="$1" limit="${2:-180}" waited=0 id state
  id="$(dc ps -q "$svc")"
  [ -n "$id" ] || die "service $svc is not running"
  while :; do
    state="$(docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$id")"
    [ "$state" = "healthy" ] && { say "$svc is healthy"; return 0; }
    [ "$waited" -ge "$limit" ] && { docker logs --tail 30 "$id" >&2 || true; die "$svc not healthy after ${limit}s (state: $state)"; }
    sleep 3; waited=$((waited + 3))
  done
}

current_tag() { git -C "$REPO_DIR" rev-parse --short=12 HEAD; }

# The image tag most recently deployed to this environment by deploy.sh (falls back to the checked-out commit).
deployed_tag() { cat "$DEPLOY_DIR/.deployed-$ENV_NAME" 2>/dev/null || current_tag; }
