# 0-DTE wall book — does expiry day help or hurt the wall playbook?

*Paper replay only. Engine: `scripts/wall_replay/batch.py` (§`run`, signal at bar t, fill at t+1, costs from `options_paper/costs.py`). Nothing in `scripts/`, `options_paper/` or `api/` was changed. Tape: 13 sessions, 2026-10-13 → 2026-10-30.*

## TL;DR

- **Only 3 sessions in the tape are 0-DTE** (`expiry == session date`): 2026-10-13, 10-19, 10-27. **10-13 has no option chain at all** (walls only, every leg prices 0), so it is untradeable in the sim — the entire 0-DTE sample is **2 sessions / 5 trades**.
- The current config on 0-DTE: **net +₹1,197**, 5 trades, win 40%, **PF 1.97**, DD −₹1,229. Positive, but on 2 sessions.
- Best 0-DTE variant: **stop 10% + hold 30 min** → **net +₹1,521**, PF **2.39**, DD **−₹1,096**, win 40% (5 trades). It beats the current config on 0-DTE by +₹324.
- **0-DTE is worse than the same rules on 4-6 DTE**, by every risk measure: PF 1.97 vs 14.83, per-trade avg +239 vs +884, return on premium 4.02% vs 7.78%, DD -1,229 on 5 trades vs -411 on 8. Pooling 0-DTE into the 4-6 book adds +1,197 net (+₹17%) but cuts PF 14.83 → 5.75 and multiplies DD -411 → -1,555.
- Diagnosis: on expiry the option is **cheap in rupees, expensive in vol and mortality**. Median entry IV 36.7 vs 14.7 on 4-6 DTE, an ATM-CE held from the open to mid-session loses a median **−73%** (4-6 DTE: +17%), and the fixed-strike straddle bleeds to the close on a slow day. 0-DTE buys gamma (₹0.91-1.28 of premium per 1 pt of spot vs ₹0.51-0.91) and pays for it in theta plus a 26% cost drag on gross (11% on 4-6 DTE).
- **Verdict: 0-DTE is not a book to add.** Tradable as a *same-day-only* variant of the wall book with a tighter stop and a longer hold, but on 2 sessions it is a hypothesis, not an edge — and the leave-one-trade-out test kills it (drop the 14:37 CE on 10-27 and the 0-DTE book is −₹746).

## 1. Which sessions are 0-DTE

Expiry comes from the tape's own `expiry` field (not from a calendar guess).

| session | tape expiry | DTE | bars | recorded window | chain? | class |
|---|---|---|---|---|---|---|
| 2026-10-13 | 2026-10-13 | 0 | 140 | 12:04–15:29 | **no (walls only)** | **0-DTE** |
| 2026-10-14 | 2026-10-19 | 5 | 305 | 09:26–14:52 | **no (walls only)** | 4-6 DTE |
| 2026-10-15 | 2026-10-19 | 4 | 253 | 09:15–15:29 | **no (walls only)** | 4-6 DTE |
| 2026-10-16 | 2026-10-19 | 3 | 276 | 09:27–15:29 | **no (walls only)** | 4-6 DTE |
| 2026-10-19 | 2026-10-19 | 0 | 217 | 10:33–15:28 | yes | **0-DTE** |
| 2026-10-21 | 2026-10-27 | 6 | 377 | 09:15–15:29 | yes | 4-6 DTE |
| 2026-10-22 | 2026-10-27 | 5 | 338 | 09:18–15:29 | yes | 4-6 DTE |
| 2026-10-23 | 2026-10-27 | 4 | 358 | 09:32–15:29 | yes | 4-6 DTE |
| 2026-10-26 | 2026-10-27 | 1 | 360 | 09:23–15:22 | yes | 1-DTE |
| 2026-10-27 | 2026-10-27 | 0 | 308 | 10:04–15:29 | yes | **0-DTE** |
| 2026-10-28 | 2026-11-03 | 6 | 251 | 11:19–15:29 | yes | 4-6 DTE |
| 2026-10-29 | 2026-11-03 | 5 | 356 | 09:16–15:29 | yes | 4-6 DTE |
| 2026-10-30 | 2026-11-03 | 4 | 369 | 09:21–15:29 | yes | 4-6 DTE |

