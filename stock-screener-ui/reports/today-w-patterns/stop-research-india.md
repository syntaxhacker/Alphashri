# Stop placement for causal W/M signals — NIFTY / SENSEX intraday

**Generated:** 30 Dec 2026, 04:32 PM IST · **Session window:** 28 Sep 2026, 09:15 AM IST → 30 Dec 2026, 03:21 PM IST (64 IST sessions) · advisory research only, no orders, no DB writes.

## Verdict — KEEP the 0.5R initial stop; do NOT ship a stop change yet

The 29 non-winners in today's `signals.json` (19 `STOP` + 10 `0.5R banked, STOP` of 41) are the **normal behaviour of the 0.5R stop geometry**, not an exceptional chop day: on the strict causal 38-wave replay of 30 Dec 2026 the stop-out rate is **71.1%** (27/38) vs **69.7%** across all 64 sessions (2,876 waves). The two 15:10 / 15:11 IST W winners backfilled into `signals.json` are **outside the causal 09:30–14:55 IST admission gate** and are excluded everywhere below.

Two simple rules beat the baseline on index-point P&L and drawdown — **P6 `0.5R trail` after the 0.5R partial** (all +8,763.90 vs +7,242.66 pts; TEST +550.19 vs +144.54; DD 1,048.08 vs 1,082.09) and **P1 `0.35R` initial stop** (TEST +541.48; DD 948.19). Both pass 6 of the 7 historically evaluable gates, but **0 of 13 policies clear the ≥70% positive held-out-day gate** (best 63.2%, on a policy with negative TEST), and the **₹ / doubled-cost gate is not evaluable** because real intraday option premiums are unavailable for the 64 historical sessions. So the honest call is **KEEP** the live 0.5R stop and log real chain LTPs at entry/exit before trialling P6 or P1.

## Units, causality and exact parity

- **Index points only** for all 64 historical sessions. Historical intraday option premiums are unavailable locally (`GET /v2/intraday-candle/.../minutes/1` → HTTP 404 `UDAPI100060`; `GET /v3/historical-candle/.../minutes/1` for today → HTTP 200 with `candles: []`). **No assumed Δ0.70, no synthetic premium, no fabricated ₹ conversion, no real-premium replay** of the 64 sessions. Points are gross of Indian transaction costs and option slippage.
- Detector: `chart_patterns.detectors.structure.enumerate_structural_patterns` + `fvg_zones`; ATR(14) Wilder from `chart_patterns.features.atr`; admission = live monitor gate (`grade ∈ {EDGE, PLATINUM, GOLD, STANDARD}` and `09:30 ≤ t_breakout < 14:55 IST`).
- Execution: next-bar-open fill (`breakout+1`), **stop-first**, 50% @ +0.5R partial + 50% @ +1.5R runner, 60-min cap from breakout / 15:25 IST EOD cap. Data: Upstox 1m/5m cached frames (`sym_in_cache.json` + `failed_w_today_*.pkl`; 1,748 NIFTY / 1,749 SENSEX overlapping 1m bars verified with zero difference); `V2_IDX_NSEI_*.pkl` is a different (yfinance) feed and is **not mixed**.
- Waves admitted: **2,876** (NIFTY 1m 1,291 · 5m 241 · SENSEX 1m 1,120 · 5m 224); **37,388** wave×policy rows logged to `stop_research.jsonl`.
- **Live parity check:** 37/37 overlapping 30 Dec signals match `signals.json` on depth, next-open entry and realized points to <0.05 pts (0 mismatches). Live-only: 4 (two post-14:55 W winners at 30 Dec 2026, 03:10 PM IST and 03:11 PM IST, plus two 14:55 5m breakouts); causal-wave-only: 1 (SENSEX 1m M at 30 Dec 2026, 02:45 PM IST).

## Chronological policy comparison (index points; IST sessions)

