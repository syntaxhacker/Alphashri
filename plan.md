# plan.md — living Current + Next

Last updated: 2026-12-15. Per `stock-screener-ui/AGENTS.md` §11 (plan.md hygiene):
this file holds only where things stand and what's next. When an item merges,
delete it the same day and rewrite Current. History lives in git log / PRs /
changelog — never archived here. No A+ or completion is claimed by this file.

## Current (2026-12-15)

- Branch `fix/fast-candle-backtester` @ `9cf61da33`, committed and pushed
  (= PR #836 head, verified locally via `gh` 2026-12-15). PR #836 OPEN to `main`.
  Integration commits through wave-3 closure are landed (history: git log).
- CI **red** at `9cf61da33` (25 success / 1 skipped / 5 failures): Python Unit
  Tests (1/6), Frontend Lint & TypeCheck, E2E Full shards 3/16, 7/16, 9/16.
  Fixes in flight (assertion / click / ratchet lanes); no gate to be weakened.
- Wave-3 verifier: grade **A**, A+ not yet signed — sole blocker is evidence
  freshness (below), not open defects. Wave-4 verifier regrade is in flight.
- Evidence: 37 states @1600px captured at `61d7d8a7f`; manifest sha map matches
  disk 37/37 and audit is green for this folder modulo stale-head (0 unlisted /
  0 sha-mismatch; global stale heads remain). Refresh pending: closure commit
  `9cf61da33` changed config chrome after capture, so 34 config-visible states
  need topup3 recapture + manifest head bump before A+ can sign.
- App: backend restarted on new code and restored after the `/tmp` wipe
  incident — `http://127.0.0.1:8765/health` 200; frontend
  `http://127.0.0.1:5173/` 200 (both probed 2026-12-15).
- Disk: `/workspaces` 76% used (23G/32G, 7.3G free) after freeing 5.6GiB;
  `/tmp` 12% used. Formerly critical-full state cleared.
- In flight (2026-12-15): topup3 recapture; manifest head bump (queued on
  topup3); verifier wave-4; CI fixes; PR body v4 apply (draft prepared,
  apply to final head). Working tree carries uncommitted lane edits
  (topup3 underway) — this file itself left uncommitted for the next push batch.

## Next

- [ ] **Wave-4 A+ regrade**: verifier regrades refreshed evidence; A+ claimed
      only on pass + approver sign.
- [ ] **Approver sign**: sign A+ only after wave-4 pass.
- [ ] **PR body v4 apply**: apply prepared v4 body to the final head.
- [ ] **CI green final head**: land assertion/click/ratchet fixes, push, watch
      CI to green without weakening any gate.
- [ ] **Merge decision (owner)**: merge PR #836 only on owner decision.

### Owner-gated

- [ ] **Instruments seed + restart — owner-gated**: preparation/checklist only
      until owner word; do not seed until cleared.

### Deferred

- [ ] **Pool soak**: deferred.
- [ ] **Wave-4 follow-up scope**: deferred (distinct from verifier wave-4 above).
- [ ] **Tier B**: deferred.

### Maintenance

- [ ] Keep this file Current+Next only: delete each item above when it lands,
      rewrite Current the same day, history in git log (no history copied here).
