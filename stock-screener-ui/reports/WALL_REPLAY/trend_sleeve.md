# Trend sleeve — opening-range breakout (paper only)

**Status:** research note, no production code touched. Read-only on `scripts/`, `options_paper/`, `api/`.
**Data:** `experiments/data/nifty_tape/*.jsonl` (1-min spot + chain), `options_paper/costs.py`, `scripts/wall_replay/batch.py`.
**Costs:** `options_paper.costs.option_round_trip_cost`, 1 lot = 65, `upstox-2026-10-21-v2` schedule.

---

## Verdict

| | net (₹) | PF | win | maxDD | trades |
|---|---|---|---|---|---|
| Spec as briefed — 15% premium stop, 1 shot/side, no filters | **−4,691** | 0.46 | 3/8 | −4,858 | 8 |
| **Rule that survives** — 1×OR-width spot stop, trail 15/10, re-entry ≤2/side, OR ≥25 pts | **+8,365** | **1.95** | 6/10 (60%) | **−4,145** | 10 |

**The 15% premium stop is the bug, not the filters.** On a 50–100 point opening range the ATM
premium is ₹130–175 and the 15% stop is worth only ~40–45 spot points — *less than the OR width*.
Every trend day retests the breakout level before it runs, so the briefed stop is inside the noise:
it turns 10-26 from **+8,184 into −1,817**. Re-expressing the same idea as **1 × OR width in spot
terms** (≈20–25% of premium) is the single change that flips the sleeve from −4,691 to +8,365.

Three findings the brief did not assume:

1. **None of the positioning filters help.** Max-pain, PCR, GEX sign, gap-vs-prior-close and
   prior-day trend are *anti-signal* on these trend days (10-26 opened ~170 points **below** the
   prior close and trended up all session; PCR was 0.79 at its best entry). Only max-pain improves the number, and
   it does so by refusing to trade (it also drops 10-29 and both 10-21 legs).
2. **The 10% trail is a scalper's trail.** It arms at +15% and gives back 10% of the gain, which
   fires on the first pullback: it captured **15–66% (median ~21%)** of the premium move available
   on the trend days. Loosening the give-back to 30% roughly doubles the net on this sample.
3. **One trade is the P&L.** Excluding 10-26 the rule makes **+181 over 9 trades**. The sample is
   five tradable days; this is a hypothesis, not an edge.

---

## 1. What this tape can and cannot test

This is the part that constrains every claim below.

| date | tape starts | OR window bars (09:15–09:30) | full chain? | usable? |
|---|---|---|---|---|
| 10-13 | 12:04 | 0 | no | no OR, no chain |
| 10-14 | 09:26 | 4 (from 09:26) | **no** (ATM only) | **OR truncated, no chain** |
| 10-15 | 09:15 | 9 (09:15–09:23) | **no** (ATM only) | OR plausible, no chain |
| 10-16 | 09:27 | 2 (from 09:27) | **no** (ATM only) | **OR truncated, no chain** |
| 10-19 | 10:33 | 0 | yes | no OR |
| 10-21 | 09:15 | 15 | yes | **yes** |
| 10-22 | 09:18 | 12 | yes | **yes** |
| 10-23 | 09:32 | 0 | yes | no OR |
| 10-26 | 09:23 | 7 (from 09:23) | yes | yes (OR missing 8 min) |
| 10-27 | 10:04 | 0 | yes | no OR |
| 10-28 | 11:19 | 0 | yes | no OR |
| 10-29 | 09:16 | 14 | yes | **yes** |
| 10-30 | 09:21 | 9 (from 09:21) | yes | yes (OR missing 6 min) |

Consequences:

* **Five days can be priced**: 10-21, 10-22, 10-26, 10-29, 10-30. Everything in the headline uses
  those. 10-19 / 10-23 / 10-27 / 10-28 / 10-13 never form an OR because the tape starts after 09:30.
* **The three false-break days (10-14 / 10-15 / 10-16) have no chain** — only `atm_ce_ltp/atm_pe_ltp`.
  I priced them with a flat-time-value proxy (`intrinsic + current ATM time value`) and then
  **validated the proxy against the real chains: it overprices by a median +16% overall and +70% on
  sub-₹50 options.** It is not good enough to book P&L. Their proxy results are shown separately and
  **excluded from every headline number**. Only their *signals* are usable.
* **10-14 and 10-16 have a truncated OR** (tape starts 09:26 / 09:27). Their recorded widths are 16
  and 11 points, which is an artefact of the missing first 11–12 minutes, not a property of the day.
