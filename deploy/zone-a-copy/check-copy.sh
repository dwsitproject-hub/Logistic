#!/usr/bin/env bash
#
# Guard for the Zone A COPY hosts (the rehearsal of the HA change on copies of the Zone A frontend and backend). READ-ONLY: it changes nothing, it says whether it is safe to start.
#
#   bash check-copy.sh be                 on the copy BACKEND host, before docs/scripts/deploy-prod-backend.sh
#   bash check-copy.sh fe [nginx.conf...] on the copy FRONTEND host, before nginx is (re)started; name the nginx config files that will be used
#
# WHY IT EXISTS. A copy of Zone A carries Zone A's settings: the production database, the production NAS, the SAP import, DHM, JPS, KMAPS and real mail. The production deploy script
# does not know it is on a copy:
#   - it mounts KLIP_UPLOAD_MOUNT read-write at /app/uploads and the SAP/claim folders, and when those variables are unset it falls back to the PRODUCTION NAS paths. Its
#     DEPLOY_WITHOUT_SHARE / DEPLOY_WITHOUT_UPLOAD_SHARE flags apply only when the share is unreadable, and on a copy host the NAS IS readable;
#   - its host guard is the host NAME (ECS-DB), which a clone usually keeps;
#   - it never edits .env, so whatever the clone carries is what starts.
# This script fails on every one of those and prints what it found. Written and tested with fake .env files; the Docker and database parts have not run on a real copy yet.

set -uo pipefail

ROLE="${1:-}"; shift || true
[[ "$ROLE" == "be" || "$ROLE" == "fe" ]] || { echo "usage: bash check-copy.sh be | fe [nginx.conf ...]"; exit 2; }

HERE="$(cd "$(dirname "$0")" && pwd)"
DIR="${KLIP_COPY_DIR:-/opt/klip}"
ENV_ROOT="$DIR/.env"            # read by Compose for ${...} substitution (DB_HOST, DB_PORT, KLIP_*_MOUNT)
ENV_BE="$DIR/backend/.env"      # read by the container (env_file): DB_NAME, DB_USER, DB_PASSWORD, secrets, switches
PROD_RDS="pgm-d9jn3khh0b3907w4"
FAILS=0
ok()   { printf '  [ OK ] %s\n' "$1"; }
warn() { printf '  [WARN] %s\n' "$1"; }
fail() { printf '  [FAIL] %s\n' "$1"; FAILS=$((FAILS + 1)); }

# Last assignment wins, comments and quotes stripped. Nothing is sourced or executed.
valf() { [[ -f "$1" ]] && grep -E "^$2=" "$1" | tail -1 | sed -E "s/^$2=//; s/[[:space:]]+#.*$//; s/^[\"']//; s/[\"']$//" || true; }
vbe()  { valf "$ENV_BE" "$1"; }
vroot(){ valf "$ENV_ROOT" "$1"; }
lc()   { printf '%s' "$1" | tr 'A-Z' 'a-z'; }
fp()   { printf '%s' "$1" | sha256sum | cut -c1-12; }
PROD_NAS='^/mnt/synology[^/]*/dev/(KLIP|klip)(/|$)'

echo "== this is not a production host"
addrs="$(hostname -I 2>/dev/null || true)"; name="$(hostname)"
case " $addrs " in
  *" 172.28.80.50 "*|*" 172.28.80.51 "*|*" 8.215."*) fail "this host has a PRODUCTION address ($addrs): stop, this is not a copy" ;;
  *) ok "no production address on this host ($(echo "$addrs" | cut -c1-60))" ;;
esac
[[ "$name" == "ECS-DB" || "$name" == "ECS-App" ]] && warn "the host is still named $name: the production deploy script's host-name guard cannot tell this copy from production. Rely on this check, not on that guard."

