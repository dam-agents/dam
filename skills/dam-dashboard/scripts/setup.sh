#!/usr/bin/env bash
# Install or update the DAM dashboard on this agent. Safe to run again: it replaces the code,
# keeps the data, and restarts the server.
#
#   bash setup.sh            install / update, start the server, check that it answers
#   bash setup.sh --check    only report what is installed and whether the server answers
#
# Layout it creates (DASHBOARD_HOME defaults to ~/work/dam-dashboard):
#   $DASHBOARD_HOME/app/         the code, copied from the skill (replaced on every run)
#   $DASHBOARD_HOME/data/        state, locks and the built page (never touched)
#   $DASHBOARD_HOME/dashboard    command wrapper: `dashboard collect|build|serve|sessions-*|runtime-*|approvals-*|search*`
#   $DASHBOARD_HOME/dashboard.env  settings of your own, sourced by the wrapper (written once with every option commented out)
#   $DASHBOARD_HOME/daily.sh     refresh script for a schedule
#   ~/.config/rc/init.d/dam-dashboard   openrc user service (a Login item), enabled at boot
set -euo pipefail

SKILL_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ROOT="${DASHBOARD_HOME:-$HOME/work/dam-dashboard}"
DATA="${DASHBOARD_DATA:-$ROOT/data}"
SERVICE=dam-dashboard
PORT="${DASHBOARD_PORT:-5555}"   # 5555 is fixed: the platform forwards an interactive artifact's requests to it. Change it only for tests.

health() { curl -fs --max-time 3 "127.0.0.1:$PORT/health" >/dev/null 2>&1; }

if [ "${1:-}" = "--check" ]; then
  echo "skill:   $SKILL_DIR"
  echo "install: $ROOT $( [ -d "$ROOT/app" ] && echo '(installed)' || echo '(not installed)')"
  echo "data:    $DATA"
  echo "service: $(rc-service --user "$SERVICE" status 2>&1 | tr '\n' ' ' || true)"
  if health; then echo "server:  answers on 127.0.0.1:$PORT"; else echo "server:  does not answer on 127.0.0.1:$PORT"; fi
  echo "artifact id: $(cat "$DATA/artifact-id" 2>/dev/null || echo '<none yet>')"
  # shellcheck source=/dev/null
  echo "search model: $( ( [ -f "$ROOT/dashboard.env" ] && . "$ROOT/dashboard.env"; echo "${DASHBOARD_SEARCH_MODEL:-<none: the Search tab is off>}" ) )"
  exit 0
fi

command -v python3 >/dev/null || { echo "python3 is required" >&2; exit 1; }
command -v dam >/dev/null || { echo "the dam CLI is missing: give this agent the DAM connection (dam connection grant)" >&2; exit 1; }
PY="$(command -v python3)"

# 1. does the CLI work as the user? (it never wakes an agent)
if ! err="$(dam agent list --json 2>&1 >/dev/null)"; then
  echo "'dam agent list' fails here: ${err:-no output}" >&2
  echo "Either the DAM connection is not granted to this agent (or its sign-in expired), or the DAM server is not reachable right now." >&2
  exit 1
fi

# 2. code
mkdir -p "$ROOT" "$DATA"
rm -rf "$ROOT/app.new"
cp -R "$SKILL_DIR/app" "$ROOT/app.new"
rm -rf "$ROOT/app"
mv "$ROOT/app.new" "$ROOT/app"
find "$ROOT/app" -name __pycache__ -prune -exec rm -rf {} +

cat > "$ROOT/dashboard" <<WRAP
#!/bin/sh
# DAM dashboard command: dashboard collect | build | serve | sessions-* | runtime-* | approvals-* | search-index | search
# Settings of your own (for example DASHBOARD_EXTRA_CUES) go in $ROOT/dashboard.env; setup.sh never overwrites it.
[ -f "$ROOT/dashboard.env" ] && . "$ROOT/dashboard.env"
export DASHBOARD_DATA="\${DASHBOARD_DATA:-$DATA}"
export DASHBOARD_PORT="\${DASHBOARD_PORT:-$PORT}"
exec "$PY" "$ROOT/app/dashboard.py" "\$@"
WRAP
chmod +x "$ROOT/dashboard"

if [ ! -f "$ROOT/dashboard.env" ]; then
  cat > "$ROOT/dashboard.env" <<'ENV'
# Settings of the DAM dashboard, read by the `dashboard` command and the server. setup.sh never overwrites this file.
# After a change: rc-service --user dam-dashboard restart
#
# Time zone dates are shown and searched in (an IANA name):
# export DASHBOARD_TZ=Europe/London
#
# The model the Search tab runs on (provider-qualified, one of this agent's models) and the dialect its connection
# serves: anthropic (/v1/messages, the default) or openai (/v1/chat/completions). Without a model the tab is off.
# export DASHBOARD_SEARCH_MODEL=anthropic/claude-sonnet-4-5
# export DASHBOARD_SEARCH_DIALECT=anthropic
# export DASHBOARD_SEARCH_HINTS="Nicknames: CG = Code Guardian"
#
# Request words of another language, for sessions the English cues miss (a regex alternation):
# export DASHBOARD_EXTRA_CUES='potvrď|schval|řekni'
#
# The user's own organisation's domains, shown as "internal" in the Approvals tab (a regex alternation):
# export DASHBOARD_INTERNAL_DOMAINS='example\.com|example\.net'
#
# Turn off the model runs the server starts by itself (1 = on), or the live event stream:
# export DASHBOARD_SESSIONS_AUTORUN=1
# export DASHBOARD_APPROVALS_AUTORUN=1
# export DASHBOARD_LIVE=1
ENV
fi

sed -e "s#__ROOT__#$ROOT#g" -e "s#__DATA__#$DATA#g" -e "s#__PORT__#$PORT#g" "$SKILL_DIR/scripts/daily.sh" > "$ROOT/daily.sh"
chmod +x "$ROOT/daily.sh"

# 3. service (an openrc user service: restarted when it exits, started at boot, stopped when the agent sleeps)
RC="$HOME/.config/rc"
mkdir -p "$RC/init.d" "$RC/runlevels/default" "$HOME/.local/state/rc"
cat > "$RC/init.d/$SERVICE" <<SVC
#!/sbin/openrc-run
description="DAM dashboard API for the interactive artifact (127.0.0.1:$PORT)"
supervisor=supervise-daemon
command="$ROOT/dashboard"
command_args="serve"
directory="$ROOT"
output_log="$HOME/.local/state/rc/$SERVICE.out"
error_log="$HOME/.local/state/rc/$SERVICE.err"
SVC
chmod +x "$RC/init.d/$SERVICE"
ln -sf "$RC/init.d/$SERVICE" "$RC/runlevels/default/$SERVICE"

rc-service --user "$SERVICE" restart >/dev/null 2>&1 || rc-service --user "$SERVICE" start >/dev/null 2>&1 || true
for _ in $(seq 1 20); do health && break; sleep 1; done
if ! health; then
  echo "the server does not answer on 127.0.0.1:$PORT. Last log lines:" >&2
  tail -n 15 "$HOME/.local/state/rc/$SERVICE.err" 2>/dev/null >&2 || true
  echo "(port $PORT is fixed and shared with any other artifact API on this agent; stop that one first)" >&2
  exit 1
fi

echo "installed: $ROOT"
echo "server:    answers on 127.0.0.1:$PORT (service $SERVICE)"
echo "next:      $ROOT/daily.sh   (first collect + build), then publish $DATA/dist.html as an interactive artifact"
