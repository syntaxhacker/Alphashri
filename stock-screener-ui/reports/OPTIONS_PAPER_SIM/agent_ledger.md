# Agent options ledger (append-only) — what worked, what didn't

## 2026-10-19 (Mon) — 0-DTE weekly expiry (Tue holiday → preponed to Monday)

**Regime:** range / pin at max pain 22,850–22,900; RV ~14 vs IV ~33 → a
**sell-premium** day. Tape from 10:33 only (no broker token before); 104 strikes/min.

| group | n | win% | net ₹ | costs ₹ |
|---|---|---|---|---|
| nifty_iv_delta (coded) | 6 | 83% | **+3,006** | 329 |
| nifty_momentum (coded) | 1 | 100% | **+2,590** | 62 |
| **agent_discretionary (mine)** | 10 | 30% | **+503** | 550 |
| nifty_spot_scalp (coded) | 13 | 38% | +24 | 717 |
| nifty_open_straddle (coded) | 1 | 0% | −684 | 112 |
| **TOTAL** | 32 | | **+5,386** | 1,823 |

**Artifact removed:** trade id 3129 was deleted from the DB on 2026-10-20 (backup taken first); the totals below now reconcile with raw queries.

### What worked
- **Selling premium in the range** — my short 22,850 straddle: **+₹2,736**
  (1-lot +419, 2-lot +2,317) from theta + IV crush (ATM theta −₹400 → −₹630/day).
- **Coded `nifty_iv_delta`** (ATM, entered when IV was cheap) **+₹3,006 at 83% win** —
  it entered *early* and let the move pay.
- **Partial profit-taking** on the 1-lot before the upside push.

### What failed (all mine)
- **Buying after the move** — four PE chases at/near the day low: −406 / −167 / −175 / −329 / −339 / −607 = **−₹2,023**.
- **OTM on 0-DTE** (22,850 PE): pure theta trap.
- **Tight premium-% stops get wicked** — my CE was stopped at 22.95 on a wick, then recovered to 26.85.
- **Counter-trend CE into a triple-rejected cap** — 22,900 rejected at 13:42, 14:06, 14:57 → my CE cost −221.
- **No trailing stop** on coded `iv_delta`/`momentum` — a +₹2.3k open P&L round-tripped to +₹0.6k (fixed today: 25% trail).

### Rules carried forward
1. **Regime first.** Trend/expansion → *buy* at the START (5m ≥20, expanding, outside the avg band). Quiet/pin → *sell* premium.
2. **Never OTM on 0-DTE. ATM only.**
3. **Never enter after a >40 pt / 10-min move** (extended). No chasing.
4. **Structural stop** (spot through the avg line / range edge), not a tight premium %.
5. **Trailing stop on every winner.**
6. **Cut before 15:10** (FORCE_EXIT). Continuous close 15:15; CAS 15:15–15:30.
7. VWAP is **not** in the feed (no index volume) → use the 30-min TWAP as the proxy.

### Tooling / process learnings (2026-10-20)
- **Index charts need our own candles.** Upstox returns no intraday rows for
  `NSE_INDEX|NIFTY`, so an option trade's chart was empty. `/api/paper/chart`
  now builds NIFTY candles from the snapshot log (true 1-min OHLC) with the
  light tape as fallback, and accepts `trade_id` so the selected option trade's
  entry/exit markers render on the underlying chart.
- **Data-driven books, not a second login.** The history Source filter now
  derives All/Equity/Options (+Futures/Commodities) from each trade's `source`
  (`options_paper*`, `futures_paper*`, …), so a new asset class appears with no
  UI change. A separate user could not log in (`.local` email) and hid the book.
- **Partial profit + re-sell is one idea, not two trades.** On the short
  straddle I took 1 of 3 lots off at +₹419, then re-sold the remaining 2 into
  strength and covered at +₹2,317. Booking the partial de-risks the position;
  re-selling only works if the range/IV still justify it — otherwise the partial
  *is* the trade.
- **Record the artifact, then delete it.** The mis-marked straddle (3129) was
  kept as a visible note until the code fix was verified, then deleted from the
  DB with a backup. Don't silently patch history, and don't carry a phantom loss
  in the stats either.

### Weekly / monthly roll-up (append one line per session)
| date | regime | net | best | worst | note |
|---|---|---|---|---|---|
| 2026-10-19 | range/sell-premium (0-DTE) | **+5,386** | short straddle +2,736 | PE chases −2,023 | first full day; buying lost, selling won |

- **Replay gaps are missed ticks, not missing strategy.** The 09:15–15:29
  recorder is a 60 s poll with a 55 s cap and *never* backfills, so one stalled
  chain fetch (or a blocked event loop) drops that minute for good. 19 Oct lost
  78 minutes before the token arrived at 10:33 plus 59 one-to-two-minute holes.
  Every skipped minute now appends `{"t","reason"}` to
  `experiments/data/nifty_tape/<date>.gaps.jsonl`, and `/nifty/replay` returns
  `gap_reasons`, which the report's replay bar renders as
  "chain fetch failed ×41 · tick timed out ×12". `start.sh` truncates the API log
  on every start, so this journal — not the log — is the durable record.

## Open items — 2026-10-21 (mid-session)
See `2026-10-21_session_handoff.md` (same folder) for the post-close fix list:
point-based trails, gap trail, opening-drive entry veto, correlated-direction
cap, and trailing in the discretionary ledger. Do not edit strategy code
before 15:30.

## Mistakes — 2026-10-21 (written mid-session, at user request)

1. **Bought the top of the opening drive.** LONG CE 23100 @ 182.2 at 09:40,
   spot 23,115 vs day high 23,117. The 10-min chase filter passed (the drive
   started at 09:15) but the 30-min displacement was +130 pts and the entry was
   the last tick of the move. **−₹2,119.**
   *Fix:* chase veto on **10-min and 30-min** displacement; enter on a
   pullback/retest, never on a new high into a level.

2. **Bought the exact session low.** LONG PE 22950 @ 170.4 on the first tick
   through 22,924 (10:20), no retest, stop 20 pts away. Chopped 13 min and
   stopped on the reclaim at 153.45. **−₹1,173.**
   *Fix:* a level break needs a 1-min close beyond it **plus** a retest that
   holds; never market-buy the first print through.

3. **Put the stop inside the path to the thesis level.** SHORT CE 23100 @ 119.4
   at 10:45, spot 22,967, stop 155 (≈ spot 23,055), target the 23,100 supply.
   The stop would fire ~45 pts *before* the level could reject. Exited 122.6
   for **−₹274** as soon as the 1-min structure was read.
   *Fix:* the stop must sit **beyond** the level being faded (spot > 23,140),
   or do not take the trade until the level is actually tested.

4. **Did not read the full 1-min run before entering.** The session was:
   double top 23,115/23,117 (09:36/09:40) → fade to 22,930.65 (10:14) → higher
   lows 22,930 → 22,940 → 22,946 → 22,961 → 22,967 under a flat 22,991/22,993
   top = **ascending triangle into 23,000**. The short call was fighting a
   bullish coil. (23,100–23,117 has **not** been traded since 09:44 —
   unmitigated supply; 23,000 was traded above for 48 min and is the pivot.)
   *Fix:* mandatory pre-entry structure read: session H/L, swing sequence,
   mitigation status, triangle/channel, VWAP/TWAP, measured move.

5. **Overtraded the chop.** 4 discretionary entries before 11:00 in a 70-pt
   range: −2,119, +1,796, −1,173, −274 = **−₹1,770**. The only winner was taken
   on a trigger with a pre-defined invalidation.
   *Fix:* max 2 discretionary entries/session unless a new structural break; no
   re-entry within 15 min of a stop; require checker `SETUP ≠ WAIT`.

6. **Sold premium with no vol edge.** 23,100 CE at IV 13.9 while RV 14.9 >
   IV 14.1; 6 DTE theta −13/day ≈ ₹850/day, ~2.2 pts over a 4-h hold. The P&L
   had to come from delta, and the level was 133 pts away.
   *Fix:* intraday sales only (a) **at** the level with a stop beyond it, or
   (b) when IV > RV by ≥2 vol pts. Never sell just to "use both sides".

7. **Trusted a mis-scaled report.** Delta positioning printed BULLISH with
   negative state/flow and a 65× inflated Cr split; the GEX block still carries
   the same 65× inflation. Units sanity check: `OI × lot × spot / 1e7` vs the
   `walls` block — if it is off by 65, stop and fix the report first.

