# reports/ — artifact retention policy

**Do not delete report artifacts.** This directory is excluded from git (see `.gitignore`),
so nothing here is recoverable from history. Everything is kept intentionally.

Rules for agents:

- **Never `rm`** figures, PNGs, HTML, CSV, JSON, notebooks, scripts, or notes under `reports/**`.
- Regenerating a report must **overwrite in place** — do not clear a `figures/` directory first.
- If a file becomes stale or superseded, leave it; the user prunes this directory manually.
- Deleting/refreshing the whole `reports/` tree requires an explicit user request in the same turn.

Rationale: these are research/EDA outputs and trading-strategy evidence. Regenerating can
produce different numbers (new data, changed fetches), so the old artifacts are the audit trail.

Scope: `reports/**` only. This is separate from the repo's git-safety rules in `AGENTS.md`.

## Examples here

- `SNDK_STRATEGY/` — pre-range fade gallery + exit study (`generate_gallery.py` regenerates
  `SNDK_STRATEGY_report.html` and `figures/`; run with `.venv/bin/python`).
- `NIFTY_TODAY/` — expiry-day EDA report (`render_today.py`).
