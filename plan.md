# Plan — current + next

Living doc. **Done items are removed** (history lives in git log / PRs / changelog).
Keep only: where things stand now, what's in flight, what's next.

Updated: 2026-12-09T17:56Z.

## Current

- **Bundle #589 merged** (`9529a0f663c345c78ad1af6a8306c931594de1ce` on
  `develop`, "feat: backend ownership bundle"): setup labels/F&O params,
  payoff analytic+golden, replay per-leg costs, sector compounded/bands,
  correlation typed contract, options-chain nulls/ATM canonical, LevelBook
  projection, chart triggers, backtest canonical stats+edge+schema, market
  server filters/facets/pre-gate aggregates, paper canonical daily/net,
  winner unification, Nifty tf, surge session/dedupe, search tokens; plus
  post-push fixes: treemap snap, cone expiry, dock TV link, positions-error
  routing, correlation labels, trigger wrap, footer pb-1, tier marks,
  contract env auth, orders dir writer, AGENTS night-theme rule.
  `feat/backend-ownership-bundle` deleted (local + remote); tree clean
  except this plan edit at landing.
- **Running app (probed 2026-12-09T17:56Z, observed only):** detached
  uvicorn pid 10590 on 127.0.0.1:8765 (`api_server_fastapi:app`),
  `GET /health` 200 `{"status":"ok",...}`; no Vite process observed and
  :5173 connection refused at probe time.
- **In flight:** none for this bundle.

## Next (pick order)

1. **PremiumTracker diary backend persistence (designed, next PR):**
   dedicated premium_diary_entries table + /api/premium-diary
   (fills/entries/summary/days/import), server-computed gross/net PnL via
   options_paper costs; phase-0 decisions: expiry capture, lessons/setups
   scope, offline semantics, delete mode, text caps. Local journal stays
   until then.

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
