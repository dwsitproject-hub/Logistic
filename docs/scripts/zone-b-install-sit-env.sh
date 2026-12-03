#!/usr/bin/env bash
#
# Put the SIT settings on a ZONE B host (HA test against the SIT database), so a cloned PRODUCTION .env is never what a deploy reads.
#
#   On the Zone B BACKEND host (172.28.96.51):
#     bash zone-b-install-sit-env.sh backend [--sit-host 172.28.92.57] [--ssh-port 22] [--ssh-user root] [--node-name klip-be-b] [--dry-run]
#   On the Zone B FRONTEND host (172.28.96.50):
#     bash zone-b-install-sit-env.sh frontend [--sit-host 172.28.92.56] [--ssh-port 22] [--ssh-user root] [--dry-run]
#   Without SSH from Zone B to SIT: copy the files to a folder on the Zone B host first (WinSCP), named env.sit (and backend.env.sit for the backend), then
#     bash zone-b-install-sit-env.sh backend --from-dir /root/sit-env
#
# What it does, in order, and stops at the first problem:
#   1. refuses to run anywhere but the Zone B host of that role (a 172.28.96.x address; .51 backend, .50 frontend). Run on SIT or on ECS-DB it would overwrite THEIR .env.
#   2. fetches the SIT files (scp) or reads them from --from-dir, into a private temporary folder (mode 700).
#   3. checks them: backend DB_HOST must be the SIT RDS instance, nothing may name the PRODUCTION RDS instance, KLIP_ENV must not be prod, DB_PASSWORD must be set.
#   4. applies the Zone B settings to the copies (see ZONE_B SETTINGS below).
#   5. backs up the files it replaces as <file>.before-sit-<timestamp> (the cloned production settings stay on the host, nothing is deleted), installs the new ones.
#   6. prints the non-secret settings and a short fingerprint of each secret, never a secret value.
# --dry-run does 1-4 and 6 and installs nothing.
#
# It never starts, stops or builds anything. The deploy is a separate step: DEPLOY_BRANCH=ha bash docs/scripts/deploy-sit.sh backend|frontend.
#
# Self-contained on purpose (fetched with `git show origin/ha:docs/scripts/zone-b-install-sit-env.sh > /tmp/zb-env.sh`). The whole body is main(), see deploy-sit.sh for why.

set -euo pipefail

main() {

ROLE="${1:-}"
[[ $# -gt 0 ]] && shift

KLIP_DIR="${KLIP_DIR:-/opt/klip}"
SIT_HOST=""
SSH_PORT="22"
SSH_USER="root"
FROM_DIR=""
DRY=0
NODE_NAME="klip-be-b"
SIT_DB_PREFIX="${EXPECT_DB_HOST_PREFIX:-pgm-d9jx9o06qae8gf3h}"
PROD_DB_PREFIX="pgm-d9jn3khh0b3907w4"
ZONE_B_BACKEND_IP="172.28.96.51"
ZONE_B_FRONTEND_IP="172.28.96.50"

die()  { printf '\n  ERROR: %s\n\n' "$*" >&2; exit 1; }
step() { printf '\n== %s\n' "$*"; }

case "$ROLE" in
  backend)  SIT_HOST="172.28.92.57"; WANT_IP="$ZONE_B_BACKEND_IP" ;;
  frontend) SIT_HOST="172.28.92.56"; WANT_IP="$ZONE_B_FRONTEND_IP" ;;
  *) die "usage: bash zone-b-install-sit-env.sh backend|frontend [--sit-host IP] [--ssh-port N] [--ssh-user U] [--from-dir DIR] [--node-name NAME] [--dry-run]" ;;
esac

while [[ $# -gt 0 ]]; do
  case "$1" in
    --sit-host)  SIT_HOST="${2:?--sit-host needs a value}"; shift 2 ;;
    --ssh-port)  SSH_PORT="${2:?--ssh-port needs a value}"; shift 2 ;;
    --ssh-user)  SSH_USER="${2:?--ssh-user needs a value}"; shift 2 ;;
    --from-dir)  FROM_DIR="${2:?--from-dir needs a folder}"; shift 2 ;;
    --node-name) NODE_NAME="${2:?--node-name needs a value}"; shift 2 ;;
    --dry-run)   DRY=1; shift ;;
    *) die "unknown option: $1" ;;
  esac
done

# --- 1. the right host -------------------------------------------------------------------------------------------------------------------
step "where we are"
printf '  role      : %s\n  host      : %s\n  directory : %s\n' "$ROLE" "$(hostname)" "$KLIP_DIR"
[[ -d "$KLIP_DIR" ]] || die "$KLIP_DIR does not exist on this host."
if [[ "${ZONEB_ENV_ALLOW_ANY_HOST:-}" == "1" ]]; then
  printf '  ZONEB_ENV_ALLOW_ANY_HOST=1: host check skipped (tests only)\n'
