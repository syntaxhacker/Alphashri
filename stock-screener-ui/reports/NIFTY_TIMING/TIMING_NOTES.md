# Nifty Timing Notes — 20 sessions ending 2026-10-12 (excl. partial 10-13)

Source: `experiments/data/nifty_timing/timing_stats.json` (full tables, every probability with k/n + Wilson 95%).
Universe note: 2026-09-15→2026-10-12 spans only **19** trading sessions (2026-10-02 holiday + weekends),
so the 20th backfilled session is **2026-09-11** (75 bars, complete). 2026-09-21 is missing its last 3 prints
(15:20/15:25/15:30); its W12 stub uses the single 15:15 bar. Window grid: W0–W11 are 30-min blocks on the
09:15 grid (6×5m bars); W12 is a 15:15–15:30 stub (3 bars). "15:00–15:30" does not tile a 09:15-anchored
30-min grid over the 375-min session, hence the stub convention.

## Session archetypes (n=20)

- Gaps: 10 up / 10 down / 0 flat. Mean gap +0.01% (up-gaps avg +0.21%, down-gaps avg −0.19%; extremes +0.52% / −0.46%).
- Day range%: mean 1.00%, sd 0.45%, median 0.94%, min 0.44%, max 1.99%.
- Trend-day (|close−open| > 0.6×range): **10/20, p=0.50, Wilson [0.30, 0.70]** — coin flip.
- Big-move day (range ≥ 1.0%): **7/20, p=0.35, Wilson [0.18, 0.57]** — 09-15, 09-24, 09-28, 10-01, 10-08, 10-09, 10-12.
- Day direction: 10 up / 10 down.

## Window grid highlights (n=20 per window)

- The opening window (09:15–09:45, mean range 0.46% ± 0.21%) holds the day's max 30-min expansion in
  **11/20 sessions, Wilson [0.34, 0.74]** — the only window that ever dominates; all midday windows sit at
  0–3/20. Volatility is front-loaded, then flat (~0.19–0.26% all day), with no reliable afternoon pickup.
- Momentum continuation (next-window same sign | both nonzero): noisy everywhere — 8/20 to 14/20 across
  windows, every Wilson interval comfortably containing 0.50. No window earns a continuation edge.
- First-window direction agrees with day direction in **12/20, Wilson [0.39, 0.78]** — no edge.
- Gap edge: gap continues prior day's direction **10/20, Wilson [0.30, 0.70]** (5/10 after up days, 5/10 after
  down days) — no overnight edge. Gap-and-go intraday (day follows gap sign): 14/20, Wilson [0.48, 0.85] —
  suggestive but the interval still touches 0.50; do NOT trade it without a bigger sample.

## Options-buyer expectancy (ATM long, Δ≈0.5, hold to 15:20)

Gross = 0.5·fav − 0.5·adv (% of spot); theta = 0.35% of premium per 30 min held. **Unit caveat:** excursions
are % of spot while theta is % of premium — literal net mixes units (implicitly prices premium ≈ spot).
At a realistic weekly ATM premium (~0.4–0.6% of spot), theta in spot terms is ~0.002%/30min (negligible),
so the **gross ranking is the decision-relevant table**; the literal net ranking (theta-dominated, all
windows negative, 0/20 net-positive everywhere) is spec-compliant arithmetic, not a trading signal.

Gross ranking (mean gross, P(gross>0)):

1. 13:45–14:15: +0.004%, 11/20 [0.34, 0.74]
2. 15:15–15:30 stub: +0.000%, 2/20 [0.03, 0.30]
3. 14:45–15:15: −0.005%, 10/20 [0.30, 0.70]
4. 14:15–14:45: −0.015%, 9/20 [0.26, 0.66]
5. 13:15–13:45: −0.052%, 7/20 [0.18, 0.57]
6. 09:45–10:15: −0.062%, 11/20 [0.34, 0.74]
7–10. 10:45–11:15 (−0.085%), 11:15–11:45 (−0.089%), 12:15–12:45 (−0.089%), 11:45–12:15 (−0.092%)
11. 12:45–13:15: −0.094%, 5/20 [0.11, 0.47]
12. 10:15–10:45: −0.113%, 9/20 [0.26, 0.66]
13. 09:15–09:45: −0.135%, 8/20 [0.22, 0.61] — largest excursions both ways (fav 0.37%, adv 0.64%),
    worst net under any theta assumption because adverse excursion over the full forward path dominates.

## Playbook (options buyer, one paragraph)

Over the last 20 sessions Nifty offered no window with a statistically distinguishable long-ATM edge — every
window's mean gross excursion sits within ±0.14% of zero and every P(gross>0) interval straddles 0.50, so the
base plan is to buy time, not lottery tickets: avoid the opening 30 minutes (biggest adverse excursions,
worst expectancy), avoid holding all-day premium into a coin-flip trend/range split, and if you must be long
gamma, do it late (13:45–15:15 entries show the least-negative excursion balance and the smallest theta bill)
on confirmed big-move days only — the 7/20 sessions with range ≥1.0% are where any excursion edge can cover
costs, while the other 13/20 days grind premium to zero regardless of entry window.

## Caveats

- n=20: ALL probabilities carry Wilson 95% intervals, all wide — no significance claims are made or supportable.
- Single-regime 5-week sample (15 Sep–12 Oct 2026); archetype mix (50% trend, 35% big-move) may not generalize.
- 5-min bars hide intrabar adverse excursion — true buyer adverse paths are weakly worse than reported.
- Hold-to-15:20 exit and 0.35%/30min theta are fixed assumptions; different exits/costs re-rank windows.
- 09-21 truncated tail (see above); W12 stub is a 3-bar window, not directly comparable to 30-min blocks.
