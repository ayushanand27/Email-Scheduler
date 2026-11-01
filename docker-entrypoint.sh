#!/bin/sh
# Optional: run Redis inside this container (EMBEDDED_REDIS=true) so the whole app lives in one Azure service.
# Redis holds no source-of-truth data: reconcile.ts rebuilds every delayed job from MySQL on boot.
if [ "$EMBEDDED_REDIS" = "true" ]; then
  redis-server --bind 127.0.0.1 --port 6379 --save "" --appendonly no --dir /tmp --daemonize yes >/dev/null
  i=0; until redis-cli -h 127.0.0.1 ping >/dev/null 2>&1 || [ $i -ge 20 ]; do i=$((i+1)); sleep 0.5; done
  export REDIS_URL="redis://127.0.0.1:6379"
fi
exec ./node_modules/.bin/tsx src/server.ts
