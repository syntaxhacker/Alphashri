#!/usr/bin/env bash
set -uo pipefail

# Shared helpers for developer tooling (paths, ports, python selection).
# shellcheck source=scripts/dev/lib.sh
. "$(dirname "${BASH_SOURCE[0]}")/scripts/dev/lib.sh"

cd "$(dirname "$0")"

# ── Config ───────────────────────────────────────────────────────────
# Alternate ports (e.g. a second instance beside the default 8765/5173):
#   API_PORT=8876 UI_PORT=5273 VITE_PROXY_TARGET=http://127.0.0.1:8876 ./start.sh dev
# VITE_PROXY_TARGET only moves the vite dev proxy; the browser stays same-origin.
# PORT/HOST are fallbacks when API_PORT/API_HOST are unset (explicit
# API_PORT/API_HOST always wins); see .env.example listener-address note.
API_PORT="${API_PORT:-${PORT:-$DEV_API_PORT}}"
API_HOST="${API_HOST:-${HOST:-127.0.0.1}}"
UI_HOST="${UI_HOST:-127.0.0.1}"
UI_PORT="${UI_PORT:-$DEV_UI_PORT}"
# Client-side API URL (the app always talks to localhost, even when the
# server binds another interface).
API_BASE="http://localhost:${API_PORT}"
API_LOG="${API_LOG:-logs/alphashri.log}"
# Active log cap while services run. The log is one append-only file shared by
# the API supervisor, uvicorn and vite for the whole run, so a noisy process
# (per-symbol pattern seeds, repeated tracebacks) grows it without bound until
# the next restart. setup_log bounds it at start; the rotator bounds it live.
API_LOG_MAX_BYTES="${API_LOG_MAX_BYTES:-5242880}" # 5 MiB
API_LOG_ROTATE_INTERVAL="${API_LOG_ROTATE_INTERVAL:-30}" # seconds between size checks
LOG_ROTATOR_PID="/tmp/alphashri-log-rotator.pid"
API_PID="/tmp/alphashri-api.pid"
UI_PID="/tmp/alphashri-ui.pid"
# Supervisor handshake: stop_backend creates this file and signals the
# supervisor, so a killed uvicorn is not immediately restarted during a
# deliberate restart. The supervisor removes it on exit; start_backend clears
# a stale one before launching.
API_STOP_FILE="/tmp/alphashri-api.stop"
# First restart delay after the API dies; doubles up to a 60s cap so an
# OOM/crash loop cannot spin. A child that stayed up 5 min resets it.
API_RESTART_BACKOFF="${API_RESTART_BACKOFF:-2}"
START_BOTS="${START_BOTS:-false}"
QA_EMAIL="${QA_EMAIL:-qa@test.com}"
QA_PASS="${QA_PASS:-qa123}"
# No --reload by default (2026-10-14: --reload caused multi-minute outages —
# every .py save restarts the worker, restart() joins the old worker with no
# timeout while the supervisor keeps holding :8765, so the port is LISTEN but
# nothing serves until the old worker's stuck threads drain. Bots also die as
# children of the API on every restart). Opt back in for dev with
# RELOAD_FLAG=--reload (or use ./start.sh dev).
RELOAD_FLAG="${RELOAD_FLAG:-}"

