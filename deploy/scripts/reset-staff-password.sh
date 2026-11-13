#!/usr/bin/env bash
# Recovery: sets a new password for a staff account whose password was forgotten. Asks for the new password without
# showing it, clears any lockout and signs the account out everywhere. Add --reset-authenticator if the authenticator
# app was lost too (it is set up again at the next sign-in).
#   deploy/scripts/reset-staff-password.sh staging admin@example.com [--reset-authenticator]
. "$(dirname "$0")/lib.sh"
load_env "${1:?usage: reset-staff-password.sh <environment> <email> [--reset-authenticator]}"
EMAIL="${2:?usage: reset-staff-password.sh <environment> <email> [--reset-authenticator]}"
[ -f "$DEPLOY_DIR/.deployed-$ENV_NAME" ] || die "deploy first"
IMAGE_TAG="${IMAGE_TAG:-$(deployed_tag)}"; export IMAGE_TAG
read -rsp "New password (at least 12 characters): " NEW_STAFF_PASSWORD; echo
read -rsp "Type it again: " again; echo
[ "$NEW_STAFF_PASSWORD" = "$again" ] || die "the two passwords do not match"
export NEW_STAFF_PASSWORD
dc run --rm -e NEW_STAFF_PASSWORD ops node dist/scripts/reset-staff-password.js --email "$EMAIL" ${3:-}