**TRAIN:** 28 Sep 2026, 09:15 AM IST → 02 Dec 2026, 03:20 PM IST (45 sessions). **TEST (held-out):** 03 Dec 2026, 09:15 AM IST → 30 Dec 2026, 03:20 PM IST (19 sessions).

TRAIN = first 45 sessions (1,991 waves), TEST = last 19 sessions (885 waves). WR = share of trades with pts > 0; DD = max peak-to-trough of cumulative points; ex-top-3 = total points excluding the 3 largest single-trade winners; pos-days = TEST sessions with positive points / TEST sessions with trades.

| Policy (stop / trail / target) | Trades | WR% | All pts | TRAIN pts | TEST pts | PF all | DD pts | Ex-top-3 pts | Stop-out% | Pos TEST days | LODO +/64 | Gates |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 0.5R / +0.5R / 1.5R | 2,876 | 53.0 | +8,763.90 | +8,213.71 | +550.19 | 1.328 | 1,048.08 | +8,252.57 | 90.9 | 9/19 (47.4%) | 64/64 | 6/7 |
| 0.5R / BE / 1.5R | 2,876 | 53.0 | +7,331.47 | +7,154.94 | +176.53 | 1.275 | 1,111.29 | +6,629.53 | 78.1 | 10/19 (52.6%) | 64/64 | 5/7 |
| 0.5R / — / 1.5R (baseline) | 2,876 | 30.2 | +7,242.66 | +7,098.12 | +144.54 | 1.271 | 1,082.09 | +6,540.72 | 69.7 | 9/19 (47.4%) | 64/64 | 5/7 |
| 0.75R / — / 1.5R | 2,876 | 39.4 | +7,232.19 | +7,647.26 | -415.07 | 1.205 | 1,560.37 | +6,530.25 | 60.3 | 9/19 (47.4%) | 64/64 | 4/7 |
| 0.35R / — / 1.5R | 2,876 | 44.8 | +7,147.50 | +6,606.02 | +541.48 | 1.326 | 948.19 | +6,509.72 | 76.0 | 11/19 (57.9%) | 64/64 | 6/7 |
| 0.75R / BE / 1.5R | 2,876 | 62.1 | +7,137.60 | +7,223.41 | -85.82 | 1.221 | 1,034.14 | +6,435.66 | 73.8 | 9/19 (47.4%) | 64/64 | 5/7 |
| 1×ATR / BE / 1.5R | 2,876 | 59.1 | +6,833.68 | +7,304.47 | -470.79 | 1.225 | 1,389.02 | +6,131.74 | 75.2 | 8/19 (42.1%) | 64/64 | 4/7 |
| 1×ATR / — / 1.5R | 2,876 | 37.8 | +6,565.49 | +7,248.56 | -683.07 | 1.204 | 1,692.65 | +5,863.55 | 63.7 | 10/19 (52.6%) | 64/64 | 4/7 |
| max(0.5R,1ATR) / — / 1.5R | 2,876 | 36.2 | +6,441.64 | +7,187.00 | -745.36 | 1.199 | 1,756.42 | +5,739.70 | 63.6 | 10/19 (52.6%) | 64/64 | 4/7 |
| FVG+0.25ATR / — / 1.5R | 2,876 | 41.7 | +5,960.13 | +6,567.43 | -607.31 | 1.178 | 1,888.41 | +5,258.19 | 63.6 | 12/19 (63.2%) | 64/64 | 4/7 |
| FVG+0.50ATR / — / 1.5R | 2,876 | 42.0 | +5,956.18 | +7,352.18 | -1,396.00 | 1.163 | 2,668.09 | +5,254.24 | 59.6 | 10/19 (52.6%) | 64/64 | 4/7 |
| 1.5×ATR / — / 1.5R | 2,876 | 45.5 | +5,760.24 | +7,559.14 | -1,798.90 | 1.138 | 2,949.77 | +5,058.30 | 53.8 | 7/19 (36.8%) | 64/64 | 4/7 |
| 1×ATR / — / 1×ATR | 2,876 | 53.0 | +1,538.55 | +3,054.46 | -1,515.91 | 1.056 | 2,009.89 | +1,215.49 | 46.9 | 7/19 (36.8%) | 64/64 | 4/7 |

