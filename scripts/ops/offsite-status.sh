#!/bin/sh
# Office Ledger — is the off-site copy current? No private key needed (safe on the server).
# Runs INSIDE the "offsite" service:
#   docker compose --env-file .env.docker run --rm --entrypoint sh offsite /ops/offsite-status.sh
# Exit 1 if the newest off-site backup is older than OFFSITE_MAX_AGE_HOURS (default 26)
# or local backups are still waiting to be sent.
set -eu
export RCLONE_CONFIG=/config/rclone.conf
DIR="${BACKUP_PATH:-/backups}"
MAX="${OFFSITE_MAX_AGE_HOURS:-26}"
: "${OFFSITE_REMOTE:?OFFSITE_REMOTE is not set}"

LIST="$(rclone lsf -R --files-only --format tp --separator '|' --include '*.dump.age' "$OFFSITE_REMOTE")" || { echo "✘ cannot list $OFFSITE_REMOTE"; exit 1; }
count="$(printf '%s\n' "$LIST" | grep -c . || true)"
[ "$count" -gt 0 ] || { echo "✘ no encrypted backups found at $OFFSITE_REMOTE"; exit 1; }
newest="$(printf '%s\n' "$LIST" | sort | tail -1)"
newest_time="${newest%%|*}"; newest_path="${newest#*|}"
age_h=$(( ( $(date -u +%s) - $(date -u -d "$newest_time" +%s) ) / 3600 ))

pending=0
for f in $(ls -1 "$DIR"/*.dump 2>/dev/null); do
  grep -qxF "$(basename "$f")" "$DIR/.offsite/sent.list" 2>/dev/null || pending=$((pending + 1))
done

echo "off-site: $count encrypted backups at $OFFSITE_REMOTE"
echo "newest:   $newest_path ($newest_time UTC, ${age_h} h ago)"
echo "pending:  $pending local backup(s) not yet sent"
status=0
[ "$age_h" -le "$MAX" ] || { echo "✘ newest off-site backup is older than $MAX h"; status=1; }
[ "$pending" -eq 0 ] || { echo "✘ local backups are waiting to be sent"; status=1; }
[ "$status" -eq 0 ] && echo "✔ off-site backups are current"
exit "$status"
