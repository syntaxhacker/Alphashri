# IV / delta / hold findings — the Oct 13–30 paper book

Method: **162 `options_paper` trades** from the DB. Entry IV = the traded
strike's IV from the 1-min snapshot (fallback: the tape ATM IV); RV30 = the
annualised stdev of the prior 30 one-minute spot returns; delta = the entry
strike's snapshot delta; hold = exit − entry. Costs are in every net figure.

## By strategy

| strategy | n | win | net ₹ | PF | avg ₹ |
|---|---|---|---|---|---|
| nifty_spot_scalp | 76 | 51.3% | **+9,223** | **1.29** | +121 |
| agent_discretionary (wall book) | 50 | 48.0% | +4,604 | 1.22 | +92 |
| nifty_iv_delta | 25 | **60.0%** | +530 | **1.04** | +21 |
| nifty_momentum | 3 | 33.3% | −932 | 0.74 | −311 |
| nifty_open_straddle | 5 | 40.0% | −1,299 | 0.55 | −260 |
| nifty_gap | 3 | 0.0% | **−4,071** | 0.00 | −1,357 |
| **all** | **162** | **50.0%** | **+8,055** | **1.10** | **+50** |

## By IV / RV30

| bucket | n | win | net ₹ | PF | avg ₹ |
|---|---|---|---|---|---|
| cheap <0.85 | 13 | **23.1%** | **−19,315** | 0.05 | −1,486 |
| 0.85–1.0 | 12 | 50.0% | −3,371 | 0.63 | −281 |
| 1.0–1.15 | 15 | 40.0% | −1,848 | 0.73 | −123 |
| **rich >1.15** | 112 | **56.2%** | **+37,746** | **2.15** | +337 |

## By delta

| delta | n | win | net ₹ | PF | avg ₹ |
|---|---|---|---|---|---|
| <0.35 | 8 | **75.0%** | +2,217 | 2.19 | +277 |
| 0.35–0.45 | 36 | 52.8% | +4,931 | 1.31 | +137 |
| **0.45–0.55 (ATM)** | **93** | **45.2%** | **−7,161** | **0.86** | −77 |
| **0.55–0.70 (ITM)** | 10 | **60.0%** | **+5,682** | **3.33** | +568 |
| >0.70 | 1 | 0.0% | −21 | 0.00 | −21 |

## By hold

| hold | n | win | net ₹ | PF | avg ₹ |
|---|---|---|---|---|---|
| <5 min | 39 | 46.2% | +4,078 | 1.47 | +105 |
| **5–20 min** | **91** | **47.3%** | **−8,198** | **0.83** | −90 |
| **≥20 min** | 32 | **62.5%** | **+12,175** | **1.59** | +380 |

## Findings

1. **The ATM is the worst delta.** 93 trades at 0.45–0.55 lost **−₹7,161**
   (45.2% win, PF 0.86). The ITM 0.55–0.70 made **+₹5,682** (60%, PF 3.33) and
   the OTM <0.35 **+₹2,217** (75%). The ATM pays the most theta for the move.
2. **The 5–20 min hold is the dead zone.** 91 trades, −₹8,198 (47.3%); the
   ≥20 min holds made +₹12,175 (62.5%). This is the same lesson as the wall
   book: the middle holds bleed theta, the long holds capture the trend.
3. **`nifty_iv_delta` is right on direction, wrong on payoff.** 60% win but
   PF **1.04** and avg +₹21. The entry (IV cheap + delta ~0.4) finds the move;
   the exit gives it back. This is an **exit problem**, not an entry problem.
4. **"Buy cheap IV" is not supported.** The cheap-IV bucket lost **−₹19,315**
   (23.1% win); the rich-IV bucket made **+₹37,746** (56.2%, PF 2.15). The
   trailing RV is backward-looking; the high-IV days are the days that move.
   *Caveat: the buckets are confounded by strategy — the spot scalp dominates
   the rich-IV bucket and the big losers sit in the cheap bucket.*
5. **The workhorses are the scalps and the wall book.** `nifty_spot_scalp`
   +₹9,223 (PF 1.29) and the manual wall book +₹4,604 (PF 1.22). The
   `nifty_gap` (0/3, −₹4,071) and `nifty_open_straddle` (PF 0.55) should be
   **disabled**.
6. **The book overall is PF 1.10** — the costs leave almost nothing. Any
   strategy with PF < 1.2 is not worth the operational risk.

## Next tests (hypotheses, not edges)

- **Wall break with the ITM strike** (delta 0.55–0.70) instead of the wall
  strike; less theta, more delta. Test on the same 13 sessions.
- **`nifty_iv_delta` with the 20-min hold + 10% trail** — the 60% win says the
  entry works; the exit is the leak.
- **High-IV continuation**: buy the near-ITM option when the traded-strike
  IV/RV30 > 1.15, hold ≥20 min. The sample is confounded, but the direction is
  consistent with the delta/hold findings.
- **Disable the gap and the open straddle** — 8 trades, −₹5,370 combined.

## Caveats

162 trades, one 13-day window, in-sample. The IV/RV and delta buckets are
confounded by strategy. The delta comes from the 1-min snapshot (the older days
have no greeks). Treat these as **conditional probabilities to test**, not
edges.
