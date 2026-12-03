#!/usr/bin/env bash
#
# A TEST vhost on the Zone B frontend host: nginx in front of Next.js and of TWO backends (HA phase 2), on its own port, so nothing that already runs on this shared nginx changes.
#
#   bash zone-b-nginx-test-vhost.sh install [--port 8089] [--backend-a 172.28.92.57:5001] [--backend-b 172.28.96.51:5001] [--frontend 127.0.0.1:3001]
#   bash zone-b-nginx-test-vhost.sh status  [--port 8089]
#   bash zone-b-nginx-test-vhost.sh remove
#
# Defaults: backend A = the SIT backend, backend B = the Zone B backend (both on the SIT database), so a login through this vhost lands on either one and proves sessions and cache
# signals across two nodes. The response carries X-Klip-Upstream (which backend answered); /health goes to Next.js (the ALB health check of phase 4).
#
# It renders docs/nginx/klip-ha.conf.template (from the checkout, so deploy the frontend from branch ha first), writes /etc/nginx/sites-available/klip-ha-test.conf, links it into
# sites-enabled, runs `nginx -t`, and reloads ONLY if that passes. If the test fails the link is removed and nothing was reloaded. The existing klip.kpndomain.com vhost, which still
# proxies to the PRODUCTION backend, is not touched. `remove` undoes it.
#
# Refuses to run anywhere but the Zone B frontend host (172.28.96.50).

set -euo pipefail

main() {

CMD="${1:-}"
[[ $# -gt 0 ]] && shift

KLIP_DIR="${KLIP_DIR:-/opt/klip}"
NGINX_DIR="${NGINX_DIR:-/etc/nginx}"
NGINX_CMD="${NGINX_CMD:-nginx}"
PORT="8089"
BACKEND_A="172.28.92.57:5001"
BACKEND_B="172.28.96.51:5001"
FRONTEND="127.0.0.1:3001"
CIDR_A="172.28.80.0/20"
CIDR_B="172.28.96.0/20"
NAME="klip-ha-test"
AVAILABLE="$NGINX_DIR/sites-available/$NAME.conf"
ENABLED="$NGINX_DIR/sites-enabled/$NAME.conf"
TEMPLATE="$KLIP_DIR/docs/nginx/klip-ha.conf.template"

die()  { printf '\n  ERROR: %s\n\n' "$*" >&2; exit 1; }
step() { printf '\n== %s\n' "$*"; }

case "$CMD" in install|status|remove) ;; *) die "usage: bash zone-b-nginx-test-vhost.sh install|status|remove [--port N] [--backend-a H:P] [--backend-b H:P] [--frontend H:P]" ;; esac

while [[ $# -gt 0 ]]; do
  case "$1" in
    --port)      PORT="${2:?--port needs a value}"; shift 2 ;;
    --backend-a) BACKEND_A="${2:?}"; shift 2 ;;
    --backend-b) BACKEND_B="${2:?}"; shift 2 ;;
    --frontend)  FRONTEND="${2:?}"; shift 2 ;;
    *) die "unknown option: $1" ;;
  esac
done

if [[ "${ZONEB_NGINX_ALLOW_ANY_HOST:-}" != "1" ]]; then
  case " $(hostname -I 2>/dev/null || true) " in
    *" 172.28.96.50 "*) ;;
    *) die "this is not the Zone B frontend host (172.28.96.50). This vhost belongs on that host only." ;;
  esac
fi

[[ "$PORT" =~ ^[0-9]+$ ]] && (( PORT >= 1024 && PORT <= 65535 )) || die "--port must be a number from 1024 to 65535 (never 80 or 443: the other applications on this nginx use them)."
for v in "$BACKEND_A" "$BACKEND_B" "$FRONTEND"; do
  [[ "$v" =~ ^[A-Za-z0-9._-]+:[0-9]+$ ]] || die "'$v' is not host:port."
done

reload_nginx() {
  step "nginx -t"
  if ! "$NGINX_CMD" -t; then return 1; fi
  step "reload (graceful: running requests finish; every vhost on this nginx reloads)"
  "$NGINX_CMD" -s reload
}

if [[ "$CMD" == "status" ]]; then
  step "status"
  [[ -f "$AVAILABLE" ]] && printf '  config  : %s\n' "$AVAILABLE" || printf '  config  : not installed\n'
  [[ -L "$ENABLED" ]] && printf '  enabled : %s\n' "$ENABLED" || printf '  enabled : no\n'
  grep -E '^\s*(listen|server )' "$AVAILABLE" 2>/dev/null | sed 's/^/    /' || true
  exit 0
