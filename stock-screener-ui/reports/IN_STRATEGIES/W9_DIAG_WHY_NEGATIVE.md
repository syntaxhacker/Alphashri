# W9 — "Why was it negative?" — cost + intrabar + win-rate arithmetic audit

**Question (user):** everything came back negative; surely small strategies have good
win rates — something must be wrong.

**Short answer:** nothing in the engine is wrong. The negativity is arithmetic, and it
is *exactly* what the strategy structures imply. We also found **one genuine measurement
error** — the campaign charged NIFTY *index/futures* trades at *cash-equity-intraday*
rates, a **1.71× overstatement** — but correcting it does not rescue the strategies,
because their **gross (pre-cost) edge is ≈ 0**.

Reproduction: `/tmp/opencode_in/diag_engine.py` + `diag_run.py` (corrected bar convention;
1-minute intrabar walk). Bars are labelled at bar START (the `09:15` bar covers
`[09:15, 09:20)`, close = `09:19` 1-min close), so a signal read at that close is only
actionable from `09:20`. Alignment check vs the fleet pickles: mean|Δclose| = 0.000.

---

## Suspect 1 — 5-minute bar resolution (stop-before-target) → **REFUTED**

On 5-minute bars we resolve a bar that touches *both* the stop and the target as a
**stop**. If that were common it would manufacture losses. It is not:

| | 5m net | 1m net | both-touched bars |
|---|---|---|---|
| Zrev TP0.6/SL1.5 IS | −24,591 | −24,300 | 0.5% |
| ORB 1R OOS | −2,819 | −2,822 | 0.0% |
| VWAPrev IS | −6,220 | −6,221 | 0.3% |

`both%` ≤ 0.5% of trades and switching to a 1-minute intrabar walk moves net by **< 2%**.
The fleet engine was **fair** on intrabar ordering. This hypothesis is dead.

## Suspect 2 — cost model → **REAL but NON-DECISIVE**

`backtest/costs.py` is an **intraday cash-equity** model (STT **0.025%** sell-side,
exchange **0.00297%**, stamp **0.003%**). That is *correct for the paper bot*, which
trades cash equity. But the NIFTY campaign applied it to a **NIFTY-index/futures**
exposure (lot 65). Correct futures rates (STT **0.0125%**, exchange **0.0019%**,
stamp **0.002%**) + 0.5 pt slippage:

| | round-trip @ 22,000 |
|---|---|
| repo model (as used) | **8.48** pts |
| correct NIFTY futures | **4.96** pts |
| with +0.5 pt slip | 5.46 pts |

**1.71× overstatement ≈ 3.5 index points/trade.** Correcting it shifts every result by
thousands of points (IS Zrev −24,592 → −15,937; OOS ORB −2,819 → −1,296) — and flips
**exactly one** cell: ORB hold-to-close, OOS +131 → +1,655 and OOS2 −1,281 → +281, but
**IS stays −3,158** with t = 0.71 ⇒ not an edge.

## Suspect 3 — the arithmetic that actually explains it → **THE CAUSE**

Win rate is **not** the metric. With target `a` and stop `b` (both in ATR), you need

```
p* = b / (a + b)      (zero-cost break-even win rate)
```

and **cost pushes the requirement higher**. Every family sat *just below* p*:

| strategy | p* needed | win% IS / OOS / OOS2 | gross pts IS / OOS / OOS2 |
|---|---|---|---|
| Zrev TP0.6 / SL1.5 | **71.4%** | 68.9 / 68.1 / 63.6 | −1,442 / −2,553 / −4,095 |
| VWAPrev TP0.8 / SL1.5 | **65.2%** | 64.2 / 63.2 / 61.0 | −120 / −963 / −2,207 |
| Zrev TP1.0 / SL1.0 | **50.0%** | 50.2 / 48.7 / 47.1 | −223 / −1,627 / −4,818 |
| ORB 1R | 50.0% (+cost) | 50.0 / 51.3 / 48.7 | −972 / +1,639 / +394 |
| ORB hold-to-close | n/a (payoff game) | 44.3 / 43.5 / 40.7 | −646 / +4,590 / +4,191 |

Read the **gross** column: for the reversion families it is **negative even before any
cost**. There is no directional edge to harvest. So the user's intuition is half-right —
**high win rates do exist here (68–69%!)** — but they lose, because each loss (−1.5R) is
2.5× each win (+0.6R) and the realised win rate (63–69%) never reaches the 71% the payoff
demands. Cost (5–8.5 pts on a 5m-ATR R of ~15–25 pts = **20–33% of R**) then widens the gap.

## Verdict

- **Not a bug.** Engine fill logic, splits and gates stand.
- **One measurement error:** 1.71× cost overstatement for the futures-like NIFTY exposure.
  Recorded; correcting it changes magnitude, not conclusions.
- **Cause of the negative sweep:** gross directional edge ≈ 0 in every intraday family
  (36 concepts), with cost equal to a fifth-to-a-third of one R.
- **"Good win rate" is cheap to manufacture and worthless on its own.** A 1:0.4 TP:SL
  gives >70% wins and loses money. Win rate must be read against p*.

## What would actually be needed

A per-trade **gross edge bigger than ~5 points**, or a **much larger R** so cost stops
dominating. Intraday 5m R ≈ 15–25 pts (cost = 20–33% of R); daily NIFTY R ≈ 200–400 pts
(cost ≈ 1.5–2.5% of R). The cheapest honest path to a testable edge is therefore to move
the same methodology up to the **daily/swing horizon**, where the cost wall is ~10× lower
in R terms — not to keep adding intraday variants of families that already have zero gross
edge (that only inflates the search).
