# Plan — current + next

Living doc. **Done items are removed** (history lives in git log / PRs / changelog).
Keep only: where things stand now, what's in flight, what's next.

Updated: 2026-12-09 ~10:02Z.

## Current

- **Bundle #584 merged** (`db0f3835` on `develop`): market percentiles, flag
  explanations, options A+B, screener acceptance/approach/generated-meta,
  backtest defaults/orb, tier marks, OpenAPI regen, AGENTS process-lag rule,
  evidence manifest refresh, week52 parity fix. Also landed earlier today:
  #580 F&O backend, #581 chart, #582 F&O frontend search.
- **Cleanup done:** #583 auto-merged via the bundle (state MERGED),
  `fix/backend-ownership-bundle` + `fix/flag-explanations` deleted
  (local + remote), evidence worktree removed, tree was clean except
  this file at landing. No open PRs at bundle landing.
- **Running app:** isolated CI_MODE backend (supervisor ~397804, :8765,
  bundle code in memory — do not restart full `./start.sh dev`, external
  SIGTERM sender unresolved) + Vite 301373 (:5173, serving `develop` disk).
  Live-verified: `symbol=LTIM` returns `LTM` row (balanced/high_pop/
  breakout); unknown symbol warning exact; bulk levels 200/2,800 rows.
- **Capture done (artifacts only):** `evidence-fno-search/` A=default
  preset with Symbol box + table; B=typed `LTIM`, dropdown surfaces
  `LTM — LTM LIMITED`, generic empty under Cheap Momentum (preset
  precedence scanned=1/matched=0). First attempts hit Upstox 429
  (205/218 failures); partial recovery (17 still failing) sufficed.
- **In flight:** `feat/backend-ownership-bundle` — drift guard + minimum-35
  parallel-agents rule; scope: Next items (setup labels, options legs plumbing,
  market search upgrade, remaining Batch-B). In-tree pending integrated
  gates/PR/merge — not landed yet.

## Next (pick order)

Items marked in-bundle land with the bundle PR; delete on merge.

1. **Setup labels backend (audit #4, designed):** `setup_label`/`setup_rank`
   in `options_screener.public_row`; `fnoColumns` consumes, deletes restated
   thresholds/rank map (in bundle, pending merge).
2. **Options legs plumbing:** store sends `legs` → prod ProbPanel uses backend
   POP; plumb `expectedMove` via `PayoffPanel`; decide σ-basis unification
   (explicit decision, not silent) (in bundle, pending merge).
3. **Market Screener search upgrade (user-requested):** autocomplete +
   multi-symbol tokens (Correlation `MultiSelect` precedent), fail-first
   tests (in bundle, pending merge).
4. **PremiumTracker diary backend persistence (designed, next PR):**
   dedicated premium_diary_entries table + /api/premium-diary
   (fills/entries/summary/days/import), server-computed gross/net PnL via
   options_paper costs; phase-0 decisions: expiry capture, lessons/setups
   scope, offline semantics, delete mode, text caps. Local journal stays
   until then.
5. **Remaining Batch-B moves:** payoff parity (`structures.py`), replay
   charges/per-leg pnl, chart trigger/key-points contract, sector-history
   compounded series, hit-rate unit, Sankey `transition_n`, F&O
   `min_cost`/`max_pop` backend params (in bundle, pending merge).

## Ops / decisions

- **Watchdog:** after 11:17Z 2026-12-09 run
  `/workspaces/test-rag/.agent-artifacts/pr559/watchdog-postslot-commands.md`
  (watchdog run + `Watchdog decision:` line; success ≠ dispatch).
- **Release:** `develop → main` PR (full E2E) → tag v0.5.2 → sync back.
  Activates LevelBooks watchdog on main.
- **C1 decision (explicit):** unauthenticated compute POSTs
  `/api/replay/run`, `/api/strategy-runner/run`, `/api/heatmap/refresh`.
- **Process (AGENTS.md fast-path #10):** when lagging, pre-apply repetitive
  gate fixes (tier marks, evidence `--fix` in clean worktree, OpenAPI regen)
  before first CI watch; overlap disjoint PR CI; bundle only with explicit
  user approval. Never weaken gates.
- Stale branch cleanup is owner's call (no unmerged work known among them).
- **D1 diary persistence (designed, next PR):** dedicated
  `premium_diary_entries` table recommended; no migrations in this bundle.
  Diary stays localStorage, gross-of-charges, with direction stamped by
  panel until then.

## Standing rules

- Desktop-only design target (390 legacy/optional).
- Small commits; feature branch → PR → green → merge; never push
  `develop`/`main` directly; never `--admin`.
- Never close a PR without merging — except duplicate superseded by a
  merged equivalent (state superseding PR in close comment).
- `ana.txt` never committed; `db/alphashri.db` read-only probes only.