# ── Upstox rate-limit budget ─────────────────────────────────────────────
# Per-consumer minute caps share the global 500/min window. Defaults sum to
# exactly 500 — api(150) + bot(300) — so the interactive
# `api` slice is always reserved even when background scanners are maxed.
# UPSTOX_RL_CONSUMER applies to the API process; bot subprocesses
# resolve their own slice via entry-point autodetect (see rate_limiter.py).
UPSTOX_RL_CONSUMER="${UPSTOX_RL_CONSUMER:-api}"
UPSTOX_RL_CAP_API="${UPSTOX_RL_CAP_API:-120}"
UPSTOX_RL_CAP_BOT="${UPSTOX_RL_CAP_BOT:-300}"
UPSTOX_RL_CAP_ORDERFLOW="${UPSTOX_RL_CAP_ORDERFLOW:-50}"
UPSTOX_RL_CAP_OPTIONS="${UPSTOX_RL_CAP_OPTIONS:-30}"
# 52W batch: 1 worker x 1s = 60/min, under Upstox's ~66/min historical quota.
# The old 3 x 0.35s (~514/min) exhausted it and blanked the report charts.
SCREENER_52W_WORKERS="${SCREENER_52W_WORKERS:-1}"
SCREENER_52W_DELAY_SEC="${SCREENER_52W_DELAY_SEC:-1.0}"
export UPSTOX_RL_CONSUMER UPSTOX_RL_CAP_API UPSTOX_RL_CAP_BOT UPSTOX_RL_CAP_ORDERFLOW UPSTOX_RL_CAP_OPTIONS SCREENER_52W_WORKERS SCREENER_52W_DELAY_SEC

RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
CYAN='\033[0;36m'
NC='\033[0m'

# ── Cleanup trap (Ctrl+C for `dev`/`prod` mode) ────────────────────────
cleanup() {
  echo
  echo "Stopping services..."
  stop_frontend 2>/dev/null || true
  stop_backend 2>/dev/null || true
  echo "All stopped."
}

# ── Prerequisites ─────────────────────────────────────────────────────
check_prereqs() {
  local ok=true
  if ! command -v lsof &>/dev/null; then
    echo "WARNING: lsof not found — port killing may be unreliable" >&2
  fi
  if ! command -v pkill &>/dev/null; then
    echo "WARNING: pkill not found — worker cleanup on listener SIGKILL may be unreliable" >&2
  fi
  if [ ! -f .venv/bin/activate ]; then
    echo "ERROR: .venv not found — run 'uv venv && uv pip install -r requirements.txt'" >&2
    ok=false
  fi
  if [ ! -d node_modules ]; then
    echo "WARNING: node_modules not found — run 'bun install'" >&2
  fi
  $ok
}

# ── Health check ──────────────────────────────────────────────────────
wait_for() {
  local label="$1" url="$2" max="$3" i=0
  while [ $i -lt "$max" ]; do
    if curl -s "$url" > /dev/null 2>&1; then
      echo "  $label started"
      return 0
    fi
    sleep 1
    i=$((i+1))
  done
  echo "  WARNING: $label may not be ready after ${max}s"
  return 1
}

# ── Port killer ───────────────────────────────────────────────────────
kill_port() {
  local port="$1"
  local pids waited=0 pid descendants="" children="" child="" gpid=""
  pids="$(port_listener_pids "$port")"
  if [ -n "$pids" ]; then
    kill $pids 2>/dev/null || true
    # Give a graceful shutdown time to finish. Uvicorn has ~25 background
    # tasks to cancel and can wait on a stuck to_thread worker; the old 1s
    # grace guaranteed a SIGKILL, which bash reports as "Killed" and which
    # skips lifespan cleanup (DB pool, bots). Only escalate if it hangs.
    while [ -n "$pids" ] && [ "$waited" -lt 15 ]; do
      sleep 1
      waited=$((waited + 1))
      pids="$(port_listener_pids "$port")"
    done
    if [ -n "$pids" ]; then
      echo "  Port $port still held after ${waited}s; sending SIGKILL" >&2
      # Kill descendants before the listener: with forkserver the
      # listener's direct child is the forkserver server process and the
      # pattern_live_task workers (parallel.max_workers, cpu-2 clamp)
      # are its children. SIGKILLing only the listener orphans that
      # subtree to PID 1. Snapshot direct children + grandchildren
      # (pgrep -P twice) BEFORE TERMing: when the forkserver dies,
      # workers reparent to PID 1 and -P <listener> can no longer find
      # them — on Linux their PR_SET_PDEATHSIG SIGTERM
      # (live._worker_init_pdeathsig) usually lands in the grace, but
      # it is a no-op on macOS and useless if SIGTERM-resistant, so the
      # KILL pass kills any snapshot pid still alive by pid directly,
      # then rechecks -P for late spawns. Residual: descendants
      # spawned after the snapshot (or deeper than grandchildren) that
      # are no longer direct children at the recheck are missed.
      if command -v pkill >/dev/null 2>&1; then
        if command -v pgrep >/dev/null 2>&1; then
          for pid in $pids; do
            children="$(pgrep -P "$pid" 2>/dev/null || true)"
            for child in $children; do
              descendants="$descendants $child"
              for gpid in $(pgrep -P "$child" 2>/dev/null || true); do
                descendants="$descendants $gpid"
              done
            done
          done
        fi
        for pid in $pids; do
          pkill -TERM -P "$pid" 2>/dev/null || true
        done
        sleep 2
        for gpid in $descendants; do
          if kill -0 "$gpid" 2>/dev/null; then
            kill -9 "$gpid" 2>/dev/null || true
          fi
        done
        for pid in $pids; do
          if ! command -v pgrep >/dev/null 2>&1 || [ -n "$(pgrep -P "$pid" 2>/dev/null || true)" ]; then
            pkill -KILL -P "$pid" 2>/dev/null || true
          fi
        done
      fi
      kill -9 $pids 2>/dev/null || true
      sleep 1
    fi
  fi
}

