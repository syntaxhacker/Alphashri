# Do 1-minute stock moves lead NIFTY / BankNifty?

- Generated (UTC): 2026-11-24T18:08:22+00:00
- Command: `.venv/bin/python scripts/market/lead_lag_1m.py`
- Data actually used: **upstox_v3_1m** — 1-minute Upstox V3 bars
- Window: 2026-10-27 → 2026-11-23 (completed IST sessions, 09:15–15:30)
- Sign convention: `r(k) = corr(stock[t], index[t+k])`; **k>0 = stock leads index** (the prior `lead_lag.json` used the opposite sign).
- Symbols: NIFTY/JIOFIN, NIFTY/HDFCBANK, NIFTY/ICICIBANK, BANKNIFTY/HDFCBANK, BANKNIFTY/ICICIBANK, BANKNIFTY/SBIN

## Verdict

**MIXED — isolated pair(s) passed; no consistent index-level lead**

All pair/lag cells, placebos and gates are in lead_lag_1m.json. A claim is made only when the naive and index_t-controlled correlations are both FDR-significant after correcting across all 36 tested hypotheses at k>0, the effect is >=0.03, quiet minutes agree, >=60% of sessions share the sign, the effect is not mirrored at -k, a 500-draw whole-session bootstrap 95% band excludes zero, and whole-session placebos are less than half the effect.

- Pairs passing every gate: **NIFTY|JIOFIN** (of 6).
- Index-level claim (≥2 stocks of the same index passing with the same sign): no. An isolated pair is a candidate signal only — it is not evidence that the index as a whole can be predicted from its constituents.

## Per-pair evidence (best positive lag, pre-registered family k=+1..+3)

| index | stock | best k | naive r (n) | mirror r(-k) | partial r \| index_t (n) | global BH q (naive / ctrl) | quiet r (n) | session sign share | placebo max \|r\| | bootstrap partial CI95 | verdict |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|
| NIFTY | JIOFIN | +1 | 0.074 (6802) | 0.0196 | 0.0692 (6802) | 3.5857153175938974e-08 / 1.970350871183174e-07 | 0.0628 (3418) | 0.737 | 0.0312 | [0.0322, 0.1093] | STOCK_LEADS_INDEX |
| NIFTY | HDFCBANK | +1 | 0.0484 (6802) | 0.0485 | 0.0375 (6802) | 0.000786074476779712 / 0.01418454832464768 | 0.0369 (3418) | 0.684 | 0.0329 | [0.0114, 0.0583] | NO_ROBUST_LEAD |
| NIFTY | ICICIBANK | +1 | 0.0009 (6802) | 0.0229 | -0.0246 (6802) | 0.9417248134449532 / 0.13256745722578991 | -0.037 (3418) | 0.421 | 0.0158 | [-0.0537, 0.0026] | NO_ROBUST_LEAD |
| BANKNIFTY | HDFCBANK | +1 | 0.0445 (6802) | 0.04 | 0.0342 (6802) | 0.0021968972785808482 / 0.028482790374425457 | 0.0375 (3417) | 0.579 | 0.03 | [0.0038, 0.0634] | NO_ROBUST_LEAD |
| BANKNIFTY | ICICIBANK | +1 | -0.0024 (6802) | 0.0221 | -0.0296 (6802) | 0.9215133165690752 / 0.06954659013671986 | -0.0389 (3417) | 0.526 | 0.0356 | [-0.0568, 0.0039] | NO_ROBUST_LEAD |
| BANKNIFTY | SBIN | +3 | -0.0288 (6764) | -0.0394 | -0.0155 (6764) | 0.07121566808798392 / 0.4302716771975872 | 0.0146 (3415) | 0.632 | 0.0322 | [-0.0393, 0.0157] | NO_ROBUST_LEAD |

Controlled column is a partial correlation of `stock[t], index[t+k]` given `index[t]`, so a stock that merely moves with the index at the same minute cannot pass. At k=0 the control is the outcome itself, so it is reported as NaN by design.

## Counts

