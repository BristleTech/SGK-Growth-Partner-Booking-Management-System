#!/usr/bin/env bash
# Phase 13 — one-time set-up after the FIRST deployment of an environment: creates the first Admin account
# (refuses if an Admin already exists). The password is read from FIRST_ADMIN_PASSWORD in the env file and passed to the
# container as an environment variable, never on a command line. Remove FIRST_ADMIN_* from the env file afterwards.
#   deploy/scripts/bootstrap.sh staging
. "$(dirname "$0")/lib.sh"
load_env "${1:?usage: bootstrap.sh <environment>}"
[ -f "$DEPLOY_DIR/.deployed-$ENV_NAME" ] || die "deploy first"
IMAGE_TAG="${IMAGE_TAG:-$(deployed_tag)}"; export IMAGE_TAG
for v in FIRST_ADMIN_NAME FIRST_ADMIN_EMAIL FIRST_ADMIN_PASSWORD; do
  [ -n "${!v:-}" ] && [ "${!v}" != "CHANGE_ME" ] || die "$v is not set in $ENV_FILE"
done
dc run --rm -e FIRST_ADMIN_PASSWORD ops node dist/scripts/create-first-admin.js --name "$FIRST_ADMIN_NAME" --email "$FIRST_ADMIN_EMAIL"
cat <<EOF
Next (by hand, in the browser):
  1. Sign in at $PUBLIC_WEB_URL/staff/login and set up the authenticator app (the setup key is shown once).
  2. Admin → Settings: add the office holidays; check booking settings.
  3. Admin → Staff: create the MD, CEO, BDM and Reception accounts (named people; each sets up their authenticator).
  4. Delete FIRST_ADMIN_PASSWORD (and FIRST_ADMIN_*) from $ENV_FILE.
EOF