# ── PID helpers ───────────────────────────────────────────────────────
is_running() { [ -f "$1" ] && kill -0 "$(cat "$1")" 2>/dev/null; }
cleanup_pid() { rm -f "$1"; }

# ── Log helpers ───────────────────────────────────────────────────────
setup_log() {
  mkdir -p "$(dirname "$API_LOG")"
  # Keep the previous run instead of truncating it: an overnight death must
  # stay diagnosable, and the supervisor appends every restart reason here.
  # One rotated file is enough for a post-mortem. Cap the rotated copy so a
  # noisy run (per-symbol spam/tracebacks) cannot leave an unbounded log behind.
  local max_bytes="${API_LOG_MAX_BYTES:-5242880}" # 5 MiB
  if [ -s "$API_LOG" ]; then
    local size
    size=$(wc -c < "$API_LOG" 2>/dev/null | tr -d '[:space:]')
    size=${size:-0}
    if [ "$size" -gt "$max_bytes" ] 2>/dev/null; then
      if tail -c "$max_bytes" "$API_LOG" > "${API_LOG}.1.tmp" 2>/dev/null; then
        mv -f "${API_LOG}.1.tmp" "$API_LOG.1"
      else
        rm -f "${API_LOG}.1.tmp"
        mv -f "$API_LOG" "$API_LOG.1"
      fi
    else
      mv -f "$API_LOG" "$API_LOG.1"
    fi
  fi
  : > "$API_LOG"
  echo "Logging to: $API_LOG (previous run: $API_LOG.1)"
}

log_size() {
  local size
  size=$(wc -c < "$1" 2>/dev/null | tr -d '[:space:]')
  echo "${size:-0}"
}

# copytruncate: writers keep their append fd, so copy the tail worth keeping
# and truncate in place. Only lines written between the copy and the truncate
# can be lost. Keep policy: active log + one previous copy, each <= the cap.
rotate_log_if_large() {
  [ -f "$API_LOG" ] || return 0
  local size max_bytes
  size=$(log_size "$API_LOG")
  max_bytes="${API_LOG_MAX_BYTES:-5242880}"
  [ "$size" -gt "$max_bytes" ] 2>/dev/null || return 0
  if tail -c "$max_bytes" "$API_LOG" > "${API_LOG}.1.tmp" 2>/dev/null; then
    mv -f "${API_LOG}.1.tmp" "$API_LOG.1"
    : > "$API_LOG"
  else
    rm -f "${API_LOG}.1.tmp"
  fi
}

log_rotator() {
  while [ ! -f "$API_STOP_FILE" ]; do
    sleep "${API_LOG_ROTATE_INTERVAL:-30}"
    rotate_log_if_large
  done
}

start_log_rotator() {
  is_running "$LOG_ROTATOR_PID" && return 0
  log_rotator &
  echo $! > "$LOG_ROTATOR_PID"
}

