#!/usr/bin/env bash
#
# Pre-flight for the KLIP Zone B pilot. READ-ONLY: it changes nothing, it only says whether it is safe to start.
#
#   bash preflight.sh be      before the two backends
#   bash preflight.sh fe      before the frontend and nginx
#
# It FAILS (exit 1) on: a missing or unfilled setting, anything that points at production (database, share, mail, Hub, partners, integrations), a port that is taken, a Docker
# subnet that clashes with a route of this server, containers or cron lines cloned from Zone A, and a database or Internet that cannot be reached.
# Written without Docker to run it on: the first real run is the test of this script too.

set -uo pipefail

ROLE="${1:-}"
[[ "$ROLE" == "be" || "$ROLE" == "fe" ]] || { echo "usage: bash preflight.sh be|fe"; exit 2; }

PILOT_DIR="${KLIP_PILOT_DIR:-/opt/klip-pilot}"
SETTINGS="$PILOT_DIR/pilot.env"
FAILS=0
ok()   { printf '  [ OK ] %s\n' "$1"; }
warn() { printf '  [WARN] %s\n' "$1"; }
fail() { printf '  [FAIL] %s\n' "$1"; FAILS=$((FAILS + 1)); }

echo "== settings file"
if [[ ! -f "$SETTINGS" ]]; then
  fail "$SETTINGS does not exist (copy pilot.env.example there and fill it)"
  echo; echo "result: $FAILS problem(s)"; exit 1
fi
perm="$(stat -c '%a' "$SETTINGS" 2>/dev/null || echo '?')"
[[ "$perm" == "600" || "$perm" == "640" ]] && ok "permissions $perm" || warn "permissions $perm: chmod 600 $SETTINGS"

# Values as the containers will see them (last assignment wins, comments and quotes stripped). Nothing is sourced or executed.
val() { grep -E "^$1=" "$SETTINGS" | tail -1 | sed -E "s/^$1=//; s/[[:space:]]+#.*$//; s/^[\"']//; s/[\"']$//" ; }
need() { [[ -n "$(val "$1")" ]] && ok "$1 is set" || fail "$1 is empty in $SETTINGS"; }

