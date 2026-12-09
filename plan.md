# Resume plan — mobile-test removal (desktop-only) + pending items

Written 2026-12-09 ~08:45 IST before codespace stop. **Read this first on resume.**

## Where things stand

- Branch `feat/desktop-only-tests` (pushed, tip `0ae9058d`), base = `develop` @ `1397dd9f`.
- Working tree was clean at checkpoint. All earlier work is merged on `develop`:
  #559 design wave (**A+ verdict**, merge `cc3e25ec`), #563 options-paper comment
  (`33ed93fb`), #565 desktop-only rule in AGENTS.md, #566 salvage research (`1397dd9f`). #564 closed superseded.
- 0 open PRs. `bun run audit:evidence` on develop: exit 0 (62 required then; now 31 after decoupling below).

## Policy (standing, user 2026-12-09)

**Desktop-only:** laptop/monitor widths are the design/verification target.
Mobile (390px) layouts/captures are NOT required for the A+ gate or PR evidence.
Existing 390 PNG files + manifests stay frozen on disk (still audit-validated);
do not delete them. Mobile product code stays; only its tests were removed.
Canonical text: `stock-screener-ui/AGENTS.md` § UI Revamp Rules (L198).

## Mobile-removal: DONE (in checkpoint commits on this branch)

- `879d4005` Steps 1–5: visual harness (mobile-390 project + script entry removed,
  6 `*-mobile-390.png` baselines **deleted**, preflight 6/6), app-a11y 15→8,
  app-a11y-matrix 22→11, evidence-audit decoupling (legacy required 62→31 desktop-only;
  `VIEWPORT_DIMENSIONS` keeps 390 so frozen manifests still validate), evidence specs'
  390 arms removed (design 38→19, theme 10→5, range52 18→9, untouched 4→2, patterns 2→1,
  screener 2→1; viz family halved; `--list` re-verified 163 total across 16 specs),
  smoke 390 arm removed + `test.yml` job title corrected to `E2E Smoke (34 tests)`
  (measured `--list -g @smoke` = 34 at last check — recount before PR if more trims land),
  docs aligned (`SCREENSHOT_EVIDENCE.md`, `UI_RULES.md` §7, `AGENTS.md` mandates).
- `e954dd50` Step 6+7+8(partial): Cat1 deletes (4 files/12 tests) + trims (8 files,
  54→20 tests kept desktop arms), Cat4 E2E trims (347→263 listed cases across 21 specs),
  chart-perf atomic desktop-only (budgets + contract test + docs + perf scripts;
  contract test 8 passed), Tier-B single-block trims (27 files, 708→674 combined;
  `MarketScreenerPanel.tabScroll.test` whole-file deleted), Tier-A part 2
  (SectorPage, MarketScreenerPanel, OptionsDockPanel, OptionChainTable, AppLayout,
  BotsPage — 393→361).
- `0ae9058d` docs/perf wiring (AGENTS perf lines, CHART_PERFORMANCE line).

## REMAINING (do these first on resume)

1. **Tier-A part 1 leftovers** (evidence lane stopped mid-batch at expiry):
   - `src/pages/report/NiftyChartPanelGeometry.test.tsx` — trimmed (15→9, green) but
     **unused imports/helpers remain**; clean + oxlint.
   - NOT STARTED: `src/pages/report/NiftyReportShell.layout.test.tsx` (mobile blocks
     ~238-268, 435-473, 501-573, 575-663: delete pure-390 layout asserts, KEEP
     DOM-order/a11y tests even if mobile-titled — judgement call, report kept items),
     `src/pages/report/DeskDock.test.tsx` (mobile sheet blocks ~154-271; keep desktop
     drawer tests ~123,136; `withMobile` helper keep only if desktop uses it),
     `src/pages/report/reportCells.chain.panel.test.tsx` (blocks ~168-176, 372-394,
     describes 434-539, 541-669).
   - Baseline→after counts per file; zero non-mobile expectation changes.
2. **Tier-A/B files were not oxlint/typechecked as a batch** (lanes reported green
   suites; TierA2 explicitly not yet lint/typechecked). Run gates (below) — expect
   only import-cleanup fallout.