else
  MY_IPS="$(hostname -I 2>/dev/null || true)"
  [[ -n "$MY_IPS" ]] || die "cannot read this host's addresses (hostname -I)."
  case " $MY_IPS " in
    *" $WANT_IP "*) printf '  this host has %s: the Zone B %s host\n' "$WANT_IP" "$ROLE" ;;
    *) die "this host is not $WANT_IP (addresses: $MY_IPS). This script writes the SIT settings and must only run on the Zone B $ROLE host. Run on SIT or on ECS-DB it would overwrite their .env." ;;
  esac
fi

# --- 2. fetch ------------------------------------------------------------------------------------------------------------------------------
STAGE="$(umask 077; mktemp -d /tmp/zb-env.XXXXXX)"
trap 'rm -rf "$STAGE"' EXIT

if [[ "$ROLE" == "backend" ]]; then
  FILES=("env:.env:env.sit" "backend:backend/.env:backend.env.sit")
else
  FILES=("env:.env:env.sit")
fi

step "SIT files"
for spec in "${FILES[@]}"; do
  IFS=':' read -r tag rel local_name <<<"$spec"
  if [[ -n "$FROM_DIR" ]]; then
    [[ -s "$FROM_DIR/$local_name" ]] || die "$FROM_DIR/$local_name is missing or empty."
    cp "$FROM_DIR/$local_name" "$STAGE/$tag"
    printf '  %-16s from %s/%s\n' "$rel" "$FROM_DIR" "$local_name"
  else
    printf '  %-16s from %s@%s:%s/%s (ssh port %s; the password prompt is yours)\n' "$rel" "$SSH_USER" "$SIT_HOST" "$KLIP_DIR" "$rel" "$SSH_PORT"
    scp -P "$SSH_PORT" -o ConnectTimeout=10 "$SSH_USER@$SIT_HOST:$KLIP_DIR/$rel" "$STAGE/$tag" \
      || die "scp from $SIT_HOST failed. Copy the files by hand (WinSCP) into a folder, then: bash zone-b-install-sit-env.sh $ROLE --from-dir <folder>"
  fi
  [[ -s "$STAGE/$tag" ]] || die "$rel from SIT is empty."
  chmod 600 "$STAGE/$tag"
done

# --- 3. checks ------------------------------------------------------------------------------------------------------------------------------
val() { grep -E "^$2=" "$1" | tail -n 1 | cut -d= -f2- | sed -e 's/^"//' -e 's/"$//' -e "s/^'//" -e "s/'\$//" || true; }
fp()  { if [[ -n "$1" ]]; then printf '%s' "$1" | sha256sum | cut -c1-12; else printf '(not set)'; fi; }

step "checks on the SIT files"
for spec in "${FILES[@]}"; do
  IFS=':' read -r tag rel _ <<<"$spec"
  f="$STAGE/$tag"
  if grep -q "$PROD_DB_PREFIX" "$f"; then die "$rel names the PRODUCTION RDS instance ($PROD_DB_PREFIX). These are not SIT's files. Nothing was changed."; fi
  if grep -qiE '^KLIP_ENV=("|'"'"')?prod' "$f"; then die "$rel has KLIP_ENV=prod. Not SIT's file. Nothing was changed."; fi
  printf '  %-12s no production RDS, KLIP_ENV is not prod\n' "$rel"
  if [[ "$ROLE" == "backend" ]]; then
    DBH="$(val "$f" DB_HOST)"
    [[ "$DBH" == "$SIT_DB_PREFIX"* ]] || die "$rel: DB_HOST is '${DBH:-(not set)}', expected $SIT_DB_PREFIX... (the SIT RDS instance). Nothing was changed."
    [[ -n "$(val "$f" DB_PASSWORD)" ]] || printf '  WARNING: %s has no DB_PASSWORD (it may live in the other file)\n' "$rel"
    printf '  %-12s DB_HOST is the SIT RDS instance\n' "$rel"
  fi
done

# --- 4. ZONE_B SETTINGS -----------------------------------------------------------------------------------------------------------------------
# set_kv FILE KEY VALUE: drop any existing KEY= line, append the new one (idempotent, keeps the file's mode).
set_kv() {
  local f="$1" k="$2" v="$3"
  { grep -v "^${k}=" "$f" || true; printf '%s=%s\n' "$k" "$v"; } > "$f.new"
  cat "$f.new" > "$f"
  rm -f "$f.new"
}

