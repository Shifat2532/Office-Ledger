#!/usr/bin/env bash
# Office Ledger — restore drill from the ENCRYPTED OFF-SITE copy (docs/DEPLOYMENT.md §11ক).
#   sudo scripts/ops/offsite-restore-drill.sh --identity /path/to/office-ledger-backup.key [--env-file .env.docker] [latest|NAME.dump]
#
# Downloads the newest (or named) off-site backup, verifies the encrypted object, decrypts
# it with your age PRIVATE key, checks it equals the original dump, then runs
# restore-verify.sh: restore into a throw-away database, integrity check, locked-month
# fingerprints compared with the live database. Production is not touched. The decrypted
# file lives in a private temporary directory that is deleted at the end.
# Bring the key only for the drill (e.g. scp it in, run, delete it) — never leave it on the server.
set -euo pipefail
ENV_FILE=".env.docker"; KEY=""; WANT="latest"
while [ $# -gt 0 ]; do
  case "$1" in
    --env-file) ENV_FILE="$2"; shift ;;
    --identity) KEY="$2"; shift ;;
    *) WANT="$1" ;;
  esac
  shift
done
source "$(dirname "$0")/_lib.sh"
[ -n "$KEY" ] && [ -f "$KEY" ] || die "usage: offsite-restore-drill.sh --identity KEYFILE [latest|NAME.dump]"
KEY="$(cd "$(dirname "$KEY")" && pwd)/$(basename "$KEY")"

TMP="$(mktemp -d)"; chmod 700 "$TMP"
trap 'rm -rf "$TMP"' EXIT

say "1/2 Download, verify and decrypt the off-site copy ($WANT)"
NAME="$(compose run --rm --no-deps -T --entrypoint sh -v "$KEY:/key:ro" -v "$TMP:/out" offsite /ops/offsite-fetch.sh "$WANT" | tail -1)"
[ -f "$TMP/$NAME" ] || die "download/decryption failed"

say "2/2 Restore into a throw-away database and compare with the live one"
"$ROOT/scripts/ops/restore-verify.sh" --env-file "$ENV_FILE" "$TMP/$NAME"
echo; echo "✔ off-site backup $NAME can be recovered with this key"