Notes that matter for every number below:

- **10-13 is 0-DTE but has no chain** — 140 rows, `atm_strike: null`, and no `chain` block, so `batch.px()` returns 0 and no trade can ever fill. (Playbook rule 22 already recorded this day as untradeable.) Counting it as a 0-DTE *session* but not as a 0-DTE *sample* is the only honest reading.
- 2026-10-19 is a **Monday** expiry — that week's expiry was holiday-shifted off Tuesday. 10-27 is a normal Tuesday.
- **Coverage is not symmetric.** The two usable 0-DTE tapes start at **10:33** and **10:04** (the morning session is missing); 4-6 DTE tapes mostly start at 09:15-09:32. The 0-DTE book therefore cannot see the open, which is where the wall book's fastest breaks happen. This biases the 0-DTE trade *count* down, not the per-trade quality, but it means we have never replayed a full expiry day.
- 0-DTE tapes also carry the most logging failures (`*.gaps.jsonl`: 18 rows on 10-27, and the gap log shows `chain-failed … 401 Upstox token expired`). Chain-free minutes are minutes the engine cannot trade.

## 2. Method

```
    CUR = batch.DEFAULT + {break: 1, oi: 100_000, corridor: 30, room: 20,
                          vol: 'break', strike: 'itm'}
```

i.e. break 1 pt beyond the top wall, 100k OI move at the broken strike, 5-min volume at the strike ≥ its own median, entry 50 pts ITM of the wall (`itm`), hold 20 min before the trail/target may act, partial at the next wall, 10% trail give-back, 15% premium stop, EOD 15:00, target = the next wall.

- Signals are read on bar *t* and **filled on bar t+1** (`_try_entry` uses `rs[i+1]`); stops, trails, target and EOD are walked forward from the entry bar. No look-ahead.
- Every leg pays the real round trip (`costs.option_round_trip_cost`): ₹30/order cap, 0.15% STT on the sell premium, GST/stamp/exchange — 1 lot, LOT=65.
- **Engine parity was verified before any variant was run**, because two of the requested knobs (ITM offset 0/100, EOD time) are hard-coded in `batch.py`. A single-function shim reproduces the engine's `_try_entry` with the ITM offset parameterised; `itm_pts=50` returns a **byte-identical** trade list to the stock engine (14/14 trades), and `itm_pts=0` is identical to `strike:'wall'` (17/17). The EOD knob is a `batch.time` shim that only rewrites the `time(15,0)` comparison; with it set to 15:00 the trade list is identical to the stock run (14/14). No other engine logic was touched.
- DD is the trade-sequence max drawdown of the cumulative net (short windows; it is a sequence drawdown, not an intraday mark-to-market drawdown).

## 3. The 0-DTE trade table

Current config, 0-DTE sessions only (10-19, 10-27). Net **+₹1,197**, PF 1.97, DD −₹1,229.

| date | entry | exit | setup | leg | entry ₹ | exit ₹ | best ₹ | gross | costs | net | exit reason |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 2026-10-19 | 11:45 | 11:51 | break down | PE 23050 | 89.40 | 98.15 | 98.15 | +569 | 86 | **+483** | OPPOSITE |
| 2026-10-19 | 13:20 | 13:20 | break down | PE 22950 | 91.60 | 91.60 | 91.60 | +0 | 85 | **-85** | OPPOSITE |
| 2026-10-27 | 12:43 | 12:48 | break up | CE 22750 | 95.85 | 80.85 | 101.85 | -975 | 84 | **-1,059** | STOP |
| 2026-10-27 | 13:29 | 13:29 | break down | PE 22750 | 90.60 | 90.60 | 90.60 | +0 | 85 | **-85** | OPPOSITE |
| 2026-10-27 | 14:37 | 14:57 | break up | CE 22650 | 90.80 | 122.05 | 143.60 | +2,031 | 89 | **+1,942** | STOP |