if [[ "$ROLE" == "fe" ]]; then
  echo "== nginx upstreams (the files named on the command line)"
  if [[ $# -eq 0 ]]; then warn "no nginx config named: pass the file(s) the copy will run, e.g. bash check-copy.sh fe /etc/nginx/conf.d/klip.conf"; fi
  for f in "$@"; do
    [[ -f "$f" ]] || { fail "$f does not exist"; continue; }
    hits="$(grep -nE '^[[:space:]]*(server|proxy_pass)[[:space:]]' "$f" | grep -E '172\.28\.80\.|8\.215\.|klip\.kpndomain\.com|klip-be-a|ECS-DB' || true)"
    if [[ -n "$hits" ]]; then fail "$f sends traffic to a PRODUCTION backend:"; printf '%s\n' "$hits" | sed 's/^/         /'; else ok "$f: no upstream or proxy_pass names a production backend"; fi
    echo "         upstream and proxy lines in $f:"; grep -nE '^[[:space:]]*(server|proxy_pass)[[:space:]]' "$f" | sed 's/^/           /' | head -12
  done
  echo "== the frontend container (browser-side URLs are baked into the build)"
  for c in $(docker ps --format '{{.Names}}' 2>/dev/null | grep -i -E 'front|next|web' | head -4); do
    echo "         container $c"
    docker exec "$c" printenv 2>/dev/null | grep -E '^(NEXT_PUBLIC_|BACKEND|API_URL)' | sed 's/^/           /' | cut -c1-150
    abs="$(docker exec "$c" printenv 2>/dev/null | grep -E '^NEXT_PUBLIC_.*=https?://' | grep -E 'kpndomain\.com|energi-up\.com|172\.28\.80\.|8\.215\.' || true)"
    [[ -n "$abs" ]] && fail "$c has an ABSOLUTE production URL in NEXT_PUBLIC_*: the browser would call production directly, whatever the nginx does" || ok "$c: no absolute production URL in its NEXT_PUBLIC_* environment"
    left="$(timeout 90 docker exec "$c" sh -c "grep -rlE '(172\\.28\\.80\\.|8\\.215\\.[0-9]+)' /app/.next 2>/dev/null | head -3" || true)"
    [[ -n "$left" ]] && warn "$c: the BUILT files mention a production address (the build carries it; look at the file names): $left" || ok "$c: the built files carry no production IP"
  done
  echo; if [[ "$FAILS" -eq 0 ]]; then echo "result: all checks passed for 'fe'."; exit 0; else echo "result: $FAILS problem(s). Fix them, then run this again."; exit 1; fi
fi

echo "== settings files"
[[ -f "$ENV_ROOT" ]] && ok "$ENV_ROOT exists" || fail "$ENV_ROOT is missing"
[[ -f "$ENV_BE" ]] && ok "$ENV_BE exists" || fail "$ENV_BE is missing"
if [[ ! -f "$ENV_ROOT" || ! -f "$ENV_BE" ]]; then echo; echo "result: $FAILS problem(s)"; exit 1; fi

echo "== the database"
# Compose puts DB_HOST/DB_PORT in the container's environment from /opt/klip/.env, which beats env_file. Without it the overlay's default (the staging RDS) applies.
dbhost="$(vroot DB_HOST)"; dbhost_be="$(vbe DB_HOST)"; dbname="$(vbe DB_NAME)"; dbuser="$(vbe DB_USER)"; dbpass="$(vbe DB_PASSWORD)"; dbport="$(vroot DB_PORT)"; dbport="${dbport:-5432}"
printf '         DB_HOST  /opt/klip/.env: %s   backend/.env: %s   DB_NAME: %s\n' "${dbhost:-(unset: the overlay default applies)}" "${dbhost_be:-(unset)}" "${dbname:-(unset)}"
for h in "$dbhost" "$dbhost_be"; do
  case "$h" in "$PROD_RDS"*) fail "DB_HOST points at the PRODUCTION RDS instance ($h)" ;; localhost|127.0.0.1|klip-postgres|postgres) fail "DB_HOST '$h' is a local/co-located Postgres" ;; esac
done
[[ "$dbname" == *pilot* ]] && ok "DB_NAME contains 'pilot' ($dbname)" || fail "DB_NAME '$dbname' must contain 'pilot': the copy writes to the pilot database copy, never to a production database"
[[ -n "$dbuser" && -n "$dbpass" ]] && ok "DB_USER and DB_PASSWORD are set" || fail "DB_USER or DB_PASSWORD is empty in $ENV_BE"

