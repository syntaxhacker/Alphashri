#!/usr/bin/env bash
# Local counterpart of .github/workflows/refresh-agri.yml. GitHub Actions IPs
# are refused by api.data.gov.in, so run the same steps from this machine.
# The collector, packager and sync scripts own all data logic; this file only
# orders them, carries the workflow's status gates and keeps the key out of logs.
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=../dev/lib.sh
. "$SCRIPT_DIR/../dev/lib.sh"
PROJECT_ROOT="$(path_up "$SCRIPT_DIR" 2)"
REPO_ROOT="$(path_up "$PROJECT_ROOT" 1)"
LOG_FILE="$PROJECT_ROOT/logs/agri_refresh.log"
BUILD_DIR="$REPO_ROOT/build"
KEY_FILE="/workspaces/test-rag/token.txt"
TASK_VENV="/workspaces/test-rag/.agent-artifacts/pr319/venv/bin/python"

usage() {
  cat <<'USAGE'
Usage: scripts/market/run_agri_refresh_local.sh [options]

Runs the refresh-agri workflow's steps locally: collect (one whole date at a
time), package/validate/gzip/manifest, upload to the monthly data-YYYY-MM
release, then apply assets with the local release sync.

Inputs mirror the workflow_dispatch inputs:

  --date DATE          Single arrival date, YYYY-MM-DD or DD/MM/YYYY
  --from-date DATE     First backfill date (use with --to-date)
  --to-date DATE       Last backfill date (use with --from-date)
  --allow-empty        Accept a holiday/no-publication day
  --dry-run            Fetch and validate only; no DB, build, release or sync writes
  --replace-date       Refetch even if the ledger says complete (default)
  --no-replace-date    Skip dates already complete in the ledger

Operational flags:

  --no-upload          Package only; do not create/upload a GitHub Release
  --no-sync            Do not apply release assets locally (implies use with --no-upload
                       if the release has not been refreshed)
  --python PATH        Override the Python interpreter
  -h, --help           Show this help (no API key needed)

The key is read from DATA_GOV_IN_API_KEY, else from
/workspaces/test-rag/token.txt. It is never printed or logged.
Default schedule: 08:00 and 20:00 Asia/Kolkata.
USAGE
}

DATE=""
FROM_DATE=""
TO_DATE=""
ALLOW_EMPTY=0
DRY_RUN=0
REPLACE_DATE=1
NO_UPLOAD=0
NO_SYNC=0
PYTHON_BIN="${AGRI_REFRESH_PYTHON:-}"

while [ "$#" -gt 0 ]; do
  case "$1" in
    --date) DATE="${2:?--date needs a value}"; shift 2 ;;
    --date=*) DATE="${1#*=}"; shift ;;
    --from-date) FROM_DATE="${2:?--from-date needs a value}"; shift 2 ;;
    --from-date=*) FROM_DATE="${1#*=}"; shift ;;
    --to-date) TO_DATE="${2:?--to-date needs a value}"; shift 2 ;;
    --to-date=*) TO_DATE="${1#*=}"; shift ;;
    --allow-empty) ALLOW_EMPTY=1; shift ;;
    --dry-run) DRY_RUN=1; shift ;;
    --replace-date) REPLACE_DATE=1; shift ;;
    --no-replace-date) REPLACE_DATE=0; shift ;;
    --no-upload) NO_UPLOAD=1; shift ;;
    --no-sync) NO_SYNC=1; shift ;;
    --python) PYTHON_BIN="${2:?--python needs a value}"; shift 2 ;;
    -h|--help) usage; exit 0 ;;
    *) printf 'ERROR: unknown flag: %s\n' "$1" >&2; usage >&2; exit 2 ;;
  esac
done

if [ -n "$PYTHON_BIN" ] && [ ! -x "$PYTHON_BIN" ]; then
  printf 'ERROR: interpreter is not executable: %s\n' "$PYTHON_BIN" >&2
  exit 2
fi
if [ -z "$PYTHON_BIN" ]; then
  PYTHON_BIN="$(pick_python "$PROJECT_ROOT" "")"
fi
if [ -z "$PYTHON_BIN" ] && [ -x "$TASK_VENV" ]; then
  PYTHON_BIN="$TASK_VENV"
fi
if [ -z "$PYTHON_BIN" ]; then
  printf 'ERROR: no project venv and no task venv; pass --python PATH\n' >&2
  exit 2
fi

mkdir -p "$PROJECT_ROOT/logs"
cd "$PROJECT_ROOT"
export PYTHONPATH="$PROJECT_ROOT:$REPO_ROOT${PYTHONPATH:+:$PYTHONPATH}"
export PYTHONUNBUFFERED=1

log() {
  printf '%s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*" | tee -a "$LOG_FILE"
}

