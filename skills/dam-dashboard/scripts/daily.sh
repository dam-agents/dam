#!/bin/bash
# Refresh the DAM dashboard: make sure the server runs, re-collect the update report and the sessions,
# and build the page with a snapshot of the data (data/dist.html). Publishing is the agent's job (see the skill).
# It changes nothing on DAM and applies no update.
ROOT="__ROOT__"
DATA="${DASHBOARD_DATA:-__DATA__}"
PORT="${DASHBOARD_PORT:-__PORT__}"
rc-service --user dam-dashboard status >/dev/null 2>&1 || rc-service --user dam-dashboard start >/dev/null 2>&1
for _ in $(seq 1 20); do curl -fs --max-time 3 "127.0.0.1:$PORT/health" >/dev/null && break; sleep 1; done
"$ROOT/dashboard" sessions-collect || echo 'sessions-collect failed (ignored)'
"$ROOT/dashboard" collect || exit 1
echo "artifact id: $(cat "$DATA/artifact-id" 2>/dev/null || echo '<none yet>')"
echo "page file:   $DATA/dist.html"
