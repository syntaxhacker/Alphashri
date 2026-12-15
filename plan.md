# plan.md — living Current + Next

Last updated: 2026-12-15. Per `stock-screener-ui/AGENTS.md` §11 (plan.md hygiene):
this file holds only where things stand and what's next. When an item merges,
delete it the same day and rewrite Current. History lives in git log / PRs /
changelog — never archived here. No A+ or completion is claimed by this file.

## Current (2026-12-15)

- Branch `fix/fast-candle-backtester` @ `aa0bf6c1b` (= origin at hygiene check).
  PR #836 head; CI-green per parent report 2026-12-15 (hygiene lane could not
  verify PR checks locally — no network/gh in that lane).
- Working tree is **dirty / uncommitted** on top of `aa0bf6c1b`: hygiene check
  found 45 modified + 34 untracked (79 entries); live re-check 2026-12-15 found
  81 entries. Concentrated in backtest API/UI (`backtest_routes.py`, `symbols.py`,
  `backtest/{api,walkforward_api}.py`, strategies), walkforward panel/API/UI,
  `BacktestEquityCurve*`, new tests, `openapi.yaml`, and backtest-candle-engine
  screenshots. Remote PR head does **not** yet include this wave; committed
  screenshot evidence at HEAD is already being superseded in-flight.
- In-flight / queued lanes (parent-stated 2026-12-15; only the dirty-wave files
  above were locally corroborated by the hygiene lane): A+ fix2 (F1–F9),
  equity registration, top-up recapture, independent regrade, integration
  commits C1–C12 via executor, PR body v4, CI watch.
- Running app (owner-testing, parent-stated 2026-12-15; not re-probed by this
  docs lane): backend on `:8765`, frontend on `:5173`.
- Disk critically full — ~92% per parent report 2026-12-15 (95% live-observed
  on `/workspaces` during this lane). Deletions **halted**; no cleanup without
  explicit owner approval.
- This file was absent on this branch at `aa0bf6c1b` (no deletion marker);
  created 2026-12-15 to restore the AGENTS.md §11 living doc.

## Next

- [ ] **A+ fix2 — F1–F9**: land all nine fixes; do not claim A+ on partial land.
- [ ] **Equity registration**: land the registration lane (incl. the untracked
      `BacktestEquityCurve` files in the dirty wave), then delete this item.
- [ ] **Top-up recapture**: recapture the topped-up screenshot/evidence set
      for the combined tree; refresh manifest/audit evidence as required.
- [ ] **Independent regrade**: fresh-eyes verifier regrades against the gate;
      A+ is claimed only if/when that regrade passes — not before.
- [ ] **Integration commits C1–C12 via executor**: executor lane reviews/splits
      the dirty wave into commits C1–C12, commits and pushes for PR #836.
- [ ] **PR body v4**: update the PR #836 body to the combined tree (scope,
      commits C1–C12, evidence, gate results) after the integration commits.
- [ ] **CI watch**: watch PR #836 CI after push; fix failures without weakening
      any gate; record the outcome here, then delete landed items above.

### Owner-gated

- [ ] **Seed + restart runbook — owner-gated**: checklist/preparation only until
      the owner explicitly clears execution (seed, then restart `:8765`/`:5173`).
      Do not run until cleared.

### Deferred

- [ ] **Follow-ups pool / signoff**: deferred follow-ups remain pooled, not
      blocking the queue above; signoff is pending until the independent
      regrade and CI watch pass. Revisit explicitly — do not silently drop.

### Maintenance

- [ ] Keep this file Current+Next only: delete each item above when it lands,
      rewrite Current the same day, history in git log (no history copied here).
