# plan.md — living doc

Rewrite Current + Next here; delete merged items the same day. History belongs in
git log / PRs / changelog, not in this file (AGENTS.md § plan.md hygiene).

## Current — 2026-12-12, end of day

- **Branches:** `origin/develop` head is #746 (`d255debae`). Main tree synced to
  `develop` through #745 at verification (behind #746 by 2 commits — ff-pull
  `develop` before new work). Checkpoint branches exist:
  `checkpoint/pre-pull-20261211`, `checkpoint/pre-pull-20261212-final`.
  `origin/main` still sits at the #592 release merge, so today's merges are
  not released yet.
- **Running app:** restarted code (main-agent reported). Backend
  restart-verify for the live paths below is still pending — running is not
  yet verified for those.
- **Merged today:** 62 PRs (`gh pr list --state merged --search
  merged:2026-12-12`, #684–#746 span, verified at edit time). Themes:
  - Cmd+K Spotlight search (pages/actions/universe delegation, sector/index
    icons) + symbol-search fixes (empty-DB file fallback, whitespace, dedupe).
  - Home Intraday Desk (setup board, sector tailwind, alerts) + desk polish
    (deletable layout tabs, picker fit, save-409 retry, CLS fix).
  - Market/sector: clickable breadth filters, `?sector=` in-place drill,
    Sector52W/Correlation USA fixes, true row windowing, single-source sort
    indicators, snapshot-hub stream-only acquire, logos/metric labelling.
  - Reports/options/chart: tape/walls/replay no-data → 200-empty (no 404
    console spam), EOD defaults to today IST, cached-first chart paint,
    dock 404-miss cache, market hover preview.
  - Patterns: Matrix “All timeframes”, USA-scope pattern lookup, badge
    contrast; notifier gated to market hours + skip logging;
    notifications cursor/prefs/ack races + read-all guard.
  - Watchlist decision **done**: “Triggered today” badge scoped to today +
    own rule (#742), rule Enabled toggle (#744).
  - Platform/tests/docs: `scan_interval_secs` migration, week52 test align,
    a11y fixes (Menu/Popover `aria-controls`, rotation board), stale
    unit/E2E spec refreshes, MAP/QUICKSTART/README/changelog updates.
- **In flight:**
  - **Money Flow modes implemented, pending assembly:** Net/Inflow/Outflow/
    Gross with magnitude labelling — the only open PR at edit time is
    #747 `feat/money-flow-modes` → `develop`. Main tree also carries
    uncommitted Money Flow assembly files at verification; treat as
    in-flight, not landed.
  - **Walls:** assembly done — no open PR; walls/replay no-data fix merged
    today (#740). Only restart-verify (below) remains.
  - **Restart-verify pending:** backend restart needed to verify the
    `ticklog` / `walls` / `gentape` live paths.
  - **Monday live rechecks deferred.** Notification ack/paging is already
    proven via the seeded lane — removed from the Monday list, do not
    re-add it.

## Next — prioritized queue

1. **Land #747 (Money Flow modes):** finish assembly, green checks, merge to
   `develop`, ff-pull `develop`, delete merged branch.
2. **Release PR `develop` → `main` (recommended):** open after #747 lands so
   today's 62 merges ship together. PR-to-`main` runs the full E2E gate —
   wait for it; merge `--merge`, tag `vX.Y.Z` + GitHub Release, then sync
   `main` → `develop` via PR (per AGENTS.md release flow).
3. **Restart-verify:** restart the backend, then verify `ticklog` / `walls`
   / `gentape` live paths against the running app (real requests, not just
   source reads).
4. **Monday live checks (only what remains):** anything from step 3 that
   could not be verified off-session carries to Monday. Ack/paging is not
   on this list (proven via seeded lane).
5. **Full E2E:** covered by the release PR to `main` (full E2E is main-only;
   there is no `workflow_dispatch` to run it on `develop` alone). Do not
   run the full suite locally as a substitute gate.
6. **Storybook rebuild cadence:** rebuild the static Storybook
   (`bun run build-storybook`) after #747 lands and before the release PR —
   and after any later stories-changing wave — so the catalog guard and
   visual baselines match `develop`. No per-tiny-PR rebuilds.

When an item merges, delete it above the same day and rewrite this file.
