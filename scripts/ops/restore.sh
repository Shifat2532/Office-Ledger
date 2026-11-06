#!/usr/bin/env bash
# Office Ledger — disaster recovery: replace the live database with a backup.
#   scripts/ops/restore.sh [--env-file .env.docker] [--yes] [--to-version VERSION] BACKUP.dump
#
# --to-version: run the app (and its migrations) of that version after the restore —
# used to undo a release whose migration must be reverted: restore the pre-migration
# backup with --to-version <the version before that release>. Default: the current version.
#
# Never deletes anything: the current database is RENAMED to
# <db>_before_restore_<timestamp> and kept until you drop it yourself after checking.
# Steps: confirm → checksum → safety backup of the current state → stop app →
# rename current DB → create empty DB → pg_restore → migrations (if the backup is
# older) → start app → /api/health. Verify the backup first with restore-verify.sh.
set -euo pipefail
ENV_FILE=".env.docker"; YES=0; DUMP=""; TO=""
while [ $# -gt 0 ]; do
  case "$1" in
    --env-file) ENV_FILE="$2"; shift ;;
    --yes) YES=1 ;;
    --to-version) TO="$2"; shift ;;
    *) DUMP="$1" ;;
  esac
  shift
done
source "$(dirname "$0")/_lib.sh"
[ -f "$DUMP" ] || die "usage: restore.sh [--to-version VERSION] BACKUP.dump"
TO="${TO:-$(cat "$STATE_DIR/current" 2>/dev/null || true)}"
[ -n "$TO" ] || die "unknown current version — pass --to-version"
for i in office-ledger office-ledger-migrate; do docker image inspect "$i:$TO" >/dev/null 2>&1 || die "image $i:$TO not found"; done
DB="$(db_name)"; U="$(db_user)"
TS="$(date -u +%Y%m%dT%H%M%SZ)"
OLD="${DB}_before_restore_${TS}"
psqlc() { compose exec -T db psql -v ON_ERROR_STOP=1 -U "$U" -d postgres -Atc "$1"; }

say "Restore $(basename "$DUMP") into database '$DB'"
echo "  The current database will be kept as '$OLD' (not deleted)."
echo "  Afterwards the app runs version $TO."
if [ "$YES" != 1 ]; then
  read -r -p "  Type the database name ($DB) to continue: " answer
  [ "$answer" = "$DB" ] || die "aborted"
fi

say "1/7 Checksum"
if [ -f "$DUMP.sha256" ]; then ( cd "$(dirname "$DUMP")" && sha256sum -c "$(basename "$DUMP").sha256" ) || die "checksum mismatch"
else echo "  ! no .sha256 file — continuing"; fi

say "2/7 Safety backup of the current state"
compose run --rm --no-deps backup manual | tail -1

say "3/7 Stop the app"
compose stop app

say "4/7 Keep the current database as $OLD"
psqlc "select pg_terminate_backend(pid) from pg_stat_activity where datname = '$DB' and pid <> pg_backend_pid()" >/dev/null
psqlc "alter database \"$DB\" rename to \"$OLD\""
psqlc "create database \"$DB\" owner \"$U\""

say "5/7 pg_restore"
# --no-acl: privileges are re-created by db-roles below (works even on a new server where
# the ledger_app role does not exist yet).
if ! compose exec -T db pg_restore --exit-on-error --no-owner --no-acl --role="$U" -U "$U" -d "$DB" < "$DUMP"; then
  echo "  pg_restore failed — putting the previous database back"
  psqlc "drop database \"$DB\""
  psqlc "alter database \"$OLD\" rename to \"$DB\""
  compose start app
  die "restore failed; the previous database is active again"
fi

say "6/7 Migrations of $TO (brings an older backup up to that schema) and start $TO"
APP_VERSION="$TO" compose run --rm db-roles || die "migration or role setup after restore failed (previous database kept as $OLD)"
tag_current "$TO"
compose up -d --no-build --no-deps --force-recreate app

say "7/7 Health"
wait_healthy "$TO" || die "app not healthy after the restore (previous database kept as $OLD)"
record_version "$TO" "restore($(basename "$DUMP"))"
compose exec -T app node scripts/check-integrity.mjs | tail -3
cat <<EOF

✔ restored. The previous database is still available as '$OLD'.
  After you have checked the application, remove it with:
    docker compose --env-file $ENV_FILE exec db psql -U $U -d postgres -c 'drop database "$OLD"'
EOF
