#!/usr/bin/env bash
#
# Copy the production database into the pilot database, then make the copy safe. Production is only READ; every write goes to the pilot database.
#
#   PROD_DB_HOST=... PROD_DB_USER=... PROD_DB_NAME=... bash copy-db.sh     # asks for the production password at a hidden prompt
#   bash copy-db.sh --neutralise-only                                       # only the "make it safe" step, on a database that is already restored
#
# Reads /opt/klip-pilot/pilot.env for the target. The target must be an EMPTY database whose name contains "pilot", on a host that is not the production instance; the script
# refuses otherwise and asks you to type "copy" before it does anything. Run it off-peak: it is a full dump of a live database (pg_dump takes no lock that blocks users).
#
# psql, pg_dump and pg_restore come from the host when installed, otherwise from a throw-away postgres:$PG_CLIENT_TAG container (_pg.sh). The dump lives in a private temp folder
# and is deleted when the script ends, also when it fails.
#
# WHY THE "MAKE IT SAFE" STEP: the integration settings that an ADMIN saves in the Integrations menu live in the database (table integration_settings) and OVERRIDE the .env
# (integrations/settingsStore.ts: replaceIntegrationOverrides). A copy of production therefore carries DHM_ENABLED, DHM_BASE_URL, JPS_*, KMAPS_WEBHOOK_URL and the EMAIL_* switches of
# production, and `DHM_ENABLED=false` in pilot.env would NOT win. Deleting those rows makes every integration fall back to pilot.env, where they are off. (The secrets would not
# decrypt anyway, because the pilot has its own INTEGRATION_SECRETS_KEY, but a plain "enabled" flag and a production base URL are enough to start calling out.)
#
# Not run by the author against a real database (no PostgreSQL on the machine it was written on): tested with stub client tools only.

set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
# shellcheck source=_pg.sh
. "$HERE/_pg.sh"

MODE="copy"
FROM_DUMP=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --neutralise-only) MODE="neutralise"; shift ;;
    --from-dump) FROM_DUMP="${2:?--from-dump needs a file}"; shift 2 ;;
    --from-latest-backup)
      # The production nightly dump (docs/scripts/backup-daily.sh, pg_dump -Fc) lands on the Synology share that every Zone B host mounts, so the copy needs NO access to the
      # production database at all: no whitelist, no credentials, no extra load on production.
      BACKUP_DIR_GIVEN="${BACKUP_DIR:-}"; BACKUP_DIR="${BACKUP_DIR:-/mnt/synology-apps/dev/KLIP/BACKUP}"
      if [[ -z "${BACKUP_DIR_GIVEN:-}" && ! -d "$BACKUP_DIR" ]]; then   # the share folder may be spelt klip/KLIP, backup/BACKUP: take the first existing spelling
        for c in /mnt/synology-apps/dev/klip/BACKUP /mnt/synology-apps/dev/KLIP/backup /mnt/synology-apps/dev/klip/backup; do [[ -d "$c" ]] && { BACKUP_DIR="$c"; break; }; done
      fi
      FROM_DUMP="$(ls -1 "$BACKUP_DIR"/klip_*.dump 2>/dev/null | LC_ALL=C sort | tail -1 || true)"
      [[ -n "$FROM_DUMP" ]] || { echo "no klip_*.dump in $BACKUP_DIR (is the share mounted, does the production cron run?)"; exit 1; }
      shift ;;
    *) echo "usage: bash copy-db.sh [--from-latest-backup | --from-dump FILE | --neutralise-only]"; exit 2 ;;
  esac
done

PILOT_DIR="${KLIP_PILOT_DIR:-/opt/klip-pilot}"
SETTINGS="$PILOT_DIR/pilot.env"
[[ -f "$SETTINGS" ]] || { echo "missing $SETTINGS"; exit 2; }
val() { grep -E "^$1=" "$SETTINGS" | tail -1 | sed -E "s/^$1=//; s/[[:space:]]+#.*$//; s/^[\"']//; s/[\"']$//" || true; }

T_HOST="$(val DB_HOST)"; T_PORT="$(val DB_PORT)"; T_PORT="${T_PORT:-5432}"; T_NAME="$(val DB_NAME)"; T_USER="$(val DB_USER)"; T_PASS="$(val DB_PASSWORD)"
[[ -n "$T_HOST" && -n "$T_NAME" && -n "$T_USER" && -n "$T_PASS" ]] || { echo "DB_HOST, DB_NAME, DB_USER and DB_PASSWORD must be filled in $SETTINGS"; exit 2; }
PG_CLIENT_TAG="${PG_CLIENT_TAG:-$(val PG_CLIENT_TAG)}"; PG_CLIENT_TAG="${PG_CLIENT_TAG:-18-alpine}"; export PG_CLIENT_TAG