3. **Gates (lanes quiet):**
   - `bun run typecheck` (0 errors)
   - `bun run lint` (oxlint src tests — clean)
   - 7 guards: `npx vitest run --maxWorkers=1 src/test/{theme-single-source,design-scale,style-keys,numeric-typography,ui-guard,table-structure,no-props-destructure}.test.ts` (NO --reporter=line; expect 35 passed)
   - `bun run audit:evidence` (expect exit 0: 31 required ok + 59 manifests/815 PNGs 0 problems — recount may differ if salvage landed: it did, 59/815 is current)
   - `bun run test:evidence-audit`; `node scripts/visual-regression.mjs --preflight-only` (6/6)
   - `git diff --check HEAD` (clean at checkpoint; recheck after TierA1 remainder)
   - Smoke recount: `npx playwright test --list -g @smoke -c playwright.config.ts` (expect 34; update test.yml title if changed)
4. **Commits:** checkpoint commits are coarse (3 wip commits). If splitting desired,
   the 11-commit plan + per-file lists are in
   `/workspaces/test-rag/.agent-artifacts/pr559/mobile-removal-commits.md`
   (may not survive codespace loss — regenerate from `git log`/`git show --stat` per
   checkpoint commit if missing). Otherwise keep checkpoint commits and add TierA1
   remainder as its own small commit(s). Add changelog bullet to
   `stock-screener-ui/changelog/2026-12-09.md` (desktop-only test removal).
5. **PR:** create `feat/desktop-only-tests → develop`. Body draft was
   `/workspaces/test-rag/.agent-artifacts/pr559/mobile-removal-pr-body.md` (may be
   lost — recreate: Summary / Areas / Behaviour (none) / Verification with gate
   outputs / Screenshots bypass: append `<!-- screenshot-gate: skip -->` + reason
   "tests/docs only, no UI change" and add label `skip-screenshot-gate`).
   No screenshot URLs needed (no UI change). Watch CI (expect: Lint&TypeCheck incl.
   storybook axe/visual/audit steps pass; Python shards pass; body-screenshots pass
   via bypass). Merge `--merge` when green, sync develop, delete branch.
6. **Watch-outs:** knip pre-existing findings only (axe-core unlisted ×2, react ×1,
   config hints — zero new from deletions; `bun run check:unused` exits 1 on those
   pre-existing items, not a CI gate). Coverage-ratchet (`test:coverage:ui` in CI
   Lint job) may dip after Cat1/Tier deletions — that CI step is the judge; if it
   fails on thresholds, do not lower silently (see AGENTS performance rules).

## Separate pending item (not this branch)

- **LevelBooks watchdog:** `refresh-levels-watchdog.yml` is on `develop` only; it
  activates only after a `develop → main` release PR. The plain scheduled
  `Refresh daily LevelBooks` was running successfully again Dec 8 22:20 / Dec 9
  00:16 / 01:28 UTC after a Dec 5–7 silent gap. Recommend a release PR
  `develop → main` (runs full E2E) to activate the watchdog as insurance.
- Deferred-followups register (31 items) was at
  `/workspaces/test-rag/.agent-artifacts/pr559/deferred-followups.md` (top: walls
  dual-path, RRG `animation:false`, `screener_scan.py:729` naive arm, alpha stage B,
  ECharts scaffolding merge; security decision: unauthenticated compute POSTs
  `/api/replay/run`, `/api/strategy-runner/run`, `/api/heatmap/refresh`).

## Key numbers to not re-derive

- Evidence specs now: design 19, theme 5, range52 9, untouched 2, patterns 1,
  screener 1, viz 14, viz-market-vis 29, market-vis 35, screener-vis 10,
  options-workspace 18, option-ui 5, viz-options-dock 6, fno-put-mode 2,
  storybook-remediation 6, patterns-capture 1 (total 163).
- app-a11y 8 tests (desktop), app-a11y-matrix 11, visual tests 6, audit required 31.
- @smoke = 34 (verified 2026-12-09T04:38Z).