echo "== nothing may reach an outside system or the production NAS"
for k in SAP_AUTO_IMPORT_ENABLED CLAIM_AUTO_IMPORT_ENABLED PO_CREATORS_AUTO_LOAD_ENABLED DHM_ENABLED JPS_ENABLED KMAPS_ENABLED; do
  [[ "$(lc "$(vbe "$k")")" == "false" ]] && ok "$k=false" || fail "$k is '$(vbe "$k")': set it to false explicitly in $ENV_BE (a clone of production has it on, and an unset value may default to on)"
done
[[ -z "$(vbe KMAPS_WEBHOOK_URL)" ]] && ok "KMAPS_WEBHOOK_URL is empty" || fail "KMAPS_WEBHOOK_URL is set: events would go to the partner"
smtp="$(vbe SMTP_HOST)"
case "$smtp" in "") ok "SMTP_HOST is empty: the application skips every email" ;; mailpit|localhost|127.0.0.1) ok "mail goes to a catcher ($smtp)" ;; *) fail "SMTP_HOST '$smtp' is a real mail relay: people would receive copy e-mail" ;; esac
[[ -z "$(vbe OIDC_CLIENT_ID)" && -z "$(vbe OIDC_DISCOVERY_URL)" ]] && ok "SSO is off (the Hub knows production redirect URLs only)" || fail "OIDC_* is set: the Hub would send people back to production. Leave it empty and sign in with a local password"
[[ "$(lc "$(vbe LOCAL_LOGIN_ENABLED)")" == "false" ]] && fail "LOCAL_LOGIN_ENABLED=false: nobody could sign in" || ok "local sign-in is on"
for pair in "KLIP_UPLOAD_MOUNT:uploads" "KLIP_SAP_IMPORT_MOUNT:SAP import folder" "KLIP_CLAIM_IMPORT_MOUNT:claim import folder"; do
  k="${pair%%:*}"; what="${pair#*:}"; v="$(vroot "$k")"
  if [[ -z "$v" ]]; then fail "$k is not set in $ENV_ROOT: the compose overlay falls back to the PRODUCTION NAS path for the $what"
  elif [[ "$v" =~ $PROD_NAS ]]; then fail "$k=$v is a PRODUCTION NAS folder"
  elif [[ ! -d "$v" ]]; then fail "$k=$v does not exist on this host (make it: mkdir -p $v)"
  else ok "$k=$v (a folder that is not on the production NAS)"; fi
done
[[ -n "$(vbe UPLOADS_REQUIRE_MARKER)" && "$(lc "$(vbe UPLOADS_REQUIRE_MARKER)")" != "false" ]] && warn "UPLOADS_REQUIRE_MARKER is on: it is the production-share check and will refuse a local folder"

echo "== settings the HA change needs, and secrets"
[[ "$(vbe SESSION_STORE)" == "postgres" ]] && ok "SESSION_STORE=postgres (sessions shared with the other node)" || fail "SESSION_STORE is '$(vbe SESSION_STORE)': with the default the two nodes do not share sessions"
[[ -n "$(vbe SESSION_SECRET)" ]] && ok "SESSION_SECRET is set (fingerprint $(fp "$(vbe SESSION_SECRET)"))" || fail "SESSION_SECRET is empty"
[[ -n "$(vbe JWT_SECRET)" ]] && ok "JWT_SECRET is set (fingerprint $(fp "$(vbe JWT_SECRET)"))" || fail "JWT_SECRET is empty"
[[ -n "$(vbe INTEGRATION_SECRETS_KEY)" ]] && ok "INTEGRATION_SECRETS_KEY is set (fingerprint $(fp "$(vbe INTEGRATION_SECRETS_KEY)"))" || warn "INTEGRATION_SECRETS_KEY is empty"
echo "         the three fingerprints must DIFFER from production's. On the production host: grep -E '^(SESSION_SECRET|JWT_SECRET|INTEGRATION_SECRETS_KEY)=' backend/.env | cut -d= -f2- | sha256sum | cut -c1-12   (once per line)"
[[ -n "$(vbe TRUST_PROXY)" ]] && ok "TRUST_PROXY=$(vbe TRUST_PROXY)" || fail "TRUST_PROXY is empty: behind the frontend nginx the client address would be the proxy's"
[[ "$(lc "$(vbe BACKEND_API_ONLY)")" == "true" ]] && ok "BACKEND_API_ONLY=true" || warn "BACKEND_API_ONLY is '$(vbe BACKEND_API_ONLY)': the backend would also serve pages and /api-docs"
if [[ "$(vbe HTTP_KEEPALIVE_TIMEOUT_MS)" =~ ^[0-9]+$ ]] && (( $(vbe HTTP_KEEPALIVE_TIMEOUT_MS) >= 90000 )); then
  ok "HTTP_KEEPALIVE_TIMEOUT_MS=$(vbe HTTP_KEEPALIVE_TIMEOUT_MS) (longer than the nginx's 10 s and the ALB's 75 s idle timeout, so the proxy closes idle connections first)"