* Path simulation is bar-close only: no intrabar stop fills, no gap-through. This flatters both the
  stop and the trail. 10-15 has a **61-minute hole** at 10:24, 10-22 a 19-minute hole at 14:43.

**Therefore: "the trend days are caught and the false breaks avoided" cannot be established from
this tape.** What can be established is the stop geometry finding (five days, ten trades) and the
signal verdicts on the false-break days.

---

## 2. Method

```
OR          = high/low of 09:15:00–09:29:59 spot (clock window, not "first N rows")
signal      = close[t] beyond OR and close[t-1] beyond OR and close[t-2] NOT beyond
              (fresh break, two consecutive closes — never a wick)
fill        = option premium at bar t+1          (decide at close t, fill next bar)
instrument  = ATM strike at bar t (nearest 50), 1 lot = 65
stop        = spot 1.0 × OR width against the fill spot   (premium hard floor −40%)
trail       = after +15% premium, stop at entry + 0.90 × (best − entry)   [10% give-back]
EOD         = exit at the first bar ≥ 15:00
intrinsic   = if ITM ≥ 250 and premium ≤ 1.03 × intrinsic, book intrinsic
junk        = premium ≤ ₹5
re-entry    = allowed, max 2 per side, 15-bar cooldown
```

No lookahead: every filter reads `row[i]` or `closes[:i+1]`; OR uses rows before 09:30; prior close
uses the previous session's last row; the fill is `row[i+1]`. Strike selection uses `row[i]`'s chain.

---

## 3. Per-day table (rule as it stands)

`net` is per trade; `veto` lists which of the briefed filters would have refused that trade
(MP = max-pain, VW = VWAP30, EM = EMA9/20, GAP = gap vs prior close, GEX+ = positive GEX,
PCR, ORW = OR width ≥25, PDT = prior-day trend).

| date | OR (w, bars) | side | signal→fill | spot entry→exit | premium | net | exit | veto |
|---|---|---|---|---|---|---|---|---|
| 10-13 | — | — | — | — | — | 0 | no OR window | — |
| 10-14 | 22685–22701 (16, 4) | S / L / L | 09:33 / 09:37 / 09:43 | — | — | *n/a* | **no chain** | ORW blocks day (truncated OR) |
| 10-15 | 22671–22727 (56, 9) | L | 10:25→10:26 | 22904→22942 | 139→169 | *n/a* | **no chain** (proxy +1,844) | — |
| 10-16 | 22952–22962 (11, 2) | S / L / L | 09:33 / 09:44 / 09:51 | — | — | *n/a* | **no chain** | ORW blocks day (truncated OR) |
| 10-19 | — | — | — | — | — | 0 | no OR window | — |
| **10-21** | 22986–23083 (97, 15) | L | 09:31→09:32 | 23096→22998 | 171→130 | **−2,754** | SPOT_STOP | MP, PCR, PDT |
| 10-21 | | S | 10:07→10:08 | 22957→22894 | 183→214 | **+1,928** | TRAIL | MP, GAP |
| **10-22** | 22574–22624 (51, 12) | S | 09:35→09:36 | 22580→22634 | 155→127 | **−1,889** | SPOT_STOP | MP |
| 10-22 | | L | 09:41→09:42 | 22642→22655 | 164→170 | **+261** | TRAIL | GAP, PCR, PDT |
| 10-22 | | L | 11:53→11:54 | 22620→22725 | 154→219 | **+4,070** | TRAIL | VW, EM, GAP, PCR, PDT |
| 10-23 | — | — | — | — | — | 0 | no OR window | — |
| **10-26** | 22399–22450 (51, 7) | L | 09:31→09:32 | 22456→22646 | 174→301 | **+8,184** | TRAIL | GAP, PCR, PDT |
| 10-27 | — | — | — | — | — | 0 | no OR window | — |
| 10-28 | — | — | — | — | — | 0 | no OR window | — |
| **10-29** | 22683–22736 (53, 14) | L | 09:38→09:39 | 22760→22806 | 167→197 | **+1,814** | TRAIL | MP, PCR |
| **10-30** | 22921–22975 (54, 9) | L | 09:35→09:36 | 22990→22933 | 133→102 | **−2,080** | SPOT_STOP | MP |
| 10-30 | | S | 10:18→10:19 | 22922→22976 | 142→111 | **−2,065** | SPOT_STOP | MP, GEX+, PCR, PDT |
| 10-30 | | L | 11:02→11:03 | 22978→23004 | 108→123 | **+895** | TRAIL | MP |

