#!/usr/bin/env bash
# shellcheck disable=SC2154 # DEC is defined by the caller (see below)
# Phase 13 — verification of one backup folder. Sourced (after lib.sh) by backup.sh and by its test,
# deploy/tests/backup-verify.test.sh; never run directly.
# The caller provides:
#   DEC              the decrypt command (array), e.g. (openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 -pass file:…)
#   pg_read_archive  a function that reads a pg_dump custom-format archive on stdin IN FULL and fails if any part of it
#                    cannot be read (backup.sh: pg_restore -f /dev/null inside the postgres container)

# usage: verify_backup <backup folder>
verify_backup() {
  local dir="$1" list
  ( cd "$dir" && sha256sum -c --quiet SHA256SUMS ) || die "checksum mismatch in $dir"
  # Every table's data is read and decompressed, not only the table of contents. (pg_restore --list stops after the
  # contents and closes the pipe early, so with pipefail any dump larger than a pipe buffer failed as "unreadable".)
  "${DEC[@]}" -in "$dir/database.dump.enc" | pg_read_archive \
    || die "database dump in $dir cannot be decrypted or read in full"
  list="$("${DEC[@]}" -in "$dir/files.tar.gz.enc" | tar -tzf -)" || die "file archive in $dir cannot be decrypted or read"
  say "backup $dir verified: checksums OK, database dump read in full ($(du -h "$dir/database.dump.enc" | cut -f1)), file archive readable ($(printf '%s' "$list" | awk 'NF && !/\/$/ {n++} END {print n+0}') files)"
}
