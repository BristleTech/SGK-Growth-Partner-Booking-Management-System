#!/usr/bin/env bash
# Phase 13 — creates / updates the application's own database login (least privilege). Idempotent.
# The login is a member of sgk_app_role, which the migrations create and grant (no UPDATE / DELETE on audit events,
# check-ins, QR passes, notifications …). Migrations and one-off scripts keep using the owner account.
#   deploy/scripts/db-app-role.sh staging
. "$(dirname "$0")/lib.sh"
load_env "${1:?usage: db-app-role.sh <environment>}"
IMAGE_TAG="${IMAGE_TAG:-$(deployed_tag)}"; export IMAGE_TAG
[[ "$POSTGRES_APP_USER" =~ ^[a-z_][a-z0-9_]*$ ]] || die "POSTGRES_APP_USER must be a plain lower-case name"
[[ "$POSTGRES_APP_PASSWORD" =~ ^[A-Za-z0-9]{24,}$ ]] || die "POSTGRES_APP_PASSWORD must be ≥ 24 letters/digits"

# Passwords never appear on a command line: the owner password is passed by name (-e PGPASSWORD) from this
# script's environment, the application password travels on stdin.
PGPASSWORD="$POSTGRES_OWNER_PASSWORD" dc exec -T -e PGPASSWORD postgres \
  psql -v ON_ERROR_STOP=1 -q -h 127.0.0.1 -U "$POSTGRES_OWNER_USER" -d "$POSTGRES_DB" <<SQL
\set app_user '$POSTGRES_APP_USER'
\set app_password '$POSTGRES_APP_PASSWORD'
DO \$\$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'sgk_app_role') THEN
    RAISE EXCEPTION 'sgk_app_role does not exist yet: run the migrations first';
  END IF;
END \$\$;
SELECT format('CREATE ROLE %I LOGIN', :'app_user') WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = :'app_user') \gexec
SELECT format('ALTER ROLE %I WITH LOGIN INHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION PASSWORD %L', :'app_user', :'app_password') \gexec
SELECT format('GRANT sgk_app_role TO %I', :'app_user') \gexec
SELECT format('GRANT CONNECT ON DATABASE %I TO %I', current_database(), :'app_user') \gexec
SQL
say "database login $POSTGRES_APP_USER ready (member of sgk_app_role)"