8. **Fill honesty vs tape lag.** The tape mark lags the live chain by up to
   60 s; exits were booked at the live bid/ask via `--premium`, which is
   correct. Keep it, and log both the tape mark and the live fill so slippage
   is measurable.

### Rule of the day
*No entry without a structure read and a stop that lives beyond the level.
Chop is a position too.*

### Addendum 11:10 — the selling-side trade (after the mistakes)
**SHORT STRANGLE** 22,700 PE @ 64.5 + 23,300 CE @ 55.2 = 119.7 credit
(₹7,780 on 65), spot 22,972. Breakevens 22,580 / 23,420; stops 88 / 75
(spot ≈ 22,755 / 23,245).

Why this is *not* mistake #6: the strikes are 1.5% / 1.4% OTM (not ATM), the
edge is the **23,000 pin** (13.2M CE + 10.6M PE, max pain 23,000, long gamma),
and the stops sit **beyond the range**, not between the entry and the level.
A 200-pt range break still does not reach either short strike.

Managed by `scripts/agent_desk_manager.py`: 10 s poll, package TP +₹1,200,
package cut −₹1,600, cover CE if spot ≥ 23,220, cover PE if spot ≤ 22,780,
flatten all at 15:10. Entries stay discretionary; exits are mechanical.

**Lesson:** "don't sell" was the wrong conclusion from the morning. The right
conclusion was "sell the *range* with the stops outside it", not "sell a single
strike 133 pts below the level with the stop inside the path."

### Outcome 11:23 — the range broke, the strangle still worked
Spot lost the 22,922 low and ran to 22,890 (5m −42, 10m −55). The **PE leg
stopped at 88.8 → −₹1,637**; the **CE leg is +₹852** and still open. The
asymmetric stop is the point: one leg pays for the other, and the winner is
allowed to run. Net package ≈ −₹785 at the stop, versus −₹2,600+ if both legs
had been left naked with no stop.

Two process notes:
- The stop was **beyond the 22,700 support** (88 ≈ spot 22,755), so the
  breakdown had to clear the level before paying the loss — exactly mistake
  #3's fix applied correctly.
- RSI 28.6 at the low + the 22,700 breakdown-fuel level mean **no short put
  re-add**: the gamma map says a move through 22,700 accelerates, so selling
  below it is the wrong side of the fuel. The CE short is the residual.

### Why the coded book lost (11:35) — and the profit-protection fix

**Accounting first.** The checker's `realized` is **all** `options_paper_agent`
trades, not just the coded strategies. Split:

| book | n | W | L | net |
|---|---|---|---|---|
| coded | 10 | 5 | 5 | **−₹3,887** |
| me | 5 | 1 | 4 | **−₹3,407** |
| total | 15 | 6 | 9 | **−₹7,294** |

**Diagnosis (10 coded trades, 8 `TIME`, 2 `SL`):**
1. **Payoff < win rate.** Avg win +₹1,241, avg loss −₹2,018 → 0.62 payoff at
   50% hit rate → negative expectancy before costs.
2. **Two entries, one risk.** The 09:32 / 09:33 longs were the same opening-drive
   bet; both 25% premium stops hit at 10:06 (−₹2,674, −₹3,398) — 156% of the
   coded loss. No correlated-direction cap.
3. **`TIME` is the losing exit.** 8 of 10 exits were `TIME` at 15 min. The clock
   closed +₹2,013 and +₹1,753 (both below their peaks) and held −₹1,251 / −₹671
   losers to the same clock.
4. **The old trail could sit below entry.** 20% off a +3% peak = a stop at
   −17%. It protected only big runners and could turn a small winner into a
   full loss.
5. **Costs:** ~₹70 round trip × 10 = ₹700 = 18% of the gross loss. At a 0.62
   payoff that is the difference between flat and negative.
6. **Long premium in a chop:** 10:40 lost −₹671 with spot −0.11%/5m — theta/IV,
   not direction.

**Fix shipped (59 tests green, 1 skipped).** `be_trigger_pct=0.08` + `trail_pct`
ratchet in `options_paper/strategies.py`: once the best print is +8%, the stop
lifts to **breakeven-after-costs** (`break_even_move_points`), then trails 20%
off the best print — monotonic, never below breakeven. Same ratchet in
`options_paper/manual.py` (persisted `best`/`be_trigger`/`trail_pct`) and in
`scripts/agent_desk_manager.py` on a 10 s cadence.

**Live proof:** short CE 23,300 (entry 55.20) printed 37.70 → the manager
ratcheted the stop **75 → 45.24**; ~₹648 locked and the position is still open.

**Still open (entry side, next patch):** opening-drive veto (no entries into the
09:30–09:45 impulse), correlated-direction cap (max 1 long-premium leg per
direction), and a TIME policy that only clocks flat/negative trades.

**Deployment note:** the coded live runner still holds the old code. Restarting
it mid-session would replay today's tape with the new exits and book hypothetical
entries that never happened (dedupe is by `strategy|symbol|entry_time`, so new
entry times get booked). The fix therefore goes live **after the close**;
today's coded P&L stands as booked.

### Entry gates (11:45) — counterfactual on today's tape

Three more gates shipped, all tested (63 passed, 1 skipped), **activation deferred
to the post-close restart** (same replay-backfill reason):

1. **`TIME` only clocks trades that never armed.** Once `best_fav >= 8%`, the
   ratchet owns the exit; the 15-min clock no longer cuts winners.
2. **Opening-drive veto** (`open_veto_min=20` on `nifty_spot_scalp`): no entries
   before 09:35. The 09:32/09:33 pair was the opening-drive top.
3. **Correlated cap** (`live.cap_correlated`, max **2** concurrent long legs per
   side, applied at portfolio level before booking).
4. **30-min trend filter** on the scalp: no CE long below the 30-min mean, no PE
   long above it (the 11:05 bounce-buy was the last counter-trend loss).

**Dry-run of today's tape with the new rules** (`--dry-run`, nothing booked):

| book | trades | net |
|---|---|---|
| as booked (old code) | 11 | **−₹6,419** |
| new exits only | 9 | +₹791 |
| + correlated cap | 7 | **+₹3,934** |

The swing is not from better entries — it is from the **09:32 CE no longer
dying at −₹3,398**. It exits at breakeven (09:46, −₹69), which frees the
strategy to re-enter the **09:51 PE at 119.30 → 199.65 (+₹5,147, TP)** — a trade
the old book could not take because it was stuck in the loser until 10:06.

Remaining leak in the counterfactual: the 11:05 CE long (−₹2,455). The 30-min
mean was still below spot at that minute, so the trend filter did not catch it;
it is a candidate for an EMA-stack filter, not another one-day patch.

Tape: spot 22,829 (new low), fade −0.82% from open, led by BAJFINANCE −3.8%,
AXISBANK −2.1%, ETERNAL −3.4%, KOTAK −1.8%. CE 23,300 short 36.0 → **+₹1,248**;
trail stop now ~43.2.

### 11:44 — aggressive put starter + the 90-second mistake

- **Rule break:** slept 90 s while a position was live. The desk rule is **≤15 s**
  between polls. The 10 s manager kept running, but the agent stalled. Corrected:
  every check is now spot-first and time-boxed.
- Added **LONG PE 22,700 @ 119.85**, stop **92**, target **230**, tag
  `breakdown-fuel`. One lot only: at the moment of the check spot was 22,830
  with the session low 22,821 — not a freefall, so this is a starter, not the
  full breakdown add. Add the second lot **only on a clean break of 22,800**.
- Existing **short CE 23,300** (entry 55.20) at 36.40, ratcheted stop 42.42 →
  **+₹1,222** locked-ish.
- Book now short-delta both ways: CE short + PE long. A bounce to 22,890 stops
  the CE (+₹780) and marks the PE down (~−₹1,800); a flush through 22,700 pays
  both. That is the intended asymmetry.

### 12:15 — hourly news check

Drivers confirmed by the wires: **banks + crude**. Axis Bank −4.19% (Q2 miss),
HDFC Bank −2.3%, ICICI −1.1%; **Bajaj Finance** −3% on Q2 asset quality
(GNPA 1.06% vs 0.96%) and a margin-compression warning tied to the RBI repo
hike. Brent ~$108 keeps the import-bill/inflation overhang. VIX 15.5 (+10%).
That is consistent with the tape: private banks lead the fade, and the
22,700–22,500 gamma fuel is the downside target.

