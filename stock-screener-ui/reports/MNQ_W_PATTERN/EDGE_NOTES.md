# MNQ W / Inverse-W (M) edge notes

**Scope:** the 128 charted events in `events.csv` (1:2 bracket, 18 open → 38 TP / 72 SL / 18 open, net **+4R**). All lines below come from the six summaries under `/workspaces/test-rag/.agent-artifacts/w-edge/{geometry,context,path,stability,inverse_w,filters}/summary.md`. Nothing was re-run. This is exploratory, in-sample, one symbol, ~16 days.

**Headline rate:** TP among decided trades = 38/110 = **34.5%** (Wilson 26.3–43.8%). Break-even for 1:2 is 33.3%. Counting open trades as 0R, TP = 38/128 = 29.7% (22.5–38.1%).

## What we asked

Why do W winners win and losers lose? Keep it simple: which visible features of the setup separate a +2R target from a −1R stop, and do those separations survive when we cut the data different ways?

## What repeats across independent cuts

Only these four held up across more than one lane (geometry / context / stability / inverse-W / filters). Everything else is listed under "did not repeat".

1. **Small pivot wicks → better.**
   - `max_wick` quartiles give TP **54% / 38% / 32% / 17%** (Q1 14/26 vs Q4 5/30); Q1 vs Q4 are the only extreme pair whose CIs do not overlap (geometry).
   - `avg_wick <= median` keeps 65 events and is **+17R** (TP 24/55 = 43.6%, 31.4–56.7%), the best single filter (filters).
   - Inverse-W low wick (<0.28) is 6/12 = **50%** vs mid wick (0.35–0.42) 2/18 = **11%** (inverse_w).
   - The wick family points the same direction in geometry, filters and Inverse-W; the magnitude is small and the CIs are wide.

2. **Smaller risk distance (risk as % of price) → better.**
   - Low-risk half: **+12R** (filters, n=64, only 1 open).
   - High-risk tercile: 4/43 = 9.3% TP, **−14R**, 17 of 43 still open (context). Low tercile: +11R.
   - Above-median risk is **negative in all four stability halves** (−7 / −1 / −6 / −2R). The low half is positive overall but flips sign between halves, so only the "high risk is bad" side is stable.

3. **5m positive, 15m+ negative, in every stability half.**
   - 5m: **+14 / +3 / +7 / +10R**; 15m+: **−7 / −6 / −4 / −9R** (stability).
   - Context agrees: 5m 33/82 = 36.3% and +17R; 15m 17.4% −8R, 30m 8.3% −4R, 60m 0% −1R.
   - Caveat: 15m/30m/60m have only 28 decided trades, and their CIs overlap 5m's.

4. **Open-trade caveat (why some "edges" are suspect).**
   - The 18 open trades are not spread evenly: geometry puts 15/32 in the wide-risk quartile, 13/32 in the deep-retracement quartile, 10/32 in the high-similarity quartile, versus 0–1 open in the "good" quartiles.
   - Open trades have much larger depth/risk (medians 0.73 and 0.91% of entry) than decided ones (0.32–0.42%).
   - So depth, risk and similarity quartile effects are **partly confounded by which trades never resolved**. Treat them as provisional.

## What did NOT repeat

- **Quality grade does not predict.** A+ 36% (14/39), A 39% (12/31), B 35% (6/17), D 27% (6/22); CIs overlap heavily. Stability shows the quality effect flipping between halves (A+/A flat, B/C/D flips).
- **W vs Inverse-W is not significant.** IW 32.7% (18/55, +4R) vs W 27.4% (20/73, +0R); CIs overlap. W flips net-R sign in both stability splits.
- **`wick_dominated` is noisy.** 27% (6/22) when true vs 36% (32/88) when false; it flips in both stability splits with the widest CI (n=8–15). "Exclude wick_dominated" (+8R) is really the same idea as the wick filter, not a second edge.
- **Span is inconsistent.** The filter table says shorter is worse (`span_bars <= median` = −9R); stability says longer span is positive in all four halves (+10 / +3 / +9 / +4R) and short negative (−3 / −6 / −6 / −3R). Geometry buckets are non-monotonic, and Inverse-W's best bucket is the shortest span (46.7%). **Do not claim compactness helps** — the evidence does not agree.
- **Volume and 12–16 IST are one-lane hints only.** Volume ratio low 18.6% / −16R vs high 37.2% / +16R, and 12–16 IST 46.2% / +11R appear only in the context lane. The hour story flips in stability (08–20: +13 / −8 / −1 / +6R), and neither was tested in the other cuts.

## Path insight

- **Losers die early, not at the doorstep.** SL median peak excursion is **0.45R**; 23/72 never got past 0.25R and only 20/72 ever reached +1R. SL median time to exit is 14 bars.
- **The 3-bar neckline hold separates outcomes.** Failed hold: **9 TP vs 38 SL** (81% SL). Held: **29 TP vs 34 SL**.
- **Retest entries save almost nothing.** Of 72 SL trades, 56 would fill a neckline retest and only **4** then reach 2R; excluding same-bar fills, 54 fill and **3** reach 2R.
- Winners also take heat (11/38 drew ≥0.5R before target), so a tight pre-entry filter would cut real winners too.

## Simple fixes we can actually defend

a. **Put wick into the quality label as a continuous term, and show a wick column.** This is the one signal that repeats across cuts. It is a report change, not a new gate, and is being applied.
b. **For the W/M backtest, prefer 5m and treat high risk-distance as a caution.** These two show the most consistent direction (5m positive everywhere; high risk negative everywhere). Do not read them as certainty.
c. **Do NOT stack filters from the in-sample table.** The 12 filter rows are hypotheses; the best one looks good partly by chance and every TP-rate CI overlaps the baseline. Pre-register one or two (e.g. `avg_wick <= median`, optionally with `risk <= median`), then validate out-of-sample on more symbols and dates.

## Honest bottom line

The W/M shape is close to a coin flip at 1:2: 34.5% of decided trades hit target against a 33.3% break-even, net +4R on 128 events. Only **wick quality** and **risk distance** show a consistent, simple tilt, and both are weak in absolute terms. **No filter here is proven** — everything is in-sample on one instrument and one short regime.
