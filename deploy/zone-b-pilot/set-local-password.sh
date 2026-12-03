#!/usr/bin/env bash
#
# Give ONE account of the pilot database a local password, so you can sign in to the pilot (SSO is off there: the Hub knows production redirect URLs only).
#
#   bash set-local-password.sh you@energi-up.com
#
# The database is a copy of production, so every account already has a password hash; people who sign in through the Hub just never use it. This writes a new hash for the one
# e-mail you name, in the PILOT database only (the name must contain "pilot"; the script refuses anything else). The password is typed at a hidden prompt, read twice, and goes to
# the bcrypt step through stdin: it is never on a command line. The hash is made by `bcryptjs` inside the pilot backend image (cost 10, like the application), so release.sh be must
# have built that image first. Needs psql, or Docker (_pg.sh).
#
# Not run by the author against a real database; the SQL is the same shape as user.controller.ts line ~755 (`UPDATE users SET password_hash`).

set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
# shellcheck source=_pg.sh
. "$HERE/_pg.sh"

EMAIL="${1:-}"
[[ "$EMAIL" == *@*.* ]] || { echo "usage: bash set-local-password.sh <email of an existing account>"; exit 2; }

PILOT_DIR="${KLIP_PILOT_DIR:-/opt/klip-pilot}"
SETTINGS="$PILOT_DIR/pilot.env"
[[ -f "$SETTINGS" ]] || { echo "missing $SETTINGS"; exit 2; }
val() { grep -E "^$1=" "$SETTINGS" | tail -1 | sed -E "s/^$1=//; s/[[:space:]]+#.*$//; s/^[\"']//; s/[\"']$//" || true; }
T_HOST="$(val DB_HOST)"; T_PORT="$(val DB_PORT)"; T_PORT="${T_PORT:-5432}"; T_NAME="$(val DB_NAME)"; T_USER="$(val DB_USER)"; T_PASS="$(val DB_PASSWORD)"
PG_CLIENT_TAG="${PG_CLIENT_TAG:-$(val PG_CLIENT_TAG)}"; PG_CLIENT_TAG="${PG_CLIENT_TAG:-17-alpine}"; export PG_CLIENT_TAG

[[ "$T_NAME" == *pilot* ]] || { echo "REFUSED: database '$T_NAME' does not contain 'pilot'"; exit 1; }
case "$T_HOST" in pgm-d9jn3khh0b3907w4*) echo "REFUSED: that is the production RDS instance"; exit 1 ;; esac
docker image inspect klip-pilot-backend:current >/dev/null 2>&1 || { echo "the image klip-pilot-backend:current does not exist yet: run release.sh be <branch> first"; exit 1; }

read -r -s -p "new local password for $EMAIL (12+ characters, not echoed): " PW1; echo
read -r -s -p "again: " PW2; echo
[[ "$PW1" == "$PW2" ]] || { echo "the two entries differ"; exit 1; }
[[ "${#PW1}" -ge 12 ]] || { echo "use at least 12 characters"; exit 1; }

HASH="$(printf '%s' "$PW1" | docker run --rm -i --network none --entrypoint node klip-pilot-backend:current -e "
let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{process.stdout.write(require('bcryptjs').hashSync(s,10));});")"
unset PW1 PW2
[[ "$HASH" == \$2* ]] || { echo "could not make the hash (is bcryptjs in the image?)"; exit 1; }

# psql substitutes :'e' and :'h' (properly quoted) only in a script read from stdin, not in -c.
UPDATED="$(printf '%s\n' "UPDATE users SET password_hash = :'h' WHERE LOWER(email) = LOWER(:'e') AND is_active = true RETURNING username;" \
  | PG_STDIN=1 PGPASSWORD="$T_PASS" pg_tool psql -h "$T_HOST" -p "$T_PORT" -U "$T_USER" -d "$T_NAME" -v ON_ERROR_STOP=1 -v "h=$HASH" -v "e=$EMAIL" -Atq)"
[[ -n "$UPDATED" ]] || { echo "no active account with the e-mail $EMAIL in $T_NAME. Nothing changed."; exit 1; }
echo "OK: '$UPDATED' can now sign in to the pilot with e-mail and the password you typed."