stop_log_rotator() {
  if is_running "$LOG_ROTATOR_PID"; then
    kill "$(cat "$LOG_ROTATOR_PID")" 2>/dev/null || true
  fi
  cleanup_pid "$LOG_ROTATOR_PID"
}

activate_venv() {
  local venv="${1:-.venv}"
  if [ -d "$venv/bin" ]; then
    # shellcheck disable=SC1091
    source "$venv/bin/activate"
    echo "Activated venv: $venv"
  fi
}

# ── Service management ─────────────────────────────────────────────────
# Run uvicorn forever, restarting it when it dies. A background API death
# used to leave the UI on ECONNREFUSED until a human noticed; overnight nobody
# does. The PID file holds this supervisor, not the uvicorn child.
api_supervisor() {
  local backoff="$API_RESTART_BACKOFF"
  local child rc started restarts=0
  while [ ! -f "$API_STOP_FILE" ]; do
    uvicorn api_server_fastapi:app --host "$API_HOST" --port "$API_PORT" "$@" >> "$API_LOG" 2>&1 &
    child=$!
    started=$SECONDS
    wait "$child"
    rc=$?
    [ -f "$API_STOP_FILE" ] && break
    # A child that stayed up a while earns a fresh backoff budget; a crash
    # loop keeps backing off to the cap.
    [ $((SECONDS - started)) -ge 300 ] && backoff="$API_RESTART_BACKOFF"
    restarts=$((restarts + 1))
    echo "[$(date '+%F %T')] supervisor: API (pid $child) exited rc=$rc; restart #$restarts in ${backoff}s" >> "$API_LOG"
    sleep "$backoff" &
    wait $!
    backoff=$((backoff * 2))
    [ "$backoff" -gt 60 ] && backoff=60
  done
  rm -f "$API_STOP_FILE"
}

start_backend() {
  local reload_args=()
  if is_running "$API_PID"; then
    echo "Backend already running (PID $(cat "$API_PID"))"
    return
  fi
  rm -f "$API_STOP_FILE"
  kill_port "$API_PORT"
  if [ -n "$RELOAD_FLAG" ]; then
    # Scope the watcher to backend code. Without this uvicorn watches the whole
    # tree, so a frontend or test edit restarts the API — and every bot runs as a
    # child of the API process, so that restart kills all of them.
    reload_args=("$RELOAD_FLAG" --reload-delay 60
      --reload-exclude 'src/*' --reload-exclude 'tests/*'
      --reload-exclude 'scripts/*' --reload-exclude 'reports/*'
      --reload-exclude 'experiments/*' --reload-exclude 'docs/*')
  fi
  echo "Starting API on http://${API_HOST}:${API_PORT} ..."
  api_supervisor ${reload_args[@]+"${reload_args[@]}"} &
  echo $! > "$API_PID"
  start_log_rotator
  # 60s (not 20s): on a loaded CI/Codespace box a sibling test shard can
  # saturate all cores and starve uvicorn startup past 20s, tripping the
  # caller's cleanup and killing a healthy just-started backend.
  wait_for "API" "$API_BASE/api/health" 60
}

start_frontend() {
  if is_running "$UI_PID"; then
    echo "Frontend already running (PID $(cat "$UI_PID"))"
    return
  fi
  kill_port "$UI_PORT"
  echo "Starting UI on http://${UI_HOST}:${UI_PORT} ..."
  bun run dev --host "$UI_HOST" --port "$UI_PORT" >> "$API_LOG" 2>&1 &
  echo $! > "$UI_PID"
  # 60s: same loaded-box startup starvation as the API wait above.
  wait_for "UI" "http://${UI_HOST}:${UI_PORT}" 60
}

# Mint a QA bearer for the admin-gated bot endpoints; empty on failure.
qa_login_token() {
  curl -s -X POST "${API_BASE}/api/auth/login" \
    -H 'Content-Type: application/json' \
    -d "{\"email\":\"${QA_EMAIL}\",\"password\":\"${QA_PASS}\"}" \
    | python3 -c "import json,sys; print(json.load(sys.stdin).get('access_token',''))" 2>/dev/null
}