# Requests exceptions can carry the api-key query parameter in a URL. Scrub
# both the raw and URL-encoded spelling before any child output reaches a log.
REDACTOR='import os,sys
from urllib.parse import quote
key = os.environ.get("DATA_GOV_IN_API_KEY", "")
parts = [key, quote(key, safe="")] if key else []
text = sys.stdin.read()
for part in parts:
    if part:
        text = text.replace(part, "***")
sys.stdout.write(text)'

redact_to_log() {
  "$PYTHON_BIN" -c "$REDACTOR" >> "$LOG_FILE"
}

run_logged() {
  local label="$1"
  shift
  log "RUN $label"
  "$@" 2>&1 | redact_to_log
}

KEY="${DATA_GOV_IN_API_KEY:-}"
if [ -z "$KEY" ] && [ -r "$KEY_FILE" ]; then
  KEY="$(tr -d '\r\n' < "$KEY_FILE")"
fi
if [ -z "$KEY" ]; then
  log "ERROR DATA_GOV_IN_API_KEY is not set and no local key file is readable"
  exit 2
fi
export DATA_GOV_IN_API_KEY="$KEY"
unset KEY

log "START dry_run=$DRY_RUN replace_date=$REPLACE_DATE allow_empty=$ALLOW_EMPTY python=$PYTHON_BIN"

DATES_TEXT="$("$PYTHON_BIN" - "$DATE" "$FROM_DATE" "$TO_DATE" 2>> "$LOG_FILE" <<'PY' || true
import sys
from scripts.market import agri_backfill as backfill
from scripts.market import agri_collect as collector

one, first, last = (arg.strip() for arg in sys.argv[1:4])
if one:
    days = [collector.parse_arrival_date(one)]
elif first or last:
    if not (first and last):
        raise SystemExit("--from-date and --to-date must be provided together")
    days = backfill.date_span(backfill.parse_bound(first), backfill.parse_bound(last))
    days.reverse()  # newest first, as in refresh-agri.yml
else:
    days = [collector.default_arrival_date()]
if len(days) > 31:
    raise SystemExit(
        f"{len(days)} dates requested; at most 31 days per run to stay inside the API quota"
    )
print("\n".join(days))
PY
)"
if [ -z "$DATES_TEXT" ]; then
  log "ERROR date resolution failed (see $LOG_FILE)"
  exit 2
fi
mapfile -t DATES <<< "$DATES_TEXT"
REQUESTED="${#DATES[@]}"
COLLECTED=0
EMPTY=0
PACKAGED=0
UPLOAD_GROUPS=0
SYNCED=0
QUARANTINED=0
DUPLICATES=0
PROCESSED=()
log "DATES requested=$REQUESTED: ${DATES[*]}"

for DAY in "${DATES[@]}"; do
  DDMMYYYY="$("$PYTHON_BIN" -c 'import datetime,sys; print(datetime.date.fromisoformat(sys.argv[1]).strftime("%d/%m/%Y"))' "$DAY")"
  COLLECT_ARGS=(--date "$DDMMYYYY")
  if [ "$REPLACE_DATE" -eq 1 ]; then
    COLLECT_ARGS+=(--replace-date)
  fi
  if [ "$ALLOW_EMPTY" -eq 1 ]; then
    COLLECT_ARGS+=(--allow-empty)
  fi
  if [ "$DRY_RUN" -eq 1 ]; then
    COLLECT_ARGS+=(--no-db --dry-run)
  fi

  COLLECT_RC=0
  set +e
  COLLECT_OUTPUT="$("$PYTHON_BIN" scripts/market/agri_collect.py "${COLLECT_ARGS[@]}" 2>&1)"
  COLLECT_RC=$?
  set -e
  printf '%s\n' "$COLLECT_OUTPUT" | redact_to_log

  if [ "$COLLECT_RC" -ne 0 ]; then
    log "ERROR collect $DAY failed (rc=$COLLECT_RC; see $LOG_FILE)"
    exit 1
  fi
  STATUS="$(printf '%s\n' "$COLLECT_OUTPUT" | grep -oE '^(COMPLETE|PARTIAL|EMPTY|FAILED):' | head -1 | tr -d ':' || true)"
  case "$STATUS" in
    COMPLETE)
      COLLECTED=$((COLLECTED + 1))
      PROCESSED+=("$DAY")
      ;;
    EMPTY)
      if [ "$ALLOW_EMPTY" -eq 1 ]; then
        log "EMPTY $DAY (allowed empty); skipping asset"
        EMPTY=$((EMPTY + 1))
        continue
      fi
      log "ERROR $DAY is empty and --allow-empty is false"
      exit 1
      ;;
    *)
      log "ERROR $DAY collection status ${STATUS:-UNKNOWN}; refusing to publish"
      exit 1
      ;;
  esac
  log "COLLECT $DAY status=$STATUS"
