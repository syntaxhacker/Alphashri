# Longer-hold exit policies on structural W/M signals — 1h and 1D

**Generated:** 30 Dec 2026, 12:31 PM IST · **Data through:** 29 Dec 2026, 4:00 PM ET / 29 Dec 2026, 3:15 PM IST · **Machine-readable results:** `/workspaces/test-rag/.agent-artifacts/w-m-research/longhold_backtest.json`

## Verdict (brutally honest)

**No — longer holding does not improve out-of-sample net P&L after costs.** The wide-stop 2.5R policy (`P1`) wins the training period convincingly on 1D (+40.114% cumulative % of notional vs +15.343% for the current intraday policy) and then is the *worst* policy out of sample on 1D (−34.740% vs −3.981%, win rate 14.7%, max DD −34.740%). The trailing and opposite-structure variants (`P2`, `P3`) cut the 1h out-of-sample loss versus the intraday baseline (−15.050% / −16.504% vs −27.514% cumulative % of notional) but **remain net negative** because 1h costs are 3.96 bps/trade against only +0.89 / +0.60 bps/trade of gross. On 1D out-of-sample both `P2` and `P3` are *worse* than the intraday policy (−6.785% / −6.675% vs −3.981%). Across all 26 instrument×period pools, no longer-hold policy is positive in more than 11/26, and none beats the baseline in more than 16/26. The out-of-sample failure is **signal decay first, costs second**: on 1D TEST every policy has negative gross P&L, so zero commissions would not rescue `P1`; on 1h TEST even the best gross (+0.89 bps/trade) is below the 3.96 bps/trade cost floor.

**Recommendation:** keep the existing ~1–2 bar intraday exit policy. Do not ship a wider-stop / multi-day W/M exit from these signals. If a swing overlay is pursued later, it needs a *different, stronger entry filter*, not a looser exit.

## Data, signals and causal checks

Production signals only: `chart_patterns.detectors.structure.enumerate_structural_patterns` with unchanged thresholds, filtered by the production tier gate (`edge_confluence or grade in {GOLD, STANDARD}`). Entry is the next bar's open after the breakout (`bo+1`); no same-session restriction (required for multi-day holds). Stop-first on ambiguous bars, trailing stops ratcheted from **prior bars only** (no intra-bar look-ahead). A future-corruption probe on all 11 frames (overwriting every bar after a mid-frame breakout) returned **prefix-identical signal lists 11/11**.

| Instrument | TF | Bars | Window (local, human-readable) | Chronological split | Signals (train/test) |
|---|---|---:|---|---|---:|
| NIFTY 1D | 1D | 2,464 | 29 Dec 2016, 12:00 AM IST → 28 Dec 2026, 12:00 AM IST | 01 Jan 2024, 5:30 AM IST | 32 (22/10) |
| NQ 1D | 1D | 2,516 | 29 Dec 2016, 12:00 AM ET → 29 Dec 2026, 12:00 AM ET | 31 Dec 2023, 7:00 PM ET | 14 (9/5) |
| AAPL 1D | 1D | 2,512 | 30 Dec 2016, 12:00 AM ET → 29 Dec 2026, 12:00 AM ET | 31 Dec 2023, 7:00 PM ET | 20 (8/12) |
| RELIANCE 1D | 1D | 1,234 | 29 Dec 2021, 12:00 AM IST → 28 Dec 2026, 12:00 AM IST | 01 Jan 2024, 5:30 AM IST | 11 (4/7) |
| NIFTY 1h | 1h | 1,708 | 30 Dec 2025, 9:15 AM IST → 29 Dec 2026, 3:15 PM IST | 03 Jul 2026, 9:15 AM IST | 49 (22/27) |
| NQ 1h | 1h | 5,741 | 29 Dec 2025, 4:00 PM ET → 29 Dec 2026, 4:00 PM ET | 01 Jul 2026, 12:00 AM ET | 195 (93/102) |
| MES 1h | 1h | 5,740 | 29 Dec 2025, 4:00 PM ET → 29 Dec 2026, 4:00 PM ET | 01 Jul 2026, 12:00 AM ET | 254 (116/138) |
| MGC 1h | 1h | 5,738 | 29 Dec 2025, 4:00 PM ET → 29 Dec 2026, 4:00 PM ET | 01 Jul 2026, 2:00 AM ET | 212 (107/105) |
| CL 1h | 1h | 5,723 | 29 Dec 2025, 4:00 PM ET → 29 Dec 2026, 4:00 PM ET | 01 Jul 2026, 10:00 AM ET | 114 (58/56) |
| AAPL 1h | 1h | 3,486 | 30 Dec 2024, 9:30 AM ET → 29 Dec 2026, 3:30 PM ET | 30 Dec 2025, 2:30 PM ET | 74 (35/39) |
| RELIANCE 1h | 1h | 1,706 | 30 Dec 2025, 9:15 AM IST → 29 Dec 2026, 3:15 PM IST | 02 Jul 2026, 12:15 PM IST | 48 (24/24) |

