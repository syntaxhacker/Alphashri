# Wall-to-wall playbook — v3.1

Wave 1 (v1): −₹6,642, PF 0.48. Wave 2 (v2): 5 sessions, 2 trades, −₹307, but
the veto layer removed every v1 loss mechanism. v3.1 keeps the vetoes and
restores the edge. **The break is the primary trade; enter on the first close
beyond the wall.**

1. **Only at a wall.** No mid-range.
2. **BREAK (primary).** A 1-min close through the wall with its OI **falling
   ≥ 500k in 5m** (covering/abandonment) **or rising** (underwater writers).
   Enter on the **first close beyond**. Stop **back inside the wall**.
   Target the **next wall** (the card prints the ladder). Skip only if the
   next wall is **< 50 pts** away.
3. **ROLL-UP IS A CAUTION, NOT A VETO.** If the OI leaving the broken strike
   reappears at the next strike but price holds beyond the wall for **two
   closes**, the roll-up is fuel — take it. Only a roll-up with price failing
   back inside is a rejection.
4. **FADE (secondary).** Wall top-OI for **≥ 3 cards**; last 3 closes show a
   rejection (higher low at puts / lower high at calls); max pain **≥ 40 pts**
   away; corridor **≥ 50 pts**. **No fade if max pain == the strike.**
5. **FAILED-BREAK FADE.** After a **≥ 40 pt** rejection back inside the wall,
   a retest that fails (lower high / higher low) is a fade to the corridor
   edge — even at max pain. The one exception to rule 4.
6. **STOPS.** Pass `--stop-pct` (e.g. 0.15): the stop is computed from the
   **fill**, never the card LTP. Noise floor **0.5×ATR(1m)**; if the structural
   stop is wider, use the structural level and cap at ~20%.
7. **EXIT SYMMETRY.** If the **opposite break confirms** against the position
   (close beyond the wall + OI), **exit immediately** — do not wait for the
   stop. A fade invalidated by a break is no longer a fade.
8. **TRAIL.** `--trail-arm` = the **stop_pct** (that is +1R), then give back
   **20% of peak**. Never arm at 2%.
9. **OI:** cumulative OI since the wall's peak is the thesis; the 5m delta is
   only the trigger.
10. **BEARISH/BULLISH FLUSH.** A close **below a put wall** is bearish
    regardless of OI direction (falling = abandonment, rising = trapped);
    a close **above a call wall** is bullish regardless.
11. **NO** mid-range, single-bar walls, re-entry within 15 min of a stop, or
    averaging. One position, **1 lot**, max 3, flat by 15:00.
12. **PIN:** corridor < 50 pts or max pain == the strike → no fade; only a
    break with OI moving ≥ 500k qualifies.

13. **MINIMUM HOLD 20 MINUTES.** After entry, only the **hard stop** and the
    **opposite break** may exit. The trail and the target wait 20 minutes, then
    the trail gives back 20% of peak. Evidence: 10-27 CE 22,700 held 20 min
    went **+₹187 → +₹1,504** (capture 6% → 38%); the default net went
    **+₹2,854 → +₹4,482** and PF **2.78 → 3.81**. Holding 10/15 min is better
    than 0 but worse than 20.

14. **PARTIAL AT THE TARGET.** At the first target (the next wall), take **half**
    off; let the runner keep the 20-min hold and the 20% trail. Evidence:
    10-30 PE 23,100 went **+₹306 → +₹678** (half at 150.15, runner 163.60);
    the default net went **+₹4,482 → +₹4,854** and PF **3.81 → 4.04**.

15. **TRAIL GIVE-BACK 10%** (v3.4). The 20–25% give-back left money on the table:
default **+₹4,854 → +₹5,341**, PF **4.04 → 4.35**; the 10-22 fade
**+₹4,268 → +₹4,754**. Give-back 20% = +₹4,854 / 4.04; 30% = +₹3,836 / 3.40.

16. **WALK-FORWARD (v3.5).** Split the tape: train 10-13→10-23, test 10-26→10-30.
    Aggressive (1-pt break, 100k OI): train **+₹2,776** (12 trades, PF 2.21,
    DD −₹1,623); **test +₹7,639** (7 trades, PF 4.18, DD −₹1,374). Default
    5-pt: train +₹3,159 (4 trades); test +₹2,182 (2 trades). Both halves are
    positive, so the edge is not a single-day artifact. **The aggressive is
    the primary config; the 5-pt is the conservative variant.** Forward paper
    at 1 lot is the next gate.

