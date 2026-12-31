# Independent per-symbol W/M strategy research — MGC=F (Micro Gold) vs CL=F (WTI Crude)

**Prepared 30 Dec 2026 · All timestamps US Eastern (ET) · 1h cached data, 04 Mar 2026 21:00 ET – 29 Dec 2026 17:00 ET (10 months, 300-day cutoff)**

Causal signal source: `chart_patterns.detectors.structure.enumerate_structural_patterns` (strictly causal at the breakout bar; grade PLATINUM/GOLD/STANDARD plus EDGE/APEX confluence flags). Execution: next-bar-open entry, stop-first on ambiguous bars, same-ET-day EOD / 20-bar cap, ATR(14) measured at the breakout bar. Costs are **conservative round-turn futures fees: MGC $6, CL $12 per contract**; contract multipliers **MGC $1/pt (1 troy oz), CL $1,000/pt (1,000 bbl)**. Every figure below is **net of those fees** unless explicitly labelled gross. No orders are placed.

## Verdict at a glance

| Symbol | Robust simple edge? | Recommendation | Net 10m (gross / costs / net) | WR | PF | Max DD |
|---|---|---|---:|---:|---:|---:|
| **MGC=F** | **No** | **Stand aside — no W/M breakout or fade strategy is tradable** | +$402 / $312 / **+$90** (best narrow filter only; not robust) | 67.3% (narrow) | 1.22 | −$94 |
| **CL=F** | **Moderate, 1h-only** | **Evening Globex 1:1 ATR** (2 parameters) — small size / paper-forward first | +$16,115.70 / $960 / **+$15,155.70** | 60.0% (n=80) | 1.73 | −$3,271.43 |

Honest summary: **MGC has no robust edge after costs**; every simple rule either loses money or is a narrow, fee-fragile window artifact. **CL has one clean 2-parameter candidate** that is high-win-rate, low-drawdown, positive in both chronological halves and 5/5 held-out months — but it **does not transfer to 15m/5m/1m**, so it must be treated as a 1h-specific, unproven-forward hypothesis rather than a guaranteed live edge.

## Baseline (canonical `0.5R / 1.5R`, 50% each, stop = entry ∓ 0.5×depth)

| Symbol | Trades | WR | Gross | Costs | Net | PF | Max DD | Positive months |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| MGC=F | 210 | 26.7% | −$425.90 | $1,260 | **−$1,685.90** | 0.52 | −$1,756.80 | 0/10 |
| CL=F | 105 | 29.5% | −$25,105.01 | $1,260 | **−$26,365.01** | 0.59 | −$30,725.00 | 3/10 |

Chronological 50/50 by date (cutoff **01 Aug 2026**): MGC TRAIN −$929.10 / TEST −$756.80; CL TRAIN −$14,482.00 / TEST −$11,883.02. Both baselines are gross-negative **before** costs — fees are not the root cause.

---

## 1. MGC=F — no robust edge (recommendation: DO NOT TRADE)

**Search:** 498 ≤3-parameter causal rules on 10-month 1h (tier filters PLATINUM/GOLD/PLATINUM+, extension caps ≤1/≤0.5 ATR, RTH/session windows, once-per-day, RSI/daily-oversold context, W-only/M-only, 6 ATR stop/target policies). **Zero rules passed all gates** (positive net on both TRAIN and TEST, ≥70% positive held-out months, DD lower than baseline, ≥20 TEST trades, WR ≥55%).

