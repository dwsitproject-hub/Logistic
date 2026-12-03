#!/usr/bin/env bash
# Shared helper of the Zone B pilot scripts (sourced, never run on its own): run a PostgreSQL client tool (psql, pg_dump, pg_restore) from the host when it is installed, otherwise from
# a throw-away `postgres:<PG_CLIENT_TAG>` container on the host network (so it reaches exactly what the host reaches, and nothing else). The Zone B hosts are not guaranteed to have
# the client tools; they do have Docker.
#
#   PGPASSWORD=... pg_tool psql -h HOST -U USER -d DB -Atc 'SELECT 1'
#
# The password travels in the environment (`docker run -e PGPASSWORD`, name only), never on a command line. PG_WORKDIR, when set, is mounted at the same path inside the container so a
# dump file path works for both. PG_CLIENT_TAG (default 17-alpine) must be at least the version of the NEWEST server involved: pg_dump refuses an older client than its server. A
# newer client than the target server is fine, with a harmless warning about settings the older server does not know (copy-db.sh filters those).
# PG_DOCKER_NETWORK (default host) names the Docker network the throw-away client joins; only tests need another one.

pg_tool() {
  local tool="$1"; shift
  if command -v "$tool" >/dev/null 2>&1; then
    "$tool" "$@"
    return
  fi
  if ! command -v docker >/dev/null 2>&1; then
    echo "neither $tool nor docker is installed on this host (apt install postgresql-client, or install Docker)" >&2
    return 127
  fi
  local mount=()
  [[ -n "${PG_WORKDIR:-}" ]] && mount=(-v "$PG_WORKDIR:$PG_WORKDIR")
  local stdin=(); [[ "${PG_STDIN:-0}" == "1" ]] && stdin=(-i)   # -i only when the caller pipes SQL in: otherwise the client would swallow what waits on this script's stdin
  docker run --rm "${stdin[@]}" --network "${PG_DOCKER_NETWORK:-host}" -e PGPASSWORD "${mount[@]}" "postgres:${PG_CLIENT_TAG:-17-alpine}" "$tool" "$@"
}