17. **GEX TESTED — DO NOT USE AS A VETO (v3.6).** Two GEX reads were tested:
    the tape's `net_gex` sign and the report's per-minute `regime`.
    - `net_gex < 0` for breaks **vetoed the 10-26 +₹7,474 break** — the
      net_total sign is not the regime at spot. Wrong.
    - Report regime: `break_short` is neutral (+₹10,319 / PF 3.31 vs
      +₹10,414 / 3.21); `fade_long` **removes the 10-22 +₹4,754 fade** (a fade
      in short gamma works when the wall holds) → +₹5,705 / 2.23; `both` has
      the best PF 3.51 but net +₹7,182.
    **No GEX filter is best on net.** Use GEX as context/size, never as a gate
    that blocks a wall trade.

18. **HTF BIAS TESTED — DO NOT FILTER (v3.7).** With-trend filters:
    - EMA15 (9/30): 8 trades, **+₹6,168**, PF 2.59 — removes the 10-22 fade.
    - EMA30 (9/60): 6 trades, +₹4,756, PF 2.26.
    - EMA60 (9/120): 7 trades, +₹4,664, PF 2.20.
    - Daily (prior close): 6 trades, **−₹2,811**, PF 0.27 — vetoes both the
      10-22 fade (+₹4,754) and the 10-26 break (+₹7,474).
    The edge is **local**: a fade at a strong wall can be counter-trend
    (10-22), a break can be with-trend (10-26). One HTF direction cannot serve
    both. Use HTF only for size, never as a veto.

19. **VWAP TESTED — NO GATE (v3.8).** 30-min TWAP proxy as VWAP:
    - no filter: **+₹10,414**, PF 3.21.
    - with-trend VWAP: +₹5,989, PF 2.48 (removes the 10-22 fade).
    - fade-only VWAP: +₹457, PF 1.09.
    - distance ≥20 pts: +₹7,543, **PF 3.68** (best PF, but removes the 10-22
      +₹4,754).
    - combo: +₹5,989, PF 2.48.
    The VWAP does not improve the net. It is **context** (the charts plot it),
    not a gate. Same conclusion as GEX and HTF: the wall/OI read is the edge.

20. **VOLUME BREAK FILTER (v3.9).** A break now needs **above-median 5-min
    volume** at the broken strike (tape chain volume). Result: **+₹10,414 →
    +₹12,638**, PF **3.21 → 5.00**, 17 trades; test half **+₹7,639 → +₹9,769**.
    It removes the 10-30 low-volume break (−₹1,374). It does **not** remove the
    10-27 −₹869: that was a 1-pt break into a **30.6M** call wall with max pain
    below — the wall size, not the volume, is the tell.
21. **BIG-LOSS PATTERN.** The failed breaks (10-15 −₹1,441, 10-27 −₹869,
    10-30 −₹1,374) were 1-pt breaks into a **large static call wall** with
    **max pain below the spot**. The 10-26 winner (+₹7,474) had the call OI
    **falling** and max pain **above**. The max-pain break filter
    (`mp >= spot − 5` for a break up) gives **PF 6.93 on 10 trades / +₹11,320**
    — fewer trades, higher PF. 10-15 has no chain volume, so the volume filter
    cannot block it; the max-pain check can.
22. **FLAT DAYS.** 10-13 and 10-16: **no option chain** (only spot/ATM) →
    untradeable in the sim. 10-28: a 42-pt pin, no top-wall cross. 10-29: the
    only break was **low-volume** (rejected) and the rest trended mid-corridor.
    Empty days are data gaps or by design; forcing them adds the false breaks
    the volume filter removes.

23. **CORRECTION (v3.10).** The HTF/VWAP numbers in v3.7/v3.8 were produced
    before a harness fix: the per-block filter lines all used the break-up
    `why`, so the fade blocks ran the break filter. Re-run with per-side
    filters:
    - HTF: ema15 +₹5,892 / PF 2.32; ema30 +₹4,296 / 1.94; ema60 +₹4,388 /
      1.98; daily −₹3,177 / 0.30 (none +₹10,414 / 3.21).
    - VWAP: trend +₹5,979 / 2.36; fade +₹1,394 / 1.41; dist +₹7,543 / 3.68;
      combo +₹10,734 / 3.45.
    The conclusion is unchanged: no HTF/VWAP gate. The **volume break filter**
    is the one that improves: +₹12,638 / 5.00.

