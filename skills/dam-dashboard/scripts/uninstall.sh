#!/usr/bin/env bash
# Stop the DAM dashboard server and remove its service. The code and the data stay (delete $DASHBOARD_HOME by hand).
set -euo pipefail
rc-service --user dam-dashboard stop >/dev/null 2>&1 || true
rm -f "$HOME/.config/rc/runlevels/default/dam-dashboard" "$HOME/.config/rc/init.d/dam-dashboard"
echo "service dam-dashboard removed. Data and code are still in ${DASHBOARD_HOME:-$HOME/work/dam-dashboard}."
