#!/bin/sh
# Backup and restore, end to end, the way someone who lost their server would
# do it: install with docker-compose.yml, put data in Postgres, ClickHouse and
# the file storage, back up to a second S3 store, delete every volume of the
# install, start it again empty, restore, and check that everything came back.
#
#   OCTADASH_VERSION=<image tag> scripts/test-backup.sh
#
# Uses the image ghcr.io/octadash/octadash:$OCTADASH_VERSION (CI builds it as
# `ci`), a project of its own and a throwaway env file. Removes all of it at
# the end.
set -eu
cd "$(dirname "$0")/.."

export COMPOSE_PROJECT_NAME=octadash-backup-test
export OCTADASH_VERSION="${OCTADASH_VERSION:-edge}"
work="$(mktemp -d)"
# The curl container runs as its own user: it reads and writes here.
chmod 777 "$work"
env_file="$work/.env"
compose() {
  docker compose --env-file "$env_file" -f docker-compose.yml -f scripts/backup-test.compose.yml "$@"
}
cleanup() {
  status=$?
  if [ "$status" -ne 0 ]; then compose logs --tail 80 || true; fi
  compose down -v --remove-orphans >/dev/null 2>&1 || true
  rm -rf "$work"
  exit "$status"
}
trap cleanup EXIT

step() { printf '\n== %s\n' "$*"; }
fail() {
  echo "FAIL: $*" >&2
  exit 1
}

{
  echo "POSTGRES_PASSWORD=$(openssl rand -hex 16)"
  echo "CLICKHOUSE_PASSWORD=$(openssl rand -hex 16)"
  echo "VALKEY_PASSWORD=$(openssl rand -hex 16)"
  echo "OCTADASH_SECRET=$(openssl rand -hex 32)"
  echo "GARAGE_RPC_SECRET=$(openssl rand -hex 32)"
  echo "STORAGE_ACCESS_KEY_ID=GK$(openssl rand -hex 12)"
  echo "STORAGE_SECRET_ACCESS_KEY=$(openssl rand -hex 32)"
  echo "WEB_PORT=13000"
  echo "INGEST_PORT=14000"
} >"$env_file"
. "$env_file"

psql_() { compose exec -T postgres psql -U octadash -d octadash -tAq -c "$1"; }
ch() { compose exec -T clickhouse clickhouse-client --user octadash --password "$CLICKHOUSE_PASSWORD" --query "$1"; }
s3() {
  # $1: method, $2: key, rest: curl options. Talks to the install's own Garage.
  method="$1"
  key="$2"
  shift 2
  docker run --rm --network "${COMPOSE_PROJECT_NAME}_default" -v "$work:/work" curlimages/curl:8.17.0 \
    -fsS -X "$method" --aws-sigv4 "aws:amz:garage:s3" \
    --user "$STORAGE_ACCESS_KEY_ID:$STORAGE_SECRET_ACCESS_KEY" "$@" "http://garage:3900/octadash/$key"
}
counts() {
  echo "postgres=$(psql_ 'SELECT count(*), sum(n) FROM backup_probe')" \
    "clickhouse=$(ch 'SELECT count(), sum(n) FROM octadash.backup_probe' | tr '\t' '|')" \
    "migrations=$(psql_ 'SELECT count(*) FROM octadash_migration')"
}

step "Install"
compose up -d --wait --quiet-pull

step "Data in every store"
psql_ "CREATE TABLE backup_probe (n int); INSERT INTO backup_probe SELECT generate_series(1, 500)"
ch "CREATE TABLE octadash.backup_probe (n UInt32) ENGINE = MergeTree ORDER BY n"
ch "INSERT INTO octadash.backup_probe SELECT number FROM numbers(100000)"
head -c 300000 /dev/urandom >"$work/attachment"
chmod 644 "$work/attachment"
s3 PUT files/2026-12-01/org/project/attachment/one -T /work/attachment
s3 PUT files/2026-12-02/org/project/attachment/two -T /work/attachment
before="$(counts)"
echo "$before"

step "Backup, checked right after"
compose run --rm -T worker backup --verify | tee "$work/backup"
grep -q 'reads back' "$work/backup" || fail "the check of the new backup did not pass"
compose run --rm -T worker backups | tee "$work/backups"
grep -q 'files 2' "$work/backups" || fail "the backup does not list the two files"
[ "$(psql_ "SELECT string_agg(kind || ':' || ok, ',' ORDER BY started_at) FROM backup_run")" = "backup:true,verify:true" ] \
  || fail "the panel does not see the backup and its check"
[ "$(ch "SELECT count() FROM system.databases WHERE name LIKE '%_verify'")" = "0" ] \
  || fail "the check left its scratch database behind"

step "A second backup copies only what changed in ClickHouse"
ch "INSERT INTO octadash.backup_probe SELECT number + 100000 FROM numbers(1000)"
compose run --rm -T worker backup | tee "$work/backup2"
grep -q 'what changed since' "$work/backup2" || fail "the second backup copied all of ClickHouse again"
compose run --rm -T worker backups | tee "$work/backups"
grep -q '  on ' "$work/backups" || fail "the second backup does not say which one it builds on"
before="$(counts)"
echo "$before"

step "Lose the server: every volume of the install goes"
compose down
for volume in postgres-data clickhouse-data valkey-data garage-meta garage-data; do
  docker volume rm "${COMPOSE_PROJECT_NAME}_${volume}" >/dev/null
done
compose up -d --wait --quiet-pull
[ "$(psql_ "SELECT to_regclass('backup_probe') IS NULL")" = "t" ] || fail "the new install is not empty"

step "Restore refuses while Octadash runs"
if compose run --rm -T worker restore latest; then fail "restore ran while web, ingest and worker were up"; fi

step "Restore"
compose stop web ingest worker
compose run --rm -T worker restore latest
compose up -d --wait

step "Everything is back"
after="$(counts)"
echo "$after"
[ "$after" = "$before" ] || fail "expected $before"
s3 GET files/2026-12-02/org/project/attachment/two -o /work/restored
cmp -s "$work/attachment" "$work/restored" || fail "the file came back different"
curl -fsS http://localhost:13000/api/health >/dev/null || fail "the panel does not answer"
echo "Backup and restore: ok"