stop_bots() {
  echo "  Stopping running bots..."
  # Internal stop-all is admin-gated; mint a QA bearer like start_bots does.
  # curl -f makes an auth/API failure fall through to the pgrep kill below.
  local token
  token="$(qa_login_token)"
  if [ -z "$token" ] || ! curl -sf -X POST -H "Authorization: Bearer $token" "$API_BASE/api/bots/internal/stop-all" > /dev/null 2>&1; then
    local bot_pids
    bot_pids="$(pgrep -f "runner_cli.py" 2>/dev/null || true)"
    if [ -n "$bot_pids" ]; then
      echo "  Killing ${bot_pids// /, }..."
      kill $bot_pids 2>/dev/null || true
      sleep 2
      bot_pids="$(pgrep -f "runner_cli.py" 2>/dev/null || true)"
      [ -n "$bot_pids" ] && kill -9 $bot_pids 2>/dev/null || true
    fi
  fi
}

start_bots() {
  echo "  Starting all bots for QA user..."
  local token
  token="$(qa_login_token)"
  if [ -z "$token" ]; then
    echo "  Failed to get auth token — skipping bot start"
    return 1
  fi
  curl -s -L -H "Authorization: Bearer $token" "$API_BASE/api/bots/" \
    | python3 -c "
import json,sys
data = json.load(sys.stdin)
for b in data:
    print(b['id'])
" 2>/dev/null | while read -r bot_id; do
    curl -s -X POST -H "Authorization: Bearer $token" \
      "$API_BASE/api/bots/${bot_id}/start" > /dev/null 2>&1
  done
  echo "  Done."
}

stop_backend() {
  stop_bots
  sleep 1
  echo "  Stopping backend..."
  stop_log_rotator
  # Tell the supervisor to stand down before killing anything: otherwise a
  # deliberate restart looks like a crash and the API comes straight back.
  touch "$API_STOP_FILE"
  if is_running "$API_PID"; then
    kill "$(cat "$API_PID")" 2>/dev/null || true
  fi
  kill_port "$API_PORT"
  cleanup_pid "$API_PID"
  # The stop file is left for the supervisor to consume (it removes it on
  # exit); start_backend clears a stale one. Removing it here would race a
  # supervisor that is still in its backoff sleep and could restart the API.
}

stop_frontend() {
  echo "  Stopping frontend..."
  kill_port "$UI_PORT"
  cleanup_pid "$UI_PID"
}

show_status() {
  echo "── Alphashri Services ──"
  local ok=true
  if is_running "$API_PID"; then
    echo "  API:       RUNNING (PID $(cat "$API_PID")) → $API_BASE"
  else
    echo "  API:       STOPPED"; ok=false
  fi
  if is_running "$UI_PID"; then
    echo "  UI:        RUNNING (PID $(cat "$UI_PID")) → http://$UI_HOST:$UI_PORT"
  else
    echo "  UI:        STOPPED"; ok=false
  fi
  local bot_status
  # Internal status is admin-gated; mint a QA bearer like stop_bots does.
  # curl -f makes an auth/API failure fall through to the 0-running fallback.
  local token
  token="$(qa_login_token)"
  bot_status="$(curl -sf -H "Authorization: Bearer $token" "$API_BASE/api/bots/internal/status" 2>/dev/null || echo '{"running":0}')"
  local bot_count
  bot_count="$(echo "$bot_status" | python3 -c "import json,sys; print(json.load(sys.stdin).get('running',0))" 2>/dev/null || echo "0")"
  if [ "$bot_count" -gt 0 ]; then
    echo "  Bots:      $bot_count RUNNING"
  else
    echo "  Bots:      0 running"
  fi
  $ok && echo "  Status:    ✓ All running" || echo "  Status:    ✗ Some down"
}

# ── Logs ──────────────────────────────────────────────────────────────
show_logs() {
  local lines="${1:-50}"
  tail -f "$API_LOG" -n "$lines"
}