1D 10-year frames: select on 2020–2023 (RELIANCE 2021–2023), test on 2024–2026. 1h frames: strict chronological first-half vs second-half bar split. 1D test has only 34 trades across four instruments (4–12 per instrument), so per-instrument OOS conclusions are low-power.

## Policies (minimal parameters, volatility-justified)

Measured on the same canonical signals: pattern `depth` is 1.24–1.47× Wilder ATR(14) at entry; the 20-bar maximum adverse excursion has median ~1.5–2.2 ATR and the 75th-percentile favourable excursion is ~3.2–4.1 ATR. That motivates **1.2 ATR** as a stop outside routine 1-bar noise but inside typical multi-bar adverse excursion, and **2.5R = 3.0 ATR** as a target near the 75th percentile of 20-bar favourable excursion. No parameter grid was fitted.

| Policy | Initial risk (R) | Stop | Target | Max hold | Extra rule |
|---|---|---|---|---|---|
| `P0 intraday` (baseline) | 0.5×depth | 1R (0.5×depth) | 3R (1.5×depth), 50% banked at 1R | 2 bars / 1h session EOD | current production policy, partial exit |
| `P1 wide ATR` | 1.2×ATR(entry) | 1R | 2.5R (3.0×ATR) | 20 bars | fixed wider stop |
| `P2 ATR trail` | 1.2×ATR(entry) | 1R | 2.5R (3.0×ATR) | 20 bars | after +1R, stop = max(prior stop, peak − 1.2×ATR) |
| `P3 swing` | 1.2×ATR(entry) | 1R | 2.5R (3.0×ATR) | 20 bars | `P2` + exit at close of first canonical opposite-structure breakout |

## Cost model (gross vs net, explicitly)

- **INR (NIFTY, RELIANCE):** `backtest.costs.calculate_trading_costs` — the single source of truth. NIFTY qty = 65 index units, RELIANCE qty = 100 shares; `P0` charges two half-size round trips (faithful to the production partial-exit cost implementation).
- **USD futures:** explicit realistic per-round-turn estimates — NQ/MES **$4**, MGC **$6**, CL **$12**. MGC's $6 on ~$3,500 notional is ~17 bps/trade, the single largest cost drag in the pool.
- **AAPL:** 100 shares at an explicit $1.00 round-turn commission/fee assumption.
- **Units:** `Σ% notional` = sum over trades of P&L / (entry × contract multiplier × qty) × 100, equal-weight per trade — comparable across currencies; `/trade (bps)` divides by trade count. Net PF uses net P&L; max DD is peak-to-trough of cumulative net P&L in the same Σ% units (native currency in the per-instrument table). `cost as % of gross` is `n/a (gross ≤ 0)` when gross is negative — a deliberate honesty marker.

## Exact results — pooled across all 11 instruments

| Policy | Trades | Avg hold (bars) | Net WR | Gross (Σ% notional) | Gross /trade (bps) | Net (Σ% notional) | Net /trade (bps) | Cost (Σ% / bps per trade) | Cost as % of gross | Net PF | Max DD (Σ% notional) |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| P0 intraday (TRAIN) | 498 | 0.68 | 45.2% | +10.261% | +2.06 | -8.362% | -1.68 | 18.622% / 3.74 bps | 181.5% | 0.897 | -13.956% |
| P1 wide ATR (TRAIN) | 498 | 6.56 | 33.7% | +50.039% | +10.05 | +31.859% | +6.40 | 18.180% / 3.65 bps | 36.3% | 1.141 | -31.148% |
| P2 ATR trail (TRAIN) | 498 | 3.68 | 40.2% | +7.838% | +1.57 | -10.341% | -2.08 | 18.179% / 3.65 bps | 231.9% | 0.933 | -31.556% |
| P3 swing (TRAIN) | 498 | 3.39 | 43.0% | +14.466% | +2.90 | -3.712% | -0.75 | 18.178% / 3.65 bps | 125.7% | 0.975 | -26.060% |
| P0 intraday (TEST) | 525 | 0.64 | 39.2% | -11.392% | -2.17 | -31.494% | -6.00 | 20.102% / 3.83 bps | n/a (gross ≤ 0) | 0.648 | -34.094% |
| P1 wide ATR (TEST) | 525 | 6.33 | 30.3% | -43.301% | -8.25 | -63.297% | -12.06 | 19.996% / 3.81 bps | n/a (gross ≤ 0) | 0.741 | -63.985% |
| P2 ATR trail (TEST) | 525 | 3.98 | 40.0% | -1.843% | -0.35 | -21.836% | -4.16 | 19.993% / 3.81 bps | n/a (gross ≤ 0) | 0.859 | -29.880% |
| P3 swing (TEST) | 525 | 3.58 | 41.3% | -3.186% | -0.61 | -23.179% | -4.42 | 19.993% / 3.81 bps | n/a (gross ≤ 0) | 0.847 | -29.857% |
| P0 intraday (ALL) | 1,023 | 0.66 | 42.1% | -1.131% | -0.11 | -39.856% | -3.90 | 38.724% / 3.79 bps | n/a (gross ≤ 0) | 0.766 | -45.032% |
| P1 wide ATR (ALL) | 1,023 | 6.44 | 32.0% | +6.738% | +0.66 | -31.438% | -3.07 | 38.176% / 3.73 bps | 566.5% | 0.933 | -50.695% |
| P2 ATR trail (ALL) | 1,023 | 3.84 | 40.1% | +5.995% | +0.59 | -32.177% | -3.15 | 38.172% / 3.73 bps | 636.7% | 0.896 | -39.129% |
| P3 swing (ALL) | 1,023 | 3.49 | 42.1% | +11.281% | +1.10 | -26.891% | -2.63 | 38.172% / 3.73 bps | 338.4% | 0.911 | -34.562% |