step "Zone B settings applied to the copies"
if [[ "$ROLE" == "backend" ]]; then
  B="$STAGE/backend"
  set_kv "$B" KLIP_NODE_NAME "$NODE_NAME"          # the "node" on every log line
  set_kv "$B" SCHEDULER_ENABLED false              # a passive node: never the schedule leader, until phase 5
  set_kv "$B" SKIP_DB_MIGRATIONS true              # migrations run once, from the node that deploys them, never from two nodes starting
  set_kv "$B" SAP_STARTUP_STALE_MINUTES 30         # two backends: a leader change must not fail a manual SAP import that is still running
  set_kv "$B" TRUST_PROXY 1                        # one proxy hop: the frontend nginx
  set_kv "$B" BACKEND_API_ONLY true                # /api, /auth/oidc and the health checks only (HA rule R3)
  printf '  backend/.env: KLIP_NODE_NAME=%s SCHEDULER_ENABLED=false SKIP_DB_MIGRATIONS=true SAP_STARTUP_STALE_MINUTES=30 TRUST_PROXY=1 BACKEND_API_ONLY=true\n' "$NODE_NAME"
else
  F="$STAGE/env"
  set_kv "$F" BACKEND_INTERNAL_URL "http://${ZONE_B_BACKEND_IP}:5001"   # Next.js rewrites /api here until the nginx of phase 2 is in front
  set_kv "$F" FRONTEND_PORT 3001                                          # the host nginx owns port 80; Next.js stays on 3001 (the ALB reaches nginx)
  printf '  .env: BACKEND_INTERNAL_URL=http://%s:5001 FRONTEND_PORT=3001\n' "$ZONE_B_BACKEND_IP"
  printf '  NOTE: BACKEND_INTERNAL_URL and every NEXT_PUBLIC_* value are read at BUILD time: rebuild the frontend (deploy-sit.sh frontend) after this.\n'
fi

# --- 5. install -----------------------------------------------------------------------------------------------------------------------------
TS="$(date +%Y%m%d-%H%M%S)"
if [[ "$DRY" == "1" ]]; then
  step "dry run: nothing installed"
else
  step "installing (the files replaced are kept as .before-sit-$TS)"
  for spec in "${FILES[@]}"; do
    IFS=':' read -r tag rel _ <<<"$spec"
    target="$KLIP_DIR/$rel"
    if [[ -f "$target" ]]; then
      cp -p "$target" "$target.before-sit-$TS"
      printf '  kept   %s.before-sit-%s\n' "$rel" "$TS"
      cat "$STAGE/$tag" > "$target"     # content only: the target keeps its owner and mode
    else
      install -m 600 "$STAGE/$tag" "$target"
    fi
    printf '  wrote  %s\n' "$rel"
  done
fi

# --- 6. what ended up there ------------------------------------------------------------------------------------------------------------------
step "result (non-secret settings; secrets as a 12-character fingerprint only)"
show() { local f="$1" k; shift; for k in "$@"; do local v; v="$(val "$f" "$k")"; [[ -n "$v" ]] && printf '  %-28s %s\n' "$k" "$v"; done; return 0; }
if [[ "$ROLE" == "backend" ]]; then
  show "$STAGE/env" DB_HOST DB_NAME DB_PORT KLIP_SAP_IMPORT_MOUNT KLIP_UPLOAD_MOUNT KLIP_FAIL_ON_LOCAL_DB
  show "$STAGE/backend" DB_HOST DB_NAME KLIP_ENV KLIP_NODE_NAME SCHEDULER_ENABLED SKIP_DB_MIGRATIONS SAP_STARTUP_STALE_MINUTES TRUST_PROXY BACKEND_API_ONLY SESSION_STORE
  printf '  JWT_SECRET fingerprint              %s\n' "$(fp "$(val "$STAGE/backend" JWT_SECRET)")"
  printf '  SESSION_SECRET fingerprint          %s\n' "$(fp "$(val "$STAGE/backend" SESSION_SECRET)")"
  printf '  INTEGRATION_SECRETS_KEY fingerprint %s\n' "$(fp "$(val "$STAGE/backend" INTEGRATION_SECRETS_KEY)")"
  printf '  (compare these three with the SIT backend: they must be identical on both nodes)\n'
else
  show "$STAGE/env" BACKEND_INTERNAL_URL FRONTEND_PORT NEXT_PUBLIC_API_URL NEXT_PUBLIC_JPS_ENABLED NEXT_PUBLIC_COMMDOCS_URL
fi

printf '\n  SIT-ENV-OK%s\n' "$([[ "$DRY" == "1" ]] && printf ' (dry run, nothing installed)')"
printf '  next: cd %s && DEPLOY_BRANCH=ha bash docs/scripts/deploy-sit.sh %s\n\n' "$KLIP_DIR" "$ROLE"
}

main "$@"; exit