Wins avg **+2,859**, losses avg **−2,197** (R:R 1.30). Costs **₹97/trade**, ~0.96% of the ₹10,082
average premium outlay. Total costs ₹966.

---

## 4. Filters — each one, as a pure veto on the 10 rule trades (+8,365)

"vetoed" = the trades removed and the P&L removed with them. A good filter removes a negative
number; none of the trend filters do.

| filter | n kept | net kept | vetoed | P&L vetoed | what it removes |
|---|---|---|---|---|---|
| **max_pain** (L if MP>spot, S if MP<spot) | 3 | **+12,514** | 7 | −4,150 | 10-21 both, 10-22 S, **10-29 L**, 10-30 all three |
| vwap30 (L above / S below) | 9 | +4,294 | 1 | +4,070 | 10-22 11:53 long (a counter-trend re-entry that worked) |
| vwap30 dist ≥20 | 8 | +2,480 | 2 | +5,884 | above + 10-29 long |
| ema9_20 | 9 | +4,294 | 1 | +4,070 | same trade as vwap30 |
| gap vs prior close | 6 | **−6,078** | 4 | +14,443 | **10-26 (+8,184)** — the gap-down trend day |
| GEX sign = negative (trend wants short gamma) | 1 | −2,065 | 9 | +10,430 | leaves *only* the 10-30 short — exactly backwards |
| GEX sign = positive | 9 | +10,430 | 1 | −2,065 | 10-30 short (the only trade it blocks) |
| pcr_oi (L if >1.0, S if <1.0) | 4 | −1,145 | 6 | +9,509 | **10-26 (0.79 at entry)**, 10-29, both 10-22 longs |
| OR width ≥25 | 10 | +8,365 | 0 | 0 | nothing on chain days (all ORs 51–97) |
| prior-day trend | 5 | +669 | 5 | +7,696 | **10-26** (prior day was down) |
| ATM IV ≥12 | 9 | +7,469 | 1 | +895 | 10-30 re-entry (IV 11.7) |

Read this table as a warning, not a menu:

* **max_pain is the only one that improves net, and it is a selectivity filter, not a trend filter.**
  It keeps 10-26 and the two 10-22 longs and refuses the rest — it would have *missed 10-29 entirely*
  and both legs of 10-21. Calling that "the trend sleeve" would be dishonest.
* **GAP and PCR are actively harmful** because the two best days (10-26, 10-29) had bearish
  positioning at the breakout. This is the reversal-trend pattern: gap down, PCR < 1, then trend up.
* **GEX sign is not usable as a feature here.** `net_gex` units are inconsistent across days
  (10-21 prints +2,286 at 09:30 and +26.8 at 11:00; 10-14 is 0 = unavailable). The one trade it
  "saves" is not evidence.
* **VIX is not in the tape at all.** `atm_ce_iv` exists from 10-15 onward and is null/0 on
  10-13/10-14, so an IV/VIX filter cannot be tested on the full sample. IV ≥12 vetoes one winner.

**Decision: ship the sleeve with no positioning filters.** Keep only the OR-width floor (structural:
an 11–16 point range at 22,900 is not a range) — and note that on the chain days it changes nothing.

---

## 5. Sensitivity (5 days, 10 trades — read as a plateau, not a peak)

**Stop width, in OR-width units** (trail fixed at 15/10):

| stop | 0.5× | 0.75× | **1.0×** | 1.25× | 1.5× | 2.0× |
|---|---|---|---|---|---|---|
| net | −7,471 | +7,917 | **+8,365** | +8,164 | +14,086 | +9,062 |
| PF | 0.27 | 1.88 | **1.95** | 1.70 | 3.16 | 2.00 |

0.75×–1.25× is a flat plateau (+7.9k / +8.4k / +8.2k). 1.5× is a spike: it lets 10-30's long
survive (+1,689) and re-enters 10-21's short at a different strike. 0.5× collapses. **1.0× is the
natural scale and sits in the plateau — that is why it is the recommendation, not the max.**

**Premium-stop equivalent** (same rule *with* re-entry ≤2, stop expressed in premium %): 15% → +275,
20% → +10,664, 25% → +9,032, 30% → +5,656, 40% → +8,728. Two independent parameterisations (1×OR
width and ~20–25% premium) land in the same place — the briefed 15% is well below both.

**Trail give-back** (arm +15%, stop 1.0×OR): 10% → +8,365, 20% → +11,226, **30% → +20,302**.