**Why the known MGC daily oversold setup does not rescue it** (1:1 ATR stop/target):
- All signals: n=649, WR 46.7%, net **−$3,583.50**, PF 0.52, TRAIN −$1,697.40 / TEST −$1,886.00, 0/5 TEST months positive.
- Daily RSI(14) < 45 context: n=401, WR 46.9%, net **−$2,075.10**; daily lower-20% of 252-day range: n=320, WR 47.2%, net **−$1,590.60**.
- Daily oversold + W-only (long bounce): n=158, WR 37.3%, net **−$1,190.30** — the oversold long-bounce hypothesis fails.
- Fading breakouts (mean reversion) is worse: n=649, WR 42.7%, net **−$4,532.90**; breakout continuation beats fade by ~$949, but both lose.
- Tier filter PLATINUM/GOLD: n=93, WR 49.5%, net **−$549.50**; skip >1 ATR extension: n=572, net **−$3,363.60**; once-per-day: n=232, net **−$1,622.00**.
- Cost arithmetic: mean 1h ATR ≈ **$20.80/oz**, so the $6 fee is **0.29R** at a 1 ATR target. A 1:1 policy needs >56.4% win rate just to break even; observed 46.7%.

**Best narrow winner found (rejected as overfit / economically empty):** 1:1 ATR stop/target + entry 16:00–20:00 ET + skip >1 ATR extension (3 parameters).

| Split | Trades | WR | Gross | Costs | Net | PF | Max DD | Positive months |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| Full 10m | 52 | 67.3% | +$401.99 | $312 | **+$89.99** | 1.22 | −$94.33 | 6/10 |
| TRAIN (Mar–Jul, date split) | 28 | 67.9% | +$245.49 | $168 | +$77.49 | 1.31 | −$94.33 | 3/5 |
| TEST (Aug–Dec, date split) | 24 | 66.7% | +$156.49 | $144 | +$12.49 | 1.08 | −$90.73 | 3/5 (60% < 70%) |
| TRAIN / TEST (trade-count split) | 26 / 26 | 65.4% / 69.2% | +$217.34 / +$184.64 | $156 / $156 | +$61.34 / +$28.64 | 1.24 / 1.18 | −$94.33 / −$90.73 | 3/5 / 4/6 |

Why rejected:
- **+$90 over 10 months = $1.73/trade net** before slippage; removing the 3 best winners gives **−$6.33**, and doubling the fee to $24 gives **−$846.01**.
- Narrow 4-hour window with **no plateau**: 15:00–19:00 ET +$69.30, 16:00–20:00 +$90.00, 16:00–21:00 **−$172.90**, 17:00–21:00 **−$311.20**, 20:00–24:00 **−$1,261.50**. A ±1h shift destroys it.
- **No lower-timeframe transfer:** 15m (19 Oct–29 Dec) net −$435.19 (WR 26.0%), 5m (29 Nov–29 Dec) −$506.76 (WR 4.6%), 1m (21–29 Dec) −$744.04 (WR 0.0%).

Recent example fills (ET, from the narrow candidate; illustrative only, **not** a recommendation):
- `28 Dec 2026 19:00` W/GOLD entry 3,616.50, stop 3,606.24, target 3,626.76 → TARGET +$4.26 net
- `23 Dec 2026 18:00` W/WEAK entry 3,641.20, stop 3,627.47, target 3,654.93 → STOP −$19.73 net
- `20 Dec 2026 19:00` W/GOLD entry 3,691.50, stop 3,677.71, target 3,705.29 → TARGET +$7.79 net

**MGC recommendation:** stand aside. The daily oversold condition is real, but causal W/M breakout geometry on MGC 1h carries no positive expectancy after the $6 round-turn fee.

---

## 2. CL=F — Evening Globex 1:1 ATR (2 parameters, 1h only)

**Rule (max 2 parameters — no tier or extension filter needed):**
1. Causal W/M breakout (any grade) whose **next-bar-open entry is 16:00–22:00 ET** (post-US-close Globex / CME Globex reopen).
2. **Stop = entry ∓ 1.0×ATR(14), target = entry ± 1.0×ATR(14)** (symmetric 1:1), stop-first, same-ET-day EOD / 20-bar cap, 1 contract, $12 round-turn.