else
  warn "HTTP_KEEPALIVE_TIMEOUT_MS is '$(vbe HTTP_KEEPALIVE_TIMEOUT_MS)': Node's 5 s default is shorter than the nginx's 10 s (a save/POST can hit a connection Node just closed), and anything under the ALB's 75 s idle timeout lets Node close first. Set 90000"
fi

echo "== what already runs on this host"
if command -v docker >/dev/null 2>&1; then
  if docker ps --format '{{.Names}}' | grep -qx klip-backend; then
    running="$(docker exec klip-backend printenv DB_HOST 2>/dev/null || true)"
    case "$running" in "$PROD_RDS"*) fail "the RUNNING klip-backend uses the PRODUCTION RDS ($running): stop it now (docker stop klip-backend; docker update --restart=no klip-backend)" ;; *) warn "klip-backend is running (DB_HOST $running): the deploy replaces it" ;; esac
  else ok "klip-backend is not running"; fi
else
  warn "docker is not installed: the container checks were skipped"
fi
crons="$(crontab -l 2>/dev/null | grep -v '^[[:space:]]*#' | grep -v '^[[:space:]]*$' || true)"
[[ -n "$crons" ]] && warn "root crontab has active lines (cloned from Zone A?): $(printf '%s\n' "$crons" | wc -l) line(s). Read them: crontab -l" || ok "no active cron lines"

echo "== the pilot database answers, and carries no integration settings of production"
if [[ -n "$dbhost" || -n "$dbhost_be" ]] && [[ -n "$dbuser" && -n "$dbpass" && -n "$dbname" ]]; then
  # shellcheck source=../zone-b-pilot/_pg.sh
  . "$HERE/../zone-b-pilot/_pg.sh"
  h="${dbhost:-$dbhost_be}"
  rows="$(PGPASSWORD="$dbpass" pg_tool psql -h "$h" -p "$dbport" -U "$dbuser" -d "$dbname" -Atc "SELECT CASE WHEN to_regclass('public.integration_settings') IS NULL THEN 0 ELSE (SELECT count(*) FROM integration_settings) END" </dev/null 2>/dev/null || echo "?")"
  case "$rows" in
    0) ok "integration_settings is empty: every integration reads .env (off)" ;;
    "?"|"") warn "could not query $h:$dbport/$dbname from this host (client tools, network or credentials); not checked" ;;
    *) fail "integration_settings has $rows row(s): settings saved in production's Integrations menu override .env. Run: bash ../zone-b-pilot/copy-db.sh --neutralise-only" ;;
  esac
else
  [[ -z "$dbhost" ]] && warn "DB_HOST is unset in $ENV_ROOT, so the overlay default (the staging RDS) applies; not checked"
fi

echo; if [[ "$FAILS" -eq 0 ]]; then echo "result: all checks passed for 'be'."; exit 0; else echo "result: $FAILS problem(s). Fix them, then run this again. Nothing was started."; exit 1; fi
