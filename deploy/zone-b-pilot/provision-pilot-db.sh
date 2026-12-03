#!/usr/bin/env bash
#
# Create the pilot's OWN database and user on the staging RDS, without waiting for anyone, when the account you already have is allowed to. Two modes:
#
#   bash provision-pilot-db.sh check [--admin-env FILE]    READ-ONLY. Says what that account may do, what exists, how many connections are free, and whether production answers.
#   bash provision-pilot-db.sh create [--admin-env FILE]   creates role klip_pilot, database klip_pilot (owner klip_pilot), the three extensions, and fills DB_HOST/DB_PORT/DB_USER/
#                                                          DB_PASSWORD in /opt/klip-pilot/pilot.env with a generated password. Asks you to type "create".
#
# The admin account is read from FILE (default /opt/klip/backend/.env, the SIT file of runbook phase 1: DB_HOST, DB_PORT, DB_USER, DB_PASSWORD, DB_NAME), or typed when FILE is missing.
# It is used ONLY to run CREATE ROLE / CREATE DATABASE / CREATE EXTENSION; the pilot itself never uses it. The new password is generated here, goes into pilot.env and is never printed.
# Refuses the production instance, refuses to touch an existing role or database, and never drops anything.
#
# WHY THIS EXISTS: PM Dashboard's pilot has the person running it create the database in DMS with the privileged account; it is not an infra ticket. KLIP can do the same, because
# the SIT backend already connects to this instance from the Zone B host. Only a whitelist for the PRODUCTION instance (read once for the copy) can need the RDS console.

set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
# shellcheck source=_pg.sh
. "$HERE/_pg.sh"