Two of the five rows exit on the **entry minute itself** with gross exactly 0 — the engine's opposite-wall test fires on the same bar as the fill, so the trade is an immediate round trip that only pays costs (−₹85, −₹85). Across the whole tape this artifact appears 6 times in 14 trades (0-DTE: 2/5, 4-6 DTE: 4/8), so it does **not** tilt the 0-DTE-vs-4-6 comparison — but it is the single largest source of noise in both books and worth ~₹557 of pure friction.

What the five trades actually were:

- **10-19 11:45 PE 23050** — break down, filled 89.40, exited 98.15 six minutes later on an opposite break. Intrinsic at exit 55.70 of a 98.15 premium: the position had converted to mostly intrinsic, which is the *good* shape for a 0-DTE exit.
- **10-27 12:43 CE 22750** — the only real stop-out: −1,059 with a 15% stop (premium fell 95.85 → 80.85 while spot went 22,825 → 22,798). Premium decayed and delta bled at the same time.
- **10-27 14:37 CE 22650** — the whole 0-DTE P&L: +1,942 from a 24-pt spot move on a 90.80 premium. This is the gamma case: premium +34% on a 0.11% spot move (₹1.28 per point).

## 4. Variant grid

Each row changes **one** knob off the current config. `RoC` = net / (entry premium × 65) summed over the book, i.e. return on the premium actually put at risk — the fair way to compare the ITM depths, which change both the premium and the P&L.

### 4a. 0-DTE (2 sessions, 5 trades)

| variant | n | win | win% | net ₹ | PF | max DD ₹ | avg/tr ₹ | RoC |
|---|---|---|---|---|---|---|---|---|
| break 1 / OI 100k (current) | 5 | 2 | 40% | +1,197 | 1.97 | -1,229 | +239 | 4.02% |
| stop 10% | 5 | 2 | 40% | +1,330 | 2.21 | -1,096 | +266 | 4.46% |
| stop 15% (current) | 5 | 2 | 40% | +1,197 | 1.97 | -1,229 | +239 | 4.02% |
| stop 20% | 5 | 2 | 40% | +665 | 1.38 | -1,761 | +133 | 2.23% |
| hold 10 min | 5 | 2 | 40% | +266 | 1.22 | -1,229 | +53 | 0.89% |
| hold 20 min (current) | 5 | 2 | 40% | +1,197 | 1.97 | -1,229 | +239 | 4.02% |
| hold 30 min | 5 | 2 | 40% | +1,388 | 2.13 | -1,229 | +278 | 4.66% |
| trail give-back 10% (current) | 5 | 2 | 40% | +1,197 | 1.97 | -1,229 | +239 | 4.02% |
| trail give-back 20% | 5 | 2 | 40% | +1,197 | 1.97 | -1,229 | +239 | 4.02% |
| ITM 0 (at the wall strike) | 5 | 2 | 40% | +798 | 1.78 | -1,028 | +160 | 4.21% |
| ITM 50 (current) | 5 | 2 | 40% | +1,197 | 1.97 | -1,229 | +239 | 4.02% |
| ITM 100 | 5 | 2 | 40% | +724 | 1.37 | -1,981 | +145 | 1.68% |
| EOD 14:45 | 5 | 2 | 40% | -406 | 0.67 | -1,229 | -81 | -1.36% |
| EOD 15:00 (current) | 5 | 2 | 40% | +1,197 | 1.97 | -1,229 | +239 | 4.02% |
| EOD 15:15 | 5 | 2 | 40% | +1,197 | 1.97 | -1,229 | +239 | 4.02% |

### 4b. Same knobs on the 4-6 DTE book (6 sessions, 8 trades) — the control

