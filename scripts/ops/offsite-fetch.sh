#!/bin/sh
# Office Ledger — download + verify + decrypt one off-site backup (used by
# offsite-restore-drill.sh). Runs INSIDE the "offsite" service with the age PRIVATE key
# mounted read-only at /key and an empty output directory at /out.
#   sh /ops/offsite-fetch.sh [latest | <name>.dump]
# Prints the decrypted file name on the last line.
set -eu
export RCLONE_CONFIG=/config/rclone.conf
: "${OFFSITE_REMOTE:?OFFSITE_REMOTE is not set}"
[ -f /key ] || { echo "age identity (private key) not mounted at /key" >&2; exit 1; }
WANT="${1:-latest}"

# Path of the wanted object, "<class>/<name>.dump.age"; latest = newest timestamp in the name.
if [ "$WANT" = latest ]; then
  path="$(rclone lsf -R --files-only --include '*.dump.age' "$OFFSITE_REMOTE" \
    | awk -F/ '{ n=$NF; t=n; sub(/^.*-/, "", t); print t "|" $0 }' | sort | tail -1 | cut -d'|' -f2)"
else
  path="$(rclone lsf -R --files-only --include "$WANT.age" "$OFFSITE_REMOTE" | head -1)"
fi
[ -n "$path" ] || { echo "no matching off-site backup ($WANT)" >&2; exit 1; }
name="$(basename "$path" .age)"
echo "fetching $path" >&2

rclone copyto --retries 3 "$OFFSITE_REMOTE/$path" "/out/$name.age"
rclone copyto --retries 3 "$OFFSITE_REMOTE/$path.sha256" "/out/$name.age.sha256"
( cd /out && sha256sum -c --quiet "$name.age.sha256" ) || { echo "✘ encrypted copy damaged (sha256 mismatch)" >&2; exit 1; }
echo "✔ encrypted copy intact (sha256)" >&2

age -d -i /key -o "/out/$name" "/out/$name.age" || { echo "✘ decryption failed (wrong key or tampered file)" >&2; exit 1; }
echo "✔ decrypted (age authenticates the content)" >&2
rm -f "/out/$name.age" "/out/$name.age.sha256"

# End-to-end: the decrypted dump must equal the original local dump.
if rclone copyto "$OFFSITE_REMOTE/${path%.age}.sha256" "/out/$name.sha256" 2>/dev/null; then
  ( cd /out && sha256sum -c --quiet "$name.sha256" ) || { echo "✘ decrypted dump differs from the original" >&2; exit 1; }
  echo "✔ identical to the original backup (sha256 of the plaintext dump)" >&2
fi
echo "$name"
