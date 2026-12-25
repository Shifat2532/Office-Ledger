#!/usr/bin/env bash
# Office Ledger — prove that a backup can be restored, WITHOUT touching production.
#   scripts/ops/restore-verify.sh [--env-file .env.docker] [--no-compare] BACKUP.dump
#
# 1. checks the .sha256 file
# 2. starts a throw-away PostgreSQL 16 container on an isolated (internal) Docker network
# 3. pg_restore --exit-on-error into a brand-new database there
# 4. runs scripts/check-integrity.mjs (read-only) against the restored copy
# 5. compares the restored copy with the live database: every locked (past) month
#    fingerprint must be identical, and row counts are shown side by side
# 6. removes the container, its data volume and the network (nothing is left on disk)
# Exit 0 = backup restorable and consistent; 1 = problem.
set -euo pipefail
ENV_FILE=".env.docker"; COMPARE=1; DUMP=""
while [ $# -gt 0 ]; do
  case "$1" in
    --env-file) ENV_FILE="$2"; shift ;;
    --no-compare) COMPARE=0 ;;
    *) DUMP="$1" ;;
  esac
  shift
done
source "$(dirname "$0")/_lib.sh"
[ -f "$DUMP" ] || die "usage: restore-verify.sh BACKUP.dump"
DUMP="$(cd "$(dirname "$DUMP")" && pwd)/$(basename "$DUMP")"

say "1/5 Checksum"
if [ -f "$DUMP.sha256" ]; then
  ( cd "$(dirname "$DUMP")" && sha256sum -c "$(basename "$DUMP").sha256" ) || die "checksum mismatch"
else
  echo "  ! no .sha256 next to the dump — skipping checksum"
fi

TAG="olverify-$(date +%s)-$$"
PW="$(head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n')"
# The postgres image declares a data VOLUME; give it an explicit name and always delete it,
# otherwise every run would leave a full copy of the database behind on disk.
cleanup() {
  docker rm -f -v "$TAG" >/dev/null 2>&1 || true
  docker volume rm "$TAG" >/dev/null 2>&1 || true
  docker network rm "$TAG" >/dev/null 2>&1 || true
}
trap cleanup EXIT

say "2/5 Throw-away PostgreSQL ($TAG, no ports, internal network)"
docker network create --internal "$TAG" >/dev/null
docker run -d --name "$TAG" --network "$TAG" -v "$TAG:/var/lib/postgresql/data" -e POSTGRES_PASSWORD="$PW" -e POSTGRES_USER=verify -e POSTGRES_DB=restore_verify postgres:16-alpine >/dev/null
for i in $(seq 1 60); do docker exec "$TAG" pg_isready -q -U verify -d restore_verify 2>/dev/null && break; sleep 1; done
sleep 2; docker exec "$TAG" pg_isready -q -U verify -d restore_verify || die "verification database did not start"

say "3/5 Restore"
start=$(date +%s)
docker exec -i "$TAG" pg_restore --exit-on-error --no-owner --no-acl -U verify -d restore_verify < "$DUMP" || die "pg_restore failed"
echo "  restored in $(( $(date +%s) - start ))s"

say "4/5 Integrity of the restored copy"
APP_IMAGE="office-ledger:${APP_VERSION:-current}"
docker image inspect "$APP_IMAGE" >/dev/null 2>&1 || die "image $APP_IMAGE not found"
RESTORED_JSON="$(docker run --rm --network "$TAG" -e DATABASE_URL="postgresql://verify:$PW@$TAG:5432/restore_verify?schema=public" \
  --entrypoint node "$APP_IMAGE" scripts/check-integrity.mjs --json)" || true
echo "$RESTORED_JSON" | node -e '
  let s=""; process.stdin.on("data",d=>s+=d).on("end",()=>{ const j=JSON.parse(s);
    for (const c of j.checks) console.log(`  ${c.violations? "✘":"✔"} ${c.id.padEnd(30)} ${c.violations? c.violations+" violation(s)":"OK"}`);
    console.log(`  counts ${JSON.stringify(j.counts)}`);
    console.log(`  locked-month fingerprints: ${Object.keys(j.lockedMonths).length}`);
    process.exit(j.ok?0:1); });' || die "integrity check failed on the restored copy"

if [ "$COMPARE" = 1 ]; then
  say "5/5 Compare with the live database"
  LIVE_JSON="$(compose exec -T app node scripts/check-integrity.mjs --json)" || die "could not run the integrity check on the live database (use --no-compare)"
  node -e '
    const [r,l]=[JSON.parse(process.argv[1]),JSON.parse(process.argv[2])];
    const keys=new Set([...Object.keys(r.lockedMonths),...Object.keys(l.lockedMonths)]);
    let bad=0;
    for (const k of keys) {
      if (!(k in l.lockedMonths)) continue;           // month locked after the backup? only compare months locked in both
      if (!(k in r.lockedMonths)) continue;
      if (r.lockedMonths[k]!==l.lockedMonths[k]) { bad++; console.log(`  ✘ locked month ${k} differs`); }
    }
    const both=[...keys].filter(k=>k in l.lockedMonths && k in r.lockedMonths).length;
    console.log(bad? "" : `  ✔ all ${both} locked-month fingerprints identical`);
    console.log("  table               backup     live");
    for (const t of Object.keys(l.counts)) console.log(`  ${t.padEnd(18)} ${String(r.counts[t]).padStart(8)} ${String(l.counts[t]).padStart(8)}${r.counts[t]===l.counts[t]?"":"   (changed since the backup)"}`);
    process.exit(bad?1:0);' "$RESTORED_JSON" "$LIVE_JSON" || die "locked-month history differs between backup and live database"
fi
echo; echo "✔ backup $(basename "$DUMP") is restorable and consistent"