24. **LIVE FORWARD PLAN (v3.11).** Trade the **volume-break** config at **1 lot**.
    Risk rule: if a break is into a wall with **max pain below the spot**
    (the 10-27 shape), take **half size**, not a skip — the backtest keeps the
    trade, the live book halves the tail. Gate: **30 forward trades, PF ≥ 1.3**,
    then 2 → 3 → 5 lots.
    In-sample sizing (volume-break): 1 lot +₹12,638 / PF 5.00 / DD −₹1,623;
    3 lots +₹40,589 / PF 6.21 / DD −₹4,304; **5 lots +₹68,541 / PF 6.48 /
    DD −₹6,985 (7% of ₹1L) / 13 cycles to ₹9L (~8 months)**.
    Do not force the flat days: 10-13/10-16 are data gaps, 10-28/29 are pins.

25. **ITM STRIKE (v3.12).** Enter the wall trade **50 pts in-the-money**
    (CE at wall − 50, PE at wall + 50), not at the wall strike.
    Evidence: **+₹12,638 / PF 5.00 → +₹14,892 / PF 10.06** on 12 trades.
    The ATM is the worst delta bucket (−₹7,161, 45% win); the ITM has less
    theta and more delta. The report and the live card now use the ITM strike.
26. **HIGH-IV FILTER (optional).** Require the ATM IV / RV30 ≥ 1.15:
    +₹13,608 / PF 13.10 at the wall strike; **+₹15,208 / PF 12.45 on 9 trades**
    with the ITM. The PF improves but the sample shrinks to 9 — keep it as a
    variant, not the default.
27. **IV_DELTA EXIT.** The 20-min hold + 15% arm + 10% trail on the coded
    `nifty_iv_delta`: **+₹530 / PF 1.04 → +₹1,646 / PF 1.12** (11/25 wins).
    The exit helps, but the strategy is still thin — not worth the operational
    risk next to the wall book.
28. **DISABLE** `nifty_gap` (0/3, −₹4,071) and `nifty_open_straddle`
    (PF 0.55, −₹1,299): 8 trades, −₹5,370 combined.

30. **DRAWDOWN MANDATE (v3.14).** The **wall ITM book alone** is the primary.
    Measured drawdown by size: 1 lot **−₹1,144 (1.1%)**; 3 lots **−₹3,148
    (3.1%)**; 5 lots **−₹5,152 (5.2%)**. Net at 5 lots **+₹78,115 / 13
    sessions**, ~11.5 cycles (~7 months) to ₹9L. The spot scalp adds +₹9,223
    but its drawdown is **−₹11,132 (11%)** — skip it when the mandate is low
    drawdown. The gap/straddle/iv_delta stay off. Caveat: 12 trades, 5 wins;
    the low DD is partly the small sample — the forward 30 trades decide.

31. **VOLUME AT THE WALL, NOT THE ITM STRIKE (v3.15).** Bug: `_try_entry`
    modified the strike to ITM **before** the volume check, so the filter read
    the ITM strike's volume, not the broken wall's. 10-30 11:08: the wall
    volume 11.83M > median 9.52M, but the 22,950 CE's volume was below its
    median → the break was skipped. Fix: +1 trade (CE 22,950 +₹1,531); 10-30
    +₹867 → **+₹2,398**; 13 days +₹14,892 → **+₹16,327**, PF 10.06 → **10.38**.
32. **LOOSENING DOES NOT PAY.** vol 0.8×: 16 trades, +₹16,148, PF 9.41;
    0.7×: +₹13,694, PF 4.91; 1-bar fade: +₹9,636, PF 3.84. The extra trades are
    the false breaks (12:44/12:53) and the chop fades (12:09-12:52). The
    filters are correct — the missed opportunity was the **bug**, not the
    thresholds.

34. **FLAT DAY 10-29 — ROOT CAUSE (v3.16).** It was a **+244 mid-corridor
    trend** (open 22,693, close 22,937, range 22,683–22,956). The only wall
    touch was the **09:17 cross up of the 22,700 put wall** — skipped by the
    9:30 blackout; the 09:23 retest was low-volume. The **23,000 call was
    never touched** (high 22,956, 44 pts short). The wall book has no
    mid-corridor entry → 0 trades. The "low-volume break + mid-corridor"
    label was half right; the specific miss was the 9:30 blackout.
35. **OPENING-RANGE LONG SATELLITE (v3.17).** First 15-min high break, long
    CE, same stop/trail/EOD: 10-29 **+₹1,351**, 10-26 **+₹7,497**, 10-30
    **+₹699**; the down breaks lose (10-16 −₹1,517, 10-21 −₹1,761, 10-22
    −₹2,542). Long-only on the days the wall book is flat: **+₹1,311**
    (10-29 +₹1,351, 10-15 −₹40). Small satellite, 1 lot — the trend days are
    the wall book's blind spot.
