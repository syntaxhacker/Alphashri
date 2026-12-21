#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

# shellcheck source=scripts/dev/lib.sh
. "$SCRIPT_DIR/scripts/dev/lib.sh"

UI_HOST="${UI_HOST:-0.0.0.0}"
UI_PORT="${UI_PORT:-$DEV_UI_PORT}"
LOG_FILE="${LOG_FILE:-/tmp/alphashri-dev-prod.log}"

if [[ ! -f ".env.production" ]]; then
  echo "Error: .env.production not found."
  exit 1
fi

API_URL=$(grep "^VITE_API_BASE_URL=" .env.production | cut -d= -f2)
echo "Using production backend: $API_URL"

kill_port() {
  local port=$1
  local pids
  pids="$(port_listener_pids "$port")"
  if [[ -n "$pids" ]]; then
    echo "Killing existing listener(s) on port $port: $pids"
    kill $pids 2>/dev/null || true
    sleep 1
  fi
}

cleanup() {
  echo
  echo "Stopping UI..."
  if [[ -n "${UI_PID:-}" ]] && kill -0 "$UI_PID" 2>/dev/null; then
    kill "$UI_PID" 2>/dev/null || true
  fi
}

trap cleanup INT TERM EXIT

kill_port "$UI_PORT"

: > "$LOG_FILE"
echo "Logging to: $LOG_FILE"
echo "API: $API_URL"

npx vite --mode production --host "${UI_HOST}" --port "${UI_PORT}" >> "$LOG_FILE" 2>&1 &
UI_PID=$!

sleep 3

if ! kill -0 "$UI_PID" 2>/dev/null; then
  echo "Failed to start vite. Check logs: $LOG_FILE"
  cat "$LOG_FILE"
  exit 1
fi

echo "UI PID: ${UI_PID}"
echo ""
echo "  ➜  Local:    http://localhost:${UI_PORT}/"
grep -oE 'Network: http://[^ ]+' "$LOG_FILE" | sed 's/Network: //' | while read -r url; do
  echo "  ➜  Network: ${url}"
done
echo ""
echo "Press Ctrl+C to stop."
echo "Tail logs: tail -f $LOG_FILE"

wait "$UI_PID"