**Gate results (all 13 policies; Gates column = passes of 7 evaluable gates):** TRAIN pts > 0 (13/13), TEST pts > 0 (4/13), ex-top-3 > 0 (13/13), TEST n ≥ 15 (13/13, n=885), DD < baseline (3/12 non-baseline), LODO 64/64 positive (13/13), **≥70% positive held-out days ✗ (0/13; best 12/19 = 63.2% for FVG+0.25ATR, which has negative TEST)**, **2× costs > 0 = NOT EVALUABLE** (1 real-LTP-covered trade per policy — see below).

### Top-3 sensitivity, ex-today and leave-one-day-out (leading policies)

| Policy | TEST ex-top-3 pts | Ex-30 Dec pts | 30 Dec pts | LODO min pts | LODO worst dropped session |
|---|---:|---:|---:|---:|---|
| 0.5R / — / 1.5R (baseline) | -418.91 | +7,008.94 | +233.72 | +6,399.81 | 17 Nov 2026 |
| 0.5R / +0.5R / 1.5R | +64.55 | +8,661.70 | +102.20 | +7,880.20 | 23 Oct 2026 |
| 0.35R / — / 1.5R | -21.97 | +6,968.86 | +178.64 | +6,281.33 | 23 Oct 2026 |
| 0.5R / BE / 1.5R | -386.92 | +7,151.52 | +179.95 | +6,564.78 | 23 Oct 2026 |

Ex-today and LODO numbers prove the top policies are **not** driven by today's two post-cutoff backfilled W winners (excluded) or by any single session. P6 beats baseline on NIFTY 1m (+1,404.3 vs +1,178.8 pts), NIFTY 5m (+519.3 vs +437.8) and SENSEX 1m (+5,144.0 vs +3,853.8), and is slightly lower only on SENSEX 5m (+1,696.2 vs +1,772.3).

## Real-premium coverage (exact, no interpolation)

Real Upstox GET-only `/v2/option/chain` LTPs exist only for **30 Dec 2026, 02:47:26 PM IST → 03:35:28 PM IST** (17 samples, ~3-min cadence, 22 mapped ITM strikes, `option-premium-probe.jsonl`). A mapped strike LTP exists at both entry and exit for **exactly 1 wave × policy**: `NIFTY|1m|202612301451|M` (breakout 30 Dec 2026, 02:51 PM IST; entry 02:52 PM IST; NIFTY 25100 PE, lot 65). No other wave of the 2,876 (or of any policy) has both entry and exit inside the LTP window on a mapped strike; the 15:10 / 15:11 IST W winners are post-cutoff and unmapped. **1 trade is far too little to rank stop policies on real ₹ P&L.**

| Policy | Exit (IST) | Index pts | LTP entry → exit | Nearest snapshot lag | Real Δ | Gross ₹ | Costs ₹ | Net ₹ | Net ₹ @2× costs |
|---|---|---:|---|---|---:|---:|---:|---:|---:|
| 0.5R / — / 1.5R (baseline) | 30 Dec 2026, 02:52 PM IST · STOP | -9.45 | ₹137.00 → ₹137.00 | 87s / 87s | -0.4635 | +0.00 | 9.44 | -9.44 | -18.88 |
| 0.35R / — / 1.5R | 30 Dec 2026, 02:52 PM IST · STOP | -6.62 | ₹137.00 → ₹137.00 | 87s / 87s | -0.4635 | +0.00 | 9.44 | -9.44 | -18.88 |
| 0.5R / BE / 1.5R | 30 Dec 2026, 02:52 PM IST · STOP | -9.45 | ₹137.00 → ₹137.00 | 87s / 87s | -0.4635 | +0.00 | 9.44 | -9.44 | -18.88 |
| 0.5R / +0.5R / 1.5R | 30 Dec 2026, 02:52 PM IST · STOP | -9.45 | ₹137.00 → ₹137.00 | 87s / 87s | -0.4635 | +0.00 | 9.44 | -9.44 | -18.88 |
| 0.75R / BE / 1.5R | 30 Dec 2026, 03:00 PM IST · RUNNER_TARGET | +18.90 | ₹137.00 → ₹142.70 | 87s / 33s | -0.4635 | +370.50 | 9.68 | +360.82 | +351.14 |

