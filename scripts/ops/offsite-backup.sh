#!/bin/sh
# Office Ledger — encrypted off-site copy of every local backup (docs/DEPLOYMENT.md §11ক).
# Runs INSIDE the "offsite" compose service (image target "ops": age + rclone):
#   docker compose --env-file .env.docker run --rm offsite
#
# For each local /backups/*.dump not yet sent:
#   1. verify the local .sha256
#   2. encrypt with age to the PUBLIC key(s) in BACKUP_AGE_RECIPIENT — the private key
#      never touches the server, so a compromised server cannot read old backups
#   3. upload <class>/<name>.dump.age (+ .age.sha256 and the plaintext .dump.sha256)
#   4. download the uploaded object again and compare its SHA-256 (proves the copy)
#   5. record the name in /backups/.offsite/sent.list
# Exit ≠ 0 on any failure (cron log); optional BACKUP_PING_URL gets /fail or success.
set -eu

DIR="${BACKUP_PATH:-/backups}"
STATE="$DIR/.offsite"
export RCLONE_CONFIG=/config/rclone.conf

log() { echo "[offsite $(date -u +%Y-%m-%dT%H:%M:%SZ)] $*"; }
ping_url() {
  [ -n "${BACKUP_PING_URL:-}" ] || return 0
  curl -fsS -m 10 --retry 3 -o /dev/null "${BACKUP_PING_URL}$1" || log "warning: could not reach BACKUP_PING_URL"
}
fail() { log "FAILED: $*"; ping_url /fail; exit 1; }

[ -n "${OFFSITE_REMOTE:-}" ] || fail "OFFSITE_REMOTE is not set (e.g. offsite:office-ledger-backups/vps1)"
[ -n "${BACKUP_AGE_RECIPIENT:-}" ] || fail "BACKUP_AGE_RECIPIENT is not set (age public key: age1…)"
[ -f "$RCLONE_CONFIG" ] || fail "rclone config not found: put rclone.conf in OFFSITE_CONFIG_DIR (default /etc/office-ledger)"

# Recipients: one or more age public keys, comma separated (e.g. operator + escrow key).
RECIPIENTS=""
for r in $(echo "$BACKUP_AGE_RECIPIENT" | tr ',' ' '); do
  echo "$r" | grep -Eq '^age1[02-9ac-hj-np-z]{58}$' || fail "invalid age public key: $r"
  RECIPIENTS="$RECIPIENTS -r $r"
done

umask 077
mkdir -p "$STATE"
chmod 700 "$STATE"
touch "$STATE/sent.list"
exec 9>"$STATE/lock"
flock -n 9 || fail "another off-site run is still in progress"

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

sent=0; skipped=0
for f in $(ls -1 "$DIR"/*.dump 2>/dev/null | sort); do
  name="$(basename "$f")"
  if grep -qxF "$name" "$STATE/sent.list"; then skipped=$((skipped + 1)); continue; fi
  class="$(echo "$name" | sed -nE 's/.*-(daily|weekly|monthly|premigrate|manual)-[0-9]{8}T[0-9]{6}Z\.dump$/\1/p')"
  [ -n "$class" ] || class=other

  if [ -f "$f.sha256" ]; then
    ( cd "$DIR" && sha256sum -c --quiet "$name.sha256" ) || fail "local checksum mismatch: $name"
  fi

  # shellcheck disable=SC2086
  age $RECIPIENTS -o "$TMP/$name.age" "$f" || fail "encryption failed: $name"
  sum="$(sha256sum "$TMP/$name.age" | cut -d' ' -f1)"
  printf '%s  %s\n' "$sum" "$name.age" > "$TMP/$name.age.sha256"

  dest="$OFFSITE_REMOTE/$class"
  rclone copyto --retries 3 "$TMP/$name.age" "$dest/$name.age" || fail "upload failed: $name"
  rclone copyto --retries 3 "$TMP/$name.age.sha256" "$dest/$name.age.sha256" || fail "upload failed: $name.age.sha256"
  [ -f "$f.sha256" ] && { rclone copyto --retries 3 "$f.sha256" "$dest/$name.sha256" || fail "upload failed: $name.sha256"; }

  remote_sum="$(rclone cat "$dest/$name.age" | sha256sum | cut -d' ' -f1)"
  [ "$remote_sum" = "$sum" ] || fail "verification failed: remote copy of $name differs (local $sum, remote $remote_sum)"

  echo "$name" >> "$STATE/sent.list"
  rm -f "$TMP/$name.age" "$TMP/$name.age.sha256"
  sent=$((sent + 1))
  log "ok $class/$name.age $(du -h "$f" | cut -f1) encrypted, uploaded, verified"
done

# Optional off-site retention. Prefer the storage provider's lifecycle rules and a key
# WITHOUT delete permission (then a compromised server cannot erase off-site copies).
if [ -n "${OFFSITE_PRUNE_DAYS:-}" ]; then
  rclone delete --min-age "${OFFSITE_PRUNE_DAYS}d" --include "*.dump.age" --include "*.sha256" "$OFFSITE_REMOTE" \
    || fail "off-site prune failed"
  log "pruned off-site copies older than ${OFFSITE_PRUNE_DAYS} days"
fi

log "done: $sent sent, $skipped already off-site"
ping_url ""