| variant | n | win | win% | net ₹ | PF | max DD ₹ | avg/tr ₹ | RoC |
|---|---|---|---|---|---|---|---|---|
| break 1 / OI 100k (current) | 8 | 3 | 38% | +7,074 | 14.83 | -411 | +884 | 7.78% |
| stop 10% | 8 | 3 | 38% | +7,074 | 14.83 | -411 | +884 | 7.78% |
| stop 15% (current) | 8 | 3 | 38% | +7,074 | 14.83 | -411 | +884 | 7.78% |
| stop 20% | 8 | 3 | 38% | +7,074 | 14.83 | -411 | +884 | 7.78% |
| hold 10 min | 8 | 3 | 38% | +6,905 | 14.50 | -411 | +863 | 7.59% |
| hold 20 min (current) | 8 | 3 | 38% | +7,074 | 14.83 | -411 | +884 | 7.78% |
| hold 30 min | 8 | 3 | 38% | +7,708 | 16.07 | -411 | +963 | 8.48% |
| trail give-back 10% (current) | 8 | 3 | 38% | +7,074 | 14.83 | -411 | +884 | 7.78% |
| trail give-back 20% | 8 | 3 | 38% | +5,534 | 11.82 | -411 | +692 | 6.08% |
| ITM 0 (at the wall strike) | 8 | 3 | 38% | +5,989 | 12.86 | -409 | +749 | 7.74% |
| ITM 50 (current) | 8 | 3 | 38% | +7,074 | 14.83 | -411 | +884 | 7.78% |
| ITM 100 | 8 | 3 | 38% | +7,481 | 12.87 | -526 | +935 | 7.05% |
| EOD 14:45 | 8 | 3 | 38% | +7,097 | 15.52 | -389 | +887 | 7.80% |
| EOD 15:00 (current) | 8 | 3 | 38% | +7,074 | 14.83 | -411 | +884 | 7.78% |
| EOD 15:15 | 8 | 3 | 38% | +6,620 | 7.86 | -866 | +828 | 7.28% |

### 4c. Combined 0-DTE variants

| variant | n | win | win% | net ₹ | PF | max DD ₹ | avg/tr ₹ | RoC |
|---|---|---|---|---|---|---|---|---|
| current (s15 / h20 / ITM 50) | 5 | 2 | 40% | +1,197 | 1.97 | -1,229 | +239 | 4.02% |
| stop 10% + hold 30 | 5 | 2 | 40% | +1,521 | 2.39 | -1,096 | +304 | 5.11% |
| stop 15% + hold 30 | 5 | 2 | 40% | +1,388 | 2.13 | -1,229 | +278 | 4.66% |
| stop 10% + hold 30 + give 20% | 5 | 2 | 40% | +1,521 | 2.39 | -1,096 | +304 | 5.11% |
| stop 10% + hold 30 + ITM 100 | 5 | 2 | 40% | +1,671 | 2.38 | -1,215 | +334 | 3.88% |
| stop 10% + hold 30 + ITM 0 | 5 | 1 | 20% | -1,223 | 0.21 | -1,545 | -245 | -6.45% |

Same combos on 4-6 DTE, for contrast:

| variant | n | win | win% | net ₹ | PF | max DD ₹ | avg/tr ₹ | RoC |
|---|---|---|---|---|---|---|---|---|
| current (s15 / h20 / ITM 50) | 8 | 3 | 38% | +7,074 | 14.83 | -411 | +884 | 7.78% |
| stop 10% + hold 30 | 8 | 3 | 38% | +7,708 | 16.07 | -411 | +963 | 8.48% |
| stop 15% + hold 30 | 8 | 3 | 38% | +7,708 | 16.07 | -411 | +963 | 8.48% |
| stop 10% + hold 30 + give 20% | 8 | 3 | 38% | +6,070 | 12.86 | -411 | +759 | 6.67% |
| stop 10% + hold 30 + ITM 100 | 8 | 3 | 38% | +8,300 | 14.16 | -526 | +1,037 | 7.82% |
| stop 10% + hold 30 + ITM 0 | 8 | 3 | 38% | +6,826 | 14.52 | -409 | +853 | 8.82% |

