#!/usr/bin/env bash
# Phase 13 — builds and (re)starts one environment from the commit currently checked out on the server.
#   deploy/scripts/deploy.sh staging [--edge] [--skip-backup]
#     --edge         also start Caddy (HTTPS). Only once DNS for SITE_ADDRESS points at THIS server.
#     --skip-backup  skip the pre-migration backup (first deployment only; it is skipped automatically on an empty DB)
# Order: env check → images → database + Redis + malware scanner → backup → migrations → app DB login → integrity check → app → smoke test.
# Migrations are forward-only: a failed migration rolls back its own transaction and stops the deploy before the new
# application version starts; the previous version keeps running.
. "$(dirname "$0")/lib.sh"
load_env "${1:?usage: deploy.sh <environment> [--edge] [--skip-backup]}"
shift
EDGE=0; SKIP_BACKUP=0
for a in "$@"; do case "$a" in --edge) EDGE=1;; --skip-backup) SKIP_BACKUP=1;; *) die "unknown option $a";; esac; done

[ -n "${SGK_SKIP_ENV_CHECK:-}" ] || "$DEPLOY_DIR/scripts/check-env.sh" "$ENV_NAME"
if [ "$EDGE" = 1 ] && docker ps -q --filter label=com.docker.compose.project=sgk-edge | grep -q .; then
  die "this VPS uses the shared edge (deploy/scripts/edge.sh): deploy without --edge"
fi
[ -z "$(git -C "$REPO_DIR" status --porcelain --untracked-files=no)" ] || die "the repository has uncommitted changes; deploy only committed code"
IMAGE_TAG="$(current_tag)"; export IMAGE_TAG
say "deploying $(git -C "$REPO_DIR" log -1 --format='%h %s') to $APP_ENV as image tag $IMAGE_TAG"

# 1. Images (no secrets are passed to the build).
BUILD_ARGS=(--build-arg "API_ORIGIN=http://127.0.0.1:${API_PORT:-4000}" --build-arg "COOKIE_SECURE=${COOKIE_SECURE:-true}"
            --build-arg "NEXT_PUBLIC_OTP_TEST_MODE=$([ "${OTP_DELIVERY_MODE:-test}" = test ] && echo true || echo false)")
[ -n "${SGK_NODE_IMAGE:-}" ] && BUILD_ARGS+=(--build-arg "NODE_IMAGE=$SGK_NODE_IMAGE")
[ -n "${SGK_BUILD_CA_FILE:-}" ] && BUILD_ARGS+=(--secret "id=npm_ca,src=$SGK_BUILD_CA_FILE")
for target in api web; do
  say "building sgk-$target:$IMAGE_TAG"
  docker build ${SGK_BUILD_NETWORK:+--network "$SGK_BUILD_NETWORK"} -f "$DEPLOY_DIR/docker/Dockerfile" --target "$target" \
    "${BUILD_ARGS[@]}" -t "sgk-$target:$IMAGE_TAG" "$REPO_DIR"
done

# 2. Data services and the malware scanner (P3-20; the first start downloads signatures, hence the long wait).
dc up -d postgres redis clamav
wait_healthy postgres 120
wait_healthy redis 60
wait_healthy clamav 900

# 3. Backup before changing the schema (skipped on an empty database).
has_schema="$(PGPASSWORD="$POSTGRES_OWNER_PASSWORD" dc exec -T -e PGPASSWORD postgres psql -h 127.0.0.1 -U "$POSTGRES_OWNER_USER" -d "$POSTGRES_DB" -Atc "SELECT to_regclass('public.schema_migrations') IS NOT NULL")"
if [ "$has_schema" = "t" ] && [ "$SKIP_BACKUP" = 0 ]; then
  say "pre-migration backup"
  "$DEPLOY_DIR/scripts/backup.sh" "$ENV_NAME" >/dev/null
else
  say "pre-migration backup skipped ($([ "$has_schema" = t ] && echo '--skip-backup' || echo 'empty database'))"
fi

# 4. Migrations (as the owner; serialised by an advisory lock), then confirm nothing is pending.
say "migrations"
dc run --rm migrate
dc run --rm migrate node dist/scripts/migrate.js --check

# 5. Application database login (least privilege) and integrity rules (TS §44: all must be 0).
"$DEPLOY_DIR/scripts/db-app-role.sh" "$ENV_NAME"
say "integrity check"
dc run --rm ops node dist/scripts/integrity-check.js

# 6. Application.
dc up -d --no-deps --force-recreate api worker web
wait_healthy api 120
wait_healthy web 120
wait_healthy worker 150
if [ "$EDGE" = 1 ]; then dc --profile edge up -d caddy; fi
echo "$IMAGE_TAG" > "$DEPLOY_DIR/.deployed-$ENV_NAME"

# 7. Smoke test.
SMOKE_ARGS=(); [ "$EDGE" = 1 ] && SMOKE_ARGS+=(--edge)
"$DEPLOY_DIR/scripts/smoke-test.sh" "$ENV_NAME" "${SMOKE_ARGS[@]}"
say "deployed $IMAGE_TAG to $APP_ENV"
