# PR #559 — Deferred follow-ups register (compiled at merge)

Compiled 2026-12-09 at the PR #559 merge — snapshot of items deferred
during that session (A: product/design decisions, B: safe-next refactors,
C: security/policy). Status notes appended after the register body are dated 2026-12-09.

Sources: sector audit (#1–#10 as numbered there), market audit, screener audits (R/F series),
utils R-series, backend lanes, patterns lanes, home/chart lanes, sector RRG chip-fix risk note.
Only items actually deferred in lane reports this session. Sizes: S ≲½ day, M ~1 day, L multi-day.

## (A) Needs product/design decision

| # | Item | Source | Why deferred | First step | Owner | Size |
|---|---|---|---|---|---|---|
| A1 | Walls dual-path unification in report chart (`buildMarkLines` fetched-payload vs report-payload fallback branches) | sector #1 / home-chart | Two CW/PW selection semantics can disagree (ordered `calls[0]` vs first-above-spot by OI); money levels — needs canonical-semantics decision | Decide fetched-payload-first semantics; route both branches through `resolveWallBoard` + one board→mark-lines adapter | report lane | L |
| A2 | ECharts scaffolding ×3 merger (history chartBase vs dashboard chartBase vs dock hand-rolled axes) | sector #2 | Documented deliberate split (ink/theme handling differs); dock smile/term/surface hand-copy axis blocks | Pick single base (dashboard `axis()` covers value+category; keep `niceAxis`+`paddedDomain`), migrate dock analytics first | options-dock + sector-history | L |
| A3 | Sector/report state-surface unification (bespoke loaders/empties/errors vs `common/states`) | sector #6 | Every audited site failed identity (glyph tile, typography, panel structure, retry variant); needs design call per surface class | Decide per class: glyph-card vs bare-text empties; panel-header vs banner errors; then migrate class by class | sector + report lanes | M |
| A4 | ErrorAlert light-variant decision (filled vs outline Retry) | screener R2/R3/R4 + sector #6 sites | Shared ErrorAlert Retry is FILLED; sector/report sites render light/outline — pixel change on migration | Decide: add `variant="light"` prop to ErrorAlert (additive, existing consumers unchanged) or accept filled everywhere | screener lane (owns decision), states.tsx | S |
| A5 | Screener state surfaces R2/R3/R4 unification | screener audits | Same filled-vs-light + structure deltas as A3/A4; screener lane owns its surface inventory | Inventory screener loading/error/empty sites against common/states with pixel deltas, then decide per class (with A4) | screener lane | M |
| A6 | Median divergent copies stay local (MarketFlow null-throw, Sector52Breadth NaN pass-through, marketBreadth empty→NaN) | market-audit #1 | Semantics differ from canonical `medianFinite` on empty/NaN/null inputs; unifying = accepting canonical null policy | Decide NaN/null policy per surface (or accept canonical everywhere, unreachable-input argument), then delete locals | market lane | S |
| A7 | Legacy alias branches removal (patterns + compat aliases) | patterns lane | Removing legacy ids risks breaking saved rows/old payloads; backend↔frontend parity must be proven first | Parity test per alias family (cf. user-configs pattern), then delete dead branches | patterns lane | M |
| A8 | `sortByField` delegation decision (utils R5) | utils R5 | Delegating TanStack sort helper vs local comparators — semantics parity must be proven per consumer | Audit comparators against `sortByField` on fixtures; delegate where identical | utils lane | S |
| A9 | RRG `animation:false` hardening | sector chip-fix risk note | Freeze frame caught labels mid-animation (not reproduced later); evidence determinism vs motion preference is a product call | Add `animation: false` to RRG option (1 line) + recapture sector frames; decide if motion is wanted elsewhere | sector lane | S |

## (B) Pure refactor, safe-next (mechanical, test-pinned)

| # | Item | Source | Why deferred | First step | Owner | Size |
|---|---|---|---|---|---|---|
| B1 | EChartsCanvas lifecycle extraction | market audit | Lifecycle logic duplicated across chart hosts; extraction is mechanical but touches every chart surface | Extract canvas mount/resize/dispose core; migrate one host, compare, then rest | market/home-chart lane | M |
| B2 | Shared ScrollCue extraction | market audit | Scroll-cue logic copied per view (cf. WindowManager stack cue pattern) | Extract hook/component from existing cues; migrate consumers one by one | market lane | S–M |
| B3 | RotationDetail + ThemeBoard period copies → `ROTATION_PERIODS` | sector #10 (discovered) | Identical 7-entry lists outside #10’s OWN list at the time | Import canonical from `types/rotation`; run their suites | sector/market lanes | S |
| B4 | Screener fixture rows ×7 consolidation (F1) | screener R5/F1 | Fixture row builders duplicated ×7 | Extract shared row factory into test-utils; migrate suites | screener lane | M |
| B5 | Tape builders consolidation (F2) | screener F2 | Tape fixture builders duplicated | Same pattern as B4 | screener lane | M |
| B6 | `makeHit` factories consolidation (F3) | screener F3 | Hit-fixture factories duplicated | Extract shared factory | screener lane | S–M |
| B7 | R7 remaining provider literals in `api/index` + `state/index` | screener R7 | Descriptor literals still restated at barrel/state layers | Point both at the single descriptor registry landed in R7 | screener lane | S |
| B8 | TZ literal sweep — 39 sites to `TZ_IST`/helpers | utils R2 | Mechanical sweep deferred behind freeze | Grep datetime literals, replace per site, suite per domain | utils lane | M |
| B9 | Remaining ₹ format clones (sites 3–5 kept) | utils R3 | Sites 1–2 consolidated; 3–5 kept during freeze | Extract shared currency formatter; migrate remaining sites | utils lane | S–M |
| B10 | Percent formatting ×6 | utils R4 | Six local percent formatters | Single helper in ui-helpers; migrate callers | utils lane | S |
| B11 | Market vocab single-source (R6) | utils R6 | Market label literals scattered | Registry in config; replace literals | market/utils lane | M |
| B12 | Alpha stage B: call-site migration + ~40 raw `rgba(` literals | alpha stage A follow-on | Stage A landed delegates; stage B is the sweep | Grep raw rgba in src, route via `alpha()`/delegates per site | ui lane | M–L |
| B13 | Backend `_time.py` helper consolidation | backend lane | Datetime helpers duplicated across api modules post-sweep | Extract shared `_time` helpers; migrate callers | backend lane | S–M |
| B14 | Store timers remaining ×3 (`chartPatterns`/`catalyst`/`screener`) | backend/state lane | Timer lifecycles still per-store | Shared timer helper in state infra; migrate one store at a time | state lane | M |
| B15 | Patterns status vocab registry — revive `STATUS_INFO` | patterns lane | Status metadata scattered vs registry | Restore registry as single source; migrate badge/list consumers | patterns lane | S |
| B16 | Chart-builder `patternGroups` extraction | patterns lane | Grouping logic inline in chart builders | Extract `patternGroups` builder; pin via option tests | patterns lane | M |
| B17 | Status-pill ListView migration delta | patterns lane | ListView still on old pill rendering | Migrate ListView to shared pill; pixel-check via freeze frames | patterns lane | S |
| B18 | Detector catalog generator + CONTRACT.md sync | patterns lane | Catalog generated vs hand-kept contract drift risk | Generator script + sync CONTRACT.md; CI drift check | patterns lane | L |
| B19 | `buildChartOption` merge (home/chart R2) | home/chart R2 | Duplicate chart-option assembly across home surfaces | Merge into one builder behind existing tests | home/chart lane | M |

## (C) Security / policy decision

| # | Item | Source | Why deferred | First step | Owner | Size |
|---|---|---|---|---|---|---|
| C1 | Unauthenticated compute POST gating | backend lane | Decision needed: which compute endpoints may stay public vs require auth (openapi bearerAuth parity) | Inventory public POSTs; decide per endpoint; gate + tests | backend lane | M |
| C2 | `screener_scan.py:729` naive-datetime arm remaining | backend datetime sweep | One naive `datetime.now()` arm survived the sweep; fix is trivial but was out of sweep’s lane-time | Replace with `datetime.now(config.IST)` + regression test | backend lane | S |
| C3 | Token config-fallback line in compute script | token R3 follow-on | `compute_52w_ranges_upstox.py` fallback path vs env-only policy decision (single-source already landed via `read_analytics_token`) | Decide: env-only (delete fallback) or document exception; align script + tests | backend lane | S |

## Explicitly done (not deferred — for completeness)
- sector #3 IV-smile unification, #4 correlation VIZ_SCALE, #5 returnColour math, #7/#8/#9 trivial trio,
  #10 rotation descriptors — all landed this session.
- market #1 medianFinite canonical (3 divergent copies remain, see A6).
- TanStackTable retirement (home/chart R1) already done per lane report.

---

## Status note (2026-12-09)

Durability note, compiled from the register itself plus this session’s
read-only inventory (no item below was re-verified as completed beyond what
the register states):

- **Completed by v0.5.1 closeout, per the register’s own “Explicitly done”
  list:** sector #3/#4/#5/#7/#8/#9/#10 items, market #1 canonical
  `medianFinite` (with A6’s three divergent copies explicitly still deferred),
  and TanStackTable retirement (home/chart R1). These are recorded as landed
  in the original register; no A/B/C numbered item is recorded there as
  completed.
- **Still-open top-3 per section (register order, unchanged):**
  - A1 Walls dual-path unification · A2 ECharts scaffolding ×3 merger ·
    A3 Sector/report state-surface unification
  - B1 EChartsCanvas lifecycle extraction · B2 Shared ScrollCue extraction ·
    B3 RotationDetail + ThemeBoard period copies → `ROTATION_PERIODS`
  - C1 Unauthenticated compute POST gating · C2 `screener_scan.py:729`
    naive-datetime arm remaining · C3 Token config-fallback line in compute script
- This session’s inventory additionally confirmed C1 still open in code
  (`/api/replay/run`, `/api/strategy-runner/run`, `/api/heatmap/refresh` all
  without an auth `Depends` at probe time) — status only, not a fix.