Reading the grid:

- **Stop: tighter is strictly better on 0-DTE** (10% → +₹1,330, 15% → +₹1,197, 20% → +₹665) and **completely inert on 4-6 DTE** (identical at 10/15/20%: the *initial* premium stop never fires — every 4-6 exit labelled STOP above is the **trail** stop). Mechanically, a fixed % premium stop is a *much* tighter spot stop on expiry: 15% of a ₹91 premium is ~13.6 premium points ≈ **0.060% of spot**, while 15% of a ₹170 premium is ≈0.111% of spot. The same number in the config is twice as tight an underlying stop on 0-DTE.
- **Hold: longer is better on both books**, monotonically (0-DTE 10/20/30 = +266 / +1,197 / +1,388; 4-6 DTE = +6,905 / +7,074 / +7,708). But on 0-DTE this is not "theta doesn't matter" — it is that the one winning trade needed 20 minutes and the trail was doing the exiting, not the clock.
- **Trail give-back 20% is free on 0-DTE** (identical net, +1,197) and **costs ₹1,540 on 4-6 DTE**. With only one runner in the 0-DTE book there is nothing for the wider trail to give back. Do not read this as "0-DTE tolerates a wide trail".
- **ITM depth is where the expiry book is most fragile.** As a single knob on 0-DTE: ITM 0 (at the wall strike, all time value) +₹798 / PF 1.78 / RoC 4.21%, ITM 50 +₹1,197 / 1.97 / 4.02%, ITM 100 +₹724 / 1.37 / **1.68%** — the deep-ITM option doubles the money at risk and returns the least per rupee. Worse, ITM 0 is **self-destructing under the better stop**: ITM 0 *plus* `stop 10% + hold 30` collapses to **−₹1,223** (the 14:37 CE becomes a −₹517 stop-out because an all-time-value option cannot survive a tighter premium stop). ITM 50 is positive in every combination tested; ITM 0 is not. On 4-6 DTE ITM 0 stays fine (+₹6,826, RoC 8.82%) — the OTM option survives on Wednesday because it has four days of life left.
- **EOD matters only through the last trade.** 14:45 clips the 14:37 winner (net −406 for the book); 15:15 never binds. On 4-6 DTE, 14:45 is marginally *better* (+7,097 vs +7,074) and 15:15 worse (+6,620) — i.e. noise, no signal. Keep 15:00.

## 5. 0-DTE vs the non-0-DTE sessions

Same config (`CUR`) on both groups. Tradeable sessions only.

Note the control is **6 sessions, not 9**: 10-14/15/16 are 4-6 DTE but, like 10-13, carry no option chain in the tape, so they cannot produce a fill either.

| book | sessions | trades | win% | net ₹ | PF | DD ₹ | avg/trade ₹ | RoC | trades/session | costs/\|gross\| |
|---|---|---|---|---|---|---|---|---|---|---|
| **0-DTE** (10-19, 10-27) | 2 | 5 | 40% | +1,197 | 1.97 | -1,229 | +239 | 4.02% | 2.50 | 26% |
| 1-DTE (10-26) | 1 | 1 | 100% | +8,056 | ∞ | +0 | +8,056 | 55.83% | 1.00 | 1% |
| **4-6 DTE** (6 sessions) | 6 | 8 | 38% | +7,074 | 14.83 | -411 | +884 | 7.78% | 1.33 | 11% |
| pooled 0-DTE + 4-6 | 8 | 13 | 38% | +8,271 | 5.75 | -1,555 | +636 | 6.85% | 1.62 | 14% |
| all 13 sessions | 13 | 14 | 43% | +16,327 | 10.38 | -1,144 | +1,166 | 12.08% | 1.08 | 8% |

