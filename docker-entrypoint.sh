#!/bin/sh
# Optional: run Redis inside this container (EMBEDDED_REDIS=true) so the whole app lives in one Azure service.
# Redis holds no source-of-truth data: reconcile.ts rebuilds every delayed job from MySQL on boot.
if [ "$EMBEDDED_REDIS" = "true" ]; then
  redis-server --bind 127.0.0.1 --port 6379 --save "" --appendonly no --dir /tmp --daemonize yes >/dev/null
  i=0; until redis-cli -h 127.0.0.1 ping >/dev/null 2>&1 || [ $i -ge 20 ]; do i=$((i+1)); sleep 0.5; done
  export REDIS_URL="redis://127.0.0.1:6379"
fi
# Optional: run ZincSearch (an Elasticsearch-compatible engine) inside this container (EMBEDDED_ZINC=true).
# The app talks to it with the normal Elasticsearch client; its data is rebuilt from MySQL on every boot.
if [ "$EMBEDDED_ZINC" = "true" ]; then
  export ZINC_FIRST_ADMIN_USER=app
  export ZINC_FIRST_ADMIN_PASSWORD="$(head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n')"
  export ZINC_DATA_PATH=/tmp/zinc-data ZINC_SERVER_ADDRESS=127.0.0.1 ZINC_SERVER_PORT=4080
  export ZINC_TELEMETRY=false GIN_MODE=release ZINC_SHARD_NUM=1
  # Start clean every time: the index is rebuilt from MySQL, and old data would belong to an old admin password.
  rm -rf "$ZINC_DATA_PATH"; mkdir -p "$ZINC_DATA_PATH"
  zincsearch >/tmp/zinc.log 2>&1 &
  i=0; until wget -q -O /dev/null http://127.0.0.1:4080/healthz 2>/dev/null || [ $i -ge 40 ]; do i=$((i+1)); sleep 0.5; done
  export ES_URL="http://127.0.0.1:4080/es" ES_USERNAME=app ES_PASSWORD="$ZINC_FIRST_ADMIN_PASSWORD"
fi
exec ./node_modules/.bin/tsx src/server.ts
