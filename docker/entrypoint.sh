#!/bin/sh
# Starts one Octadash role. Every role applies pending migrations first
# (safe to run in parallel); set OCTADASH_MIGRATE_ON_START=false to skip.
set -e

# Backups are commands, not roles: `octadash backup`, `octadash backups`,
# `octadash restore latest`. They come first so OCTADASH_ROLE (set on Coolify)
# does not turn `docker exec ... octadash backup` into a second worker.
case "${1:-}" in
  backup | backups | restore)
    exec node /app/worker/backup.js "$@"
    ;;
esac

# OCTADASH_ROLE picks the role where the command cannot be set (a Docker Image
# application on Coolify); otherwise the first argument does.
role="${OCTADASH_ROLE:-${1:-web}}"

# Postgres and ClickHouse. The ingest passes "postgres": it must start and
# accept data even while ClickHouse is down (Valkey holds it).
migrate() {
  if [ "${OCTADASH_MIGRATE_ON_START:-true}" = "true" ]; then
    node /app/worker/migrate.js "$@"
  fi
}

case "$role" in
  web)
    migrate
    cd /app/web
    export HOSTNAME=0.0.0.0 PORT="${PORT:-3000}"
    exec node apps/web/server.js
    ;;
  ingest)
    migrate postgres
    exec node /app/ingest/index.js
    ;;
  worker)
    migrate
    exec node /app/worker/index.js
    ;;
  migrate)
    exec node /app/worker/migrate.js
    ;;
  probe)
    # Checks the monitors from another place; no database, so no migrations.
    exec node /app/probe/index.js
    ;;
  *)
    exec "$@"
    ;;
esac