On that 1 wave the baseline stops in the same 1-minute bar as entry, so both observed LTPs are the nearest 3-min snapshot (30 Dec 2026, 02:53:26 PM IST, 87 s later): gross ₹0.00, costs ₹9.44 via `calculate_trading_costs` on actual LTP ₹137.00, net −₹9.44 (−₹18.88 at 2× costs). The advisory's synthetic premium for the same 25,089.05 entry would be ₹86.22 (**1.59× lower** than the real ₹137.00 LTP) and assumes |Δ|0.70 vs **real |Δ|0.4635** — exactly why points→₹ is not reported.

## What the stops taught us

- **Stop distance vs 1m bar noise:** the baseline `0.5 × depth` stop averages **0.780×ATR(14)** (median 0.791, p10 0.548, p90 0.986) while the median 1m bar range is **1.095×ATR** (median stop / bar range = **0.719**). **93.7%** of baseline stops sit inside one median 1m bar — a single ordinary wick stops the trade. Widening to 1×ATR or 1.5×ATR reduces stop-outs (69.7% → 63.7% / 53.8%) but gives back more on adverse moves, so TEST points turn negative (−683.07 / −1,798.90). A min-ATR floor (max(0.5R, 1×ATR)) also fails TEST (−745.36).
- **Noise-stop reverse rate:** of 2,005 baseline stop-outs, **908 (45.3%)** subsequently touched the original +1.5R runner in a **later bar** within the same 60-min / EOD window; only 3 (0.15%) were same-bar OHLC spans (unobservable intrabar order). Strictly-after-bar recovery to entry / +0.5R partial / +1.5R runner was 1,619 (80.7%) / 1,332 (66.4%) / 908 (45.3%). The +0.5R trailing stop (P6) raises the stop-out rate to 90.9% because it exits on noise, but converts most of those stop-outs into **+0.25R locked** (50% @ +0.5R, 50% stopped at +0.5R), which is why it has the best WR (53.0%), best all-pts (+8,763.90) and lower DD than baseline.
- **Trailing stop vs wider initial stop:** protecting an already-banked 0.5R partial dominates simply widening the initial stop on both all-pts and TEST pts, without raising per-trade risk. Aligned-FVG-edge stops with 0.25–0.50 ATR buffer only trim stop-outs (69.7% → 63.6% / 59.6%) and fail TEST net once moves go against the entry (−607.31 / −1,396.00 pts).
- **Honest next step:** retain 0.5R initial stop in the live advisory; add exact entry/exit chain-LTP logging (GET-only) so a real-premium replay of P6 vs baseline becomes possible. A ≥70% positive held-out-day gate is not achievable by stop placement alone on this signal universe — entry quality, not stop distance, is the binding constraint.

## Artifacts

- `/workspaces/test-rag/.agent-artifacts/w-m-research/stop_research.jsonl` — every wave × policy (37,388 rows) with causal features, levels, exit reason, points and reverse evidence.
- `/workspaces/test-rag/.agent-artifacts/w-m-research/stop_research.json` — full split/LODO/gate/real-LTP/parity tables; `stop_research_core.py`, `stop_research_run.py`, `stop_research_reportgen.py` reproduce it.