### 12:16 — puts running; stops raised

Spot 22,765 (new low; 22,700 is 65 pts away). PE 22,700 at 137.7.
- Lot 1 (122.05): **+₹1,017**, stop **130** (locks ~₹517).
- Lot 2 (126.75): **+₹712**, stop **131** (locks ~₹276).
- Combined open **+₹1,729**; all-in now ≈ **−₹3,816** (from −₹7,400).
The manager's 20%-of-premium trail only overtakes breakeven above ~154, so the
hard stops were raised manually to stop a 5% pullback from round-tripping the
open profit. Next: 22,700 test; a break targets 22,500 (GEX fuel).

### 12:30 — level map, OI read, and the rule that saved the trade

**Levels (top-down):**
- Gamma flip **23,250** (short gamma below → moves amplify).
- Daily pivot **PP 22,969.73** = HTF bull/bear line; R1 23,094, R2 23,300.
- Max pain 22,900; call walls **23,000 (16.3M, +6.67M today)** and 23,200.
- Session swing: S1 **22,764**, S2 **22,639**, S3 **22,434**.
- Downside: session low 22,703 (tested 3×), then **22,500 (GEX fuel + put OI
  9.35M)**, then 22,000 (put wall 9.70M).

**OI change — who is positioned where:**
- Every CE strike is **Short Buildup** (writers): 23,000 +6.67M, 23,200 +4.39M,
  22,900 +3.07M, 23,300 +2.37M.
- Every PE strike is **Long Buildup** (buyers): 22,700 +1.75M, 22,500 +1.36M.
- **Lesson: rising put OI is NOT support when it is Long Buildup.** It is
  protection demand. Only put *writing* (SB) is a gamma floor. Today's 22,700
  is a price level, not a wall.

**Trade management that worked:**
- With IV/RV **1.19–1.21** (rich) and the 22,700 level directly ahead, sold
  **half** the long puts at **157.15 → +₹2,211** instead of holding full size.
- Remaining lot (126.75) trailed to **+₹1,889**, stop **152** (locks ~₹1,641).
- Realised today **−₹1,318** (manual +₹777 / coded −₹2,095); open +₹1,889 →
  **all-in +₹571**, from −₹7,400 at noon.

**Tooling:** `scripts/desk_check.py` is now the one-command desk check (spot,
IV/RV, skew, GEX levels, strike ladder, breadth, positions, P&L split).
`agent_options_check.py` stays for the deeper greeks/SETUP view.

### 12:36 — "are we missing the reversal?" No: the bounce failed

The 22,703 low bounced to **22,776** and stalled **below the 30-min mean
(22,794)**. That is a failed reclaim, not a reversal. A reversal needs a close
above 22,794, then 22,900 (max pain) and 22,970 (PP); until then the trend is
still down (price below EMA20 22,775 / EMA50 22,815).

Trade: **short CE 23,000 @ 84.60**, stop 105, target 55 — the 23,000 call wall
has **+6.67M OI added today** (Short Buildup) and IV is 1.17× RV. If spot closes
above 22,794 and holds, cut the CE and flip; the stop is 105 (spot ~22,870).

### 12:45 — why the fall (news, not just technicals)

Macro, in order of impact:
1. **Oil shock**: Brent came within a whisker of **$112** (5-month high; Red Sea
   shipping + Saudi infrastructure risk). India imports ~90% of crude.
2. **Rates**: Sept CPI **5.54%**, heading above the RBI band; the 10y yield at
   **7.44%** (highest since Mar-2023). The RBI hiked this month and moved to
   **"calibrated tightening"**; **policy minutes after the close today**; swaps
   price ~100 bp of hikes in 12 months (50 bp by December).
3. **Banks/earnings**: Axis and HDFC Q2 misses, **Bajaj Finance −3.2%** on
   margin/asset-quality warning; private banks lead the fade.
4. **Flows**: FIIs sold ₹1,148 cr on 19 Oct (DII bought ~₹3,200 cr);
   **Jio Platforms IPO** (India's largest) absorbed liquidity — subscribed in
   100 minutes.
5. Technicals: the 23,000 call wall (+6.67M OI) capped the open; 22,800 is the
   street's key support, with 22,550–22,750 the break zone (matches our
   S1 22,764 / 22,700 / fuel 22,500).

RBI minutes after the close = overnight event risk; desk is flat by 15:10.

### 12:50 — report UI fixes (subagents, free DeepSeek)

- **GRES/GFUEL missing on the chart — fixed.** Root cause: GEX levels were
  deduped against the walls/pivots within 25 pts (`GRES 23,000` == call wall,
  `GFUEL 22,500` == put wall, `FLIP 23,300` == R2), so all three were dropped,
  while the legend still listed them. Plus 22,500 sat below the autoscale.
  Fix: merge tags on collision (`CW 23000 · GRES`, `PW 22500 · GFUEL↓`,
  `R2 23,300 · FLIP`), legend hides absent levels, GEX lines participate in
  autoscale. Screenshot `/tmp/opencode/nifty-gex-overlay-final.png`.
- **Coil gauge added** (`NiftyCoilGauge`): COIL / NORMAL / EXPANDING from
  `range_pts / baseline`, with RV/IV context, next to the verdict strip.
- **One-command desk check** (`scripts/desk_check.py`): spot, IV/RV, skew, GEX
  flip/resist/fuel, strike ladder, breadth, positions, P&L split. 31 tests.

Desk: short CE 23,000 @84.60, mark ~83.5, +₹72; spot 22,744 still capped below
the 22,794 mean. Range 22,700–22,776; the break either way is the next trade.

### 13:12 — rejection trade booked, flat into the 22,700 test

Short CE 23,000 @84.60 → **75.70, +₹518** (+12.5%). Took it into the **fourth**
test of 22,700 rather than holding for 70: the level has held all afternoon
(22,703/22,716/22,714/22,703) and a bounce would give the gain back. Realised
today **−₹969**; flat, no open positions.

Next: a **1-min close below 22,690** → buy the 22,700 PE (stop ~145, target
200–230, 22,500 fuel). If 22,700 holds and price rejects 22,780–22,800 again,
re-sell the 23,000 CE. No chasing into the level.

### 13:46 — the break fired; PE on

Background watcher (`scripts/watch_levels.py`, Upstox WS + REST fallback) returned
**`break_pe` at 22,691.7** (1-min close below 22,690). Bought **PE 22,700
@173.30**, stop **155** (reclaim of ~22,715), target **240** (22,500 fuel).
Short CE 23,000 @70.45 → **69.0 (+₹94)**, stop 95.

New watcher: **above 22,715 → break_failed** (cut the PE), **below 22,650 →
flush** (fuel). Both stops are also enforced by the 60s loop.

Lesson: the pre-trigger at 95% (2-pt buffer) fired ~2s before the exact level,
so the PE fill (173.3) was still near the level. The WS dropped to REST after
the 20s window, but the 1s REST cadence caught the break — the fallback works.


### 13:58 — OI killed the break; PE cut

Active chain read (not the watcher): spot reclaimed **22,700** (22,703.75),
**22,700 CE +3.57M** (a new call wall right at the level), 22,800 CE +5.40M,
and a **−670K put unwind at 13:48** as price bounced. The break was false.
Cut the **PE 22,700 at 160.90 → −₹878** before the 155 stop (saved ~₹330).

Remaining: **short CE 23,000 @70.45 → 71.10 (−₹42)**, stop 95, target 52 — the
range/pin trade is still the right one (CE writers +94.16M vs PE buyers +35.16M).
Realised today **−₹4,977** (coded −₹6,784 is the drag; manual +₹1,807).

Rule added to the playbook: the background watcher is for **sideways/flat**;
with a position on and price moving, read the chain/OI/bursts every 2–5 min.

### 13:46 — MISTAKE: bought a 2-point "break" at a five-times-defended level

**What I did:** the watcher fired `break_pe` at **22,691.7** — a live tick 2 pts
below 22,690, **not a 1-min close** — and I bought **PE 22,700 @173.30**.
Ten minutes later spot reclaimed 22,700; the **22,700 CE OI was +3.57M** (a new
call wall right at the level) and a **−670K put unwind** printed at 13:48.
I cut the PE at **160.90 → −₹878**.

