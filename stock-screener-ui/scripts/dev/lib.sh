#!/usr/bin/env bash
# Shared helpers for developer shell tooling in stock-screener-ui.
#
# Source this file, do not execute it:
#   # shellcheck source=scripts/dev/lib.sh
#   . "$APP_DIR/scripts/dev/lib.sh"
#
# It defines functions and the canonical local ports only; callers keep their
# own hosts, paths and venv defaults.

# Canonical local development ports (overridable at each call site).
DEV_API_PORT=8765
DEV_UI_PORT=5173

# Absolute path of $1 after moving up $2 directory levels (default 1).
# Resolves symlinks like the `cd ... && pwd` idiom it replaces.
path_up() {
  local target="$1" levels="${2:-1}"
  while [ "$levels" -gt 0 ]; do
    target="$(dirname -- "$target")"
    levels=$((levels - 1))
  done
  ( cd -- "$target" && pwd )
}

# Print the Python to use: an explicit override wins, then <app_dir>/.venv,
# then the fallback (default python3; pass "" for no fallback).
pick_python() {
  local app_dir="$1" fallback="${2-python3}" override="${3:-}"
  if [ -n "$override" ]; then
    printf '%s\n' "$override"
  elif [ -x "$app_dir/.venv/bin/python" ]; then
    printf '%s\n' "$app_dir/.venv/bin/python"
  else
    printf '%s\n' "$fallback"
  fi
}

# PIDs listening on TCP port $1; empty when lsof is unavailable or idle.
port_listener_pids() {
  lsof -tiTCP:"$1" -sTCP:LISTEN 2>/dev/null || true
}