### 1D pooled (NIFTY, NQ, AAPL, RELIANCE)

| Policy | Trades | Avg hold (bars) | Net WR | Gross (Σ% notional) | Gross /trade (bps) | Net (Σ% notional) | Net /trade (bps) | Cost (Σ% / bps per trade) | Cost as % of gross | Net PF | Max DD (Σ% notional) |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| P0 intraday (TRAIN) | 43 | 0.86 | 62.8% | +15.922% | +37.03 | +15.343% | +35.68 | 0.579% / 1.35 bps | 3.6% | 2.551 | -2.162% |
| P1 wide ATR (TRAIN) | 43 | 8.00 | 46.5% | +40.596% | +94.41 | +40.114% | +93.29 | 0.482% / 1.12 bps | 1.2% | 2.121 | -11.791% |
| P2 ATR trail (TRAIN) | 43 | 4.21 | 60.5% | +15.203% | +35.36 | +14.723% | +34.24 | 0.480% / 1.12 bps | 3.2% | 1.662 | -6.588% |
| P3 swing (TRAIN) | 43 | 4.16 | 62.8% | +16.744% | +38.94 | +16.263% | +37.82 | 0.480% / 1.12 bps | 2.9% | 1.770 | -6.588% |
| P0 intraday (TEST) | 34 | 0.82 | 47.1% | -3.429% | -10.09 | -3.981% | -11.71 | 0.552% / 1.62 bps | n/a (gross ≤ 0) | 0.742 | -6.322% |
| P1 wide ATR (TEST) | 34 | 7.06 | 14.7% | -34.187% | -100.55 | -34.740% | -102.18 | 0.554% / 1.63 bps | n/a (gross ≤ 0) | 0.389 | -34.740% |
| P2 ATR trail (TEST) | 34 | 4.59 | 35.3% | -6.232% | -18.33 | -6.785% | -19.96 | 0.553% / 1.63 bps | n/a (gross ≤ 0) | 0.753 | -11.064% |
| P3 swing (TEST) | 34 | 4.50 | 35.3% | -6.122% | -18.01 | -6.675% | -19.63 | 0.553% / 1.63 bps | n/a (gross ≤ 0) | 0.757 | -11.064% |

### 1h pooled (NIFTY, NQ, MES, MGC, CL, AAPL, RELIANCE)

| Policy | Trades | Avg hold (bars) | Net WR | Gross (Σ% notional) | Gross /trade (bps) | Net (Σ% notional) | Net /trade (bps) | Cost (Σ% / bps per trade) | Cost as % of gross | Net PF | Max DD (Σ% notional) |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| P0 intraday (TRAIN) | 455 | 0.67 | 43.5% | -5.661% | -1.24 | -23.705% | -5.21 | 18.044% / 3.97 bps | n/a (gross ≤ 0) | 0.668 | -25.520% |
| P1 wide ATR (TRAIN) | 455 | 6.42 | 32.5% | +9.443% | +2.08 | -8.255% | -1.81 | 17.698% / 3.89 bps | 187.4% | 0.956 | -37.658% |
| P2 ATR trail (TRAIN) | 455 | 3.64 | 38.2% | -7.366% | -1.62 | -25.064% | -5.51 | 17.698% / 3.89 bps | n/a (gross ≤ 0) | 0.809 | -34.538% |
| P3 swing (TRAIN) | 455 | 3.31 | 41.1% | -2.277% | -0.50 | -19.975% | -4.39 | 17.698% / 3.89 bps | n/a (gross ≤ 0) | 0.844 | -30.842% |
| P0 intraday (TEST) | 491 | 0.63 | 38.7% | -7.963% | -1.62 | -27.514% | -5.60 | 19.550% / 3.98 bps | n/a (gross ≤ 0) | 0.628 | -30.727% |
| P1 wide ATR (TEST) | 491 | 6.27 | 31.4% | -9.114% | -1.86 | -28.556% | -5.82 | 19.442% / 3.96 bps | n/a (gross ≤ 0) | 0.848 | -37.823% |
| P2 ATR trail (TEST) | 491 | 3.94 | 40.3% | +4.390% | +0.89 | -15.050% | -3.07 | 19.440% / 3.96 bps | 442.8% | 0.882 | -26.982% |
| P3 swing (TEST) | 491 | 3.52 | 41.8% | +2.937% | +0.60 | -16.504% | -3.36 | 19.440% / 3.96 bps | 662.0% | 0.867 | -26.972% |