| Split | Trades | WR | Gross | Costs | Net | PF | Max DD | Positive months |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| **Full 10m** | **80** | **60.0%** | **+$16,115.70** | **$960** | **+$15,155.70** | **1.73** | **−$3,271.43** | **9/10** |
| **TRAIN** (04 Mar–31 Jul, date split) | 38 | 60.5% | +$8,399.97 | $456 | **+$7,943.97** | 1.63 | −$3,271.43 | 4/5 |
| **TEST** (01 Aug–29 Dec, date split) | **42** | **59.5%** | +$7,715.73 | $504 | **+$7,211.73** | 1.88 | −$2,169.84 | **5/5 (100%)** |
| TRAIN / TEST (trade-count split) | 40 / 40 | 62.5% / 57.5% | +$10,688.54 / +$5,427.16 | $480 / $480 | +$10,208.54 / +$4,947.16 | 1.81 / 1.61 | −$3,271.43 / −$2,169.84 | 5/6 / 5/5 |

Every required gate passes: positive net on both chronological halves under **both** split definitions, 5/5 positive held-out months, DD 89% smaller than the −$30,725 baseline, and 42 TEST trades (≥20). Exits: 26 TARGET, 16 STOP, 38 EOD/cap; W longs 38 trades (65.8% WR, +$7,872.57), M shorts 42 trades (54.8% WR, +$7,283.13) — both sides contribute, so it is not a one-direction drift artifact.

**Monthly net (10 months, all in USD):** Mar +$5,391.99 · Apr +$80.14 · May +$248.29 · Jun −$733.72 · Jul +$2,957.28 · Aug +$2,675.00 · Sep +$1,457.00 · Oct +$2,105.70 · Nov +$616.87 · Dec +$357.16. Equal date thirds: +$5,720 / +$4,757 / +$4,679. **Leave-one-month-out net ranges +$9,763.71 to +$15,889.42** — no single month carries the result. Excluding the 3 largest winners still leaves **+$7,350.99** net; doubling the fee to $24 still leaves **+$14,195.70**.

**Parameter plateau (honesty checks):**
- Session windows at 1:1 ATR: 16:00–22:00 +$15,155.70 (PF 1.73), 18:00–22:00 +$12,253.00 (PF 1.82, 9/10 posM, 5/5 TEST), 17:00–21:00 +$10,603.10, 16:00–21:00 +$13,505.80, 08:00–12:00 +$21,038.60 — while 12:00–16:00 ET is **−$14,132.20** and 00:00–06:00 ET is **−$5,815.30**. The effect is a broad liquidity/session regime, not a single spike.
- Stop/target at 16:00–22:00 ET: 0.75:0.75 +$13,093.90, 1:1 +$12,253.00 (for 18–22) / +$15,155.70 (16–22), 1.25:1 +$11,113.89, 1.5:1 +$9,322.65, 1:0.75 +$12,898.90, 1:0.5 +$10,881.22 — all positive on both halves.
- Strict square-off at 22:00 ET instead of midnight ET: n=80, WR 62.5%, gross +$15,981.42, net **+$15,021.42**, PF 1.91, DD −$3,501.73, TEST +$7,174.58 (5/5 positive months) — execution-insensitive.
- **Tier filter PLATINUM/GOLD hurts badly** in this window: only 7 trades, WR 42.9%, net **−$551.87** (PLATINUM+ only 2 trades). PLATINUM/EDGE confluence is a daytime-breakout feature, not an evening one. Similarly, `ext ≤ 1 ATR` is unnecessary here.
- Direction-neutral continuation beats fading: 1:1 ATR continuation on all CL 1h signals +$9,956.90 vs fade −$30,187.40.

**Other simple CL candidates that passed the gates (for comparison, none clearly better on simplicity + DD):**