**Arm**: +10% → +5,047, +15% → +8,365, +20% → +11,372, +25% → +14,586, +30% → +16,315.

The monotone improvement in give-back and arm is the signature of a trending sample: "hold to EOD"
always wins when every day trends. That is exactly the parameter a 5-day window cannot validate, so
the briefed 15/10 trail is kept in the headline and the sensitivity is reported as a caveat.

---

## 6. Trend days: caught, missed, captured

| day | caught? | how | net | premium MFE captured |
|---|---|---|---|---|
| 10-21 (down) | **yes**, on the reversal | long stopped −2,754 at 10:04; short 10:07 → trail at 11:26 +1,928 | **−826** | 15% (183→389 available) |
| 10-26 (up) | **yes** | long 09:32 → trail 10:01, +190 spot of the +267 move | **+8,184** | 66% (174→366 available) |
| 10-29 (up) | **yes** | long 09:39 → trail 10:20, +46 spot of the +201 move | **+1,814** | 24% (167→291 available) |
| 10-30 (up) | **yes**, on re-entry | long stopped −2,080, short stopped −2,065, re-entry long 11:03 +895 | **−3,249** | 19% (108→187 available) |

All four were *taken in the trend direction*. Two were net positive. The sleeve's problem is not
finding the trend — it is **surviving the retest** (10-30, 10-21 long) and **holding the move**
(the trail caps capture at ~21% median).

10-15 (proxy, no chain) would have been caught too: long 10:25 at 22904, +38 spot, proxy +1,844.

---

## 7. The false breaks (10-14 / 10-15 / 10-16)

No chain on any of the three, so **no P&L claim is possible**. Signals and the OR-width verdict only:

| day | recorded OR | OR bars | signals | OR-width floor ≥25 | note |
|---|---|---|---|---|---|
| 10-14 | 22685–22701 (16) | 4, from 09:26 | S 09:33, L 09:37, L 09:43 | **rejects the day** | OR truncated: the 09:15–09:26 range is missing, so 16 pts is an artefact |
| 10-15 | 22671–22727 (56) | 9, 09:15–09:23 | L 10:25 only | passes | signal arrives after a **61-min data hole** at 10:24 (price jumps 22727→22910); the day closed +326 and was an up-trend day, not a false break, for this sleeve |
| 10-16 | 22952–22962 (11) | 2, from 09:27 | S 09:33, L 09:44, L 09:51 | **rejects the day** | OR truncated (tape starts 09:27); the day closed +194 and trended up |

So: **the OR-width floor rejects 2 of the 3 false-break days, but for a data reason.** With a
complete 09:15–09:30 tape their ORs were probably 40–70 points and the floor would not have blocked
them. 10-14 also broke *down* hard in the afternoon (low 22,363, close 22,633) — a trend sleeve
would arguably have wanted that day, not avoided it.

The honest statement is: **the false-break set is untested.** The one thing that must be re-run is
this table with a full-session tape. The wall book's "false break" label is a *fade/break* verdict,
not a trend-sleeve verdict; 10-15 and 10-16 were up-trend days.

---

## 8. Combined with the wall book

The wall book is two different strategies depending on config, and the answer changes with it.

### 8a. Wall book = `batch.py` DEFAULT (6 trades, +5,341, DD −1,463)

| date | wall | trend | rule applied |
|---|---|---|---|
| 10-15 | −1,382 | *n/a* | wall only |
| 10-19 | −81 | 0 | wall only |
| 10-21 | 0 | **−826** | trend (wall flat) |
| 10-22 | +4,754 | +2,442 | **overlap** — wall only, trend suppressed |
| 10-23 | −133 | 0 | wall only |
| 10-26 | 0 | **+8,184** | trend (wall flat) |
| 10-27 | +1,504 | 0 | wall only |
| 10-29 | 0 | **+1,814** | trend (wall flat) |
| 10-30 | +678 | −3,249 | **overlap** — wall only, trend suppressed |

* **Trend on wall-flat days only: +9,172.** Combined **+14,512**, combined maxDD **−2,289**
  (vs wall-only −1,463 and trend-only −4,145).
* **Overlap days:** 10-22 (+4,754 / +2,442) and 10-30 (+678 / −3,249). Letting both run on those
  days gives +13,705 with DD −2,571 — slightly worse than suppressing the trend on wall days,
  because the trend sleeve lost on 10-30 while the wall book's fade won.