MODE="${1:-}"; [[ $# -gt 0 ]] && shift
ADMIN_ENV="/opt/klip/backend/.env"
while [[ $# -gt 0 ]]; do
  case "$1" in
    --admin-env) ADMIN_ENV="${2:?--admin-env needs a file}"; shift 2 ;;
    *) echo "unknown option: $1"; exit 2 ;;
  esac
done
[[ "$MODE" == "check" || "$MODE" == "create" ]] || { echo "usage: bash provision-pilot-db.sh check|create [--admin-env FILE]"; exit 2; }

PILOT_DIR="${KLIP_PILOT_DIR:-/opt/klip-pilot}"
SETTINGS="$PILOT_DIR/pilot.env"
NEW_DB="${PILOT_DB_NAME:-klip_pilot}"
NEW_USER="${PILOT_DB_USER:-klip_pilot}"
PROD_HOST="pgm-d9jn3khh0b3907w4.pgsql.ap-southeast-5.rds.aliyuncs.com"
[[ "$NEW_DB" == *pilot* && "$NEW_USER" == *pilot* && "$NEW_DB" =~ ^[a-z_]+$ && "$NEW_USER" =~ ^[a-z_]+$ ]] || { echo "PILOT_DB_NAME and PILOT_DB_USER must be lowercase letters/underscore and contain 'pilot'"; exit 2; }

fval() { grep -E "^$2=" "$1" 2>/dev/null | tail -1 | sed -E "s/^$2=//; s/[[:space:]]+#.*$//; s/^[\"']//; s/[\"']$//" || true; }

if [[ -f "$ADMIN_ENV" ]]; then
  A_HOST="$(fval "$ADMIN_ENV" DB_HOST)"; A_PORT="$(fval "$ADMIN_ENV" DB_PORT)"; A_USER="$(fval "$ADMIN_ENV" DB_USER)"; A_PASS="$(fval "$ADMIN_ENV" DB_PASSWORD)"; A_DB="$(fval "$ADMIN_ENV" DB_NAME)"
  echo "admin account read from $ADMIN_ENV (password not shown)"
else
  read -r -p "admin DB host: " A_HOST; read -r -p "admin DB port [5432]: " A_PORT; read -r -p "admin DB user: " A_USER; read -r -p "database to connect to [postgres]: " A_DB
  read -r -s -p "password (not echoed): " A_PASS; echo
fi
A_PORT="${A_PORT:-5432}"; A_DB="${A_DB:-postgres}"
[[ -n "$A_HOST" && -n "$A_USER" && -n "$A_PASS" ]] || { echo "the admin DB_HOST, DB_USER and DB_PASSWORD must all be filled"; exit 2; }
case "$A_HOST" in pgm-d9jn3khh0b3907w4*) echo "REFUSED: that is the PRODUCTION RDS instance. The pilot database belongs on the staging instance."; exit 1 ;; esac

# A throw-away `docker run -i` client would otherwise swallow whatever is waiting on this script's stdin (your answer to the prompt below). Only the call that pipes SQL in (ADM_STDIN=1)
# reads stdin; every other call gets /dev/null.
adm() {
  if [[ "${ADM_STDIN:-0}" == "1" ]]; then
    PG_STDIN=1 PGPASSWORD="$A_PASS" pg_tool psql -h "$A_HOST" -p "$A_PORT" -U "$A_USER" -d "${ADM_DB:-$A_DB}" -X -v ON_ERROR_STOP=1 "$@"
  else
    PGPASSWORD="$A_PASS" pg_tool psql -h "$A_HOST" -p "$A_PORT" -U "$A_USER" -d "${ADM_DB:-$A_DB}" -X -v ON_ERROR_STOP=1 "$@" </dev/null
  fi
}

echo "instance : $A_HOST:$A_PORT (connected as $A_USER to $A_DB)"
adm -Atc "SELECT 1" >/dev/null 2>&1 || { echo "cannot connect with that account (whitelist of this host, user or password)"; exit 1; }

q() { adm -Atc "$1"; }
ver="$(q "SHOW server_version")"
can_db="$(q "SELECT (rolcreatedb OR rolsuper)::text FROM pg_roles WHERE rolname = current_user")"
can_role="$(q "SELECT (rolcreaterole OR rolsuper)::text FROM pg_roles WHERE rolname = current_user")"
is_super="$(q "SELECT rolsuper::text FROM pg_roles WHERE rolname = current_user")"
member_of="$(q "SELECT coalesce(string_agg(r.rolname, ', ' ORDER BY r.rolname), '-') FROM pg_auth_members m JOIN pg_roles r ON r.oid = m.roleid WHERE m.member = (SELECT oid FROM pg_roles WHERE rolname = current_user)")"
db_exists="$(q "SELECT count(*) FROM pg_database WHERE datname = '$NEW_DB'")"
role_exists="$(q "SELECT count(*) FROM pg_roles WHERE rolname = '$NEW_USER'")"
maxc="$(q "SELECT setting FROM pg_settings WHERE name = 'max_connections'")"
usedc="$(q "SELECT count(*) FROM pg_stat_activity")"
exts="$(q "SELECT coalesce(string_agg(name, ', ' ORDER BY name), '-') FROM pg_available_extensions WHERE name IN ('pgcrypto','uuid-ossp','pg_trgm')")"

echo "version  : PostgreSQL $ver"
echo "account  : superuser=$is_super  may create databases=$can_db  may create roles=$can_role  member of: $member_of"
echo "existing : database $NEW_DB: $([[ "$db_exists" == "0" ]] && echo 'no' || echo 'YES')   role $NEW_USER: $([[ "$role_exists" == "0" ]] && echo 'no' || echo 'YES')"
echo "connections: $usedc in use of $maxc (the two pilot backends add 2 x DB_POOL_MAX = 20)"
echo "extensions available: $exts   (needed: pgcrypto, uuid-ossp, pg_trgm)"
echo "databases and sizes:"; adm -Atc "SELECT '   ' || datname || '  ' || pg_size_pretty(pg_database_size(datname)) FROM pg_database WHERE NOT datistemplate ORDER BY pg_database_size(datname) DESC"
if [[ "${PROD_PROBE:-1}" == "1" ]]; then
  if timeout 5 bash -c "</dev/tcp/${PROD_DB_HOST:-$PROD_HOST}/${PROD_DB_PORT:-5432}" 2>/dev/null; then echo "production RDS: reachable from this host (copy-db.sh can read it)"; else echo "production RDS: NOT reachable from this host (whitelist missing: see README, 'Siapa menyediakan apa', for the no-whitelist route)"; fi
fi

ok=1
[[ "$db_exists" == "0" && "$role_exists" == "0" ]] || ok=0
[[ "$can_db" == "true" && "$can_role" == "true" ]] || ok=0
[[ "$exts" == *pgcrypto* && "$exts" == *uuid-ossp* && "$exts" == *pg_trgm* ]] || ok=0
if [[ "$ok" == "1" ]]; then echo "verdict  : this account CAN create the pilot database. Run: bash provision-pilot-db.sh create"; else echo "verdict  : this account cannot do it as it is, or something already exists (read the lines above). Ask for the missing piece only."; fi
[[ "$MODE" == "check" ]] && exit 0
[[ "$ok" == "1" ]] || exit 1

[[ -f "$SETTINGS" ]] || { echo "missing $SETTINGS (copy pilot.env.example there first)"; exit 2; }
echo
echo "about to create on $A_HOST: role $NEW_USER, database $NEW_DB, extensions pgcrypto/uuid-ossp/pg_trgm; and write DB_* into $SETTINGS"
read -r -p 'Type "create" to continue: ' answer
[[ "$answer" == "create" ]] || { echo "cancelled"; exit 1; }

PW="$(openssl rand -hex 24)"
# The password goes through stdin, never an argument (hex only, so it is safe inside the SQL literal).
printf '%s\n' \
  "CREATE ROLE $NEW_USER LOGIN PASSWORD '$PW' NOSUPERUSER NOCREATEDB NOCREATEROLE;" \
  "GRANT $NEW_USER TO CURRENT_USER;" \
  "CREATE DATABASE $NEW_DB OWNER $NEW_USER;" \
  "REVOKE ALL ON DATABASE $NEW_DB FROM PUBLIC;" \
  "GRANT CONNECT ON DATABASE $NEW_DB TO $NEW_USER;" | ADM_STDIN=1 adm -q
ADM_DB="$NEW_DB" adm -q -c 'CREATE EXTENSION IF NOT EXISTS pgcrypto; CREATE EXTENSION IF NOT EXISTS "uuid-ossp"; CREATE EXTENSION IF NOT EXISTS pg_trgm;'

setv() { sed -i -E "s|^$1=.*|$1=$2|" "$SETTINGS"; }
cp -p "$SETTINGS" "$SETTINGS.before-provision"
setv DB_HOST "$A_HOST"; setv DB_PORT "$A_PORT"; setv DB_USER "$NEW_USER"; setv DB_PASSWORD "$PW"
chmod 600 "$SETTINGS"
fp="$(printf '%s' "$PW" | sha256sum | cut -c1-8)"

got="$(PGPASSWORD="$PW" pg_tool psql -h "$A_HOST" -p "$A_PORT" -U "$NEW_USER" -d "$NEW_DB" -Atc "SELECT current_user || ' on ' || current_database() || ', extensions: ' || (SELECT string_agg(extname, ',' ORDER BY extname) FROM pg_extension WHERE extname IN ('pgcrypto','uuid-ossp','pg_trgm'))")"
unset PW
echo "created. The new account signs in: $got"
echo "pilot.env now has DB_HOST/DB_PORT/DB_USER/DB_PASSWORD (password fingerprint $fp; previous file kept as $SETTINGS.before-provision, delete it after the pilot)."
echo "Next: bash preflight.sh be   then   bash copy-db.sh"
