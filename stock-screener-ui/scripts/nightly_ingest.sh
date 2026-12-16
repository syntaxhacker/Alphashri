#!/usr/bin/env bash
# Nightly NSE ingest wrapper — the HOST-side authoritative leg.
#
# Runs every ingest script sequentially against the local disk: the lb500
# pickle cache (experiments/data/pattern_cache/candles/1D) and the features
# CSVs (experiments/data/features/). This is the leg that actually keeps
# those files fresh; the GitHub workflow (.github/workflows/
# nightly-data-ingest.yml, weekdays 13:15 UTC = 18:45 IST) runs the same
# scripts on an ephemeral runner — which has NO lb500 cache — purely to
# produce downloadable artifacts + a visible red X on failure.
#
# What this wrapper does NOT do: refresh the lb500 candle cache itself.
# There is no tracked CLI for that yet (feed path = chart_patterns.candles
# library fn; operator runbook: .artifacts-pr658/lb500-refresh-runbook.md,
# Option A = host cron after a tracked refresh script lands). Run that
# first (when it exists); the cache merges below tolerate a 1-session
# lag — session D's delivery/report rows merge once the cache holds D,
# and re-running the same range is idempotent.
#
# Order (each step logged, failures captured and reported at the end so
# one blocked portal cannot starve the archive-file steps; exit code is
# non-zero if any step failed):
#   1. ingest_bhavcopy_delivery.py     delivery %  -> lb500 cache
#   2. ingest_nse_deals.py             bulk/block  -> features/nse_deals*.csv
#   3. ingest_nse_daily_reports.py     bands/surveillance/short/vol/52W
#                                      (GUARDED: skip-with-warning until
#                                       that lane merges)
#   4. ingest_fo_oi.py                 F&O OI      -> features/fo_oi_daily.csv
#                                      (quadrant from cache closes)
#   5. ingest_corp_actions.py          corp acts   -> features/corp_actions.csv
#   6. compute_band_labels.py          cache       -> reports/refresh_assets/band-labels.json
#   7. paper_trade_tracker.py          (GUARDED: skip-with-warning until
#                                       that lane merges; pin its real
#                                       CLI args here when it lands)
#
# Canonical invocations (per step below):
#   ingest_bhavcopy_delivery.py --start "$START_DATE" --end "$END_DATE"
#   ingest_nse_deals.py --start "$START_DATE" --end "$END_DATE"
#   ingest_nse_daily_reports.py --start "$START_DATE" --end "$END_DATE"
#   ingest_fo_oi.py --start "$START_DATE" --end "$END_DATE"
#   ingest_corp_actions.py --start "$START_DATE" --end "$END_DATE"
#   compute_band_labels.py
#   paper_trade_tracker.py
#
# Usage:
#   scripts/nightly_ingest.sh
#   NIGHTLY_START=2026-12-01 NIGHTLY_END=2026-12-14 scripts/nightly_ingest.sh   # backfill
#   NIGHTLY_DRY_RUN=1 scripts/nightly_ingest.sh                                 # fetch+report, write nothing
#
# Default range: previous weekday .. today (Asia/Kolkata), mirroring the
# GitHub workflow's date resolution. All ingests are idempotent per
# range, so overlap with previous nights is safe.
#
# Crontab (app host; IST-local host shown first, UTC host second — IST
# has no DST, so 18:45 IST == 13:15 UTC year-round):
#   # Mon-Fri after the ~18:30 IST NSE evening files; off :00/:30 like refresh-levels
#   45 18 * * 1-5  /path/to/Alphashri/stock-screener-ui/scripts/nightly_ingest.sh
#   # UTC-host equivalent:
#   # 15 13 * * 1-5  /path/to/Alphashri/stock-screener-ui/scripts/nightly_ingest.sh
# The script self-logs to stock-screener-ui/logs/nightly-ingest-<date>.log
# and cds to its own stock-screener-ui dir, so cron needs no cd/redirect.
# Pair it with the lb500 cache refresh (runbook Option A) BEFORE this
# line when that tracked script lands; until then the 1-session lag
# tolerance above applies.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
cd "$APP_DIR"

# --- python: $PYTHON override, then repo venv, then python3 -------------
if [ -n "${PYTHON:-}" ]; then
  PY="$PYTHON"
elif [ -x "$APP_DIR/.venv/bin/python" ]; then
  PY="$APP_DIR/.venv/bin/python"
else
  PY="python3"
fi
export PYTHONPATH="$APP_DIR:${PYTHONPATH:-}"
export PYTHONUNBUFFERED=1

