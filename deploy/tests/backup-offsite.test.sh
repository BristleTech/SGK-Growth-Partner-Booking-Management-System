#!/usr/bin/env bash
# Tests deploy/scripts/backup-offsite.sh against a throw-away SSH server on 127.0.0.1 (needs sshd, ssh, rsync; run as
# root so sshd can start). Uses a temporary copy of deploy/ whose backup.sh --verify is a stub (the real verification
# is covered by backup-verify.test.sh). Checks: copy + checksum proof, unknown host key refused, bad settings refused,
# a corrupted remote copy detected.
#   deploy/tests/backup-offsite.test.sh
set -euo pipefail
SRC="$(cd "$(dirname "$0")/.." && pwd)"
T="$(mktemp -d)"; SSHD_PID=""
cleanup() { [ -n "$SSHD_PID" ] && kill "$SSHD_PID" 2>/dev/null; rm -rf "$T"; }
trap cleanup EXIT
pass=0; fail=0
ok() { echo "  PASS  $*"; pass=$((pass + 1)); }
bad() { echo "  FAIL  $*"; fail=$((fail + 1)); }

# Temporary deploy/ copy with a stub verifier.
git init -q "$T/repo"; cp -r "$SRC" "$T/repo/deploy"; rm -f "$T/repo/deploy/env/"*.env
D="$T/repo/deploy"
printf '#!/usr/bin/env bash\n[ "$2" = --verify ] && [ -s "$3/SHA256SUMS" ] && (cd "$3" && sha256sum -c --quiet SHA256SUMS)\n' > "$D/scripts/backup.sh"
chmod +x "$D/scripts/backup.sh"

# Throw-away SSH server: own host key, one authorised client key, port 22222, loopback only.
mkdir -p "$T/ssh" "$T/remote" /run/sshd
ssh-keygen -q -t ed25519 -N '' -f "$T/ssh/host_key"
ssh-keygen -q -t ed25519 -N '' -f "$T/ssh/client_key"
cp "$T/ssh/client_key.pub" "$T/ssh/authorized_keys"; chmod 600 "$T/ssh/authorized_keys"
/usr/sbin/sshd -D -e -p 22222 -o ListenAddress=127.0.0.1 -o HostKey="$T/ssh/host_key" -o AuthorizedKeysFile="$T/ssh/authorized_keys" \
  -o PasswordAuthentication=no -o StrictModes=no -o PidFile="$T/ssh/sshd.pid" 2>"$T/ssh/sshd.log" &
SSHD_PID=$!
for _ in $(seq 1 50); do (exec 3<>/dev/tcp/127.0.0.1/22222) 2>/dev/null && break; sleep 0.1; done
echo "[127.0.0.1]:22222 $(cut -d' ' -f1,2 "$T/ssh/host_key.pub")" > "$T/ssh/known_hosts"

# A backup folder as backup.sh writes it.
B="$T/backups/20261015T210000Z"; mkdir -p "$B"
head -c 300000 /dev/urandom > "$B/database.dump.enc"; head -c 200000 /dev/urandom > "$B/files.tar.gz.enc"
(cd "$B" && sha256sum database.dump.enc files.tar.gz.enc > SHA256SUMS)
printf 'environment=production\nrunning_image_tag=x\ncreated_utc=20261015T210000Z\n' > "$B/BACKUP-INFO"

E="$D/env/production.env"
write_env() {
  cat > "$E" <<EOF
APP_ENV=production
BACKUP_DIR=$T/backups
BACKUP_OFFSITE_TARGET=$(id -un)@127.0.0.1:$T/remote
BACKUP_OFFSITE_SSH_KEY=$T/ssh/client_key
BACKUP_OFFSITE_KNOWN_HOSTS=${1:-$T/ssh/known_hosts}
BACKUP_OFFSITE_PORT=22222
EOF
  chmod 600 "$E"
}
run() { "$D/scripts/backup-offsite.sh" production 2>&1; }

echo "backup-offsite.sh"
write_env
if out="$(run)" && grep -q "off-server copy verified" <<<"$out"; then ok "copies the newest backup and proves the copy by checksum"; else bad "copy: $out"; fi
if (cd "$T/remote/production/20261015T210000Z" && sha256sum -c --quiet SHA256SUMS); then ok "remote files match their checksums"; else bad "remote files differ"; fi
[ "$(stat -c '%a' "$T/remote/production/20261015T210000Z/database.dump.enc")" = 600 ] && ok "remote files are private (600)" || bad "remote file mode"
if out="$(run)"; then ok "re-running is safe (nothing changes)"; else bad "re-run: $out"; fi

echo "x" >> "$T/remote/production/20261015T210000Z/files.tar.gz.enc"
touch -d '2026-10-15 21:00' "$T/remote/production/20261015T210000Z/files.tar.gz.enc"
# rsync repairs the remote copy on the next run; the proof step must then pass again.
if out="$(run)" && (cd "$T/remote/production/20261015T210000Z" && sha256sum -c --quiet SHA256SUMS); then ok "a damaged remote copy is repaired and re-proven"; else bad "repair: $out"; fi

: > "$T/ssh/other_known_hosts"; echo "[127.0.0.1]:22222 $(cut -d' ' -f1,2 "$T/ssh/client_key.pub")" > "$T/ssh/other_known_hosts"
write_env "$T/ssh/other_known_hosts"
if out="$(run)"; then bad "an unknown host key was accepted"; else ok "refuses a server whose host key is not the pinned one"; fi

write_env; sed -i 's|^BACKUP_OFFSITE_TARGET=.*|BACKUP_OFFSITE_TARGET=nonsense|' "$E"
if out="$(run)"; then bad "bad target accepted"; elif grep -q "must look like user@host" <<<"$out"; then ok "refuses a malformed target"; else bad "bad target: $out"; fi
write_env; chmod 644 "$T/ssh/client_key"
if out="$(run)"; then bad "readable key accepted"; elif grep -q "must be chmod 600" <<<"$out"; then ok "refuses a key readable by others"; else bad "key mode: $out"; fi
chmod 600 "$T/ssh/client_key"
write_env; sed -i 's/environment=production/environment=staging/' "$B/BACKUP-INFO"
if out="$(run)"; then bad "staging backup copied as production"; elif grep -q "is not a backup of production" <<<"$out"; then ok "refuses a backup of another environment"; else bad "env mismatch: $out"; fi

echo "$pass passed, $fail failed"
[ "$fail" = 0 ]
