#!/bin/sh
# Starts the server. With LITESTREAM_REPLICA_URL set, Litestream first restores the database from the replica when
# this volume has none (a new machine), then runs the server and streams every change to the replica.
set -eu
: "${DATA_DIR:=/data}"
: "${DATABASE_PATH:=$DATA_DIR/helmspace.db}"
export DATA_DIR DATABASE_PATH
mkdir -p "$(dirname "$DATABASE_PATH")"

if [ -n "${LITESTREAM_REPLICA_URL:-}" ]; then
  litestream restore -config /etc/litestream.yml -if-db-not-exists -if-replica-exists "$DATABASE_PATH"
  exec litestream replicate -config /etc/litestream.yml -exec "node /app/dist/server.mjs"
fi
exec node /app/dist/server.mjs
