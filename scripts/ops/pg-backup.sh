#!/bin/sh
# Office Ledger — PostgreSQL backup. Runs INSIDE a postgres:16 container (same pg_dump
# major version as the server) via docker compose:
#   docker compose --env-file .env.docker run --rm backup               # scheduled (cron)
#   (the backup-pre-migrate service runs it automatically before every migration)
#
# Writes /backups/<db>-<class>-<UTC timestamp>.dump (pg_dump custom format) plus a
# .sha256 file. A dump only gets its final name after it has been verified (readable
# table of contents, and on an initialised database the core tables are present).
# Files are 0600 and the directory 0700. Retention is by count per class.
set -eu

KIND="${1:-scheduled}"
: "${PGHOST:?}" "${PGUSER:?}" "${PGDATABASE:?}" "${PGPASSWORD:?}"
DIR="${BACKUP_PATH:-/backups}"
KEEP_DAILY="${BACKUP_KEEP_DAILY:-14}"
KEEP_WEEKLY="${BACKUP_KEEP_WEEKLY:-8}"
KEEP_MONTHLY="${BACKUP_KEEP_MONTHLY:-12}"
KEEP_PREMIGRATE="${BACKUP_KEEP_PREMIGRATE:-10}"

umask 077
mkdir -p "$DIR"
chmod 700 "$DIR"

log() { echo "[backup $(date -u +%Y-%m-%dT%H:%M:%SZ)] $*"; }

case "$KIND" in
  pre-migrate) CLASS=premigrate ;;
  scheduled)
    if [ "$(date -u +%d)" = "01" ]; then CLASS=monthly
    elif [ "$(date -u +%u)" = "7" ]; then CLASS=weekly
    else CLASS=daily; fi ;;
  manual) CLASS=manual ;;
  *) echo "usage: pg-backup.sh pre-migrate|scheduled|manual" >&2; exit 2 ;;
esac

# Wait for the server (the db container may still be starting).
i=0
until pg_isready -q; do
  i=$((i + 1)); [ "$i" -ge 30 ] && { log "database not reachable"; exit 1; }
  sleep 2
done

TS="$(date -u +%Y%m%dT%H%M%SZ)"
FILE="$DIR/${PGDATABASE}-${CLASS}-${TS}.dump"
TMP="$FILE.partial"
trap 'rm -f "$TMP"' EXIT

log "dumping $PGDATABASE ($CLASS)"
pg_dump --format=custom --compress=6 --file="$TMP"

# Verify before accepting the file.
TOC="$(pg_restore --list "$TMP")" || { log "verification failed: unreadable dump"; exit 1; }
INITIALISED="$(psql -Atqc "select to_regclass('public._prisma_migrations') is not null" || echo f)"
if [ "$INITIALISED" = "t" ]; then
  for t in accounts users org_units org_unit_closure persons members member_assignments programmes programme_sessions attendance attendance_events notes audit_logs _prisma_migrations; do
    echo "$TOC" | grep -q "TABLE DATA public $t " || { log "verification failed: table $t missing from dump"; exit 1; }
  done
fi
mv "$TMP" "$FILE"
trap - EXIT
( cd "$DIR" && sha256sum "$(basename "$FILE")" > "$(basename "$FILE").sha256" )
chmod 600 "$FILE" "$FILE.sha256"
log "ok $(basename "$FILE") $(du -h "$FILE" | cut -f1)"

# Retention: keep the newest N of each class (manual backups are never pruned).
prune() {
  class="$1"; keep="$2"
  ls -1 "$DIR"/"${PGDATABASE}-${class}-"*.dump 2>/dev/null | sort -r | tail -n +"$((keep + 1))" | while read -r old; do
    rm -f "$old" "$old.sha256"
    log "pruned $(basename "$old")"
  done
}
prune daily "$KEEP_DAILY"
prune weekly "$KEEP_WEEKLY"
prune monthly "$KEEP_MONTHLY"
prune premigrate "$KEEP_PREMIGRATE"