* **Daily correlation: +0.13** (n=13), **+0.10** on the 9 days either traded. Effectively
  uncorrelated — the fade book and the breakout sleeve make money in different conditions.

### 8b. Wall book = ROBUST config (`brk=1, oi=100k, stop .15, arm .15, cor=30, rm=20`; 19 trades, +10,414, DD −1,623)

* Wall book trades 10-21 (−96), 10-22 (+4,754), 10-26 (+7,474), 10-30 (−313).
* **Trend on wall-flat days only: +1,814** (only 10-29 is wall-flat). Combined **+12,228**, DD −1,623.
* **Overlap days:** 10-21 (−922), 10-22 (+7,196), 10-26 (+15,658), 10-30 (−3,562). Both running on
  every day: +18,779, DD −3,562.
* **Daily correlation: +0.87.**

That +0.87 is the important number in this whole section. The "ROBUST" wall config is itself a
**breakout** trader — it buys the break of a wall with rising OI. It therefore makes its money on the
same days, in the same direction, as the trend sleeve (10-26: +7,474 and +8,184). Adding the trend
sleeve to it is not diversification; it is leverage on the same bet. The **fade** book (DEFAULT) is
the uncorrelated one.

Practical conclusion: **the allocation rule should be "trend sleeve only when the fade book is
flat", not "when the wall book is flat"** — with a break-based wall config, both sleeves stack on the
same days and the combined DD triples (−1,623 → −3,562).

---

## 9. Caveats

1. **Five tradable days, ten trades.** Every number above is in-sample on one week. The filter and
   stop grids have far more degrees of freedom than the sample can support; the plateau (0.75–1.25×
   OR) is the only reason to believe the stop finding rather than dismiss it as curve-fitting.
2. **One trade is 98% of the P&L.** Excluding 10-26: **+181 over 9 trades**. The sleeve is not
   demonstrated to have an edge; it is demonstrated to have a *geometry* that no longer fights itself.
3. **The 10-21 intrinsic/model issue.** 10-21's short is the only trend-day win that depends on the
   trail mechanism rather than on the stop: with a 30% give-back it runs to EOD (+11,196), with 10%
   it books +1,928. The day's net swings from −826 to +8,442 on that single parameter. Any 10-21
   claim is really a claim about the trail, not about the signal.
4. **Bullish bias.** Three of the four trend days are up, and the down-trend day (10-21) is net
   negative. The rule is structurally long-biased by the sample, not by design. A symmetric
   out-of-sample window with two or three down-trend days is required before trusting the short side.
5. **The false-break set is untested** (§7). The OR-width floor "works" on 10-14/10-16 only because
   the tape is missing their first 11–12 minutes.
6. **No intrabar stops, no gap-through, bar-close fills.** The 1-min tape is event-driven and has
   holes (61 min on 10-15, 19 min on 10-22, 19 min on 10-27); a real stop would fill worse than the
   modelled close, and the trail would exit earlier on fast bars.
7. **Costs are ~1% of premium per round trip** (₹97 on ₹10,082). At 1 lot (65 units) that is small;
   in a small account it is not. Scaling lots does not change the % but does move you across the
   ₹30-vs-2.5% brokerage crossover.
8. **The intrinsic exit never fired.** Tested at ITM ≥ 100 and ≥ 250: the trail always exits first
   because the premium keeps its time value (10-26 at spot 22,646 / strike 22,450 quoted ₹301 against
   ₹196 intrinsic). It is a pricing-hygiene rule, not a P&L rule. The junk exit (≤₹5) never fired
   either.
9. **Max 2 trades/side/day is a real constraint, not a free parameter.** 10-30 took 3 trades and the
   third (re-entry) was the only winner; on 10-21 the second short was the only winner. Removing
   re-entry drops the rule to **+3,399 (PF 1.39)** — so 60% of the net comes from the second attempt.

---

## 10. Re-run checklist (what would make this real)

1. **Full-session 09:15–09:30 tape for 10-14 / 10-15 / 10-16** plus a chain, so the false-break claim
   can be tested at all. This is the single highest-value data fix.
2. **More trend days, including down-trend days**, before trusting the short side (see caveat 4).
3. **Tick/10s path for stop fills** — `nifty_chain10s` exists for 10-26..10-30 only; extend it.
4. **Decide the allocation against the fade book, not the break book** (§8b): +0.87 correlation means
   stacking both break sleeves is one bet.
5. **Only then tune the trail** (give-back / arm). It is the largest lever in the study and the one
   most likely to be pure sample artefact.