**Root causes (honest):**
1. **The watcher fires on ticks, not bar closes.** The plan said "1-min close
   below 22,690"; 22,691.7 is a pierce, not a close. That is a tool/logic gap.
2. **The 95% pre-trigger + 2-pt buffer is too eager at a level tested 5×.** It
   fires on noise precisely where a fake break is most likely.
3. **I did not read the OI at the moment of entry.** The 22,700 CE was already
   adding (writers defending the level) — that is the tell for a failed break.
   I checked OI *after* the position was on, not before.
4. **Communication contradiction:** I told the user "no, don't chase" while
   holding the same PE at 173.30. The honest answer was "same trade, same risk"
   — the prices were within 1 pt.

**Rules added (and now enforced):**
- A break entry requires a **1-min bar close** beyond the level, not a tick.
- At a level tested **≥3×**, require a **decisive break** (≥10 pts beyond, or a
  failed retest) — a 2-pt pierce is noise.
- **Check the OI wall at the level before entering a break:** if the CE side is
  adding at/below the level (SB), expect the break to fail.
- The watcher is a **tripwire** for sideways tape; for break entries use
  `--require-close` (to be added) and still read the chain at the level.
- Never give advice that contradicts the desk's own position; state the
  exposure and the same stop/target.

### 14:12 — MISTAKE: cut the PE too early against an intact HTF trend

**What I did:** cut the PE at **160.90** (spot 22,703) on a 14-pt bounce and the
22,700 call wall. Ten minutes later spot is 22,689 and the same PE is **172.5**
— holding would be **−₹124**, so the cut **cost ~₹754**.

**HTF (the part I under-weighted):**
- 1h bars: 23,026 → 22,951 → 22,812 → 22,767 → 22,699 → 22,685 — **lower
  highs and lower lows on every bar**, no reversal.
- 15m: lower highs 22,776 → 22,773 → 22,769 → 22,740 → 22,731 → 22,713.
- The 14:00 bar is an inside bar at the 22,677 session low.

**Rule added:** when the **HTF trend is intact**, do not fully cut a trend
position on a single intraday reclaim of a level. **Reduce** (half) or widen
the stop; a **full cut only on an HTF break** (a 1h close above 22,800/22,850
for shorts). The tick-break entry was the original mistake; the full cut turned
it into a second one.

**Re-entry plan:** wait for a **1-min close below 22,677** (session low), then
buy the 22,700 PE (or 22,650 for more convexity), stop ~165, target 220–240.
The short CE 23,000 (+₹390) stays — same thesis, and it is the leg that paid.


### 14:30 — the PE break had price but not enough level quality

At the 14:19 entry the break bar did drop ~10 pts (22,686 → 22,675.9), so there
was speed on the bar — but the level had been tested **7×**, the close was only
**1 pt** beyond it, and there was no volume/range-expansion confirmation. The
tape then stalled (5m +5, range x0.7) and the PE went flat (−₹133).

Rule sharpened: a break entry needs **decisive margin (≥10 pts) + speed
(5m range ≥1.2× median or ROC ≥1 ATR) + volume**. At a repeatedly-tested level,
a 1-pt close is a sweep; the CE (short premium) is the correct expression.
The current PE is still valid *if* 22,663 breaks with expansion; otherwise the
162 stop takes it out.

### 14:40 — speed filter evaluated: helps the chop, not the bad levels

SPEED is now live in `desk_check.py` (ATR14 + 5m/15m ROC in ATR + RVOL when
available). Live: `SPEED 5m +12.70 (1.5 ATR) | 15m +2.05 (0.2 ATR) | RVOL n/a |
FAST (no vol)`.

Eval of the 13 closed manual entries (ATR-only, no volume source):

| bucket | n | total | avg |
|---|---|---|---|
| SLOW | 5 | **−₹4,011** | −₹802 |
| NORMAL | 1 | +₹2,211 | +₹2,211 |
| FAST | 6 | +₹1,887 | +₹315 |

Skipping SLOW: **+₹4,098 vs +₹88** (delta +₹4,011). But the two failed PE
breaks (13:46, 14:20) were **FAST** (|ROC| 3.8 / 2.5 ATR) — they lost on **level
quality**, not speed. So the filter is necessary but not sufficient: the full
gate is **HTF + level quality (decisive break) + speed**, and RVOL is still
missing because neither the tape nor the report's intraday candles carry volume.

### 14:39 — PE stopped inside the range (whipsaw)

The long PE 22,700 (entry 174.35, stop **162**) was stopped at **161.35** for
**−₹918** as spot bounced to ~22,700, then fell straight back to 22,680. The
stop was **inside the range's upper boundary** — the exact noise it was meant to
survive.

**Rules:**
- A stop must sit **beyond the range/level**, not inside it. For the PE, that
  was **155** (above 22,715) or a **1-min close above 22,700**, not 162.
- The SPEED line is **signed-blind**: `5m +11.2 (1.3 ATR)` is FAST but *up* —
  adverse for a long PE. The speed filter must be **direction-aware** (ROC sign
  vs position side), not `|ROC|`.
- The CE short survived (+₹478, stop 66) — in a chop, the short-premium leg is
  the one that pays; the break leg needs the break, not a prayer.


### 14:45 — ROOT CAUSE of the PE failures: a pin, not a breakout

- Day high 23,117 (09:36) → low 22,664.95 (14:22).
- **22,700 touched 6× after 12:00** before the PE entries; entries at **94%**
  (13:46) and **98%** (14:20) of the day's range.
- **Max pain 22,900 above**, **22,700 CE +3.9M** (writers at the level), put OI
  at 22,700 is **Long Buildup (buyers/hedges)**, not a writer floor; real put
  wall 22,500.
- The 1-pt closes reclaimed in minutes — liquidity sweeps, not breaks.

**Verdict:** location (late/exhausted) + structure (pin) + trigger quality.
Not "strong support" — the 22,700 is an expiry pin. In a pin, **short premium
(CE) pays; long premium (PE) bleeds**. Rule added to the playbook §2.16.


### 14:49 — the pin reclaimed the break within one bar

14:47 closed **22,650.4** (12.6 pts below 22,663) → bought PE @185.60.
14:48 closed **22,663.25** — back above the level. The pin held the 8th time;
cut the PE at 182.50 for **−₹301**.

**Rule:** at a pin, one close below is a sweep. Require **two consecutive
1-min closes beyond the level** (or a retest from below that fails) before
buying the break. The entry at the spike high (185.6) also showed the cost of
chasing the first close: the premium had already run 15 pts in one bar.

### 14:50 — post-mortem of the 14:47 PE: fast sweep, not a break

**What the tape says at the trigger:**
- 14:47 close 22,650.4; **5m move −35.6 pts (−3.0 ATR)**, **15m −27.6 pts
  (−2.3 ATR)** → the break was **fast**, not slow.
- But it took out the **14:22 session low (22,664.95)** by 14.5 pts and
  **reclaimed to 22,663.25 in the very next bar**.
- The prior bounce (14:22 low → 14:41 22,688) was only **+23 pts** — a weak,
  un-pumped bounce. No trapped positioning, no fuel.

**So the mistake was not “no momentum” — it was:**
1. **I read the desk at 14:42** (SPEED 5m +1.9, 0.2 ATR) and did not re-read at
   the 14:47 trigger. Stale read.
2. **I treated speed as break quality.** A −3 ATR move that *sweeps the session
   low after a weak bounce* is a stop-run, not a trend leg. Speed without a
   level break that holds = liquidity.
3. **I chased the first close’s premium spike** — the PE was 185.6, ~15 pts above
   the pre-break level; even a correct break gave a bad entry (the premium
   mean-reverts after the spike).
4. **No pump = weak hands don’t hold.** The sell-side had no trapped longs to
   fuel a continuation; the break was bought back immediately.

**Rules:**
- Re-read SPEED **at the trigger bar** (not 5 min earlier).
- A session-low sweep after a weak bounce needs **two consecutive closes** +
  a **failed retest from below**; otherwise it’s a sweep.
- **Never buy the first close’s spike premium** — wait for the premium pullback
  or the retest.
- Ask “what is trapped?” before a break: no pump → no fuel → sweep risk.

## EOD — 2026-10-21

**EOD report (new code + exact ₹30/order costs):** 49 settled, **net −₹1,695**
(−26.08 pts), gross +₹2,077, **costs ₹3,772 = 181.6% of gross** — costs ate the
whole move.

