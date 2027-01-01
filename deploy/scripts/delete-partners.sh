#!/usr/bin/env bash
# Permanently deletes Growth Partners (by GP ID) and everything that belongs to them — apps/api/scripts/delete-partners.ts.
# Without --confirm it is a dry run: it prints what would be deleted and changes nothing.
# With --confirm it first takes a verified backup (backup.sh), then deletes.
#   deploy/scripts/delete-partners.sh production SGP-GP-000001,SGP-GP-000002              # dry run
#   deploy/scripts/delete-partners.sh production SGP-GP-000001,SGP-GP-000002 --confirm    # backup, then delete
#   add --with-projects for dummy projects: also deletes investments of other partners in them and their Investor RM data
#   add --erase-guests +919800000000,+919800000001 to remove test guests too
#   add --keep-guests +919800000002 to keep a real guest whose only booking goes with a deleted partner
#   add --reset-numbering to start GP IDs again at SGP-GP-000001 when no partner is left
. "$(dirname "$0")/lib.sh"
USAGE="usage: delete-partners.sh <environment> <gp-ids> [--with-projects] [--erase-guests <mobiles>] [--keep-guests <mobiles>] [--confirm] [--reset-numbering]"
load_env "${1:?$USAGE}"
GP_IDS="${2:?$USAGE}"
shift 2
[ -f "$DEPLOY_DIR/.deployed-$ENV_NAME" ] || die "deploy first"
IMAGE_TAG="${IMAGE_TAG:-$(deployed_tag)}"; export IMAGE_TAG
if [[ " $* " == *" --confirm "* ]]; then
  say "backup before deleting"
  "$(dirname "$0")/backup.sh" "$ENV_NAME" || die "backup failed — nothing was deleted"
fi
dc run --rm ops node dist/scripts/delete-partners.js --gp-ids "$GP_IDS" "$@"
