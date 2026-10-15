#!/usr/bin/env bash
# Pre-launch — copies backups OFF the server (rsync over SSH) and proves the copy is identical.
#   deploy/scripts/backup-offsite.sh production            copy the newest backup folder
#   deploy/scripts/backup-offsite.sh production <dir>      copy one specific backup folder
#
# The backups are already encrypted (backup.sh: AES-256, passphrase file kept on the server and in SGK's password
# manager), so the off-server location never sees readable data or keys. Settings in the env file:
#   BACKUP_OFFSITE_TARGET       user@host:/path   (an SSH account on a DIFFERENT machine / provider, e.g. a storage box)
#   BACKUP_OFFSITE_SSH_KEY      private key used only for this copy (chmod 600; restrict it on the remote side)
#   BACKUP_OFFSITE_KNOWN_HOSTS  known_hosts file with the remote's host key (no trust-on-first-use)
#   BACKUP_OFFSITE_PORT         SSH port (default 22; some storage boxes use 23)
# Before copying, the folder is verified again (checksums, decryption, whole database archive read).
# After copying, rsync compares every file by checksum; any difference is a failure. Never deletes anything remotely.
. "$(dirname "$0")/lib.sh"
load_env "${1:?usage: backup-offsite.sh <environment> [backup folder]}"
TARGET="${BACKUP_OFFSITE_TARGET:?BACKUP_OFFSITE_TARGET is not set (user@host:/path)}"
KEY="${BACKUP_OFFSITE_SSH_KEY:?BACKUP_OFFSITE_SSH_KEY is not set}"
KNOWN="${BACKUP_OFFSITE_KNOWN_HOSTS:?BACKUP_OFFSITE_KNOWN_HOSTS is not set}"
[[ "$TARGET" =~ ^[A-Za-z0-9._-]+@[A-Za-z0-9.-]+:/[A-Za-z0-9._/-]+$ ]] || die "BACKUP_OFFSITE_TARGET must look like user@host:/absolute/path"
[ -s "$KEY" ] || die "SSH key $KEY is missing"
case "$(stat -c '%a' "$KEY")" in 600|400) ;; *) die "$KEY must be chmod 600";; esac
[ -s "$KNOWN" ] || die "known_hosts file $KNOWN is missing (add the remote host key first; see the deployment guide)"
PORT="${BACKUP_OFFSITE_PORT:-22}"
[[ "$PORT" =~ ^[0-9]{1,5}$ ]] || die "BACKUP_OFFSITE_PORT must be a port number"
command -v rsync >/dev/null || die "rsync is not installed"

if [ -n "${2:-}" ]; then
  dir="$2"
else
  dir="$(find "${BACKUP_DIR:?}" -mindepth 1 -maxdepth 1 -type d -name '20*Z' | sort | tail -1)"
fi
[ -n "$dir" ] && [ -d "$dir" ] || die "no backup folder found in ${BACKUP_DIR:-?}"
for f in database.dump.enc files.tar.gz.enc SHA256SUMS BACKUP-INFO; do [ -s "$dir/$f" ] || die "$dir/$f is missing"; done
grep -qx "environment=$APP_ENV" "$dir/BACKUP-INFO" || die "$dir is not a backup of $APP_ENV"

say "verifying $dir before copying"
"$DEPLOY_DIR/scripts/backup.sh" "$ENV_NAME" --verify "$dir" >/dev/null

SSH="ssh -p $PORT -i $KEY -o IdentitiesOnly=yes -o BatchMode=yes -o StrictHostKeyChecking=yes -o UserKnownHostsFile=$KNOWN -o ConnectTimeout=20"
dest="${TARGET%/}/$APP_ENV/"
name="$(basename "$dir")"
say "copying $name → $dest"
rsync -rt --chmod=D700,F600 --partial -e "$SSH" "$dir" "$dest"

# Proof: a checksum comparison of every file must report no differences.
diffs="$(rsync -rtn --checksum --itemize-changes --chmod=D700,F600 -e "$SSH" "$dir" "$dest" | grep -v '^\.d' || true)"
[ -z "$diffs" ] || die "off-server copy of $name differs from the local backup: $diffs"
say "off-server copy verified: $name ($(du -sh "$dir" | cut -f1))"
