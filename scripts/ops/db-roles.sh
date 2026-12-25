#!/bin/sh
# Office Ledger — create/refresh the least-privilege application role "ledger_app".
# Runs INSIDE a postgres:16 container as the database OWNER (docker compose service
# "db-roles", started after every migration). See docs/DB-ROLES.md.
set -eu
: "${PGHOST:?}" "${PGUSER:?}" "${PGDATABASE:?}" "${PGPASSWORD:?}"
: "${APP_DB_PASSWORD:?set APP_DB_PASSWORD (openssl rand -hex 24)}"
[ "${#APP_DB_PASSWORD}" -ge 24 ] || { echo "APP_DB_PASSWORD must be at least 24 characters" >&2; exit 1; }
[ "$APP_DB_PASSWORD" != "$PGPASSWORD" ] || { echo "APP_DB_PASSWORD must differ from POSTGRES_PASSWORD" >&2; exit 1; }
i=0
until pg_isready -q; do i=$((i + 1)); [ "$i" -ge 30 ] && { echo "database not reachable" >&2; exit 1; }; sleep 2; done
psql -X -q -v ON_ERROR_STOP=1 -f /ops/db-roles.sql
echo "[db-roles] ledger_app privileges applied to $PGDATABASE"