# Never write to production: the target must be a pilot database on another instance.
[[ "$T_NAME" == *pilot* ]] || { echo "REFUSED: target database '$T_NAME' does not contain 'pilot'"; exit 1; }
case "$T_HOST" in pgm-d9jn3khh0b3907w4*) echo "REFUSED: the target host is the production RDS instance"; exit 1 ;; esac

# The only place that removes production-only state from the copy.
read -r -d '' NEUTRALISE_SQL <<'SQL' || true
DO $$
BEGIN
  -- Integrations: DHM, JPS, KMAPS and the EMAIL_* switches fall back to pilot.env (all off).
  IF to_regclass('public.integration_settings') IS NOT NULL THEN DELETE FROM integration_settings; END IF;
  -- Sessions and one-time links of production users are not carried into the pilot.
  IF to_regclass('public.http_sessions') IS NOT NULL THEN DELETE FROM http_sessions; END IF;
  IF to_regclass('public.user_auth_tokens') IS NOT NULL THEN DELETE FROM user_auth_tokens; END IF;
  -- Nothing may be retried towards an outside system: queued KMAPS webhooks are closed, DHM master pushes are left for a person.
  IF to_regclass('public.kmaps_webhook_deliveries') IS NOT NULL THEN
    UPDATE kmaps_webhook_deliveries SET status = 'FAILED', last_error = 'closed when the production copy was made for the pilot' WHERE status = 'PENDING';
  END IF;
  IF to_regclass('public.dhm_push_state') IS NOT NULL THEN UPDATE dhm_push_state SET next_attempt_at = NULL WHERE next_attempt_at IS NOT NULL; END IF;
END $$;
SQL

target_psql() { PGPASSWORD="$T_PASS" pg_tool psql -h "$T_HOST" -p "$T_PORT" -U "$T_USER" -d "$T_NAME" "$@"; }

neutralise() {
  echo "making the copy safe (integrations, sessions, one-time links, queued webhooks) ..."
  target_psql -v ON_ERROR_STOP=1 -qc "$NEUTRALISE_SQL"
  local left
  left="$(target_psql -Atc "SELECT CASE WHEN to_regclass('public.integration_settings') IS NULL THEN 0 ELSE (SELECT count(*) FROM integration_settings) END")"
  [[ "$left" == "0" ]] || { echo "integration_settings still has $left row(s): the copy is NOT safe. Stop and investigate."; exit 1; }
  echo "   integration_settings: 0 rows (every integration reads pilot.env, where it is off)"
}

if [[ "$MODE" == "neutralise" ]]; then
  echo "target : $T_USER@$T_HOST:$T_PORT/$T_NAME"
  neutralise
  exit 0
fi

if [[ -n "$FROM_DUMP" ]]; then
  [[ -f "$FROM_DUMP" && "$FROM_DUMP" != *.part ]] || { echo "REFUSED: '$FROM_DUMP' is not a finished dump file"; exit 1; }
  src_desc="dump file $FROM_DUMP ($(du -h "$FROM_DUMP" | cut -f1), written $(date -r "$FROM_DUMP" '+%Y-%m-%d %H:%M'))"
else
  : "${PROD_DB_HOST:?PROD_DB_HOST is required (or use --from-latest-backup)}" "${PROD_DB_USER:?PROD_DB_USER is required}" "${PROD_DB_NAME:?PROD_DB_NAME is required}"
  [[ "$T_HOST" != "$PROD_DB_HOST" ]] || { echo "REFUSED: the target host is the same as the source host"; exit 1; }
  if [[ -z "${PROD_DB_PASSWORD:-}" ]]; then
    read -r -s -p "password of $PROD_DB_USER on the production database (not echoed, not stored): " PROD_DB_PASSWORD; echo
  fi
  [[ -n "$PROD_DB_PASSWORD" ]] || { echo "no production password given"; exit 2; }
  prod_psql() { PGPASSWORD="$PROD_DB_PASSWORD" pg_tool psql -h "$PROD_DB_HOST" -p "${PROD_DB_PORT:-5432}" -U "$PROD_DB_USER" -d "$PROD_DB_NAME" "$@"; }
  src_size="$(prod_psql -Atc "SELECT pg_size_pretty(pg_database_size(current_database()))" 2>/dev/null || echo '?')"
  src_ver="$(prod_psql -Atc "SHOW server_version" 2>/dev/null || echo '?')"
  src_desc="$PROD_DB_USER@$PROD_DB_HOST/$PROD_DB_NAME (read only), $src_size, PostgreSQL $src_ver"
