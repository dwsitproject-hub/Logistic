#!/usr/bin/env bash
#
# Rolling release of the KLIP Zone B pilot.
#
#   bash release.sh be <branch>     build the backend image, migrate ONCE, then replace backend-1 and backend-2 one at a time (each only after the last is healthy)
#   bash release.sh fe <branch>     build the frontend image, then (re)start the frontend and the nginx
#
# Runs preflight.sh first and stops if it fails. The previous backend image is kept as :prev, so going back is `docker tag klip-pilot-backend:prev klip-pilot-backend:current`
# and a recreate. Run it from a SEPARATE clone (e.g. /opt/klip-pilot-src), never from the production checkout: it switches branch.
# Not run by the author (no Docker on the machine it was written on).

set -euo pipefail

ROLE="${1:-}"; BRANCH="${2:-}"
[[ ("$ROLE" == "be" || "$ROLE" == "fe") && -n "$BRANCH" ]] || { echo "usage: bash release.sh be|fe <branch>"; exit 2; }

HERE="$(cd "$(dirname "$0")" && pwd)"
REPO="$(cd "$HERE/../.." && pwd)"
PILOT_DIR="${KLIP_PILOT_DIR:-/opt/klip-pilot}"
SETTINGS="$PILOT_DIR/pilot.env"

# A production checkout carries backend/.env. This script switches branch and builds from the tree: it must never run there.
if [[ -f "$REPO/backend/.env" ]]; then
  echo "REFUSED: $REPO has backend/.env, so it looks like a PRODUCTION checkout. Use a separate clone for the pilot (git clone <repo> /opt/klip-pilot-src)."
  exit 1
fi

# The code is updated FIRST and the script then starts again from the new files. The pull replaces this very script, preflight.sh and the compose file; bash had already read the OLD
# text of this script and went on running it against the NEW compose file (seen 2026-12-09: the old fe branch built only `frontend`, so the nginx, which now needs
# frontend-commdocs, never started and both pilot frontends were down). KLIP_RELEASE_REEXEC stops the second start from pulling again.
if [[ -z "${KLIP_RELEASE_REEXEC:-}" ]]; then
  echo "== code: $BRANCH"
  git -C "$REPO" fetch origin "$BRANCH"
  git -C "$REPO" checkout "$BRANCH"
  git -C "$REPO" pull --ff-only origin "$BRANCH"
  echo "   at $(git -C "$REPO" log --oneline -1)"
  KLIP_RELEASE_REEXEC=1 exec bash "$HERE/release.sh" "$@"
fi

bash "$HERE/preflight.sh" "$ROLE"

COMPOSE=(docker compose -p klip-pilot -f "$HERE/docker-compose.ha.yml" --env-file "$SETTINGS")

wait_healthy() {
  local name="$1" i status
  for i in $(seq 1 60); do
    status="$(docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}' "$name" 2>/dev/null || echo missing)"
    [[ "$status" == "healthy" ]] && { echo "   $name healthy"; return 0; }
    sleep 3
  done
  echo "   $name did not become healthy in 180 s (last status: $status). Stopping here; the other node was not touched."
  docker logs --tail 30 "$name" 2>&1 | sed 's/^/   | /'
  return 1
}

if [[ "$ROLE" == "be" ]]; then
  docker tag klip-pilot-backend:current klip-pilot-backend:prev 2>/dev/null && echo "== kept the running image as :prev" || true
  echo "== build"
  "${COMPOSE[@]}" build backend-1
  echo "== migrations, once (the containers start with SKIP_DB_MIGRATIONS=true)"
  "${COMPOSE[@]}" run --rm --no-deps --entrypoint node backend-1 dist/database/migrate.js
  echo "== mail catcher"
  "${COMPOSE[@]}" up -d mailpit
  # PILOT_BE_NODES=1 on a host that carries ONE backend (the Zone A test backend 172.28.85.51); default 2 (both containers on one host, as on 172.28.96.51).
  NODES="$(grep -E '^PILOT_BE_NODES=' "$SETTINGS" | tail -1 | cut -d= -f2 | sed 's/[[:space:]#].*//')"
  [[ "$NODES" == "1" ]] || NODES=2
  echo "== rolling replace, one node at a time ($NODES backend container(s) on this host)"
  for n in $(seq 1 "$NODES"); do
    "${COMPOSE[@]}" up -d --no-deps --force-recreate "backend-$n"
    wait_healthy "klip-pilot-be-$n"
  done
  echo "== done: $NODES backend(s) healthy. Next: bash preflight.sh fe && bash release.sh fe $BRANCH"
else
  echo "== build"
  "${COMPOSE[@]}" build frontend frontend-commdocs
  echo "== (re)start frontend, Commercial Documents frontend and nginx"
  "${COMPOSE[@]}" up -d --no-deps --force-recreate frontend
  wait_healthy "klip-pilot-fe" || true
  # The COD frontend must exist BEFORE the nginx (re)starts: nginx refuses to start when an upstream name does not resolve.
  "${COMPOSE[@]}" up -d --no-deps --force-recreate frontend-commdocs
  wait_healthy "klip-pilot-cod" || true
  "${COMPOSE[@]}" up -d --no-deps --force-recreate nginx
  wait_healthy "klip-pilot-nginx"
  FE_PORT="$(grep -E '^PILOT_FE_PORT=' "$SETTINGS" | tail -1 | cut -d= -f2 | sed 's/[[:space:]#].*//')"
  COD_PORT="$(grep -E '^PILOT_COD_PORT=' "$SETTINGS" | tail -1 | cut -d= -f2 | sed 's/[[:space:]#].*//')"
  echo "== done: http://<this server>:${FE_PORT} /health (KLIP) and http://<this server>:${COD_PORT:-8087} /health (Commercial Documents) should answer 200"
fi
