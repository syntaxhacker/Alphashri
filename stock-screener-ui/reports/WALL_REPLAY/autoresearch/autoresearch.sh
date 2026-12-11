#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../../.."
.venv/bin/python scripts/wall_replay/autoresearch_loop.py