# --- date range (IST): env override or previous-weekday..today ----------
read -r START_DATE END_DATE <<EOF
$("$PY" - <<'PY'
import os
import sys
from datetime import date, datetime, timedelta
from zoneinfo import ZoneInfo

ist = ZoneInfo("Asia/Kolkata")

def parse(value):
    text = str(value or "").strip()
    return date.fromisoformat(text) if text else None

end = parse(os.getenv("NIGHTLY_END")) or datetime.now(ist).date()
start = parse(os.getenv("NIGHTLY_START"))
if start is None:
    start = end - timedelta(days=1)
    while start.weekday() >= 5:
        start -= timedelta(days=1)
if start > end:
    raise SystemExit(f"NIGHTLY_START {start} is after NIGHTLY_END {end}")
print(start.isoformat(), end.isoformat())
PY
)
EOF

DRY_RUN="${NIGHTLY_DRY_RUN:-0}"
CACHE_DIR="$APP_DIR/experiments/data/pattern_cache/candles/1D"
CACHE_COUNT="$(ls "$CACHE_DIR"/*.lb500.v3.pkl 2>/dev/null | wc -l || true)"

mkdir -p "$APP_DIR/logs"
LOG_FILE="$APP_DIR/logs/nightly-ingest-$END_DATE.log"
exec > >(tee -a "$LOG_FILE") 2>&1

echo "=== nightly_ingest: range $START_DATE..$END_DATE (IST) dry_run=$DRY_RUN python=$PY cache_pkls=$CACHE_COUNT log=$LOG_FILE ==="

FAIL=0
run_step() {
  local label="$1"
  shift
  echo "--- $label: $*"
  if "$@"; then
    echo "--- $label: OK"
  else
    local rc=$?
    echo "--- $label: FAILED rc=$rc (continuing; wrapper exits non-zero at the end)"
    FAIL=1
  fi
}

dry_arg() {
  if [ "$DRY_RUN" = "1" ]; then printf '%s' "--dry-run"; fi
}

# 1. Bhavcopy delivery -> cache --------------------------------------------
if [ "$CACHE_COUNT" -eq 0 ]; then
  echo "WARNING: no lb500 cache pkls under $CACHE_DIR; delivery/daily-reports merges and band labels will be no-ops/skips until the host cache exists."
fi
run_step "delivery" "$PY" scripts/ingest_bhavcopy_delivery.py \
  --start "$START_DATE" --end "$END_DATE" $(dry_arg)

# 2. Bulk/block deals -> features CSVs (portal warmup inside the script) ---
run_step "deals" "$PY" scripts/ingest_nse_deals.py \
  --start "$START_DATE" --end "$END_DATE" $(dry_arg)

# 3. NSE daily reports -> cache (+ standalone 52W CSV). GUARDED until merged.
if [ -f scripts/ingest_nse_daily_reports.py ]; then
  run_step "daily_reports" "$PY" scripts/ingest_nse_daily_reports.py \
    --start "$START_DATE" --end "$END_DATE" $(dry_arg)
else
  echo "WARNING: scripts/ingest_nse_daily_reports.py not present yet; skipping daily-reports ingest."
fi

# 4. F&O futures OI -> fo_oi_daily.csv (quadrant needs cache closes; the
#    script itself degrades to neutral quadrants when the cache is absent,
#    so only pass --no-quadrant explicitly when there is no cache at all).
FOI_ARGS=()
if [ "$CACHE_COUNT" -eq 0 ]; then
  FOI_ARGS+=(--no-quadrant)
fi
run_step "fo_oi" "$PY" scripts/ingest_fo_oi.py \
  --start "$START_DATE" --end "$END_DATE" $(dry_arg) "${FOI_ARGS[@]}"

# 5. Corporate actions -> corp_actions.csv ---------------------------------
run_step "corp_actions" "$PY" scripts/ingest_corp_actions.py \
  --start "$START_DATE" --end "$END_DATE" $(dry_arg)

# 6. Band labels from the cache -> reports/refresh_assets/band-labels.json -
if [ "$CACHE_COUNT" -gt 0 ]; then
  run_step "band_labels" "$PY" scripts/compute_band_labels.py $(dry_arg)
else
  echo "WARNING: no lb500 cache; skipping band-labels compute (would only write available:false)."
fi

# 7. Paper-trade tracker. GUARDED until merged.
if [ -f scripts/paper_trade_tracker.py ]; then
  # TODO(paper-trade lane): pass the tracker's real CLI/date args here.
  run_step "paper_trade_tracker" "$PY" scripts/paper_trade_tracker.py
else
  echo "WARNING: scripts/paper_trade_tracker.py not present yet; skipping paper-trade tracker."
fi

echo "=== nightly_ingest done: range $START_DATE..$END_DATE fail=$FAIL log=$LOG_FILE ==="
exit "$FAIL"
