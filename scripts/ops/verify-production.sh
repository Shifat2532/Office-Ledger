#!/usr/bin/env bash
# Office Ledger — read-only production verification. Run ON THE VPS after deploying and
# whenever you want proof that the installation is still sound:
#   sudo scripts/ops/verify-production.sh [--env-file .env.docker]
# Changes nothing. Prints PASS / WARN / FAIL per item; exit 1 if anything FAILs.
set -uo pipefail
ENV_FILE=".env.docker"
while [ $# -gt 0 ]; do case "$1" in --env-file) ENV_FILE="$2"; shift ;; esac; shift; done
source "$(dirname "$0")/_lib.sh"
set +e

fails=0; warns=0
pass() { printf '  \033[32mPASS\033[0m %s\n' "$*"; }
warn() { printf '  \033[33mWARN\033[0m %s\n' "$*"; warns=$((warns + 1)); }
fail() { printf '  \033[31mFAIL\033[0m %s\n' "$*"; fails=$((fails + 1)); }
section() { printf '\n\033[1m%s\033[0m\n' "$*"; }
have() { command -v "$1" >/dev/null 2>&1; }

ORIGIN="$(envval APP_ORIGIN)"; DOMAIN="${ORIGIN#https://}"; PORT="$(app_port)"; DB="$(db_name)"; U="$(db_user)"
BACKUP_DIR="$(envval BACKUP_DIR)"; BACKUP_DIR="${BACKUP_DIR:-$ROOT/backups}"

section "Server"
if [ -r /etc/os-release ]; then . /etc/os-release; [[ "${ID:-}" == ubuntu && "${VERSION_ID:-}" =~ ^(22|24|26)\.04$ ]] && pass "OS $PRETTY_NAME" || warn "OS ${PRETTY_NAME:-unknown} (guide is written for Ubuntu 22.04/24.04 LTS)"; fi
dv="$(docker version --format '{{.Server.Version}}' 2>/dev/null)"; [ -n "$dv" ] && pass "Docker $dv" || fail "Docker not running"
cv="$(docker compose version --short 2>/dev/null)"
if [ -n "$cv" ] && [ "$(printf '%s\n2.20.0\n' "$cv" | sort -V | head -1)" = "2.20.0" ]; then pass "Docker Compose $cv"; else fail "Docker Compose ≥ 2.20 required (found: ${cv:-none})"; fi
memmb=$(( $(awk '/MemTotal/ {print $2}' /proc/meminfo) / 1024 )); swapmb=$(( $(awk '/SwapTotal/ {print $2}' /proc/meminfo) / 1024 ))
[ "$swapmb" -ge 1000 ] && pass "RAM ${memmb} MB, swap ${swapmb} MB" || warn "RAM ${memmb} MB, swap ${swapmb} MB (add ≥ 2 GB swap, §৩)"
du_pct="$(df --output=pcent / | tail -1 | tr -dc 0-9)"; [ "$du_pct" -lt 80 ] && pass "disk / ${du_pct}% used" || fail "disk / ${du_pct}% used (≥ 80 %: docker builder prune -f, remove old images, §১৬)"
if have timedatectl; then [ "$(timedatectl show -p NTPSynchronized --value 2>/dev/null)" = yes ] && pass "clock synchronised (NTP)" || warn "clock not NTP-synchronised"; fi
if have systemctl; then systemctl is-enabled unattended-upgrades >/dev/null 2>&1 && pass "unattended-upgrades enabled" || warn "unattended-upgrades not enabled (§৩)"; fi
if have sshd; then
  sshc="$(sshd -T 2>/dev/null)"
  echo "$sshc" | grep -qx 'passwordauthentication no' && pass "SSH: password login disabled" || fail "SSH: PasswordAuthentication is not 'no' (§৩)"
  echo "$sshc" | grep -qx 'permitrootlogin no' && pass "SSH: root login disabled" || warn "SSH: PermitRootLogin is not 'no' (§৩)"
else warn "sshd not found — cannot check SSH settings"; fi

section "Firewall and exposed ports"
if have ufw; then
  st="$(ufw status 2>/dev/null)"
  if echo "$st" | grep -q "Status: active"; then
    extra="$(echo "$st" | awk '/ALLOW/ {print $1}' | grep -vE '^(22|22/tcp|OpenSSH|80|80/tcp|443|443/tcp)(\(v6\))?$' | sort -u | tr '\n' ' ')"
    [ -z "$extra" ] && pass "ufw active; only SSH, 80, 443 allowed" || fail "ufw allows more than SSH/80/443: $extra"
  else fail "ufw is not active (§৪)"; fi
else fail "ufw not installed (§৪)"; fi
if have ss; then
  listen="$(ss -Htln 2>/dev/null | awk '{print $4}')"
  echo "$listen" | grep -Eq "^(0\.0\.0\.0|\[::\]|\*):$PORT$" && fail "app port $PORT is listening on all interfaces (APP_BIND must be 127.0.0.1)" || pass "app port $PORT not exposed (localhost only)"
  echo "$listen" | grep -Eq ":5432$" && fail "PostgreSQL port 5432 is open on the host" || pass "PostgreSQL not published on the host"
else fail "ss (iproute2) not available — cannot check listening ports"; fi

section "Containers and database role"
for s in db app; do
  cid="$(compose ps -q "$s" 2>/dev/null)"; h="$( [ -n "$cid" ] && docker inspect -f '{{.State.Health.Status}}' "$cid" 2>/dev/null)"
  [ "$h" = healthy ] && pass "$s container healthy" || fail "$s container is '${h:-not running}'"
done
users="$(compose exec -T db psql -U "$U" -d "$DB" -Atc "select string_agg(distinct usename, ',') from pg_stat_activity where datname = current_database() and usename <> current_user" 2>/dev/null)"
[[ "$users" == *ledger_app* ]] && pass "app connects as the restricted role ledger_app" || fail "app is not connected as ledger_app (connections: ${users:-none})"
su="$(compose exec -T db psql -U "$U" -d "$DB" -Atc "select rolsuper from pg_roles where rolname='ledger_app'" 2>/dev/null)"
[ "$su" = f ] && pass "ledger_app is not a superuser" || fail "ledger_app role missing or superuser"
integ="$(compose exec -T app node scripts/check-integrity.mjs 2>/dev/null | tail -1)"
[ "$integ" = "RESULT: OK" ] && pass "data integrity check OK" || fail "integrity check: ${integ:-did not run}"

section "Public HTTPS ($DOMAIN)"
if [ -z "$DOMAIN" ] || [ "$DOMAIN" = "$ORIGIN" ]; then fail "APP_ORIGIN is not https://… in $ENV_FILE"
else
  h="$(curl -fsS -m 15 "https://$DOMAIN/api/health" 2>&1)"
  [[ "$h" == *'"status":"ok"'* ]] && pass "https://$DOMAIN/api/health ok (valid certificate)" || fail "https://$DOMAIN/api/health: ${h:0:120}"
  ver="$(echo "$h" | grep -o '"version":"[^"]*"' | cut -d'"' -f4)"; cur="$(cat "$STATE_DIR/current" 2>/dev/null)"
  [ -n "$cur" ] && [ "$ver" = "$cur" ] && pass "running version $ver = last deploy" || warn "running version '$ver', last deploy '${cur:-unknown}'"
  hdr="$(curl -sSI -m 15 "https://$DOMAIN/login" 2>/dev/null)"
  echo "$hdr" | grep -qi '^strict-transport-security:' && pass "HSTS header present" || fail "HSTS header missing (Caddyfile)"
  echo "$hdr" | grep -qi '^content-security-policy:' && pass "CSP header present" || fail "CSP header missing"
  red="$(curl -s -o /dev/null -m 15 -w '%{http_code} %{redirect_url}' "http://$DOMAIN/login")"
  [[ "$red" =~ ^30[178]\ https:// ]] && pass "http → https redirect" || fail "http is not redirected to https ($red)"
  if have openssl; then
    end="$(echo | openssl s_client -servername "$DOMAIN" -connect "$DOMAIN:443" 2>/dev/null | openssl x509 -noout -enddate 2>/dev/null | cut -d= -f2)"
    if [ -n "$end" ]; then days=$(( ( $(date -d "$end" +%s) - $(date +%s) ) / 86400 )); # Caddy renews automatically (Let's Encrypt certificates are getting shorter-lived),
    # so only a certificate about to expire means renewal is broken.
    if [ "$days" -ge 7 ]; then pass "certificate valid for $days more days"; elif [ "$days" -ge 2 ]; then warn "certificate expires in $days days — check: journalctl -u caddy"; else fail "certificate expires in $days days — renewal is failing (journalctl -u caddy)"; fi; fi
  fi
  sc="$(curl -s -o /dev/null -m 15 -w '%{http_code}' -H "origin: https://$DOMAIN" -H 'content-type: application/json' -d '{}' "https://$DOMAIN/api/auth/signup")"
  [ "$sc" = 403 ] && pass "public sign-up closed (403)" || fail "public sign-up answers $sc (set ALLOW_SIGNUP=false, §৯)"
fi

section "Backups"
[ -f /etc/cron.d/office-ledger ] && pass "cron installed (/etc/cron.d/office-ledger)" || fail "backup cron not installed (§১১)"
[ -f /etc/logrotate.d/office-ledger ] && pass "logrotate installed" || warn "logrotate for backup logs not installed (§১১)"
if [ -d "$BACKUP_DIR" ]; then
  bp="$(stat -c %a "$BACKUP_DIR")"; [ "$bp" = 700 ] && pass "backup dir $BACKUP_DIR (700)" || fail "backup dir $BACKUP_DIR has permissions $bp (chmod 700)"
  newest="$(ls -1t "$BACKUP_DIR"/*.dump 2>/dev/null | head -1)"
  if [ -n "$newest" ]; then ageh=$(( ( $(date +%s) - $(stat -c %Y "$newest") ) / 3600 )); [ "$ageh" -le 26 ] && pass "newest local backup ${ageh} h old ($(basename "$newest"))" || fail "newest local backup is ${ageh} h old"
  else fail "no local backups in $BACKUP_DIR"; fi
else fail "backup dir $BACKUP_DIR missing"; fi
if [ -n "$(envval OFFSITE_REMOTE)" ]; then
  out="$(compose run --rm --no-deps -T --entrypoint sh offsite /ops/offsite-status.sh 2>&1)"; rc=$?
  echo "$out" | sed 's/^/       /' | grep -E "newest|pending|off-site:"
  [ "$rc" = 0 ] && pass "encrypted off-site backups current" || fail "off-site backups not current (see above)"
  cdir="$(envval OFFSITE_CONFIG_DIR)"; cdir="${cdir:-/etc/office-ledger}"
  grep -rqs 'AGE-SECRET-KEY' "$ENV_FILE" "$cdir" 2>/dev/null && fail "an age PRIVATE key is stored on this server — remove it" || pass "no age private key in $ENV_FILE or $cdir"
else fail "off-site backup not configured (OFFSITE_REMOTE, §১১ক)"; fi

echo
if [ "$fails" -gt 0 ]; then echo "RESULT: $fails FAIL, $warns WARN"; exit 1; fi
echo "RESULT: OK ($warns WARN)"
