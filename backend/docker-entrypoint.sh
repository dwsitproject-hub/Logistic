#!/bin/sh
set -e
echo "[klip-backend] Ensuring upload directories exist..."
mkdir -p uploads/claim-mutu uploads/documents \
  "uploads/SAP Data/Original" "uploads/SAP Data/Success" "uploads/SAP Data/Failed"
# HA: SKIP_DB_MIGRATIONS=true starts the server without migrating, for a host whose migrations run as ONE separate job (docker compose run --rm backend node dist/database/migrate.js).
# Left unset, every container still migrates at start, as before; migrate.js takes an advisory lock, so two nodes starting together do not collide.
if [ "${SKIP_DB_MIGRATIONS:-false}" = "true" ]; then
  echo "[klip-backend] SKIP_DB_MIGRATIONS=true: migrations and seed are not run by this container."
else
  echo "[klip-backend] Running database migrations..."
  node dist/database/migrate.js
  echo "[klip-backend] Seeding default users (admin, trading, etc.)..."
  node dist/database/seed.js
  echo "[klip-backend] Migrations and seed done."
fi
echo "[klip-backend] Starting server..."
exec node dist/server.js
