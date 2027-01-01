#!/bin/sh
# The disposable test server for CI. A GitHub service container cannot take the
# postgres arguments in compose.yaml, so each job runs this instead.
#
# The settings below match compose.yaml, except CPUS. That file's default is 3,
# for a machine where the database can have cores of its own. A GitHub-hosted
# runner has 4 vCPUs and the test processes share them, so CI gives the database 2.
# SHM_SIZE is Docker's separate /dev/shm, which on Linux defaults to 64 MiB and
# is too small for this shared_buffers. tooling/tests/intake-test-pg.test.mjs
# checks this file against the compose file.
set -eu

IMAGE=postgres:17
CPUS=2
MEMORY=3g
PIDS_LIMIT=512
SHM_SIZE=256m
TMPFS_SIZE=2g
CONTAINER_NAME=ci-intake-test-pg
PASSWORD=ci-owned-disposable-only
PUBLISH=127.0.0.1:5432:5432
settings='
max_connections=200
shared_buffers=256MB
fsync=off
synchronous_commit=off
full_page_writes=off
'

set --
for setting in $settings; do
  set -- "$@" -c "$setting"
done

docker rm -f "$CONTAINER_NAME" >/dev/null 2>&1 || true
docker run -d \
  --name "$CONTAINER_NAME" \
  --cpus "$CPUS" \
  --memory "$MEMORY" \
  --pids-limit "$PIDS_LIMIT" \
  --shm-size "$SHM_SIZE" \
  --tmpfs "/var/lib/postgresql/data:rw,noexec,nosuid,size=${TMPFS_SIZE}" \
  -e "POSTGRES_PASSWORD=${PASSWORD}" \
  -p "$PUBLISH" \
  "$IMAGE" \
  postgres \
  "$@"

# TCP, as in compose.yaml: the socket-only server the image runs during
# initialisation must not count as ready.
attempt=0
until docker exec "$CONTAINER_NAME" pg_isready -h 127.0.0.1 -p 5432 -U postgres -d postgres >/dev/null 2>&1; do
  attempt=$((attempt + 1))
  if [ "$attempt" -ge 60 ]; then
    docker logs "$CONTAINER_NAME" >&2 || true
    echo "ci test postgres did not accept TCP connections" >&2
    exit 1
  fi
  sleep 1
done

if [ -n "${GITHUB_ENV:-}" ]; then
  printf 'INTAKE_TEST_PG_CONTAINER=%s\n' "$CONTAINER_NAME" >>"$GITHUB_ENV"
fi
printf 'ci test postgres ready: %s\n' "$CONTAINER_NAME"