The current book on the full 13-session tape: **net +16,327, 14 trades, PF 10.38, DD −1,144** (this is the 2026-10-30 tape, so the playbook's older v3.x totals are not directly comparable).

Where 0-DTE actually differs:

- **Per trade, 0-DTE is 27% of the 4-6 DTE trade** (+239 vs +884). Per rupee of premium it is 4.02% vs 7.78%. Cheaper options, but the edge does not scale up.
- **PF 1.97 vs 14.83.** The 0-DTE book has one big win, one real loss and three cost-only round trips.
- **Cost drag is the structural killer:** ₹428 of costs on ₹1625 gross = **26%** of the gross edge goes to the broker, against **11%** on 4-6 DTE. The ₹30/order cap does not care that the premium is only ₹91.
- **Frequency is higher** (2.5 trades/session vs 1.33) because 0-DTE walls get hit and re-hit faster — but that is also why 40% of the 0-DTE rows are same-bar opposite-break round trips.

Fairness checks:

- The 0-DTE tapes have **no morning**; restricting the 4-6 DTE book to entries at/after 10:30 removes exactly two trades (10-21 10:05 −₹100, 10-23 09:34 −₹95, both same-bar artifacts) and leaves +₹7,269 / 6 trades. The conclusion does not move.
- 1-DTE (10-26) is excluded from both groups but is worth noting: it is the **best single trade in the tape** (+₹8,056, PF ∞) at a 0.98% breakeven. One day before expiry the premium is still fat enough to carry a 20-minute hold, and the +138-pt move paid 2.5× the premium. If anything, the interesting expiry-adjacent bucket is **1 DTE, not 0 DTE** — but n=1, so treat it as an anecdote, not a finding.

## 6. Best 0-DTE variant, and does it beat the current book?

**stop 10% + hold 30 min** → net **+₹1,521** (5 trades, win 40%), **PF 2.39**, **DD −₹1,096**, RoC 5.11%.

Why this one and not `stop 10% + hold 30 + ITM 100` (+₹1,671) or `hold 30` alone (+₹1,388):

- It moves **two** knobs, both of which are **monotone in the same direction on both books** (tighter stop better-or-inert, longer hold better), so it is the least over-fit point in the grid.
- The ITM-100 variant wins on absolute net only because it deploys 45% more premium (₹43,046 vs ₹29,786); on RoC it *loses* (3.88% vs 5.11%). Reject.
- `hold 30` alone leaves the −1,059 stop in place; `stop 10%` alone gives up the extra 30 minutes on the runner. The pair is the whole gain.

Does it beat the current book? **Yes on 0-DTE, no on the book as a whole.**

| book | config | n | net ₹ | PF | DD ₹ |
|---|---|---|---|---|---|
| 0-DTE | current | 5 | +1,197 | 1.97 | -1,229 |
| 0-DTE | **stop 10% + hold 30 min** | 5 | **+1,521** | **2.39** | **-1,096** |
| 4-6 DTE | current | 8 | +7,074 | 14.83 | -411 |
| pooled | current | 13 | +8,271 | 5.75 | -1,555 |
| pooled | stop 10% + hold 30 min everywhere | 13 | +9,229 | 6.74 | -1,422 |

Mixing 0-DTE in at the current config turns +₹7,074 / PF 14.83 / DD −₹411 into +₹8,271 / PF 5.75 / DD −₹1,555: **+17% net for a 3.8× drawdown.** If the 0-DTE slice is taken at all, it should be taken at the *variant* config and sized **below** the 4-6 DTE book, not at parity.

And the honest test that decides it — leave one trade out of the 0-DTE book:

| dropped | n | net ₹ | PF |
|---|---|---|---|
| 2026-10-19 11:45 (+483) | 4 | +714 | 1.58 |
| 2026-10-19 13:20 (-85) | 4 | +1,282 | 2.12 |
| 2026-10-27 12:43 (-1,059) | 4 | +2,256 | 14.28 |
| 2026-10-27 13:29 (-85) | 4 | +1,282 | 2.12 |
| 2026-10-27 14:37 (+1,942) | 4 | -746 | 0.39 |

Dropping the single 14:37 CE on 10-27 takes the 0-DTE book to **-746** (PF 0.39). One trade is the entire result. By contrast the 4-6 DTE book is down to +₹1,887 / PF 4.69 without its best day — smaller, but still positive. **A 5-trade book with a one-trade dependency is not evidence; it is a hypothesis that needs forward tape.**

## 7. Theta and gamma on expiry — the mechanism, measured

This is why the same rules behave differently, taken straight from the tape (no model, no greeks fit):

| session | DTE | spot | spot move | ATM straddle at first bar | straddle breakeven ± | entry IV |
|---|---|---|---|---|---|---|
| 2026-10-19 | 0 | 23084 → 22874 | -210 | ₹126 | ±126 pt (0.55%) | 28.4 |
| 2026-10-21 | 6 | 22986 → 22738 | -247 | ₹347 | ±347 pt (1.51%) | n/a (no first-bar IV) |
| 2026-10-22 | 5 | 22624 → 22688 | +63 | ₹346 | ±346 pt (1.53%) | 15.8 |
| 2026-10-23 | 4 | 22706 → 22600 | -106 | ₹322 | ±322 pt (1.42%) | 16.0 |
| 2026-10-26 | 1 | 22430 → 22717 | +287 | ₹273 | ±273 pt (1.22%) | 25.8 |
| 2026-10-27 | 0 | 22797 → 22750 | -47 | ₹145 | ±145 pt (0.64%) | 32.0 |
| 2026-10-28 | 6 | 22611 → 22699 | +88 | ₹385 | ±385 pt (1.70%) | 15.4 |
| 2026-10-29 | 5 | 22693 → 22937 | +244 | ₹358 | ±358 pt (1.58%) | 15.1 |
| 2026-10-30 | 4 | 22955 → 23053 | +98 | ₹286 | ±286 pt (1.24%) | 13.4 |

1. **The expiry straddle is cheap in rupees and needs a small move.** A 0-DTE ATM straddle costs ₹126-145 (0.55-0.64% of spot); 4-6 DTE costs ₹286-385 (1.26-1.71%). On a per-rupee basis the 0-DTE option is the *better instrument*: it needs a 0.40% spot move to break even at ITM 50 vs 0.66-0.98% on 4-6 DTE, and it converts spot into premium at **₹0.91-1.28 per point vs ₹0.51-0.91**.
2. **…and it is expensive in vol and dies by the close.** Median entry IV on the 0-DTE trades is **36.7** vs **14.7** on the 4-6 DTE trades — you are paying 2.5× the vol for the cheap premium. An ATM CE held from the recording start to mid-session loses a median **−73%** on 0-DTE (n=2) against **+17%** on 4-6 DTE (n=6). The fixed-strike straddle on 10-27 bled 145 → 152 → 103 → 153 → 61 across the day and closed at **−58%** on a 47-pt spot move; on 10-19 the same construct *gained* 68% because a 210-pt move paid for the theta. That is the whole trade: on expiry you are long gamma against the clock, and the clock wins unless the move arrives **today**.
3. **Theta shows up as a stop that fires without spot moving against you.** The 12:43 CE on 10-27 lost 15.6% of premium while spot fell only 27 pts — delta plus decay, not a directional stop. On 4-6 DTE the same 27-pt adverse move is ≈8% of a ₹170 premium at delta 0.5 (estimate, not measured), and the position still has four days to recover.
4. **Gamma shows up as the exit shape.** The 0-DTE exits carry only **21-43% time value** (57-79% intrinsic), the 4-6 DTE winners **33-53% time value**. A 0-DTE premium at the bell is worth its intrinsic or nothing, so there is no "give it a day" recovery — the position must be right and out before 15:00.
5. **The tape's late-day 0-DTE IV prints are garbage.** 10-19 shows ATM CE IV 28.4 → **150.4** and 10-27 shows 32.0 → **72.8** into the close. That is the ATM-IV artifact of a premium going to ₹0.10, not a real vol event. Never feed those into an IV filter (`iv:"none"` in the current config is why this book is unaffected; a future IV gate must exclude the last hour on expiry).

## 8. Caveats (read before quoting any number here)

- **n = 5 trades on 2 sessions.** There are only 3 expiry days in a 13-session tape and one of them (10-13) has no chain. Everything in §4 is in-sample, on the same tape the current config was tuned on. It is a sensitivity study, not a validation.
- **One trade is 1.4× the book's net.** The 14:37 CE (10-27) is +₹1,942 of a +₹1,197 total. Leave-one-out: −₹746. Any "best 0-DTE variant" claim is a claim about *that trade*.
- **No morning tape on the 0-DTE days** (10:33 and 10:04 starts). The 0-DTE sample has never seen an opening-range break, so the trade count is structurally understated and the per-session figures are not comparable to full-day 4-6 DTE sessions.
- **The same-bar opposite-break artifact** costs both books ~₹50-100 per occurrence and fires on 40% of 0-DTE trades. It is engine behaviour (the opposite-wall test is evaluated on the fill bar), not a strategy choice. A re-entry cooldown / next-bar-only opposite check would clean up both books; it would help 0-DTE slightly more, since 0-DTE has more breaks per hour.
- **Stops are premium stops, not structural ones.** The playbook (rule 6) wants a structural stop with a 0.5×ATR noise floor; `batch.run` implements `entry × (1 − stop)`. On 0-DTE that is ~0.060% of spot (≈1 ATR of 1-min Nifty), so the 10% variant is already at the noise floor — a 5% stop would be pure noise, and it was not tested for that reason.
- **Costs assume a full round trip at the ₹30/order cap.** On a ₹91 premium × 65 = ₹5,915 turnover the 2.5%-of-turnover rule (₹148) does not bind, so ₹30/order applies — correct for 1 lot. At 5 lots the per-lot cost falls and the 0-DTE cost drag would drop from 26% toward ~10%; the ranking of variants would not change, but the 0-DTE-vs-4-6 gap would narrow.
- **Fills are the next bar's mid-ish LTP from the tape**, not a book walk. On expiry the top-of-book is thinner; a 1-lot fill is realistic, a 20-lot fill is not.
- **No market-impact, no slippage beyond the tape print, no partial-fill modelling.**
- **Expiry-day gamma into the close is not modelled beyond the tape print.** `batch.px` reads the recorded LTP, so an option that went from 0.10 to 0.05 is captured correctly — but a 15:29 print on an expiring option is not something you can actually get filled on in size.

## 9. What I would do next

1. **Record three full expiry days** (09:15 start, chain every minute, no token gaps) before believing anything here. The current 0-DTE sample has never seen an open.
2. **Do not add 0-DTE to the book at parity.** If it is papered at all: `stop 10% + hold 30`, **half size**, ITM 50, 15:00 flat, and only on sessions where the tape is complete.
3. **Test 1-DTE properly.** 10-26 (+₹8,056, 0.98% breakeven, 222 premium, 20-min hold) is the shape the wall book actually wants: fat premium, one day of theta, room for a runner. A 0-DTE/1-DTE/4-6 split with 5+ sessions each is the real question.
4. **Fix the same-bar opposite exit** (next-bar-only, or a 3-min re-entry cooldown) — it is worth ~₹557 of friction on 14 trades and it pollutes every comparison in this report.
5. **Never put an IV gate on the last hour of an expiry tape** — the ATM-IV artifact (§7.5) would read as a 150-vol panic.

*Generated from `scripts/wall_replay/batch.py` + `options_paper/costs.py` on the 2026-10-13 → 10-30 tape. Engine parity checks (ITM offset, EOD shim) documented in §2; no repo code was modified.*
