#!/usr/bin/env bash
# Office Ledger — deploy the checked-out commit.
#   scripts/ops/deploy.sh [--env-file .env.docker] [--allow-signup] [--allow-dirty] [--skip-build]
# --skip-build uses images office-ledger:<commit> built elsewhere (e.g. CI) instead of building here.
# Steps: env preflight → build images tagged with the git commit → verified
# pre-migration backup → migrations (old app still running) → switch the app → wait for
# /api/health with the new version. If the backup or a migration fails, the running app
# is left untouched. On failure nothing is rolled back automatically; the script prints the
# exact rollback command (images of earlier versions are kept).
set -euo pipefail
ENV_FILE=".env.docker"; ALLOW_SIGNUP=""; ALLOW_DIRTY=0; SKIP_BUILD=0
while [ $# -gt 0 ]; do
  case "$1" in
    --env-file) ENV_FILE="$2"; shift ;;
    --allow-signup) ALLOW_SIGNUP="--allow-signup" ;;
    --allow-dirty) ALLOW_DIRTY=1 ;;
    --skip-build) SKIP_BUILD=1 ;;
    *) echo "unknown option $1" >&2; exit 2 ;;
  esac
  shift
done
source "$(dirname "$0")/_lib.sh"

say "1/5 Environment preflight"
"$ROOT/scripts/ops/check-env.sh" "$ENV_FILE" $ALLOW_SIGNUP || die "fix the environment file first"

say "2/5 Version"
if [ -n "$(git status --porcelain --untracked-files=no)" ] && [ "$ALLOW_DIRTY" = 0 ]; then
  die "uncommitted changes in the code — commit/stash them (or --allow-dirty) so the version matches the code"
fi
VERSION="$(git rev-parse --short=12 HEAD)"
PREV="$(cat "$STATE_DIR/current" 2>/dev/null || echo none)"
echo "  deploying $VERSION (currently running: $PREV)"
export APP_VERSION="$VERSION"

say "3/5 Images office-ledger:$VERSION"
if [ "$SKIP_BUILD" = 1 ]; then
  for i in office-ledger office-ledger-migrate office-ledger-ops; do docker image inspect "$i:$VERSION" >/dev/null 2>&1 || die "--skip-build: image $i:$VERSION not found"; done
  echo "  using pre-built images"
else
  compose --profile tools build migrate app offsite
fi

say "4/5 Verified backup → migrations of $VERSION → app role privileges (the running app keeps serving)"
compose up -d --no-build db
# db-roles depends on migrate, which depends on backup-pre-migrate: one call runs all three.
if ! compose run --rm db-roles; then
  compose logs --tail 20 backup-pre-migrate || true
  die "backup, migration or role setup failed — the app was NOT switched; $PREV is still running. If a migration failed, see docs/DEPLOYMENT.md §14 (prisma migrate resolve), fix it and deploy again."
fi
compose logs --no-log-prefix backup-pre-migrate | tail -2

say "4b/5 Switch the app to $VERSION"
# Only now does "current" move. Every later compose command (and the plain
# `docker compose …` commands an operator types) uses that tag, so nothing changes by accident.
tag_current "$VERSION"
unset APP_VERSION
compose up -d --no-build --no-deps --force-recreate app

say "5/5 Health"
if wait_healthy "$VERSION"; then
  record_version "$VERSION" deploy
  echo
  echo "✔ deployed $VERSION"
else
  compose logs --tail 40 app || true
  echo
  echo "✘ $VERSION is not healthy."
  [ "$PREV" != none ] && echo "  Roll back with: scripts/ops/rollback.sh --env-file $ENV_FILE $PREV   (see docs/DEPLOYMENT.md §9 if this release added a migration)"
  exit 1
fi