| strategy | n | win% | net ₹ |
|---|---|---|---|
| nifty_spot_scalp | 25 | 40% | **+5,744** |
| nifty_open_straddle | 1 | 100% | +801 |
| **agent_discretionary** | 14 | 43% | **+310** |
| nifty_gap | 1 | 0% | −2,096 |
| nifty_iv_delta | 7 | 14% | −3,056 |
| nifty_momentum | 1 | 0% | −3,398 |

**Live-booked (old code, old ₹20 cost model):** −₹8,453 (coded −₹9,563,
manual +₹1,111). The gap is **not** a different day: it is (a) the new exits in
the EOD re-simulation and (b) the corrected costs. On exact charges the manual
book is **+₹310**, not +₹1,111 — ₹800 of the "profit" was under-costed.

**Flags:**
- EOD account block shows `realized_pnl: 0 / equity 2,500,000` while the journal
  net is −₹1,695 — the account is not linked to the journal (data issue).
- Tape spot froze at 22,738.45 from 15:15; the true close was **22,811.35**
  (+73). The EOD's benchmark/prev close may be off.
- n<30 for every strategy — one day is a data point.

**Tomorrow:** reconnect the Upstox token, run `./start.sh` before 09:15, then
`runner run` → `runner eod` after 15:30. Do not promote anything before n≥30.


### 15:45 — CORRECTION: the 15:15–15:28 freeze is the CAS, not a feed bug

You were right. NSE's **Closing Auction Session** (since 3 Aug 2026) stops
continuous F&O-stock trading at **15:15** and has **no continuous matching until
15:30**; the NIFTY index value is **constant** in that window (indicative values
are shown separately), and the official close is the **CAS print** (15:30–15:35).
So 22,738.45 frozen → **22,811.35 official close** is expected CAS behavior.

The wires confirm the early-CAS chaos: the Nifty close jumped **151–200 pts**
during the auction on the first days, distorting weekly settlements; SEBI
reviewed and from **7 Dec 2026** the CAS moves to **15:30–15:40** (index
derivatives to 15:45).

Implication: my "data artifact" call was wrong — it is a **known market-structure
event**. The desk rule stands and is now explicit: **flat by 15:10**, never hold
into the blind auction, and use the CAS close for EOD.

## 2026-10-22 (Thu) — gap-down, failed breakdown, reclaim (IN PROGRESS)

**Regime:** gap −0.82%, spot opened ~22,612, low **22,560.7** (09:35), bounce to
**22,671** (09:51), failure to **22,592** (10:05), reclaim of **22,650** (10:13).
GEX short, ATM IV ~15.4, RV ~21 → IV/RV **0.73x (cheap)**, so buying premium was
the right side; the mistake was *when*, not *what*. Max pain 22,800–23,150.

| group | n | win% | net ₹ | costs ₹ |
|---|---|---|---|---|
| nifty_gap (coded) | 1 | 0% | −212 | 95 |
| nifty_iv_delta (coded) | 1 | 0% | −2,860 | 87 |
| nifty_spot_scalp (coded) | 1 | 100% | **+23** | 98 |
| **agent_discretionary (mine)** | 1 | 0% | **−1,519** | 95 |
| **TOTAL realised** | 4 | 25% | **−4,568** | 375 |

Open at time of writing: **long CE 22,700 @158.30**, stop 140, target 215
(spot 22,670; MTM ≈ flat). Realised manual **−1,519**, coded **−3,049**.

### What worked
- **Stopping the failed 22,650 breakout at 152.70** (stop 153). The level failed
  within 10 minutes; cutting at the structural stop cost −₹1,519, not −₹2,500.
- **Not re-buying the 22,592 breakdown.** The bounce was real; the low held.
- **The reclaim entry, not the spike.** After the stop-out I waited for
  22,650 to be reclaimed *and retested* (22,657), with the 15m flipped +1.7 ATR
  and OI unwinding on both legs (CE −1.49M, PE −0.34M = short covering).

### What failed (all mine)
- **The manual trigger was tick-based, not bar-close-based.** The 09:51 bar
  closed **22,671.3** above the 22,660 trigger, but the 60s pass read the
  *forming* 09:52 bar (22,659.75) and missed it by **0.25 pt**. I then entered
  manually at 174.60. Fix on the desk: confirm on the tape close, never on the
  forming tick — the same rule applies to stops (a spike below is not a break).
- **The "PUT WRITERS IN CONTROL" label contradicted the bearish verdict.**
  `control_verdict()` classified on raw ΔOI alone (put ΔOI +8.39L vs call
  +5.99L → "put_writers", green/bullish) while `positioning.initiated` was
  **−25,074 Cr** (bearish). OI cannot distinguish a put buyer from a put writer;
  today's put build was **buying**. Fixed: the control label is now gated on the
  signed flow (`put_buyers` when puts add with negative flow), and old snapshots
  with no flow show a neutral "OI BUILDING" instead of asserting a writer.
- **Coded `nifty_iv_delta` bought cheap IV into a falling tape and took the
  bounce in the face** (141.6 → 98.95, −₹2,860, SL). Same shape as 10-21:
  "IV is cheap" is not a direction. It needs a level/trigger, not just IV rank.

### Rules carried forward (confirmed today)
1. **A level is only broken on a bar close.** Ticks pierce; closes decide.
2. **A failed breakout is information.** 22,650 failing, then 22,592 holding and
   22,650 reclaiming, is a range resolution *up* — trade the reclaim, not the
   first spike.
3. **OI share is not control.** Writers vs buyers requires premium direction.
4. **IV cheap ≠ buy.** Pair IV with a structural trigger and a stop beyond the
   level.
5. Flat by 15:10; no new entries after 15:00; never hold into the CAS.

### Ops note
Restarted the API at ~10:16 to load the flow-gated control verdict (uvicorn runs
without `--reload` by design). The restart also bounced the order-flow recorder;
tape rows are contiguous across the restart. Trading was not interrupted —
positions are managed by the runner process, not the API.

**Status: day open.** Final P&L, EOD and the 15:30 CAS close to be appended after
flat-by-15:10.

### 11:55 — post-mortem: why the 11:13 CE alert failed and the 11:44 PE alert worked

Both desk alerts had **OI falling on the alerted side** and **premium rising**.
They are the same 2×2 cell (unwind + premium up = "writers covering"), and the
engine scored them identically — but they are opposite trades.

| | 11:13 **BUY CE 22,700** | 11:44 **BUY PE 22,700** |
|---|---|---|
| Spot | 22,779 (**day high**) | 22,688 (**below the pivot**) |
| CE 22,700 ΔOI / Δpremium | −162,500 / **+5.90** | −125,775 / −6.75 |
| PE 22,700 ΔOI / Δpremium | −49,270 / −2.10 | −94,900 / **+6.85** |
| Total ΔOI (CE / PE) | −1.86M / −0.24M | −1.41M / −0.89M |
| Structure | at the high, wall 23,000 above, max pain 22,850 | **2 closes below 22,697** |
| Result | topped 22,780.35 **2 min later**, −160 pts after | −60 pts more, to 22,610 |

**The rule (now §3.1 of the playbook):** an unwind is only a buy when the
underlying has **closed beyond structure in the same direction**. Otherwise it
is fuel *spent* — a liquidity event — and at the extreme of the range it marks
the **end** of the move, not the start. Position in the range flips the sign of
the same OI print.

**Also fixed:** the report's "PUT WRITERS IN CONTROL" label was raw-ΔOI only;
`control_verdict` now takes the signed flow, so a put build with negative flow
prints **PUT BUYERS IN CONTROL** (bearish). Live now: `control: put_buyers`,
`flow_bias −21,351`, `positioning: bearish −21,351` — the two blocks agree.

**My four manual trades today (all mine, all small, all mechanical):**

| time | trade | net | mistake |
|---|---|---|---|
| 09:52 | CE 22,650 @174.6 → 152.7 | −1,519 | entered a tick-pierce reclaim; the trigger was tick-based, not close-based |
| 10:14 | CE 22,700 @158.3 → 181.65 | **+1,420** | right trade, **trail too tight** (20% giveback) — the market kept going to 22,780 |
| 10:33 | CE 22,750 @172.95 → 152.05 | −1,453 | **chased** a +40 pt / 4-min move (own rule: never enter after a >40 pt move) |
| 10:48 | PE 22,700 @149.05 → 126.5 | −1,557 | bought a **failed** break of the 22,700 pivot; the stop sat **inside** the range |