## Per-period consistency

Across 26 instrument×period pools (11 instruments × TRAIN/TEST + 4 pooled timeframe×period), measured in net bps of notional:

| Policy | Beats `P0 intraday` | Positive net |
|---|---:|---:|
| P1 wide ATR | 13/26 | 10/26 |
| P2 ATR trail | 13/26 | 11/26 |
| P3 swing | 16/26 | 10/26 |

Native-currency net P&L per instrument, showing **ex-post best** longer-hold policy (full TRAIN/TEST tables for all four policies in `longhold_backtest.json`):

| Instrument | TRAIN `P0` | TRAIN best longer | TEST `P0` | TEST best longer | Better OOS policy |
|---|---:|---:|---:|---:|---|
| NIFTY 1D (₹) | +2,601,510 | +7,970,143 (`P3`) | −1,739,285 | −6,522,364 (`P2`) | `P0` |
| NQ 1D ($) | +6,660 | +47,988 (`P1`) | +17,489 | +21,669 (`P3`) | `P3` |
| AAPL 1D ($) | +671 | +645 (`P1`) | −480 | −1,116 (`P2`) | `P0` |
| RELIANCE 1D (₹) | +1,773 | +1,089 (`P1`) | −5,536 | +1,025 (`P2`) | `P2` |
| NIFTY 1h (₹) | +1,399,980 | +4,589,275 (`P1`) | +461,952 | +2,994,161 (`P1`) | `P1` |
| NQ 1h ($) | +7,893 | −7,518 (`P3`) | −14,358 | +6,645 (`P3`) | `P3` |
| MES 1h ($) | −813 | +216 (`P1`) | −1,011 | −172 (`P1`) | `P1` |
| MGC 1h ($) | −859 | −776 (`P1`) | −546 | −266 (`P2`) | `P2` |
| CL 1h ($) | −3,619 | +8,639 (`P1`) | −4,955 | −1,631 (`P3`) | `P3` |
| AAPL 1h ($) | −542 | −322 (`P3`) | −1,211 | −1,167 (`P2`) | `P2` |
| RELIANCE 1h (₹) | −358 | −6,178 (`P3`) | −24 | −289 (`P2`) | `P0` |

This is where hindsight cuts both ways: *with* per-instrument ex-post choice, a longer-hold policy beats `P0` on TEST in 8/11 instruments (mostly 1h); *without* that choice, no single longer-hold policy beats `P0` in pooled 1D TEST, and in pooled 1h TEST only `P2`/`P3` reduce the loss while staying net negative. `P1` is the clearest warning: best pooled TRAIN (+31.859%), worst pooled TEST (−63.297%), and +8,639 vs −11,629 USD on CL 1h across the split. Nothing in the causal signal features tells you in advance which instrument or period will favour which exit.

**Sensitivity (broader signal tier, all PLATINUM/GOLD/STANDARD, `P0` vs `P2`):** n = 1,257; TEST net −30.881% vs −13.134%, ALL net −34.651% vs −20.467%, but `P2` still has net PF < 1 (0.945) and costs 47.020% vs gross +26.553% (177.1% of gross). Relaxing the signal gate changes the ranking of `P2` vs `P0` but does **not** produce a profitable longer-hold strategy.

**Bottom line:** holding 3.5–6.4 bars instead of 0.6–0.9 bars raises gross on 1h TEST only for the trail/swing variants (+0.60 to +0.89 bps/trade) and lowers 1h pooled net loss, yet leaves net PF at 0.867–0.882 and costs 442–662% of gross. On 1D TEST, wider holding *increases* the loss by 1.7–8.8× versus the existing intraday policy. Longer holding is not a cost-efficient fix for these structural W/M signals.