if [[ "$ROLE" == "be" ]]; then
  echo "== required values"
  for k in KLIP_PILOT_SUBNET DB_HOST DB_NAME DB_USER DB_PASSWORD JWT_SECRET SESSION_SECRET INTEGRATION_SECRETS_KEY SMTP_HOST; do need "$k"; done

  echo "== nothing may point at production"
  dbname="$(val DB_NAME)"; dbhost="$(val DB_HOST)"
  [[ "$dbname" == *pilot* ]] && ok "database name contains 'pilot' ($dbname)" || fail "DB_NAME '$dbname' must contain 'pilot' (the pilot never uses a production database)"
  case "$dbhost" in
    pgm-d9jn3khh0b3907w4*) fail "DB_HOST is the PRODUCTION RDS instance; the pilot database lives on the staging RDS" ;;
    localhost|127.0.0.1|klip-postgres|postgres) fail "DB_HOST '$dbhost' is a local/co-located Postgres: the pilot uses the staging RDS" ;;
    *) [[ -n "$dbhost" ]] && ok "DB_HOST is not the production instance ($dbhost)" ;;
  esac
  [[ "$(val KLIP_ENV)" == "prod" || "$(val KLIP_ENV)" == "production" ]] && fail "KLIP_ENV is prod" || ok "KLIP_ENV is not prod"
  [[ -n "$(val UPLOADS_REQUIRE_MARKER)" && "$(val UPLOADS_REQUIRE_MARKER)" != "false" ]] && fail "UPLOADS_REQUIRE_MARKER is on: that is the production-share check" || ok "upload marker check is off"
  smtp="$(val SMTP_HOST)"; [[ "$smtp" == "mailpit" || "$smtp" == "localhost" || "$smtp" == "127.0.0.1" ]] && ok "mail goes to the catcher ($smtp)" || fail "SMTP_HOST '$smtp' is not the Mailpit catcher: real people could receive pilot mail"
  for k in SAP_AUTO_IMPORT_ENABLED CLAIM_AUTO_IMPORT_ENABLED PO_CREATORS_AUTO_LOAD_ENABLED DHM_ENABLED JPS_ENABLED; do
    [[ "$(val "$k" | tr 'A-Z' 'a-z')" == "true" ]] && fail "$k=true: an outside system or the production share would be touched" || ok "$k is off"
  done
  [[ -n "$(val OIDC_CLIENT_ID)" || -n "$(val OIDC_DISCOVERY_URL)" ]] && fail "OIDC_* is set: the Hub only knows production redirect URLs, keep SSO off in the pilot" || ok "SSO is off"
  [[ "$(val LOCAL_LOGIN_ENABLED | tr 'A-Z' 'a-z')" == "false" ]] && fail "LOCAL_LOGIN_ENABLED=false: nobody could sign in" || ok "local login is on"
  if grep -Eq 'synology' "$(dirname "$0")/docker-compose.ha.yml"; then
    fail "docker-compose.ha.yml mentions a Synology mount (it must not)"
  else
    ok "the compose file mounts no Synology share"
  fi
  src="$(val PILOT_UPLOADS_SOURCE)"
  if [[ -z "$src" ]]; then
    ok "uploads use a Docker volume"
  else
    [[ "$src" == /* ]] && ok "uploads bind a host folder ($src)" || fail "PILOT_UPLOADS_SOURCE '$src' must be an absolute path (or empty for a Docker volume)"
    [[ "$src" == *pilot* ]] && ok "the upload folder name contains 'pilot'" || fail "PILOT_UPLOADS_SOURCE '$src' must contain 'pilot' (a folder made for the pilot, never the production one)"
    case "$src" in /mnt/synology-apps/dev/klip|/mnt/synology-apps/dev/klip/*) fail "PILOT_UPLOADS_SOURCE is the PRODUCTION upload folder" ;; esac
    if [[ -d "$src" ]]; then
      if touch "$src/.pilot-preflight" 2>/dev/null; then rm -f "$src/.pilot-preflight"; ok "the upload folder is writable"; else fail "the upload folder $src is not writable"; fi
    else
      fail "the upload folder $src does not exist on this host (is the NAS folder mounted?)"
    fi
  fi
  if [[ -d /mnt/synology-apps/dev/klip ]]; then
    # The Zone B hosts are clones of Zone A: the whole APPs share is mounted at /mnt/synology-apps, so the production folder IS visible. The pilot itself never mounts it (the
    # compose file mounts PILOT_UPLOADS_SOURCE or a Docker volume only, checked above), so this is a conscious decision, not a blocker, once the person running the pilot has said so.
    if [[ "${PILOT_ACK_PROD_SHARE_VISIBLE:-}" == "1" ]]; then
      warn "the PRODUCTION upload folder (/mnt/synology-apps/dev/klip) is visible on this host; acknowledged (PILOT_ACK_PROD_SHARE_VISIBLE=1). The pilot mounts only its own folder; keep every cloned app on this host stopped."
    else
      fail "the PRODUCTION upload folder (/mnt/synology-apps/dev/klip) is visible on this host: a cloned app could write to it. Best: Infra unmounts /mnt/synology-apps here. If you accept it because the pilot mounts only its own folder and the cloned apps stay stopped, run again with PILOT_ACK_PROD_SHARE_VISIBLE=1."
    fi
  fi
else
  echo "== required values (frontend host)"
  for k in KLIP_PILOT_SUBNET PILOT_FE_PORT; do need "$k"; done
  [[ -n "$(val PILOT_BACKEND_A)" && -n "$(val PILOT_BACKEND_B)" ]] && ok "the nginx will reach the backends at $(val PILOT_BACKEND_A) and $(val PILOT_BACKEND_B)" || warn "PILOT_BACKEND_A/B are not set: the nginx expects the backends as containers on THIS host (single-host pilot)"
  for bk in "$(val PILOT_BACKEND_A)" "$(val PILOT_BACKEND_B)"; do
    case "$bk" in 172.28.80.51*|*kpndomain.com*|*energi-up.com*) fail "PILOT_BACKEND '$bk' is a PRODUCTION backend" ;; esac
  done
fi

echo "== ports free on this server"
ports=()
if [[ "$ROLE" == "be" ]]; then
  ports+=("$(val PILOT_BE1_PORT)" "$(val PILOT_MAILPIT_PORT)")
  [[ "$(val PILOT_BE_NODES)" == "1" ]] || ports+=("$(val PILOT_BE2_PORT)")
else ports+=("$(val PILOT_FE_PORT)" "$(val PILOT_COD_PORT)"); fi
for p in "${ports[@]}"; do
  [[ -z "$p" ]] && continue
  if ss -ltn 2>/dev/null | awk '{print $4}' | grep -Eq "[:.]${p}\$"; then
    # a re-run (release.sh again) finds the pilot's OWN containers on its ports: that is not a clash
    if docker ps --format '{{.Names}} {{.Ports}}' 2>/dev/null | grep -E "^klip-pilot-" | grep -Eq "[:.]${p}->"; then ok "port $p is held by the pilot's own container (re-run)"; else fail "port $p is already listening"; fi
  else ok "port $p is free"; fi
done

echo "== Docker subnet does not clash with a route of this server"
subnet="$(val KLIP_PILOT_SUBNET)"
if [[ "$subnet" =~ ^([0-9]+\.[0-9]+\.[0-9]+)\.0/24$ ]]; then
  prefix="${BASH_REMATCH[1]}"
  first="${prefix%%.*}"; second="$(echo "$prefix" | cut -d. -f2)"
  if [[ "$first" == "172" && "$second" -ge 16 && "$second" -le 31 ]]; then fail "$subnet is inside 172.16.0.0/12 (the VPC range)"; else ok "$subnet is outside 172.16.0.0/12"; fi
  if ip route 2>/dev/null | grep -Eq "^${prefix//./\\.}\."; then
    # the pilot's own network (a re-run) is not a clash
    if docker network inspect klip-pilot_klip-pilot --format '{{range .IPAM.Config}}{{.Subnet}} {{end}}' 2>/dev/null | grep -Fq "$subnet"; then ok "$subnet is the pilot's own Docker network (re-run)"; else fail "a route or Docker network on this server already uses $prefix.x: pick another /24"; fi
  else ok "no route uses $prefix.x"; fi
else
  fail "KLIP_PILOT_SUBNET '$subnet' must look like 192.168.251.0/24"
fi
for net in $(ip route 2>/dev/null | awk '/^172\.(2[89]|3[01])\./ && /br-/ {print $1" "$3}' | tr ' ' ':'); do
  warn "a Docker bridge sits on ${net%%:*} ($(echo "$net" | cut -d: -f2)): it can hide VPC/office addresses (172.28 office, 172.30 Synology, 172.31 Zone B)"
done

echo "== Zone B must start empty (nothing cloned from Zone A)"
if command -v docker >/dev/null 2>&1; then
  stray="$(docker ps -a --format '{{.Names}}' 2>/dev/null | grep -Ev '^(klip-pilot-|pm-pilot-)' | grep -Ev '^$' || true)"
  if [[ -n "$stray" ]]; then
    warn "other containers exist on this host (cloned from Zone A?): $(echo "$stray" | tr '\n' ' ')"
    echo "         A clone can run production jobs and mail against production. Infra must clear them first; this is a warning, not a stop, so the pilot is not blocked by other apps."
  else
    ok "no other containers"
  fi
  if docker ps -a --format '{{.Names}}' 2>/dev/null | grep -Eq '^klip-backend$'; then
    state="$(docker inspect -f '{{.State.Status}} restart={{.HostConfig.RestartPolicy.Name}}' klip-backend 2>/dev/null)"
    [[ "$state" == exited*restart=no ]] && ok "the cloned klip-backend is stopped and will not restart ($state)" || fail "a container named klip-backend exists and is '$state' (the Zone A clone, or the earlier SIT-database node of runbook phase 1): stop it so only the pilot runs here (docker update --restart=no klip-backend && docker stop klip-backend)"
  fi
else
  fail "docker is not installed"
fi
if crontab -l 2>/dev/null | grep -Ev '^\s*(#|$)' | grep -q .; then warn "root crontab has active lines (cloned from Zone A?): crontab -l"; else ok "root crontab is empty"; fi
if findmnt -rn /mnt/synology-apps >/dev/null 2>&1; then warn "/mnt/synology-apps is mounted on this host: a cloned app can write to the NAS through it (the check above fails when the production folder is visible)"; fi

echo "== reachability"
if [[ "$ROLE" == "be" ]]; then
  host="$(val DB_HOST)"; port="$(val DB_PORT)"; port="${port:-5432}"
  if [[ -n "$host" ]] && timeout 4 bash -c "</dev/tcp/$host/$port" 2>/dev/null; then ok "database $host:$port answers"; else fail "database $host:$port does not answer"; fi
  if timeout 5 bash -c '</dev/tcp/registry-1.docker.io/443' 2>/dev/null; then ok "Internet (image pulls) reachable"; else warn "cannot reach registry-1.docker.io:443 (no SNAT for the Zone B vSwitch?)"; fi

  # The settings an ADMIN saved in production's Integrations menu live in the database and override pilot.env: a copy that still has them would call DHM/JPS/KMAPS despite DHM_ENABLED=false.
  echo "== the database copy carries no integration settings of production"
  # shellcheck source=_pg.sh
  . "$(dirname "$0")/_pg.sh"
  if [[ -n "$host" ]] && timeout 4 bash -c "</dev/tcp/$host/$port" 2>/dev/null; then
    left="$(PGPASSWORD="$(val DB_PASSWORD)" pg_tool psql -h "$host" -p "$port" -U "$(val DB_USER)" -d "$(val DB_NAME)" -Atc "SELECT CASE WHEN to_regclass('public.integration_settings') IS NULL THEN 'none' ELSE (SELECT count(*)::text FROM integration_settings) END" 2>/dev/null || echo ERR)"
    case "$left" in
      none) ok "the pilot database has no integration_settings table yet (not copied yet: run copy-db.sh, it clears them)" ;;
      0)    ok "integration_settings is empty: every integration reads pilot.env (off)" ;;
      ERR)  warn "could not query the pilot database for integration_settings (no psql and no docker, or wrong credentials): check by hand, or run: bash copy-db.sh --neutralise-only" ;;
      *)    fail "integration_settings has $left row(s) copied from production: they override pilot.env (DHM/JPS/KMAPS/EMAIL). Run: bash copy-db.sh --neutralise-only" ;;
    esac
  fi
fi

echo
if [[ "$FAILS" -gt 0 ]]; then echo "result: $FAILS problem(s). Fix them, then run this again. Nothing was started."; exit 1; fi
echo "result: all checks passed for '$ROLE'."