fi

if [[ "$CMD" == "remove" ]]; then
  step "removing the test vhost"
  rm -f "$ENABLED"
  [[ -f "$AVAILABLE" ]] && mv "$AVAILABLE" "$AVAILABLE.removed-$(date +%Y%m%d-%H%M%S)" && printf '  config kept as %s.removed-<time>\n' "$AVAILABLE"
  reload_nginx || die "nginx -t failed after removing the link: something else on this nginx is wrong. The link is already gone."
  printf '\n  removed\n\n'
  exit 0
fi

# --- install ---------------------------------------------------------------------------------------------------------------------------------
[[ -f "$TEMPLATE" ]] || die "$TEMPLATE not found. Deploy the frontend from branch ha first (DEPLOY_BRANCH=ha bash docs/scripts/deploy-sit.sh frontend), or git fetch origin ha && git checkout ha."
[[ -d "$NGINX_DIR/sites-available" && -d "$NGINX_DIR/sites-enabled" ]] || die "$NGINX_DIR/sites-available or sites-enabled is missing: this nginx is laid out differently."

if command -v ss >/dev/null 2>&1 && [[ ! -f "$AVAILABLE" ]]; then
  if ss -ltn "( sport = :$PORT )" 2>/dev/null | grep -q LISTEN; then die "port $PORT is already in use on this host. Pick another with --port."; fi
fi

step "rendering $TEMPLATE"
printf '  listen            : %s\n  backend A         : %s\n  backend B         : %s\n  frontend (Next.js): %s\n' "$PORT" "$BACKEND_A" "$BACKEND_B" "$FRONTEND"
RENDERED="$(mktemp /tmp/klip-ha-test.XXXXXX)"
trap 'rm -f "$RENDERED"' EXIT
sed \
  -e "s#\${BACKEND_A}#${BACKEND_A}#g" \
  -e "s#\${BACKEND_B}#${BACKEND_B}#g" \
  -e "s#\${FRONTEND_UPSTREAM}#${FRONTEND}#g" \
  -e "s#\${KLIP_SERVER_NAME}#_#g" \
  -e "s#\${TRUSTED_PROXY_CIDR_A}#${CIDR_A}#g" \
  -e "s#\${TRUSTED_PROXY_CIDR_B}#${CIDR_B}#g" \
  -e "s#listen 80;#listen ${PORT};#" \
  -e "s#listen \[::\]:80;#listen [::]:${PORT};#" \
  -e 's#klip_backend#klip_ha_test_backend#g' \
  -e 's#klip_frontend#klip_ha_test_frontend#g' \
  -e 's#\$klip_proto#$klip_ha_test_proto#g' \
  -e '/add_header Referrer-Policy/a\    add_header X-Klip-Upstream $upstream_addr always;' \
  "$TEMPLATE" > "$RENDERED"
# upstream and map names are global in nginx: ours are renamed so they cannot collide with the vhosts already here.
LEFT="$(grep -v '^[[:space:]]*#' "$RENDERED" | grep -o '\${[A-Za-z_]*}' | sort -u | tr '\n' ' ' || true)"   # comments may mention ${NAMES}; only real directives count
if [[ -n "${LEFT// /}" ]]; then die "the template still has an unfilled variable: $LEFT"; fi

PREVIOUS=""
if [[ -f "$AVAILABLE" ]]; then PREVIOUS="$AVAILABLE.before-$(date +%Y%m%d-%H%M%S)"; cp -p "$AVAILABLE" "$PREVIOUS"; fi
install -m 644 "$RENDERED" "$AVAILABLE"
ln -sfn "$AVAILABLE" "$ENABLED"
printf '  wrote %s\n  linked %s\n' "$AVAILABLE" "$ENABLED"

if ! reload_nginx; then
  printf '\n  nginx -t FAILED: undoing, nothing was reloaded.\n' >&2
  rm -f "$ENABLED"
  if [[ -n "$PREVIOUS" ]]; then cp -p "$PREVIOUS" "$AVAILABLE"; else rm -f "$AVAILABLE"; fi
  die "the generated config did not pass nginx -t. The link was removed; the other vhosts are untouched."
fi

printf '\n  installed. Try, on this host:\n'
printf '    curl -sI http://127.0.0.1:%s/health | head -3\n' "$PORT"
printf '    for i in $(seq 1 12); do curl -s -o /dev/null -D - http://127.0.0.1:%s/api/health | grep -i x-klip-upstream; done | sort | uniq -c\n' "$PORT"
printf '  undo:  bash zone-b-nginx-test-vhost.sh remove\n\n'
}

main "$@"; exit