**The three gates (now in the playbook §3):** G1 structure = a named level
closed beyond; G2 fuel = fresh money or a squeeze with fuel left; G3 price =
not already run (>25% in 5 min → wait for the retest). Every one of my four
losses failed a gate; the one winner failed G2 (trail) but was still right.

**Stop placement, restated:** the 10:48 PE stop at 128 premium ≈ spot 22,750 —
**inside** the 22,700–22,780 range, so it was guaranteed to be hit by noise. A
stop must sit **beyond the range**, and in premium terms it must be ≥2× the
premium's own 5-min movement (5m ATR × delta).

### 12:40 — the desk read the walls wrong: a far mega-wall was labelled "put wall"

The panel showed **"put wall 22,000"** while spot was 22,629. The chain says
why that is nonsense:

| strike | put OI | distance |
|---|---|---|
| 22,000 | 11.06M ← labelled "PW" | **−629** |
| 22,500 | 10.59M | −129 |
| 22,600 | 11.04M | −29 |

`top_walls()` ranked the **whole chain** by raw OI with no distance gate, so
the heaviest put OI anywhere won — 629 points below the market, inside the
±750 *display* band but nowhere near an intraday level. The actionable put
support was 22,500/22,600 all morning (and the GEX block, which *does* gate
on distance and magnitude, correctly said "fuel 22,500").

**Fixed:** `walls` now carries the **distance** from spot on every entry, and a
new `walls_near` block holds the heaviest OI within **±300 pts**. The CW/PW
tags and the desk's wall cells use the near set; live now: call wall
**22,800 (+199)** (was 23,000, +399), put wall **22,600 (−9)**.

**Lesson:** a level without its distance is a label, not a level. "Put wall
22,000" reads as "support is at 22,000" when it is 629 points away and the
real support is 129 points away. *Every* level the desk prints — walls, fuel,
flip, pivots — must carry its distance from spot.

**Also fixed (the alert pipeline):**
- The 11:13 alert's **ENTRY 179.25** was 23% below the market (the CE 22,700
  actually traded at 220.30): the plan was priced off a stale chain. The
  alert now shows `LIVE` beside `ENTRY`, flips to **RE-PRICE** past 5% drift,
  and a stale plan never takes the sticky banner.
- Alerts now state the **fuel state** (`FRESH BUYING` / `WRITERS COVERING`),
  the **location** (which level was closed beyond) and the **invalidation**
  (the level that kills the idea) — the WHAT · WHERE · WITH · GUARD grammar.
- A covering burst whose structure contradicts the leg prints **NO TRADE**
  and is marked non-actionable.

### 12:20 — trade log to 12:20 (manual book, all mine)

| time | trade | net | outcome |
|---|---|---|---|
| 09:52 | CE 22,650 @174.6 → 152.7 | −1,519 | tick-pierce reclaim (no close) |
| 10:14 | CE 22,700 @158.3 → 181.65 | **+1,420** | trail too tight (20% giveback) |
| 10:33 | CE 22,750 @172.95 → 152.05 | −1,453 | chased a +40 pt / 4-min move |
| 10:48 | PE 22,700 @149.05 → 126.5 | −1,557 | failed break of 22,700; stop inside the range |

Coded book: 8 trades, **−4,948** (the same failure shapes: gap, iv_delta
twice, spot_scalp, momentum).

### 14:05 — trade log to 14:05 (the pivot whipsaw, both ways)

| time | trade | net | outcome |
|---|---|---|---|
| 13:33 | PE 22,600 @128.05 → 109.15 | **−1,317** | covering squeeze, but the fuel was **spent** |
| 13:58 | CE 22,700 @150.65 → 134.10 | **−1,168** | reclaim of the 22,650 pivot did not hold |

Manual book now **−5,594 (6 trades)**, coded **−4,554 (14)**, all-in **−10,148**.

**What actually killed both:** the 22,650 pivot. Price crossed it four times
today (10:13, 10:33, 11:03, 12:49 up; 13:33 down) and produced exactly one
follow-through (12:49 → 22,752). A level that has been crossed repeatedly is
**no longer a level** — it is the middle of a range, and both of my entries
were fade-bait at it. The desk's own rule already said this (*a level must be
a *named* level, and it must be far enough away to be worth the premium*);
I violated it by treating "22,650" as structure on its 4th retest.

**The PE was also a fuel error, visible in the tape:** put OI at 22,600 fell
10.79M → 10.82M then stopped. The entry thesis was "put writers covering
(OI −400k)"; by entry time that covering had already happened — the premium
paid for a squeeze that was over. **Fuel is not "a squeeze happened", it is
"a squeeze has fuel left."**

**The CE was the mirror image:** call OI at 22,700 did build +132k while
price rose (genuinely fresh money), and that part was right — but the 13:56
bar poke above 22,650 was a single bar, and ten straight bars back below the
pivot said the reclaim had failed. Exiting at 134.10 rather than waiting for
the 118 stop saved ~₹1,000.

**Net rule added to the playbook (§3, G1):** a level that has been crossed
≥3 times in the session is **demoted to a range mid** — it cannot be a G1
structure level, in either direction. Only a fresh close beyond the *edges*
of that range (today: 22,586 / 22,752) or a clean supply/demand shelf
(22,700) counts.

**Tooling bug found and fixed (this one actually cost a trade):**
`scripts/watch_levels.py` loaded the Upstox token **once at startup**. When
the token died at 13:23, its live-confirm step failed on every poll and the
watcher sat there *armed* while the tape closed below 22,650 at 13:33 — it
never fired. The watcher now re-reads the token every poll (`_fresh_token`)
and retries the confirm on failure. Lesson: an "armed" watcher is only armed
if its confirm path can still see the market.

### 14:45 — a trade correctly DECLINED (the 22,702 break)

The watcher fired: **bar close 22,704.4 at 14:44:52**, through the 22,702
supply shelf. G1 passed. Two gates failed and the desk stood down:

| gate | evidence | verdict |
|---|---|---|
| G1 structure | close 22,704.4 > 22,702 shelf | **pass** |
| G2 fuel | CE OI **−77k (22,700) / −114k (22,750) / −97k (22,800)** while premium rose | **fail — 100% covering, zero fresh money** |
| G3 price | CE 22,700 +12.8% in 2.4 min (~>25%/5min) | **fail — chase** |

The "+252k fresh call buyers" at 22,750 seen at 14:43 **reversed to −114k**
within two minutes. That reversal is the tell: in a real accumulation leg the
OI keeps building as price climbs; here every strike unwound while the premium
rose, which is exactly the 11:13 signature — except 80 points further along.

What the tape *did* say (and why the decline was not free): GEX went
**13.6 → 45.0 short**, 5-min range **4.9× median**, RSI **72.7**, and the near
resistance migrated 22,800 → **23,000 (17.3M, +296)** because the 22,800 pool
was covered. So the squeeze was mechanically real — but it had already paid,
and the entry would have been at 178 on a 135 base with 13 minutes to the
15:00 cutoff and a 15:10 flatten. **A squeeze is a move to observe, not to
buy at the end of.**

**Desk closed flat.** Manual **−5,594 (6)** · coded **−5,227 (15)** · all-in
**−10,821**. No position carries into the 15:15–15:30 CAS.

**Outcome of the decline (14:52):** spot 22,706 → **22,644.75**; the CE 22,700
went **178.95 → 144.05 (−19.5%)**, ≈ **₹2,268 saved** on 65 lots. The covering
squeeze died the moment the last writer was done buying back — the premium
gave back the entire extension inside seven minutes. Standing down was the
trade.

**Two tooling lessons from the same window:**
- **A 401 must be retried, never read as "token dead".** Under concurrent load
  (several agents running smoke tests against the shared Upstox client) the
  chain endpoint returned 401 on a token that answered 200 seconds later; a
  raw probe was 6/6 ok. The tape's new retry absorbs this. The 13:23 death may
  have been the same flap rather than a missing row.
- **`fuel_state(building, premium_change)` takes a `bool`.** Passing a raw OI
  delta is always truthy and labels *everything* "fresh". It now raises
  `TypeError` instead of silently printing FRESH BUYING on a covering squeeze.

### 15:31 — EOD, 2026-10-22

Flat into the CAS. **CAS close 22,687.65** (index print frozen 15:15–15:30 by
design; the official close is the auction print).