fi
tgt_ver="$(target_psql -Atc "SHOW server_version" 2>/dev/null || echo 'ERR')"

echo "source : $src_desc"
echo "target : $T_USER@$T_HOST:$T_PORT/$T_NAME (must be empty), PostgreSQL $tgt_ver"
echo "client : $(command -v pg_dump >/dev/null 2>&1 && echo 'tools on this host' || echo "docker postgres:$PG_CLIENT_TAG")  (set PG_CLIENT_TAG when the source server is newer than ${PG_CLIENT_TAG%%-*})"
[[ "$tgt_ver" != "ERR" ]] || { echo "cannot reach the pilot database: ask for it first (CREATE DATABASE $T_NAME), see README, 'Siapa menyediakan apa'"; exit 1; }
read -r -p 'Type "copy" to continue: ' answer
[[ "$answer" == "copy" ]] || { echo "cancelled"; exit 1; }

tables="$(target_psql -Atc "SELECT count(*) FROM information_schema.tables WHERE table_schema='public'")"
[[ "$tables" == "0" ]] || { echo "REFUSED: the pilot database already has $tables tables. Drop and recreate it empty first."; exit 1; }

WORK="$(mktemp -d /var/tmp/klip-pilot-copy.XXXXXX)"; chmod 700 "$WORK"
trap 'rm -rf "$WORK"' EXIT
export PG_WORKDIR="$WORK"
DUMP="$WORK/prod.dump"

if [[ -n "$FROM_DUMP" ]]; then
  # A private copy: the share stays read-only for this script, and the client container never mounts the production folder.
  echo "copying the dump file to a private temp folder ..."
  cp "$FROM_DUMP" "$DUMP"
  pg_tool pg_restore --list "$DUMP" >/dev/null || { echo "REFUSED: pg_restore cannot read $FROM_DUMP (not a custom-format dump, or a newer PostgreSQL than PG_CLIENT_TAG=$PG_CLIENT_TAG)"; exit 1; }
else
  echo "dumping production ..."
  PGPASSWORD="$PROD_DB_PASSWORD" pg_tool pg_dump -h "$PROD_DB_HOST" -p "${PROD_DB_PORT:-5432}" -U "$PROD_DB_USER" -d "$PROD_DB_NAME" -Fc --no-owner --no-privileges -f "$DUMP"
  unset PROD_DB_PASSWORD
fi
echo "dump: $(du -h "$DUMP" | cut -f1). restoring into the pilot ..."

# A restore into a managed instance prints a few errors that change nothing (settings an older server does not know, COMMENTs on objects the pilot user does not own). Those are
# listed and tolerated; ANY other error stops the script, because a half-restored copy must not be mistaken for a good one.
set +e
PGPASSWORD="$T_PASS" pg_tool pg_restore -h "$T_HOST" -p "$T_PORT" -U "$T_USER" -d "$T_NAME" --no-owner --no-privileges "$DUMP" 2> "$WORK/restore.log"
rc=$?
set -e
HARMLESS='transaction_timeout|idle_session_timeout|must be owner of (extension|schema)|schema "public" already exists|extension "[^"]+" already exists'
errors="$(grep -E '^pg_restore: error:' "$WORK/restore.log" || true)"
unexpected="$(printf '%s\n' "$errors" | grep -Ev "$HARMLESS" | grep -v '^$' || true)"
harmless="$(printf '%s\n' "$errors" | grep -Ec "$HARMLESS" || true)"
if [[ -n "$unexpected" ]]; then
  echo "RESTORE FAILED (exit $rc). Errors that are not on the harmless list:"; printf '%s\n' "$unexpected" | sed 's/^/   /' | head -20
  echo "If it says 'permission denied to create extension', have a privileged RDS account run, inside $T_NAME:  CREATE EXTENSION IF NOT EXISTS pgcrypto; CREATE EXTENSION IF NOT EXISTS \"uuid-ossp\"; CREATE EXTENSION IF NOT EXISTS pg_trgm;"
  echo "Then drop and recreate $T_NAME empty and run this again. The pilot database is NOT usable as it is."
  exit 1
fi
if [[ "$rc" != "0" && "$harmless" == "0" ]]; then echo "pg_restore exited $rc without a listed reason:"; tail -5 "$WORK/restore.log"; exit 1; fi
echo "   restored ($harmless harmless message(s) ignored)"

neutralise
echo "done. rows in contracts: $(target_psql -Atc 'SELECT count(*) FROM contracts')"
echo "The private temp copy of the dump was deleted (a file read with --from-dump or --from-latest-backup was only read, never changed). The pilot database holds PRODUCTION DATA: treat it like production, and drop it when the pilot is over."
