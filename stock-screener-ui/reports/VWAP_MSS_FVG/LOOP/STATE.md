# VWAP/MSS/FVG research loop — STATE

**Phase:** consolidated after wave 7. No variant is validated. No wave is in flight.

## Objective function

Maximize expected R per trade of a **frozen** strategy on a **true holdout**, subject
to the hard gate below. Primary metric: `mean_R` on a sealed holdout never used for
derivation. Among variants that pass every gate, rank by (1) worst-case `mean_R`
across the 0.5× / 1× / 2× cost sweep, (2) holdout trade count, (3) fewer free
parameters. A variant that fails any gate is `NEGATIVE` or `INSUFFICIENT` regardless
of its observed `mean_R` and is never ranked above a gate-passing variant. A high
`mean_R` on a derived sample is an observation, not an objective value.

## Hard gate (verbatim — do not paraphrase)

> a variant is "validated" only if (a) ≥30 filtered trades on a TRUE holdout never used for derivation, (b) bootstrap 95% CI lower bound > 0 R, (c) matched-placebo permutation p < 0.05, (d) survives a second instrument/context, (e) fill honesty: no profit exit on entry-fill bar, gap-through stops fill at open, same-bar target share disclosed, (f) honest cost sweep at 0.5×/1×/2× spread. Variants failing any are recorded as negative/insufficient — never promoted.

Current standing against the gate: v2 fails (a), (b), (c) and (d); (e) has not been
audited; (f) exists only for the Yahoo OOS sample (n=2 at 1×, n=1 at 2×), not for
the Dukascopy train/holdout. Nothing is `VALIDATED`.

## Data constraints

- `experiments/data/duka_cache/usatechidxusd_1m.parquet` — the only usable 1m
  dataset: NQ CFD, ends **2026-09-15**. All v1/v2 derivation and the v1 holdout
  come from this one parquet; the v2 holdout is the *same* cut date and feed.
- Dukascopy later sessions: cached files empty, live fetch HTTP 403 (Cloudflare
  WAF) even with dukascopy-node 1.51.1 and documented options. Fetcher
  `scripts/research/duka_fetch.py` (8/8 tests; exit 2 on 403). A new wave must not
  assume this source is available.
- Yahoo `NQ=F` 1m: serves only the last ~30 days; 7-day chunks were used and 2
  chunks came back empty. Obtained 18 sessions 2026-11-06→11-27 (2026-10-23→11-05
  unavailable); 3 of those are Sunday Globex with no RTH trades. Different
  instrument (futures vs CFD) and frozen median spread 1.1223 pts instead of
  per-bar quoted spreads — positive results here are weaker evidence, not
  confirmation.
- The v1 grid tested 48 cells and `SIDE_CONDITIONS.md` added ~74 exploratory
  buckets fitted on all 80 trades. Multiple comparisons apply to any further
  selection from these samples; new variants must be pre-registered before a
  fresh holdout is touched.
- Do not write to or delete `db/alphashri.db`; do not touch any file outside the
  three `reports/VWAP_MSS_FVG/LOOP/` deliverables. Reports are append-only —
  overwrite/capture in place, never `rm` artifacts.

## In flight

**None — awaiting unseen sessions or STOP.** No subagent, no fetch, no preview
server, no pending wave. Start the next wave only after this line is still `None`
at dispatch time.

## Next-wave themes (5 concrete topics)

1. **Expand a genuinely sealed holdout to ≥30 filtered trades.** At the observed
   filter hit rate (5/20 in-sample, 2/9 Yahoo OOS) the current rule yields far too
   few: acquire additional non-overlapping 1m sessions from a vendor that works,
   or pre-register a coarser variant before touching them. Gate (a).
2. **Second-instrument / second-context replication of the frozen v2 rule.** Run
   the exact `sl5_htf15_strict_edge_vwapon` config with the same thresholds on a
   different feed or instrument; report its own holdout n, CI and p. Gate (d).
3. **Fill-honesty audit and fix of `scripts/research/vwap_mss_fvg/strategy.py`.**
   Verify with failing-first tests: no profit exit on the entry-fill bar,
   gap-through stops fill at open, same-bar target share disclosed. Gate (e).
4. **Honest cost sweep on the Dukascopy sample.** Apply 0.5× / 1× / 2× spread to
   v1 train + holdout and to v2 (currently only the Yahoo OOS study has a
   sensitivity table). Gate (f).
5. **Re-test the long/short and FVG/cost-risk hypotheses on sealed data with a
   matched-placebo permutation.** The current side split was fitted on all 80
   trades; design the placebo to match trade count and session structure, and
   avoid reusing the exploratory buckets as evidence. Gates (b), (c).

## STOP protocol summary

- On `STOP`: dispatch **nothing new**. Drain in-flight lanes; do not start a new
  wave, recapture, or re-grade.
- Preserve all artifacts, including partial ones, and label partial results as
  partial in `LEDGER.md` with their exact numbers — never as validated.
- Update this file (`Phase`, `In flight`) and `DELIVERABLE.md` to the final HEAD;
  append one closing ledger row per in-flight wave with `next: STOP — closed`.
- Report the final scorecard honestly: gate status, last certified result, and
  what remains untested. No promotion of an unvalidated variant, no A+ claim.
- A user rejection voids any promotion; a later change requires a fresh review.

## Model note

Every subagent is launched with `model: "opencode-go/hy4-flash-free"`
("Hy4 flash Free" under OpenCode Go), explicitly, in the background by default —
per `AGENTS.md` / `SUBAGENT_RULES.md §9`. No other provider or model may be used
without an explicit, stated reason for a single correctness-critical escalation.
