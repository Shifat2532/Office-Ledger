# Shared helpers for scripts/ops/*.sh (sourced, not executed).
# Expects ENV_FILE to be set by the caller; runs from the repository root.

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT"
STATE_DIR="$ROOT/.deploy"
PROJECT_ARGS=()
[ -n "${COMPOSE_PROJECT:-}" ] && PROJECT_ARGS=(-p "$COMPOSE_PROJECT")

compose() { docker compose "${PROJECT_ARGS[@]}" --env-file "$ENV_FILE" "$@"; }

say()  { printf '\n\033[1m== %s\033[0m\n' "$*"; }
die()  { printf '\033[31m✘ %s\033[0m\n' "$*" >&2; exit 1; }

# Reads one KEY from the env file without executing it.
envval() { grep -E "^$1=" "$ENV_FILE" | tail -1 | cut -d= -f2- | sed -e 's/^"//' -e 's/"$//' -e "s/^'//" -e "s/'$//"; }

app_port() { local p; p="$(envval APP_PORT)"; echo "${p:-3000}"; }
db_name()  { local d; d="$(envval POSTGRES_DB)"; echo "${d:-office_ledger}"; }
db_user()  { local u; u="$(envval POSTGRES_USER)"; echo "${u:-ledger}"; }

# Waits until the app container is healthy and /api/health reports the expected version.
wait_healthy() {
  local want="$1" cid status body i
  cid="$(compose ps -q app)"; [ -n "$cid" ] || die "app container not running"
  for i in $(seq 1 60); do
    status="$(docker inspect -f '{{.State.Health.Status}}' "$cid" 2>/dev/null || echo unknown)"
    if [ "$status" = "healthy" ]; then
      body="$(curl -fsS "http://127.0.0.1:$(app_port)/api/health" || true)"
      echo "  /api/health → $body"
      [[ "$body" == *"\"status\":\"ok\""* ]] || return 1
      [[ "$body" == *"\"version\":\"$want\""* ]] || { echo "  running version is not $want"; return 1; }
      return 0
    fi
    [ "$status" = "unhealthy" ] && return 1
    sleep 3
  done
  return 1
}

record_version() {
  mkdir -p "$STATE_DIR"
  local prev; prev="$(cat "$STATE_DIR/current" 2>/dev/null || echo none)"
  echo "$1" > "$STATE_DIR/current"
  echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) $2 $1 (previous: $prev)" >> "$STATE_DIR/history"
}

# Points the "current" tags (used by plain `docker compose` commands) at a version.
tag_current() {
  docker tag "office-ledger:$1" office-ledger:current
  docker tag "office-ledger-migrate:$1" office-ledger-migrate:current
  # off-site backup tools (age + rclone); absent for versions built before it existed
  if docker image inspect "office-ledger-ops:$1" >/dev/null 2>&1; then docker tag "office-ledger-ops:$1" office-ledger-ops:current; fi
}

# The code directory is usually owned by a deploy user while these scripts run as root;
# git ≥ 2.35 then refuses ("dubious ownership"). Trust exactly this repository for our calls.
git() { command git -c safe.directory="$ROOT" "$@"; }
