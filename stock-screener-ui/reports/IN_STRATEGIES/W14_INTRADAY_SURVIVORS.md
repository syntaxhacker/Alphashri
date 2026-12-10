# W14 — Which intraday strategies survive, and with what expectancy?

**Question:** given the whole W0–W13 campaign, rank intraday approaches by net expectancy
and identify which (if any) actually survive — using the **correct NIFTY-futures cost**
(W9: 4.96 pts + 0.5 slip = **5.46 pts** round trip), not the repo's cash-equity 8.48 pts.

**Answer in one line:** *No signal-based intraday strategy survives (0/36 families × exits). The
only intraday structure with positive expectancy in all three regimes is a **short-bias /
short-only index position held into the close**, which harvests NIFTY's negative open→close drift —
worth roughly +0.5 to +4.4 net pts/trade, but statistically marginal in the recent regime and
dominated by noise.*

---

## 1. Expectancy leaderboard — 6 setup families × 6 exit structures (cost 5.46)

Setups: ORB (15-min opening range, both sides), PDH/PDL break, VWAP reclaim/reject, 09:45 momentum,
gap fade, gap continuation. Exits: SL ∈ {1×, 2×} × median 5m ATR, R:R ∈ {1,2,3}, plus hold-to-close.

**Result: 0 / 36 positive in all three regimes.** Net expectancy (pts/trade) at 5.46:

| setup | best exit | IS | OOS | OOS2 |
|---|---|---|---|---|
| MOM (momentum) | SL 2×ATR / TP 3R | −2.23 | −2.99 | **+0.15** |
| PDHPDL (level break) | SL 2×ATR / TP 3R | −4.07 | −4.13 | −2.71 |
| ORB | SL 2×ATR / TP 3R | −4.26 | −2.97 | −1.63 |
| GAP fade | SL 2×ATR / TP 2R | −4.35 | −0.72 | −3.78 |
| VWAP | best of 6 | negative | negative | negative |
| GAP continuation | best of 6 | negative | negative | negative |

Representative win rates: at 1:1 payoff the families win **51–52 %**, but 1:1 at SL≈33 pts needs
≈58 % to clear cost. The R:R≈2–3 arms win 28–37 % (break-even ≈29–30 %). **Every family sits at or
just below its payoff-implied break-even** — i.e. ~zero gross edge, and cost takes the rest.

---

## 2. Why: the structural decomposition

NIFTY has a **positive close-to-close drift but a NEGATIVE open-to-close drift** (the classic
overnight/intraday split — it is the same fact W10/W12 saw as "long beta"):

| regime | open→close mean | median | t | frac>0 |
|---|---|---|---|---|
| IS 2025–26 | −5.7 pts/day | −11.9 | −0.78 | 48 % |
| OOS 2022–24 | −6.4 | −0.4 | −1.16 | 50 % |
| OOS2 2017–21 | −11.5 | −7.0 | **−3.48** | 47 % |

So a short-biased intraday position has a positive *gross* expectancy of ~6–11 pts/day, versus
~5.46 pts of cost. Structural benchmarks (net @5.46, hold-to-close, 1 trade/day):

| structure | IS | OOS | OOS2 |
|---|---|---|---|
| **short every day (09:20→15:15, 1×ATR stop)** | **+1.72** | **+0.46** | **+1.11** |
| long every day | −5.83 | −5.60 | −7.37 |
| ORB-long HTC | −5.47 | +0.21 | −1.45 |
| ORB-short HTC | −5.85 | −3.21 | −3.52 |
| PDH-long HTC | −2.14 | −1.99 | −2.93 |
| VWAP-long HTC | −5.96 | +0.61 | −3.02 |

The long-everything column is ~−6 pts/trade in all regimes; the short column is ~+0.5…+1.7 — the
mirror image. **The drift, not the signal, is the entire edge.**

### Drift-grid (48 short configs: 4 entries × 3 exits × 4 stops)
Positive in **all three** regimes (net @5.46): only 3 configs —

| entry→exit | stop | IS | OOS | OOS2 |
|---|---|---|---|---|
| 09:20→15:00 | 20 | +0.19 | +0.71 | +0.22 |
| 09:20→15:15 | 20 | +1.56 | +0.02 | +0.92 |
| **09:20→15:15** | **40** | **+0.79** | **+4.44** | **+3.38** |

---

## 3. Rigour — is the short-intraday edge real?

**No, not in the current regime.** Applying the campaign's own tests to the best survivor
(short 09:20→15:15, 40-pt stop):