done

if [ "$DRY_RUN" -eq 1 ]; then
  log "DRY RUN complete: no database, build, release or sync writes"
  log "SUMMARY dates=$REQUESTED collected=$COLLECTED empty=$EMPTY packaged=0 uploaded=0 synced=0 quarantined=0 duplicates=0 dry_run=1 status=OK"
  exit 0
fi

# Complete partitions only: package_agri_db.py reads the collector's ledger
# strictly read-only and validates each pair with the sync's own rules.
read -r FIRST_DAY LAST_DAY < <("$PYTHON_BIN" - "${DATES[@]}" <<'PY'
import sys
days = sorted(sys.argv[1:])
print(days[0], days[-1])
PY
) || true
FIRST_DAY="${FIRST_DAY:-${DATES[0]}}"
LAST_DAY="${LAST_DAY:-${DATES[$((${#DATES[@]} - 1))]}}"
run_logged "package $FIRST_DAY..$LAST_DAY" \
  "$PYTHON_BIN" scripts/market/package_agri_db.py \
  --build-dir "$BUILD_DIR" --from "$FIRST_DAY" --to "$LAST_DAY" || {
  log "ERROR packaging failed (see $LOG_FILE)"
  exit 1
}

for DAY in "${PROCESSED[@]}"; do
  if [ ! -s "$BUILD_DIR/manifests/agri-$DAY.json" ]; then
    log "ERROR no manifest for $DAY after packaging; refusing to upload"
    exit 1
  fi
  PACKAGED=$((PACKAGED + 1))
done

read -r QUARANTINED DUPLICATES < <("$PYTHON_BIN" - "$BUILD_DIR" "${PROCESSED[@]}" <<'PY'
import json
import sys
from pathlib import Path

build = Path(sys.argv[1])
quarantined = duplicates = 0
for day in sys.argv[2:]:
    manifest = build / "manifests" / f"agri-{day}.json"
    if manifest.exists():
        data = json.loads(manifest.read_text(encoding="utf-8"))
        quarantined += int(data.get("quarantined") or 0)
        duplicates += int(data.get("duplicates") or 0)
print(quarantined, duplicates)
PY
) || true
QUARANTINED="${QUARANTINED:-0}"
DUPLICATES="${DUPLICATES:-0}"

upload_releases() {
  if [ ! -s "$BUILD_DIR/releases.tsv" ]; then
    log "UPLOAD nothing to upload (empty releases.tsv)"
    return 0
  fi
  while IFS=$'\t' read -r TAG FILES; do
    [ -n "$TAG" ] || continue
    MONTH="${TAG#data-}"
    if ! gh release view "$TAG" > /dev/null 2>&1; then
      gh release create "$TAG" \
        --title "Market data $MONTH" \
        --notes "Automated daily refresh assets for $MONTH." \
        --latest=false >> "$LOG_FILE" 2>&1 \
        || log "WARN could not create $TAG; a concurrent run may have won the race"
    fi
    if ! gh release view "$TAG" > /dev/null 2>&1; then
      log "ERROR $TAG still does not exist after create"
      return 1
    fi
    # Word splitting on FILES is intentional: the TSV holds a space-separated list.
    # shellcheck disable=SC2086
    gh release upload "$TAG" $FILES --clobber >> "$LOG_FILE" 2>&1 || {
      log "ERROR upload to $TAG failed"
      return 1
    }
    PUBLISHED="$(gh release view "$TAG" --json assets --jq '.assets[].name')"
    # shellcheck disable=SC2086
    for path in $FILES; do
      name="$(basename "$path")"
      if ! printf '%s\n' "$PUBLISHED" | grep -Fqx "$name"; then
        log "ERROR $TAG is missing $name after upload"
        return 1
      fi
    done
    UPLOAD_GROUPS=$((UPLOAD_GROUPS + 1))
    log "UPLOAD $TAG verified"
  done < "$BUILD_DIR/releases.tsv"
}

if [ "$NO_UPLOAD" -eq 0 ]; then
  if ! command -v gh > /dev/null 2>&1; then
    log "ERROR gh CLI is required for release upload (use --no-upload to skip)"
    exit 1
  fi
  upload_releases || {
    log "ERROR release upload failed"
    exit 1
  }
fi

if [ "$NO_SYNC" -eq 0 ]; then
  run_logged "sync --latest" "$PYTHON_BIN" scripts/sync_refresh_assets.py --latest || {
    log "ERROR local release sync failed"
    exit 1
  }
  SYNCED=1
fi

log "SUMMARY dates=$REQUESTED collected=$COLLECTED empty=$EMPTY packaged=$PACKAGED uploaded=$UPLOAD_GROUPS synced=$SYNCED quarantined=$QUARANTINED duplicates=$DUPLICATES dry_run=0 status=OK"