| book | trades | win% | net ₹ | gross ₹ | costs ₹ |
|---|---|---|---|---|---|
| manual (agent_discretionary) | 6 | 17% | **−5,594** | −5,034 | 560 |
| coded (gap/iv_delta/scalp) | 15 | 40% | **−5,228** | −3,832 | 1,396 |
| **total** | **21** | — | **−10,821** | −8,866 | **1,955** |

Journal and DB reconcile exactly (21 trades). Costs were **₹1,955**, i.e.
**₹93/trade** — as a premium buyer that is the bar every signal must clear
before it is worth taking, and today the manual book's 6 trades paid ₹560 of
it for a 17% hit rate.

**The day in one line:** the desk read the market correctly (near walls,
covering vs fresh fuel, the 22,650 fade) and still lost, because it took
three entries at a level the tape had already invalidated — then correctly
declined the two setups that would have lost more.

**What is now enforced in code, not in prose:** spent fuel cannot produce a
tradeable alert without a same-direction close beyond a level; a level
crossed ≥3× is demoted to a range mid; a level prints its distance; a
producer that dies is restarted and logged; a report never serves option
legs older than 15 s.

## 2026-10-23 (in progress)

- **09:56 IST — flat; `SETUP: WAIT`.** Spot **22,630** (prev close 22,687.7,
  tape open 22,706 → −68 off the open, −50 on the day). Session high 22,714,
  low 22,635. Breadth **0/5 up** (mid −1.9%, small −2.6%, bank −0.7%),
  VIX **16.51 +5.3%**, ATM IV 15.3/16.4 vs RV 20.9 → **IV/RV 0.76 (cheap)**,
  GEX **short gamma**, PCR 0.88 OI / 1.30 vol, max pain 22,800, 30-min TWAP 22,697.
- **Order armed, not filled:** BUY **PE 22,600** on a **1-min close below
  22,600** (watcher trigger 22,602) — stop **−30%** premium, target **+60%**.
  Setup dies on a 1-min close back above **22,705** (reclaim of TWAP/EMA20).
  `watch_levels.py --require-close` running (below:22600 / above:22705).
- **Why no market entry at 09:56:** −68 pts off the open, 5-min −2.5 ATR,
  RSI 32, sitting on the session low — that is the exact "entry at the end of
  the micro-move" pattern the 2026-10-22 audit scored **1/6 on direction**.
  Costs are ~₹93/trade; a break-and-fail entry at 22,600 is the first setup
  with structure *beyond* the entry.
- Coded runner (`options_paper.live`) **not started** (Oct 22: −₹5,228, 40% win).
- **10:13 IST — flat, manual book +₹1,000 net (2 trades).**
  1. LONG PE 22,600 @136.00 → 138.45 (STOP) net **+₹67** — exited by the
     manager's **stale-mark trail**: trail armed off a 151.70 print taken at
     spot 22,545, next mark 138.45 at spot 22,580. Spot never invalidated;
     the MFE was given back to a mark artifact.
  2. LONG PE 22,600 @160.00 → 175.85 (target zone) net **+₹933** — entry on the
     1-min close 22,556.2 that took out yesterday's low 22,560.7; booked into
     the **22,500 wall (14.1M PE OI)** instead of waiting for 185.
  Day: 2/2 winners, gross ₹1,190, costs ₹190 (**₹95/trade**), net +₹1,000.
  Trail was disabled on leg 2 (`trail_pct=0`) after leg 1 was clipped.
- **Open issue for post-close:** the tape's chain snapshot lags spot 30–60 s,
  and `manual._manage_positions` compares a stale option mark against a fresh
  spot. Fix: ignore/repair a mark whose snapshot is older than the spot used
  for the same tick, and refuse to ratchet on it. Cost today: ~₹500 of MFE
  on leg 1 (it booked +1 pt of a ~+8 pt true peak).
- **Next trigger armed:** 1-min close **below 22,495** → PE 22,500 (wall
  break); 1-min close above **22,565** → stand down (wall held, bounce).
- **10:23 IST — leg 3 stopped on structure: −₹1,125 net. Day now −₹125.**
  LONG PE 22,500 @143.90 (wall break, 1-min close 22,479.85) → exited **128.00**
  on a 1-min close **22,525.4** that reclaimed the wall. Low was 22,466
  (+₹520 of MFE), then a 59-pt V-squeeze. **Read the OI right:** the 22,500 PE
  OI kept *rising* (+5.3M) into the break — that was **defence, not trapped
  writers**; the wall was being bought, not abandoned. Treated it as fuel when
  it was a wall.
  Day: 3 trades, 2W/1L, gross −₹100, costs ₹286, **net −₹125**.
- **Rule re-learned:** a put wall's OI rising into a test = support being
  defended. Trapped-writer acceleration needs OI *falling* (positions being
  stopped out) with price holding beyond the level, not OI rising.
- Next watch: **reclaim 22,600** (retest of broken support, 7.9M CE / 8.2M PE
  pin) for a rejection short; **close below 22,498** for the breakdown resuming.
- **15:30 IST — CLOSE. Day booked: 3 trades, 2W/1L, net −₹125.**
  Gross ₹156, costs ₹281 (₹94/trade → **180% of gross**). Equity ₹2,487,262.
  Close print **22,600** (CAS); the 22,516 → 22,600 jump at 15:28 was the
  auction, not a tradable move. Desk was flat into it.
  - 10:01 PE 22,600 136.00 → 138.45 (+67) — stale-mark trail, see above.
  - 10:07 PE 22,600 160.00 → 175.85 (+933) — broke 22,560.7, booked into the
    22,500 wall.
  - 10:15 PE 22,500 143.90 → 128.00 (−1,125) — wall reclaimed on a 1-min close
    22,525.4. The wall OI had been *rising* into the break (defence, not
    trapped writers) — that was the read error.
- **Post-close fixes shipped (report/UI, no strategy code):**
  - Burst plans now follow flow: `derive_oi_signal` uses `bearish`/`flow`
    (call unwind + liquidation → PE, not the legacy CE). Caught live at 11:19:
    "LONGS LIQUIDATING → BUY CE". Backend + web guard + regression tests.
  - `PIN RISK` cell + `⚠ PIN — SWEEP RISK` on the alert banner (§2.16).
  - Context rail: plan + intel + gamma in one row (2 fewer borders).
  - Heatmap: 1-min buckets, 190px in the OI rail, 380-height in fullscreen.
  - Every pane expands (chart full-width, chain, heatmap, flow); chart now owns
    the spare height (no 148px dead band).
  - Critical alerts: audible chirp + tab-title bell + mute toggle.

## 2026-10-27 (Tue) — gap fill

| book | n | win% | net ₹ | costs ₹ |
|---|---|---|---|---|
| nifty_spot_scalp (coded) | 12 | 67% | **+1,832** | — |
| nifty_iv_delta (coded) | 3 | 67% | −202 | — |
| nifty_open_straddle (coded) | 1 | 100% | +816 | — |
| nifty_momentum (coded) | 1 | 0% | −123 | — |
| agent_discretionary (mine) | 2 | 100% | **+1,029** | — |
| **TOTAL** | **19** | **68%** | **+3,351** | **1,508** |

- A **spot-scalp day**: 12 coded scalps carried the book (+₹1,832), led by a
  +₹1,626 CE and a +₹813 PE. The one big loss was a PE scalp −₹1,148 that
  chased the downside *after* the move.
- `nifty_iv_delta` net −₹202: +₹953 on the 22,650 PE, −₹1,213 on the 22,750 CE
  — the CE leg was on the wrong side of the afternoon.
- Manual: 22,800 CE @8.65 → 20.00 (**+₹683**) and 22,850 CE @3.30 → 9.00
  (**+₹346**) — cheap OTM calls into the close, small size. That is the shape
  that works: cheap convexity, not size.
- Costs ₹1,508 = **45% of net**. Still the tax to beat.

## 2026-10-28 (Wed) — gap fill

| book | n | win% | net ₹ | costs ₹ |
|---|---|---|---|---|
| nifty_spot_scalp (coded) | 6 | 83% | **+4,125** | — |
| nifty_iv_delta (coded) | 2 | 100% | +1,120 | — |
| nifty_gap (coded) | 1 | 0% | −1,762 | — |
| agent_discretionary (mine) | 1 | 100% | **+2,046** | — |
| **TOTAL** | **10** | **80%** | **+5,528** | **998** |