- **Trade-level t:** IS +0.18, OOS +1.26, OOS2 +1.63 — *none significant*.
- **Sign-permutation p on the daily short return:** IS **0.217**, OOS **0.122**, OOS2 **0.0001**.
  The edge is significant *only* in 2017–2021; it is indistinguishable from noise in 2022–24 and 2025–26.
- **Per-year net (sl40):** 7/10 years positive, but 2025 **−437**, 2023 **−428**, 2020 **−11** — the
  sign flips in the most recent window.
- **Complementary overnight leg** (buy 15:15, sell 09:20): gross +4.30 / +17.12 / **+18.32**,
  net −1.16 / **+11.66** / **+12.86**, t 0.61 / 4.17 / 7.67. Strong historically, **dead in IS**.

So both legs of the overnight/intraday decomposition were a real, sizeable regularity through
~2024 and have **decayed to insignificance in 2025–2026**.

---

## 4. Verdict

**Intraday expectancy ranking (net, correct futures cost):**

1. **Structural short-intraday** (short the open, hold to the close, ~1×ATR stop) — the *only*
   family positive in all three regimes: **+0.5 to +4.4 pts/trade**, but t ≤ 1.6 and p = 0.12–0.22 in
   the recent windows → **not tradeable as an edge today** (cost eats ~70–90 % of it).
2. **Signal families — all negative in all regimes:** ORB ≈ −3 to −4, PDH/PDL ≈ −3 to −4,
   momentum ≈ −2 to −3, VWAP ≈ −4 to −6, gap-fade ≈ −3 to −5, gap-continuation negative.

**Why nothing survives:** cost is ~5.46 pts per round trip; a 5-min directional edge is ~0 pts gross;
the only systematic intraday effect is the negative drift, and it is too small relative to cost —
and it has weakened. This is exactly the W9 conclusion (need gross edge > ~5 pts *or* bigger R per
trade), now confirmed from the structural side.

**Practical implication:** if anything is done intraday on the index it should be **short-biased, held
to the close, low-frequency**, and only viable at *institutional* cost (~2–3 pts/trade) where the
drift would clear by +3–8 pts. At retail cost the honest expectancy is ≈ 0.

---

## 5. Reproducibility

- `intraday_rank.py` — 36-config leaderboard (writes `intraday_leaderboard.csv`).
- `intraday_rank2.py` — structural benchmarks (always-long/short, single-sided setups, hold-to-close).
- `intraday_drift.py` — per-year open→close stats + 48-config short grid (writes `intraday_drift.csv`).
- `intraday_drift2.py` — trade-level t, sign-permutation p-values, per-year net, overnight leg.
- Engine: `honest_engine.py` (market fills, stop-before-target, gap-through at bar open, `exit_min`
  added W14). Cost override 5.46 pts. Splits as per the campaign.

---

## Addendum — "so what actually works on NIFTY?" (W15-01)

19.1 years of daily ^NSEI (2007-09 → 2026-10), which also answers the strategic question directly.

| | CAGR | vol | Sharpe | maxDD |
|---|---|---|---|---|
| **Buy & hold** | **+9.22 %** | 20.5 % | 0.53 | −59.9 % |
| Overnight only (close→open), **gross** | +25.9 % | 9.2 % | 2.55 | −26.9 % |
| Overnight only, **net @5.46/d** | +6.51 % | 9.3 % | 0.73 | −58.4 % |
| Overnight only, net @10.92/d (2× cost) | −9.93 % | 9.3 % | −1.08 | −94.0 % |

Decomposition (all 19 years): **overnight (close→open) = +10.33 pts/day, t = +9.27**;
**intraday (open→close) = −6.35 pts/day, t = −4.21**. All of NIFTY's return — and then some — accrues
overnight.

**But the overnight trade does not survive honest costs.** It is a ~2× round-trip-cost edge (+10.3 pts
gross vs 5.46 pts cost), so charging the real cost takes it from Sharpe 2.55 to **0.73 and +6.5 %/yr —
worse total return than simply holding**; doubling cost makes it lose money. Sub-period net @5.46:
2007-13 **−12.3 %** (cost is huge against a 4,500 index), 2014-19 +17.0 %, 2020-26 +17.3 %,
2025-26 **−2.0 % (dead)**.

**Conclusion:** the overnight anomaly is real and large but it is a **cost-arbitrage fact, not a
free lunch** — dominated by buy-and-hold and dead in the current regime. It confirms W10 (long beta)
and W14 (negative intraday drift) from a third angle: **everything that "works" on NIFTY is a risk
premium (equity beta), not a prediction.**