# ── Main ──────────────────────────────────────────────────────────────
# Sourced by tests: define the helpers, never touch the running services.
if [[ "${BASH_SOURCE[0]}" != "$0" ]]; then
  return 0
fi

trap cleanup INT TERM
check_prereqs || exit 1
activate_venv ".venv"

case "${1:-status}" in
  start)
    setup_log
    start_backend
    start_frontend
    $START_BOTS && start_bots
    show_status
    echo "Tail logs: tail -f $API_LOG"
    echo "Manage bots: $0 bots start|stop"
    ;;
  stop)
    echo "Stopping services..."
    stop_frontend
    stop_backend
    echo "All stopped."
    ;;
  restart)
    setup_log
    mode="${2:-dev}"
    [ "$mode" = "prod" ] && RELOAD_FLAG=""
    echo "Restarting in $mode mode..."
    stop_frontend
    stop_backend
    sleep 1
    start_backend
    start_frontend
    show_status
    ;;
  dev)
    setup_log
    start_backend
    start_frontend
    $START_BOTS && start_bots
    show_status
    echo "Tail logs: tail -f $API_LOG"
    echo "Press Ctrl+C to stop."
    wait
    ;;
  prod)
    setup_log
    RELOAD_FLAG=""
    echo "Starting in production mode (no reload)..."
    start_backend
    start_frontend
    $START_BOTS && start_bots
    show_status
    echo "Tail logs: tail -f $API_LOG"
    echo "Press Ctrl+C to stop."
    wait
    ;;
  bots)
    case "${2:-status}" in
      start) start_bots ;;
      stop)  stop_bots ;;
      status)
        # Internal status is admin-gated; mint a QA bearer like stop_bots does.
        # curl -f makes an auth/API failure fall through to "API unreachable".
        token="$(qa_login_token)"
        curl -sf -H "Authorization: Bearer $token" "$API_BASE/api/bots/internal/status" 2>/dev/null \
          | python3 -c "import json,sys; d=json.load(sys.stdin); print(f'{d[\"running\"]} bot(s) running')" 2>/dev/null \
          || echo "API unreachable"
        ;;
      *) echo "Usage: $0 bots {start|stop|status}" ;;
    esac
    ;;
  status)
    show_status
    ;;
  logs)
    shift
    show_logs "${1:-50}"
    ;;
  backend|api)
    setup_log
    start_backend
    ;;
  frontend|ui)
    setup_log
    start_frontend
    ;;
  *)
    echo "Usage: $0 {start|stop|restart|dev|prod|bots|status|logs|backend|frontend}"
    echo ""
    echo "  start       Start API + UI (background, no reload; RELOAD_FLAG=--reload for dev)"
    echo "  stop        Stop all services + bots"
    echo "  restart     Restart API + UI (./start.sh restart prod for no reload)"
    echo "  dev         Start API (reload) + UI (foreground, Ctrl+C to stop)"
    echo "  prod        Start API (no reload) + UI (foreground, Ctrl+C to stop)"
    echo "  bots        Manage bots: $0 bots start|stop|status"
    echo "  status      Show service status"
    echo "  logs        Tail API log: $0 logs [lines]"
    echo ""
    echo "Environment:"
    echo "  START_BOTS=true   Auto-start bots after API is ready"
    echo "  API_PORT=8765     API server port (fallback: PORT, default 8765)"
    echo "  API_HOST=127.0.0.1 API bind host (fallback: HOST, default 127.0.0.1)"
    echo "  API_LOG=path      Log file path"
    echo "  API_LOG_MAX_BYTES=5242880  Cap for the live log (trimmed in place, one previous copy kept)"
    echo "  RELOAD_FLAG=--reload  Enable --reload (dev)"
    echo ""
    echo "Examples:"
    echo "  START_BOTS=true ./start.sh prod   # prod mode + auto-start bots"
    echo "  ./start.sh bots start             # start all bots"
    echo "  ./start.sh stop                   # stop everything"
    exit 1
    ;;
esac