- Best day of the stretch: **8/10 winners**, every coded scalp green except the
  22,750 CE (−₹158).
- The only real loss was the **gap book** — 22,600 PE −₹1,762, buying a
  gap-down that reversed. Same lesson as 10-22/10-23: a gap is not a trend.
- Manual: one 1-lot 22,700 CE @200.20 → 233.30 = **+₹2,046**. One trade,
  +16.5% on premium, no averaging.
- Costs ₹998 = 18% of net — the cleanest cost ratio of the week.

## 2026-10-29 (Thu) — gap fill

| book | n | win% | net ₹ | costs ₹ |
|---|---|---|---|---|
| nifty_spot_scalp (coded) | 7 | 86% | **+1,968** | — |
| nifty_iv_delta (coded) | 1 | 100% | +83 | — |
| nifty_open_straddle (coded) | 1 | 0% | −1,069 | — |
| **TOTAL** | **9** | **78%** | **+982** | **942** |

- **7/9 winners and still only +₹982** — the 22,800 PE (−₹984) and the open
  straddle (−₹1,069) ate the scalp book. Costs ₹942 ≈ **96% of net**.
- The 09:21 open straddle is now **1-for-3** over the last three sessions
  (10-27 +₹816, 10-29 −₹1,069, 10-30 −₹1,162). It keeps paying theta for a
  move that arrives after it is marked out.
- The scalp book is the reliable engine: six green CE/PE flips at
  22,850–22,950, +₹1,968.

## 2026-10-30 (Fri) — today

**Regime:** range under the 23,100 wall, **short gamma**. Spot 23,094–23,101
all session; max pain **23,000**; support **23,000 (17.3M, +94)**; resistance
**23,100 (11.0M, +6)**; RSI 56–63; 5m sideways / 10m +10; expansion 0.6–1.3×;
**SETUP: WAIT**. Room to the session high **+7**, to the low **+103** — no room
to run, which is exactly why the 23,100 short paid and the breakout long did not.

**The GEX "flip" question.** At 12:23 the checker printed `GEX=1.64(short)`.
That +1.64 is `net_total` — the **whole-book** sum — and it briefly crossed
zero. It was **not** a regime flip: `regime` is the **cumulative gamma up to
spot**, which stayed negative all day, and `flip` was `None` (the only
candidate, 24,000, is 900 pts above spot and outside the band). By 12:26 the
whole book was back to **−8.39 short**. Dealers were short gamma at spot the
entire session; the +1.64 print was an aggregate wobble, not a change of state.
Trade it as short gamma — moves extend, then mean-revert to the pin.

| book | n | win% | net ₹ | costs ₹ |
|---|---|---|---|---|
| agent_discretionary (mine) | 5 | 100% | **+7,343** | 672 |
| coded (straddle/scalp/iv_delta) | 5 | 60% | **−985** | 540 |
| **TOTAL** | **10** | **80%** | **+6,358** | **1,212** |

**Trades:**
1. 23,000 CE 126.50 → 136.45 — **+₹1,807** (break of 23,000 + hold)
2. 23,000 CE 136.20 → 146.40 — **+₹1,851** (spot > 23,005, call OI eroding)
3. 23,000 CE 146.40 → 160.20 — **+₹2,547** (re-entry, wall eroding)
4. 23,100 CE 122.45 → 124.30 — **+₹232** (breakout — the only weak manual trade)
5. 23,100 CE **SHORT** 124.30 → 119.00 — **+₹905** (failed breakout, short the wall)
6. **Open:** 23,100 CE **SHORT** @119.00, last mark 118.65 → **≈+₹68**,
   stop 155, target 75, trail 20% / BE @8%.

**Coded book gave back ₹985:** open straddle −₹1,162, 22,900 PE scalp −₹1,341,
offset by three iv_delta legs +₹1,519. The coded momentum entries were long
the wrong side of a pinned tape; the manual book was the only one reading the
wall.

**What worked:** buying the 23,000 breakout while the call OI was *eroding*
(fresh money, not covering), then flipping to **short the 23,100 rejection**
when the breakout failed. That is the two-sided wall play — and it is the
first session where the manual book was 5/5.

**What failed:** the coded open straddle and the PE scalp that bought the
downside after the move. Costs ₹1,212 = **19% of net**, acceptable.

**The day in one line:** the desk made the week's money by trading the **wall
from both sides** — long the break of 23,000, short the rejection at 23,100 —
and the only losses came from the coded book buying movement the pin had
already spent.

**50k target:** not reached. Manual realized **+₹7,343** (14.7% of ₹50k);
all-in **≈+₹6,426** (12.9%). At ₹1,212 costs and a 5/5 manual hit rate, ₹50k
in one session would need either far more size (outside the 3-lot cap) or a
trend day, not a 23,000–23,100 pin. The target stays a target; the process
was right.

### 2026-10-30 — postscript (the give-back)

The 23,100 short sequence, exactly as booked:

| # | entry | exit | net ₹ | note |
|---|---|---|---|---|
| 1 | SHORT 124.30 | 119.00 | **+905** | first rejection |
| 2 | SHORT 119.00 | 115.75 | **+508** | second rejection, trailed out |
| 3 | SHORT 116.95 | 122.40 | **−1,188** | **third test broke the wall** |

**Why the third one had no trail:** `_manage_positions` armed the trail only
when `best_fav >= be_trigger`, and the entry used the 8% default. The peak was
**110.95 = +5.1%** — 0.5 points short of the 8% arm — so the stop stayed at
145 and the whole +₹1,170 open gain went to −₹1,188 when the spot cleared
23,100. The trail was not "off"; it was **gated behind a trigger the scalp
never reached**.

**Fix shipped:** `TRAIL_ARM = 0.02` in `options_paper/manual.py` — the trail
now arms at +2% independently of the breakeven trigger (which stays at 8%).
Regression test: `TestTheTrailProtectsBelowTheBreakevenTrigger` (a +5% peak
must ratchet the stop). 10/10 manual-flag tests pass.

**The read error:** a **third** test of a wall with support OI *building*
(23,000 +97) and the wall's own OI *not* growing (23,100 +3) is a break risk,
not a pin. The 10-23 ledger already said this ("OI rising into a test =
defence, not trapped writers") — the desk applied it to puts and ignored it
on calls. After the break the resistance migrated to **23,400 (11.2M, +299)**:
fresh call writers above, which is a cap, not fuel.

Day now: **realized +₹5,677**, costs ₹1,463, flat. The 50k target is not
reachable on a 23,000–23,100 pin with 195 qty — it needs a 200–300 point
trend leg, which is exactly what the 23,400 wall is there to sell.

### 2026-10-30 — postscript 2 (13:15, after the wall migrated)

Trades after the −₹1,188 give-back:

| # | trade | entry → exit | net ₹ | note |
|---|---|---|---|---|
| 4 | LONG CE 23,100 | 119.30 → 117.00 | **−574** | breakout entry, 2% trail armed at 122.30, gapped through |
| 5 | SHORT CE 23,100 | 111.05 → 109.40 | **+200** | wall fade, trail exit |
| 6 | SHORT CE 23,100 | 109.90 → 110.00 | **−141** | **counter-trend fade — exited by hand** |

**The error on #6:** by 13:12 the spot was **23,097–23,101**, i.e. *at/above*
the 23,100 strike, and the walls had migrated: **support 23,000 (18.5M, +100)**,
**resistance 23,400 (11.2M, +300)**. 23,100 was no longer the resistance —
it was the level under the spot. Shorting a strike the spot is sitting on,
with the next wall 300 points *above*, is fighting the tape. Exited at 110.00
for −₹141 instead of letting it run to the 124 stop.

**Trend read at 13:14:** spot 23,100.2, ema9 23,095.1, ema20 23,097.3,
ema50 23,094.0 → **mixed** (spot above ema9 but ema9 < ema20); 5m +13.2,
10m −7.8; RSI 46.8; RV 10.7 vs IV 12.7. That is **chop at the top of a
23,000–23,100 range**, not a trend. The correct play is the *confirmed*
side: long only on a hold above 23,105–23,112 (target the 23,400 wall),
short only on a failed retest back under 23,090.

**Day:** realized **+₹5,140**, costs ₹1,919, flat. The 50k target is not
reachable from here without a 200–300 point leg, and the 23,400 call wall
(+300) is exactly where that leg would be sold.