| Rule (≤3 params) | Trades | WR | Net | PF | Max DD | Pos months | TRAIN / TEST net |
|---|---:|---:|---:|---:|---:|---:|---:|
| **Evening 16–22 ET, 1:1 ATR** *(chosen)* | 80 | 60.0% | +$15,155.70 | 1.73 | −$3,271.43 | 9/10 | +$7,943.97 / +$7,211.73 |
| Evening 18–22 ET, 1:1 ATR | 61 | 60.7% | +$12,253.00 | 1.82 | −$3,378.00 | 9/10 | +$5,793.13 / +$6,459.87 |
| Morning 08–12 ET + ext≤1 ATR, 1:1 | 100 | 60.0% | +$18,720.01 | 1.62 | −$6,388.56 | 7/10 | +$10,856.43 / +$7,863.58 |
| Morning 09–12 ET + ext≤1 ATR, 1:1 | 80 | 58.8% | +$14,598.58 | 1.58 | −$7,765.57 | 5/10 | +$10,890.43 / +$3,708.15 |
| Morning 09–12 ET + W-only, 1:1 | 47 | 63.8% | +$9,643.15 | 1.71 | −$6,238.43 | 8/10 | +$4,573.00 / +$5,070.14 |
| Evening 16–20 ET, 1 ATR stop / 0.5 target | 48 | 70.8% | +$10,536.84 | 1.99 | −$4,413.87 | 7/10 | +$9,936.92 / +$599.93 |

**Critical limitation — timeframe specificity:** the same 16:00–22:00 ET 1:1 ATR rule **fails on shorter cached frames**:
- 15m (19 Oct–29 Dec): n=129, WR 48.8%, net **−$888.72**, PF 0.94 (TEST −$1,432.14)
- 5m (29 Nov–29 Dec): n=148, WR 48.0%, net **−$2,135.28**, PF 0.73
- 1m (21–29 Dec): n=158, WR 51.3%, net **−$1,419.58**, PF 0.59

On shorter bars the detector emits many more marginal W/M geometries and the $12 fee is a large fraction of 1 ATR, wiping out the edge. The 1h edge is therefore **not** a universal market law and has only 10 months of evidence; treat it as a hypothesis for forward paper-trading, not a funded live system.

Recent example fills (ET, from the chosen rule):
- `28 Dec 2026 21:00` W/WEAK entry $80.53, stop $80.027, target $81.033 → EOD +$358.00 net
- `27 Dec 2026 20:00` M/WEAK entry $80.14, stop $80.546, target $79.734 → STOP −$418.43 net
- `16 Dec 2026 21:00` W/WEAK entry $79.20, stop $78.769, target $79.631 → TARGET +$418.71 net
- `14 Dec 2026 18:00` M/FAILED entry $77.40, stop $77.939, target $76.861 → EOD −$392.00 net

**CL recommendation:** keep the **Evening Globex 1:1 ATR (16:00–22:00 ET entry, symmetric 1 ATR stop/target, 1 contract)** as a *research/paper* strategy only, with a hard stop-loss discipline and no scaling until it proves itself on forward out-of-sample sessions. Do **not** apply PLATINUM/GOLD tier gating or extend it to 15m/5m/1m.

---

## Method & honesty notes
- Signals are strictly causal (`enumerate_structural_patterns` reads only bars ≤ breakout bar); TRAIN/TEST is chronological with no shuffling, and every rule had ≤3 interpretable parameters.
- **Selection bias disclosure:** 498 (MGC) + 438 (CL) rule combinations were scanned over the same 10-month window, and the finalist was chosen after inspecting full-sample diagnostics — so TEST is a chronological robustness check, **not** a blind out-of-sample test. Multiple-testing risk is real; the finalist was therefore additionally required to show monthly breadth (9/10), a broad session/exit plateau, leave-one-month-out stability, doubled-fee survival, and profit excluding the 3 best trades. MGC's lone positive survivor failed the plateau, fee-stress, and shorter-TF checks and was rejected.
- Execution assumptions: 1 contract, next-bar-open fill, stop-first on ambiguous bars, no slippage beyond the stated conservative round-turn fees, same-day EOD / 20-bar cap. Real fills, Globex liquidity, and news spikes can materially degrade results.
- Supporting machine-readable outputs: `sym_cmd_mgc.json`, `sym_cmd_cl.json`, `sym_cmd_*.py` in `/workspaces/test-rag/.agent-artifacts/w-m-research/`.
