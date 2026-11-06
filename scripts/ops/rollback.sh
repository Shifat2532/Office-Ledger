#!/usr/bin/env bash
# Office Ledger — roll the app back to an earlier image.
#   scripts/ops/rollback.sh [--env-file .env.docker] [VERSION]     (default: the previous deploy)
#
# Safe case (the usual one): the database has no migration that the target version does
# not know. The script takes a safety backup, switches the app container to the old image
# and waits for /api/health to report that version. Data is not touched.
#
# Unsafe case: a newer release applied a migration the old version does not know. Prisma
# migrations have no "down" step, so the old code would run against a newer schema.
# The script REFUSES and explains the two options (docs/DEPLOYMENT.md §9):
#   a) fix forward (preferred), or
#   b) restore the pre-migration backup with scripts/ops/restore.sh, then roll back —
#      everything written after that backup is lost.
set -euo pipefail
ENV_FILE=".env.docker"; TARGET=""
while [ $# -gt 0 ]; do
  case "$1" in
    --env-file) ENV_FILE="$2"; shift ;;
    *) TARGET="$1" ;;
  esac
  shift
done
source "$(dirname "$0")/_lib.sh"

CURRENT="$(cat "$STATE_DIR/current" 2>/dev/null || echo unknown)"
if [ -z "$TARGET" ]; then
  # previous distinct version from the deploy history
  TARGET="$(awk '{print $3}' "$STATE_DIR/history" 2>/dev/null | grep -v "^$CURRENT$" | tail -1 || true)"
  [ -n "$TARGET" ] || die "no earlier version in $STATE_DIR/history — pass VERSION explicitly (docker images office-ledger)"
fi
say "Rollback $CURRENT → $TARGET"
docker image inspect "office-ledger:$TARGET" >/dev/null 2>&1 || die "image office-ledger:$TARGET not found (docker images office-ledger)"
docker image inspect "office-ledger-migrate:$TARGET" >/dev/null 2>&1 || die "image office-ledger-migrate:$TARGET not found"

say "Migration compatibility"
applied="$(compose exec -T db psql -U "$(db_user)" -d "$(db_name)" -Atc \
  "select migration_name from _prisma_migrations where finished_at is not null and rolled_back_at is null order by 1")"
known="$(docker run --rm --entrypoint sh "office-ledger-migrate:$TARGET" -c 'ls -1 prisma/migrations | grep -v migration_lock')"
unknown="$(comm -23 <(echo "$applied" | sort) <(echo "$known" | sort) | sed '/^$/d')"
if [ -n "$unknown" ]; then
  echo "  The database has migrations that $TARGET does not know:"
  echo "$unknown" | sed 's/^/    - /'
  cat <<EOF

✘ Refusing to roll back automatically: $TARGET would run against a newer schema.
  Options (docs/DEPLOYMENT.md §9):
    a) Fix forward: correct the problem and deploy a new version (preferred; no data loss).
    b) Restore the backup taken just before that migration and run $TARGET on it:
         ls -1 \$BACKUP_DIR/*-premigrate-*.dump        # the one from the deploy that added it
         scripts/ops/restore-verify.sh --env-file $ENV_FILE <that dump>
         scripts/ops/restore.sh --env-file $ENV_FILE --to-version $TARGET <that dump>
       Everything written after that backup (attendance, members, notes) is lost;
       the current database is kept under a new name, not deleted.
EOF
  exit 2
fi
echo "  ✔ all $(echo "$applied" | grep -c .) applied migrations are known to $TARGET"

say "Safety backup"
compose run --rm --no-deps backup manual | tail -1

say "Switch the app to $TARGET"
tag_current "$TARGET"
compose up -d --no-deps --no-build --force-recreate app

say "Health"
if wait_healthy "$TARGET"; then
  record_version "$TARGET" rollback
  echo; echo "✔ rolled back to $TARGET"
else
  compose logs --tail 40 app || true
  die "$TARGET is not healthy after the rollback"
fi
