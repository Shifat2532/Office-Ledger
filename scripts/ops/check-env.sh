#!/usr/bin/env bash
# Office Ledger — production environment preflight. Reads the env file WITHOUT
# executing it and fails on development credentials or insecure settings.
#   scripts/ops/check-env.sh [.env.docker] [--allow-signup]
# Exit 0 = OK (warnings possible), 1 = at least one error.
set -uo pipefail

FILE=".env.docker"
ALLOW_SIGNUP_FLAG=0
for a in "$@"; do
  case "$a" in
    --allow-signup) ALLOW_SIGNUP_FLAG=1 ;;
    *) FILE="$a" ;;
  esac
done

errors=0; warnings=0
ok()   { printf '  \033[32m✔\033[0m %s\n' "$*"; }
err()  { printf '  \033[31m✘ %s\033[0m\n' "$*"; errors=$((errors + 1)); }
warn() { printf '  \033[33m! %s\033[0m\n' "$*"; warnings=$((warnings + 1)); }

echo "Checking $FILE"
[ -f "$FILE" ] || { err "$FILE not found (cp .env.docker.example .env.docker)"; exit 1; }

# Parse KEY=VALUE lines only (no shell evaluation).
declare -A E
while IFS= read -r line || [ -n "$line" ]; do
  line="${line%$'\r'}"
  [[ "$line" =~ ^[[:space:]]*(#|$) ]] && continue
  [[ "$line" =~ ^[[:space:]]*([A-Z_][A-Z0-9_]*)=(.*)$ ]] || { warn "ignored line: ${line:0:40}"; continue; }
  k="${BASH_REMATCH[1]}"; v="${BASH_REMATCH[2]}"
  v="${v%\"}"; v="${v#\"}"; v="${v%\'}"; v="${v#\'}"
  E[$k]="$v"
done < "$FILE"
get() { printf '%s' "${E[$1]:-}"; }

# File permissions: the file holds the database password.
perm="$(stat -c %a "$FILE" 2>/dev/null || stat -f %Lp "$FILE")"
if [ "${perm: -2}" = "00" ]; then ok "file permissions $perm"; else err "file permissions $perm — run: chmod 600 $FILE"; fi

# Database password.
pw="$(get POSTGRES_PASSWORD)"
lc="$(printf '%s' "$pw" | tr 'A-Z' 'a-z')"
if [ -z "$pw" ]; then err "POSTGRES_PASSWORD is empty"
elif [[ "$lc" == *change_me* || "$lc" == *changeme* || "$lc" == *example* ]]; then err "POSTGRES_PASSWORD is still the template placeholder"
elif [[ "$lc" =~ ^(ledger|postgres|password|secret|secret123|admin|office_ledger)$ ]]; then err "POSTGRES_PASSWORD is a well-known development value"
elif [ "${#pw}" -lt 24 ]; then err "POSTGRES_PASSWORD is too short (${#pw} chars, need ≥ 24; e.g. openssl rand -hex 24)"
elif [[ "$pw" =~ [@:/?#%\ ] ]]; then err "POSTGRES_PASSWORD contains characters that break the database URL (@ : / ? # % space) — use hex"
else ok "POSTGRES_PASSWORD set (${#pw} chars)"; fi

# Application role password (ledger_app, docs/DB-ROLES.md).
apw="$(get APP_DB_PASSWORD)"
alc="$(printf '%s' "$apw" | tr 'A-Z' 'a-z')"
if [ -z "$apw" ]; then err "APP_DB_PASSWORD is empty — the app's restricted database role needs its own password (openssl rand -hex 24)"
elif [[ "$alc" == *change_me* || "$alc" == *changeme* || "$alc" == *example* ]]; then err "APP_DB_PASSWORD is still the template placeholder"
elif [[ "$alc" =~ ^(ledger|ledger_app|postgres|password|secret|secret123|admin|office_ledger)$ ]]; then err "APP_DB_PASSWORD is a well-known development value"
elif [ "${#apw}" -lt 24 ]; then err "APP_DB_PASSWORD is too short (${#apw} chars, need ≥ 24)"
elif [[ "$apw" =~ [@:/?#%\ ] ]]; then err "APP_DB_PASSWORD contains characters that break the database URL — use hex"
elif [ "$apw" = "$pw" ]; then err "APP_DB_PASSWORD must differ from POSTGRES_PASSWORD (separate roles need separate secrets)"
else ok "APP_DB_PASSWORD set (${#apw} chars, differs from the owner password)"; fi

# Public origin.
origin="$(get APP_ORIGIN)"
if [[ ! "$origin" =~ ^https://[a-z0-9.-]+(:[0-9]+)?$ ]]; then err "APP_ORIGIN must be https://your.domain with no path or trailing slash (now: '${origin}')"
elif [[ "$origin" == *example.org* || "$origin" == *example.com* || "$origin" == *localhost* ]]; then err "APP_ORIGIN is still a placeholder/local address ($origin)"
else ok "APP_ORIGIN $origin"; fi

# Cookies.
cs="$(get COOKIE_SECURE)"
if [ -z "$cs" ] || [ "$cs" = "true" ]; then ok "COOKIE_SECURE true"; else err "COOKIE_SECURE must be true behind HTTPS (now: '$cs')"; fi

# Sign-up.
su="$(get ALLOW_SIGNUP)"
if [ -z "$su" ] || [ "$su" = "false" ]; then ok "ALLOW_SIGNUP off"
elif [ "$su" = "true" ] && [ "$ALLOW_SIGNUP_FLAG" = 1 ]; then warn "ALLOW_SIGNUP=true (allowed for creating the first account — turn it off right after)"
else err "ALLOW_SIGNUP='$su' — must be false in production (use --allow-signup only while creating the first account)"; fi

# Network binding: Docker-published ports bypass ufw, so the app must stay on localhost.
bind="$(get APP_BIND)"
if [ -z "$bind" ] || [ "$bind" = "127.0.0.1" ]; then ok "APP_BIND 127.0.0.1 (only Caddy can reach the app)"
else err "APP_BIND=$bind exposes the app without TLS (Docker bypasses ufw) — use 127.0.0.1"; fi

# Ranges.
ttl="$(get SESSION_TTL_DAYS)"; ttl="${ttl:-7}"
if [[ "$ttl" =~ ^[0-9]+$ ]] && [ "$ttl" -ge 1 ] && [ "$ttl" -le 30 ]; then ok "SESSION_TTL_DAYS $ttl"; else err "SESSION_TTL_DAYS must be 1–30 (now: '$ttl')"; fi
mp="$(get PDF_MAX_PAGES)"; mp="${mp:-200}"
if [[ "$mp" =~ ^[0-9]+$ ]] && [ "$mp" -ge 1 ] && [ "$mp" -le 1000 ]; then ok "PDF_MAX_PAGES $mp"; else err "PDF_MAX_PAGES must be 1–1000 (now: '$mp')"; fi
pc="$(get PDF_CONCURRENCY)"; pc="${pc:-1}"
if [[ "$pc" =~ ^[0-9]+$ ]] && [ "$pc" -ge 1 ] && [ "$pc" -le 4 ]; then ok "PDF_CONCURRENCY $pc"; else err "PDF_CONCURRENCY must be 1–4 (now: '$pc')"; fi

# Memory vs. PDF size (measured: ~2.1 GB for 200 pages, see docs/PERFORMANCE.md).
if [ -r /proc/meminfo ]; then
  memmb=$(( $(awk '/MemTotal/ {print $2}' /proc/meminfo) / 1024 ))
  if [ "$memmb" -lt 3500 ] && [ "$mp" -gt 60 ]; then warn "server has ${memmb} MB RAM: set PDF_MAX_PAGES=60 or add RAM (200 pages needs ~2.1 GB)"
  else ok "RAM ${memmb} MB for PDF_MAX_PAGES $mp"; fi
fi

# Backups.
bd="$(get BACKUP_DIR)"
if [ -z "$bd" ]; then warn "BACKUP_DIR not set — backups go to ./backups next to the code; prefer an absolute path such as /var/backups/office-ledger"
elif [[ "$bd" != /* ]]; then warn "BACKUP_DIR '$bd' is relative — prefer an absolute path outside the code directory"
else ok "BACKUP_DIR $bd"; fi

# Encrypted off-site backups (docs/DEPLOYMENT.md §11ক).
remote="$(get OFFSITE_REMOTE)"; recip="$(get BACKUP_AGE_RECIPIENT)"; cdir="$(get OFFSITE_CONFIG_DIR)"; cdir="${cdir:-/etc/office-ledger}"; rconf="$cdir/rclone.conf"
if [ -z "$remote" ] && [ -z "$recip" ]; then
  warn "off-site backup not configured (OFFSITE_REMOTE, BACKUP_AGE_RECIPIENT) — backups exist only on this server"
else
  if [[ "$recip" == *AGE-SECRET-KEY* ]]; then err "BACKUP_AGE_RECIPIENT contains a PRIVATE key — put only the public key (age1…) here and remove the private key from this server"
  else
    bad=0
    for r in ${recip//,/ }; do [[ "$r" =~ ^age1[02-9ac-hj-np-z]{58}$ ]] || { err "BACKUP_AGE_RECIPIENT: not an age public key: '${r:0:20}…'"; bad=1; }; done
    [ -z "$recip" ] && { err "BACKUP_AGE_RECIPIENT is empty (age public key, age1…)"; bad=1; }
    [ "$bad" = 0 ] && ok "BACKUP_AGE_RECIPIENT: $(echo "${recip//,/ }" | wc -w) age public key(s)"
  fi
  if [[ "$remote" == *CHANGE_ME* ]]; then err "OFFSITE_REMOTE is still the template placeholder"
  elif [[ "$remote" =~ ^[A-Za-z0-9_-]+:.+ ]]; then ok "OFFSITE_REMOTE $remote"
  else err "OFFSITE_REMOTE must look like <rclone-remote>:<bucket/path> (now: '$remote')"; fi
  if [ -d "$cdir" ]; then dp="$(stat -c %a "$cdir" 2>/dev/null || stat -f %Lp "$cdir")"; [ "${dp: -2}" = "00" ] || err "$cdir has permissions $dp — run: chmod 700 $cdir"; fi
  if [ ! -f "$rconf" ]; then err "rclone config $rconf not found (OFFSITE_CONFIG_DIR)"
  else
    rp="$(stat -c %a "$rconf" 2>/dev/null || stat -f %Lp "$rconf")"
    [ "${rp: -2}" = "00" ] && ok "rclone config $rconf ($rp)" || err "rclone config $rconf has permissions $rp — run: chmod 600 $rconf"
  fi
fi

# Things that must not be in the production env file.
for k in DATABASE_URL TEST_DATABASE_URL; do
  [ -n "$(get "$k")" ] && warn "$k is set but ignored — docker compose builds the database URL from POSTGRES_*"
done

echo
if [ "$errors" -gt 0 ]; then echo "RESULT: $errors error(s), $warnings warning(s) — fix before deploying"; exit 1; fi
echo "RESULT: OK ($warnings warning(s))"
