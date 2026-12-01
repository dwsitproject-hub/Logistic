#!/usr/bin/env bash
#
# Copy the production database into the pilot database (read from production, write ONLY to the pilot database).
#
#   PROD_DB_HOST=... PROD_DB_USER=... PROD_DB_NAME=... PROD_DB_PASSWORD=... bash copy-db.sh
#
# The production credentials are typed into THIS shell for the dump and are never written to a file. The pilot's own settings come from /opt/klip-pilot/pilot.env.
# Read-only against production (pg_dump takes no lock that blocks users), but it is a full dump of a live database: run it off-peak. The target must be an EMPTY database whose
# name contains "pilot", on a host that is not the production instance; the script refuses otherwise and asks you to type "copy" before it does anything.
# Needs the PostgreSQL client tools (pg_dump, pg_restore, psql) on this server. Not run by the author (no database on the machine it was written on).

set -euo pipefail

PILOT_DIR="${KLIP_PILOT_DIR:-/opt/klip-pilot}"
SETTINGS="$PILOT_DIR/pilot.env"
[[ -f "$SETTINGS" ]] || { echo "missing $SETTINGS"; exit 2; }
val() { grep -E "^$1=" "$SETTINGS" | tail -1 | sed -E "s/^$1=//; s/[[:space:]]+#.*$//; s/^[\"']//; s/[\"']$//"; }

for tool in pg_dump pg_restore psql; do command -v "$tool" >/dev/null || { echo "$tool is not installed (apt install postgresql-client)"; exit 2; }; done
: "${PROD_DB_HOST:?PROD_DB_HOST is required}" "${PROD_DB_USER:?PROD_DB_USER is required}" "${PROD_DB_NAME:?PROD_DB_NAME is required}" "${PROD_DB_PASSWORD:?PROD_DB_PASSWORD is required}"
T_HOST="$(val DB_HOST)"; T_PORT="$(val DB_PORT)"; T_PORT="${T_PORT:-5432}"; T_NAME="$(val DB_NAME)"; T_USER="$(val DB_USER)"; T_PASS="$(val DB_PASSWORD)"

# Never write to production: the target must be a pilot database on another instance.
[[ "$T_NAME" == *pilot* ]] || { echo "REFUSED: target database '$T_NAME' does not contain 'pilot'"; exit 1; }
[[ "$T_HOST" != "$PROD_DB_HOST" ]] || { echo "REFUSED: the target host is the same as the source host"; exit 1; }
case "$T_HOST" in pgm-d9jn3khh0b3907w4*) echo "REFUSED: the target host is the production RDS instance"; exit 1 ;; esac

echo "source : $PROD_DB_USER@$PROD_DB_HOST/$PROD_DB_NAME (read only)"
echo "target : $T_USER@$T_HOST:$T_PORT/$T_NAME (must be empty)"
read -r -p 'Type "copy" to continue: ' answer
[[ "$answer" == "copy" ]] || { echo "cancelled"; exit 1; }

export PGPASSWORD="$T_PASS"
tables="$(psql -h "$T_HOST" -p "$T_PORT" -U "$T_USER" -d "$T_NAME" -Atc "SELECT count(*) FROM information_schema.tables WHERE table_schema='public'" 2>/dev/null || echo 'ERR')"
[[ "$tables" == "ERR" ]] && { echo "cannot reach the pilot database: create it first (CREATE DATABASE $T_NAME)"; exit 1; }
[[ "$tables" == "0" ]] || { echo "REFUSED: the pilot database already has $tables tables. Drop and recreate it empty first."; exit 1; }

DUMP="$(mktemp /tmp/klip-prod-XXXXXX.dump)"
trap 'rm -f "$DUMP"' EXIT
echo "dumping production ..."
PGPASSWORD="$PROD_DB_PASSWORD" pg_dump -h "$PROD_DB_HOST" -U "$PROD_DB_USER" -d "$PROD_DB_NAME" -Fc --no-owner --no-privileges -f "$DUMP"
echo "dump: $(du -h "$DUMP" | cut -f1). restoring into the pilot ..."
# A real restore error stops the script (pg_restore exits non-zero); ownership and privileges of production are not carried over.
pg_restore -h "$T_HOST" -p "$T_PORT" -U "$T_USER" -d "$T_NAME" --no-owner --no-privileges --exit-on-error "$DUMP"
echo "done. rows in contracts: $(psql -h "$T_HOST" -p "$T_PORT" -U "$T_USER" -d "$T_NAME" -Atc 'SELECT count(*) FROM contracts')"
echo "The dump file was deleted. Delete the pilot database too when the pilot is over."