| series | 1m bars kept | one-bar returns | sessions |
|---|---:|---:|---:|
| BANKNIFTY | 7125 | 7106 | 19 |
| HDFCBANK | 6859 | 6821 | 19 |
| ICICIBANK | 6859 | 6821 | 19 |
| JIOFIN | 6859 | 6821 | 19 |
| NIFTY | 7125 | 7106 | 19 |
| SBIN | 6859 | 6821 | 19 |

Partial sessions dropped (fewer than 300 of 375 bars): 2026-11-08.

## Controls

- **Placebo:** stock session D paired with index session D+s (s=1..5) at the same time-of-day, then the full lag grid re-run. Values are in `lead_lag_1m.json` per pair/lag/shift.
- **Quiet minutes:** rows where |index[t]| is in the calmest half of its own session (regime-relative); the lagged index[t+k] is taken from the full series, not re-filtered.
- **Multiplicity:** Benjamini–Hochberg across ALL 36 pre-registered positive-lag hypotheses (6 pairs × 3 lags × 2 statistics), not per pair; Bonferroni p also stored per cell.
- **Per-session consistency:** share of sessions whose own-sign matches the pooled r (n≥30 bars/session); gate ≥0.60.
- **Mirror check:** |r(+k)| must exceed 1.5×|r(-k)|. A symmetric pair of correlations around zero is slow common-factor/autocorrelation, not a directional lead.
- **Session block bootstrap:** 500 whole-session resamples; the 95% band for partial r must exclude zero. iid Pearson p-values alone overstate significance on serially correlated minute data.
- **Effect floor:** |partial r| ≥ 0.03, n≥500, sessions≥10. All gates must pass simultaneously.

## Cross-check (Dukascopy cash-index CFD, 5-minute)

- US Tech 100 cash-index CFD (Dukascopy usatechidxusd): 693 bars / 9 sessions (2026-08-31 13:35:00+00:00 → 2026-09-14 19:55:00+00:00 UTC).
- r(CFD, ^IXIC) at lag 0 = **0.9411** (n=693) — confirms the timestamp alignment machinery on an independent 1-minute source.
- NVDA vs CFD: k=+0 r=0.564 (n=693), k=+1 r=-0.1037 (n=684), k=+2 r=-0.0436 (n=675), k=+3 r=-0.0383 (n=666)
- TSM vs CFD: k=+0 r=0.6335 (n=693), k=+1 r=0.025 (n=684), k=+2 r=0.0397 (n=675), k=+3 r=-0.0121 (n=666)
- AVGO vs CFD: k=+0 r=0.5281 (n=693), k=+1 r=-0.0596 (n=684), k=+2 r=-0.0781 (n=675), k=+3 r=0.0016 (n=666)

CFD ends 2026-09-15; India window is Oct-Nov, so no direct index overlap

## What this can and cannot establish

- A positive r(k>0) means the stock bar contains information that is **statistically predictive** of the index bar one minute later. It is **not** proof of information leadership.
- The index is itself computed from constituent prices (including these stocks). Partialling out index_t removes the mechanical same-minute contribution but cannot separate (a) genuine information diffusion from (b) a common news shock reaching different venues/quote feeds with different latencies.
- Asynchronous trading and stale quotes (Epps effect) bias 1-minute correlations toward zero; zero-volume stock bars and gaps were removed, but some microstructure bias remains.
- Only 19 sessions are available (a 1m-retention limit); a 40-session floor would be needed for a confident session-sign-consistency claim. Treat any passing pair as a candidate, not a confirmed effect.
- The 09:15–15:30 window includes the 15:15–15:30 closing auction; an edge that exists only there is a mechanism artefact, not information. Auction-bin sensitivity is not separated in this run.
- The sample is a small, pre-selected top-correlated set in one market regime. A null result is not proof that no lead exists; only that none survives these gates here.
- Log returns were computed as a sensitivity check (`log_return_sensitivity` in the JSON) and agree with the simple-return signs at every lag.

## Raw data

- `lead_lag_1m.json` — every pair × lag (k=-3..+3): r, n, p, partial r, quiet r, session consistency, BH/Bonferroni significance, and placebo r/n/p for shifts 1..5.
