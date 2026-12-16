# plan.md — living Current + Next

Last updated: 2026-12-16. Per `stock-screener-ui/AGENTS.md` §11 (plan.md hygiene):
this file holds only where things stand and what's next. When an item merges,
delete it the same day and rewrite Current. History lives in git log / PRs /
changelog — never archived here. No A+ or completion is claimed by this file.

## Current (2026-12-16)

- Release: **v0.7.0 released and tagged** (`315dd0f5f`). No pre-release item
  from the previous Current remains open (history: git log).
- Branches (remote): `main` / `develop` synced lineage — both contain
  `315dd0f5f` and the sweep fixes (`33033e9bb` lineage). Remote `main` @
  `33033e9bb`; remote `develop` @ `eeffa13a0` (ahead 4 / behind 0, including
  PR #847 below). Local clones may lag remote tips.
- PR #847 (NIFTY hourly-candle open/close report) **merged to `develop`**
  (`eeffa13a0`, 2026-12-16).
- PR #848 and #850 **merged to `develop`** (develop tip `d551e1ceb`);
  PR #849 seed merged. In flight: topup12b recapture (config-visible
  states on final tree) → manifest micro5 → verifier wave8 rail regrade.
  App restart for perf pending after captures. This file left uncommitted.
- App: running on `develop` tip (restarted) — backend
  `http://127.0.0.1:8765/health` 200; frontend `http://127.0.0.1:5173/` 200
  (both probed 2026-12-16).
- Symbol search works via JSON fallback; instruments seed is optional and
  non-blocking.
- Disk/venv: `/workspaces` 78% used (~7GB free; 6.7GiB avail per
  `df -h`, 2026-12-16); single venv (`stock-screener-ui/.venv`).

## Next

- [ ] **PR #848 merge → sync main**: land the config lane, run topup12,
      close manifest micro5, merge PR #848 to `develop`, then sync `main`.
- [ ] **Verifier w8 sign-off**: verifier w8 pass required before the
      PR #848 merge above; no A+ claimed by this file.
- [ ] **Optional instruments seed**: seed only if/when wanted — JSON
      fallback already serves symbol search.

### Deferred

- [ ] **Pool soak**: deferred.
- [ ] **Wave-4 cleanup**: deferred.
- [ ] **Tier B files**: deferred.
- [ ] **720p polish sketch**: deferred, sketched in
      `aplus-fixes/DEFERRAL_REPORT.md`.

### Maintenance

- [ ] Keep this file Current+Next only: delete each item above when it lands,
      rewrite Current the same day, history in git log (no history copied here).
