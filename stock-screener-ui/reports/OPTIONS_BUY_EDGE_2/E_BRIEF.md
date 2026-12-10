# SHARED BRIEF — OPTIONS_BUY_EDGE_2 wave E ("the walls")

Read `BRIEF.md` FIRST (environment, frozen fills, regimes, GATE, output JSON schema, figure style).
Everything in `BRIEF.md` still applies. This file only ADDS to it.

**The question this wave answers:** *Does buying an option when the index BOUNCES off a
heavy-open-interest strike — the "put wall" (support) or the "call wall" (resistance) — pay, and
what do those wall conditions do to the premium you pay?*

This is the trader's classic level story: huge PUT open interest at a strike is support, so a
bounce there is a signal to buy CALLS; huge CALL open interest is resistance, so a rejection there
is a signal to buy PUTS. It is testable because the real per-strike open interest exists.

## NEW DATA (all REAL — never invent or synthesise a price)

| file | what it is |
|---|---|
| `experiments/data/nifty_options/candles/NSE_NIFTY50-INDEX__1.parquet` | **real 1-minute NIFTY 50 OHLC**, cols `ts,open,high,low,close,volume,oi`; `ts` is tz-aware IST; **2017-07-17 → 2026-09-25**, 851,807 rows, 2,279 sessions. This is the real intraday index path — the touch/bounce trigger. |
| `experiments/data/nse_bhavcopy/nifty_opt_eod.parquet` | same file as BRIEF, but it ALSO carries **`oi` (open interest) and `doi` (change in OI)** per contract. 2020-04-13 → 2025-04-30. This is where the walls come from. |
| `experiments/data/nse_bhavcopy/nifty_daily.parquet` | `^NSEI` daily OHLC 2020-04-01 → 2025-05-30 (`Date,open,high,low,close,volume`). |
| `experiments/data/nifty_spot_daily.csv` | NIFTY daily OHLC 2024-10-01 → 2026-02-09 (`date,close,high,low,open,volume`). |
| `experiments/data/nifty_tape/*.jsonl` | **2026 intraday option-chain OI tape**, 4 sessions (2026-10-13/14/15/16), ~974 lines. Each line: `t, spot, ce_oi, pe_oi, pcr_oi, max_pain, flip, net_gex, walls:{calls:[{strike,oi}…3], puts:[…3]}, expiry, atm_strike, atm_ce_ltp, atm_pe_ltp, atm_ce_iv, atm_pe_iv, strikes_top:[{strike,ce_oi,pe_oi}…]`. A real minute-by-minute *published wall* series. |
| `experiments/data/nifty_snapshots/*.jsonl` | 2 sessions (2026-10-12, 2026-10-16): adds `gex:{strikes:[{strike,call_gex,put_gex,net_gex}]}`, `max_pain`, `pcr_oi`, and top-3 walls. |
| `experiments/data/nifty_options/candles/NSE_NIFTY<EXP><STRIKE>{CE,PE}__1.parquet` | **real 1-minute option candles** for 2026 expiries (`26SEP` 61 days ×146 strikes, `26OCT`, `26NOV`, `26DEC`, weeklies `26O06` 9 days, `26O13`). Cols `ts,open,high,low,close,volume,oi`. Use for a same-day intraday-priced trade in 2026. |

## FROZEN WALL DEFINITIONS (a wall is a STRIKE; all four are computed and disclosed, none is "the" answer)

Using only data available **at the close of day T** (so it is usable on day T+1 — this is the
no-look-ahead rule of this wave):

- `W_max`  — the strike with the **maximum open interest** for the side (PE wall / CE wall) on the nearest expiry.
- `W_near` — the strike with the maximum OI **among strikes within ±2% of that day's spot** (the "local" wall; `W_max` is often a far OTM wing).
- `W_doi`  — the strike with the maximum **|doi|** (the freshest writing) for that side.
- `W_gex`  — only where a real gamma/gex series exists (2026 tape): use the published `walls` / `gex` values.

Derived geometry per (day, side): `dist_pts = spot − wall` (for the PE wall) / `wall − spot` (for the CE
wall); `inside = PE_wall < spot < CE_wall`; `pcr_oi = sum(PE oi)/sum(CE oi)` on the nearest expiry;
`max_pain` = the strike minimising total writer payout (computed from the real OI).

## FROZEN TRADE CONVENTION (daily-hold version, used by E1 — REAL prices only)

The trigger is intraday (real index 1-minute) but the option P&L is priced from **real recorded
premiums**, because pre-2026 intraday option prices do not exist. To stay honest the *trigger is
always at or before the fill time*:

- entry time: the **close of day T** (the signal has already happened during day T, so this is causal).
- `entry_mid` = that ATM option's real `close` on day T; `entry_fill = entry_mid × (1 + 0.0035 + 0.0015)`.
- `exit_mid`  = that option's real `close` on day T+h, **or** its real published `settle` if T+h is the expiry day; `exit_fill = exit_mid × (1 − 0.0035 − 0.0015)`.
- `net_pts = exit_fill − entry_fill − (leg_fee(entry_fill,75,'BUY') + leg_fee(exit_fill,75,'SELL'))/75`
- ATM = the strike nearest to spot from the **real recorded strike grid** for that expiry/date.
- `h` ∈ {1 session, 3 sessions, to expiry}. 3×-cost sweep multiplies BOTH wedges and BOTH fees by 3.

For the 2026 items (E3) use the real 1-minute OPTION candles instead: signal at the close of a
completed 1-minute bar, **fill at the NEXT bar's open** (the tape's own causal convention), stop
before target, no profit exit on the fill bar, exit at 15:10 if neither.

## PLACEBO (mandatory in E2 and E3)

A wall is only meaningful if a **randomly chosen strike** does not do the same job. Every
touch/bounce statistic MUST be reported next to the same statistic computed on a placebo level
(a random strike drawn from the same grid, or the mirror strike), with the same n. If the wall
does not beat its placebo, say so plainly.

## HARD RULES (this wave)
1. Same as `BRIEF.md`: no look-ahead, conservative fills, disclose the variant count, a negative
   result is a result, one writer per file, never run git, never write outside
   `reports/OPTIONS_BUY_EDGE_2/`, and every other reports/ dir is READ-ONLY.
2. Walls used on day T+1 MUST come from day T's close (or earlier). State the shift in the notes.
3. Report `n`, `mean` pts, `median`, `win`, per-regime, and the 3×-cost mean for every cell.
4. The GATE is the same: positive with `n>=30` AND positive in all three regimes AND positive at 3× cost.
