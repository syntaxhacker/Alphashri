# 0-DTE NIFTY short premium — replay study (paper only)

**Scope:** sell premium on the NIFTY expiry that *is* the session date, 1 lot = 65 per
leg, fill from the tape chain, costs from `options_paper/costs.py`, exit same day.
No live orders. Read-only on `scripts/`, `options_paper/`, `api/`.

**Verdict up front:** the data contains **three** true 0-DTE sessions and only **two**
are priceable. On those two, "13:30 → 15:15" sold premium is the only cell that made
money twice; every morning/midday entry was a coin flip whose losing side is the
trend day. The edge is real but **it does not survive its own worst day** — and that
day (2026-10-13) is in the sample, unpriceable but fully visible in the spot tape.

---

## 1. TL;DR

| | |
|---|---|
| **Best rule (0-DTE)** | **Sell the ATM ±50 strangle at 13:30, buy back at 15:15**, 1 lot/leg (65 qty) |
| **Net (2 priceable days)** | **+₹2,808** (10-19 **+₹2,134**, 10-27 **+₹674**) |
| **PF / win / maxDD** | PF **n/a** (0 losses, 2/2), realized DD **₹0**, worst intraday mark **−₹65** |
| **Margin** | ₹3.85 L per lot (2 legs × 13% of notional) → **0.73% over the two sessions** (≈0.36%/session) |
| **Filter** | `abs(spot − max_pain) ≤ 0.35 × straddle premium` **passes all 6 priceable entries** — it is a veto that never fired, not a selector. The only gate that ever separated a winner from a loser is the **opening-range gate**: skip if the 09:15-09:30 range > 1.2 × the straddle, which rejects 10-13 (1.45) and the 10-19 11:00 loser (1.56). It has **no** power at 13:30. |
| **Alternative** | ATM straddle 13:30 → 15:15 earns +₹162 more (**+₹2,970**) but sells 76% more premium |
| **Cost of the tail** | one 2% trend day = **−₹21 k/lot ≈ 15 flat afternoons**; the 10-13 session would have cost ≈ **−₹1.3 k to −₹5.4 k/lot** depending on entry (indicative, model-priced) |
| **Hard truth** | over all **three** 0-DTE sessions the rule is **≈ flat to −₹1.3 k**, because the one trend day hands back both winners |

> **The short straddle/strangle has an unbounded tail.** The short call leg has no
> upper bound; the loss grows **1:1 with the index beyond the strike** and there is no
> expiry-day circuit breaker that saves an intraday mark. The trend day *is* the risk —
> not the pin failure, not the IV crush. Two of the three 0-DTE sessions in this sample
> were trend days (10-13 +1.6%, 10-19 −1.2%); only one was a pin.

---

## 2. Data, and what is actually testable

`experiments/data/nifty_tape/<date>.jsonl`, one row per ~60 s, `chain` =
`{strike: [ce_ltp, pe_ltp, ce_oi, pe_oi, ce_vol, pe_vol]}`. A session is 0-DTE when
the row's `expiry` equals the session date (checked 2026-10-13…30).

| session | rows | expiry | chain coverage | priceable |
|---|---|---|---|---|
| **2026-10-13** | 140 | 2026-10-13 | **none** (spot / walls / max_pain / PCR only, from 12:04) | **NO** |
| **2026-10-19** | 217 | 2026-10-19 | from **10:33:29** | yes |
| **2026-10-27** | 308 | 2026-10-27 | from **10:04:15** | yes |

Everything else in the folder (10-14, 10-15, 10-16, 10-21…10-30) carries a **later**
expiry — those are 1-6 DTE, not 0-DTE.

**The 09:30 and 10:00 entries do not exist in this data.**
`2026-10-27.gaps.jsonl` shows the collector failing from 09:46 to 10:03 with
`401: Upstox token expired`; the first good chain print is 10:04:15. On 10-19 the
tape simply starts at 10:33:29 (`reports/WALL_REPLAY/sessions/2026-10-19.md` already
records this). So the grid below uses:

* **`morning`** = first *observable* entry — 10:04:15 on 10-27, 10:33:29 on 10-19.
  This is a **proxy** for 10:00, not 10:00.
* **`11:00`** and **`13:30`** = exact.
* **`09:30`** = untestable. Do not quote a 09:30 0-DTE number from this study.

The archive `experiments/data/nifty_options/candles/` would have given 09:15+ per-strike
OHLC (it has `26O06`/`26O13`/`26OCT` contracts) but every file in it ends
**2026-09-25**, so it cannot price any October session. `nse_bhavcopy/nifty_opt_eod`
ends 2025-04-30. There is no other October chain source in the repo.

---

## 3. The three sessions

| | 10-13 | 10-19 | 10-27 |
|---|---|---|---|
| 09:15 open | 22,364.2 | 23,150.9 | n/a (first print 22,796.8 @10:04) |
| 09:30 | 22,492 | 22,984 | n/a |
| 11:00 | 22,508 | 23,064 | 22,769 |
| 13:30 | 22,533 | 22,875 | 22,691 |
| 15:15 | ~22,705 | 22,873.6 | 22,760 |
| close (15:29) | 22,722.0 | 22,873.6 | 22,749.8 |
| day high / low | 22,722.0 / 22,288.7 | 23,167.9 / 22,847.8 | 22,825.2 / 22,640.8 |
| range | **433 pts (1.9%)** | **320 pts (1.4%)** | **184 pts (0.8%)** |
| open→close | **+358 (+1.6%)** | **−277 (−1.2%)** | −47 (−0.2%) |
| shape | **trend up, all day** | **trend down** | **pin / range** |
| expiry | 0-DTE | 0-DTE | 0-DTE |

10-13 is a textbook short-gamma graveyard: it opened, dropped 75 pts in five minutes,
then ground up 433 pts from the low and closed on the high. 10-19 opened, fell 167 pts
by 09:30, spent the morning near 23,050, then broke to 22,848 by 13:30 and pinned
there. 10-27 is the only day that "should" be sold: 184-pt range, max pain walking
22,750 → 22,800 → 22,700 → 22,750, close 22,749.8 — on max pain.

---

## 4. Results — the grid (2 priceable days)

Method: ATM = nearest 50 to spot at the decision bar; **decision on the last bar ≤ the
clock, fill on the next bar**; exit = first bar at/after the exit clock; each leg priced
with `option_round_trip_cost(entry, exit, qty=65, is_short=True)`; costs summed over
legs. No stop in this table.

### 4.1 Net ₹ per lot (2 trades)

| entry | structure | exit 15:00 | exit 15:15 |
|---|---|---:|---:|
| **morning** (proxy) | ATM straddle | −593 | −1,359 |
| | ±50 strangle | −646 | −1,458 |
| | ±100 strangle | −471 | −1,259 |
| **11:00** | ATM straddle | +1,547 | +527 |
| | ±50 strangle | +1,603 | +718 |
| | ±100 strangle | +1,578 | +856 |
| **13:30** | ATM straddle | +2,175 | **+2,970** |
| | ±50 strangle | +2,182 | **+2,808** |
| | ±100 strangle | +1,815 | +2,116 |

Read the columns, not the cells:

* **Entry time is the whole signal.** Morning = −₹0.5 k to −₹1.5 k, 11:00 = +₹0.5 k to
  +₹1.6 k, 13:30 = +₹1.8 k to +₹3.0 k. The later you sell a 0-DTE straddle, the more
  of the remaining premium is pure theta and the less time there is for the trend to
  arrive.
* **15:15 > 15:00** for the two profitable entries (the last 15 minutes are the fastest
  decay of the contract's life), but that is also the fattest gamma window — see §7 and
  §10.7.
* **Width barely matters** at 13:30 (₹2.1-3.0 k across 0/50/100) because both days
  finished near the money. Width matters enormously on a trend day (§7).

### 4.2 The two 0-DTE days in detail — the four entry cells

**Morning (proxy for 10:00) — the loss lives here**

| date | dec → fill | straddle | premium | exit 15:15 | gross | costs | net | worst mark |
|---|---|---|---|---:|---:|---:|---:|---:|
| 10-19 | 10:33:29 → 10:34:21 | 23,100 | 124.00 | 228.50 | −6,793 | 130 | **−6,922** | **−8,941** @14:26 |
| 10-27 | 10:04:15 → 10:05:15 | 22,800 | 144.65 | 56.60 | +5,723 | 161 | **+5,563** | −1,791 @10:21 |

Same trade, same clock, opposite outcomes: 10-19 fell 252 pts under the strike at the
low, 10-27 drifted 47 pts. The 10-19 mark reached **2.1× the premium sold** (at 14:26,
not at the spot low — the IV bid arrived after the move) while there was still 49 min
left.

**11:00 — coin flip, and the losing side is a −₹3.9 k**

| date | body | CE / PE sold | premium | exit 15:15 | gross | costs | net | worst mark |
|---|---|---|---|---:|---:|---:|---:|---:|
| 10-19 | 23,050 | 61.80 / 60.20 | 122.00 | 179.65 | −3,747 | 128 | **−3,876** | −5,831 @14:26 |
| 10-27 | 22,750 | 78.10 / 51.70 | 129.80 | 59.70 | +4,557 | 153 | **+4,403** | −10 |

**13:30 — the cell that pays (and the recommended rule)**

| date | strikes (PE / CE) | entry premium | exit premium | gross | costs | net | worst mark |
|---|---|---|---:|---:|---:|---:|---:|
| 10-19 | 22,800 / 22,900 | 23.90 + 26.50 = **50.40** | 3.50 + 12.40 = **15.90** | +2,242.5 | 108.1 | **+2,134** | −₹65 |
| 10-27 | 22,650 / 22,750 | 40.60 + 17.50 = **58.10** | 1.45 + 44.50 = **45.95** | +789.8 | 115.8 | **+674** | ₹0 |

(For comparison, the 13:30 ATM straddle: 10-19 sold 90.65 → bought 49.85 = **+2,506**;
10-27 sold 98.55 → bought 89.40 = **+464**. Costs 146 / 130.)

### 4.3 Per-day answer sheet — recommended structure (±50 strangle)

Every 0-DTE entry that exists in the data, both exits. There is no 09:30 or 10:00 row
because that window was never collected (§2); the `morning` row is the first observable
bar.

| day | entry | sell (CE / PE) | premium sold | exit @15:00 | net @15:00 | exit @15:15 | gross | costs | net @15:15 | pin gate |
|---|---|---|---:|---:|---:|---:|---:|---:|---:|---|
| 10-19 | morning 10:34 | 23,150 / 23,050 | 80.80 | 162.60 | −5,440 | 179.30 | −6,402.5 | 122.6 | **−6,525** | pass |
| 10-19 | 11:00 | 23,100 / 23,000 | 80.20 | 115.00 | −2,384 | 129.65 | −3,214.3 | 121.2 | **−3,335** | pass |
| 10-19 | 13:30 | 22,900 / 22,800 | 50.40 | 27.50 | +1,368 | 15.90 | +2,242.5 | 108.1 | **+2,134** | pass |
| 10-27 | morning 10:05 | 22,850 / 22,750 | 100.35 | 24.60 | +4,794 | 20.50 | +5,190.3 | 123.3 | **+5,067** | pass |
| 10-27 | 11:00 | 22,800 / 22,700 | 87.05 | 23.75 | +3,987 | 22.75 | +4,179.5 | 126.0 | **+4,054** | pass |
| 10-27 | 13:30 | 22,750 / 22,650 | 58.10 | 43.75 | +814 | 45.95 | +789.8 | 115.8 | **+674** | pass |
| **10-13** | any | — | — | — | — | — | — | — | **not priceable** | no chain |

10-13 is the missing row that matters: +358 pts open→close, 433-pt range, and no chain
collected — see §7.2 for the indicative −₹1.3 k to −₹5.4 k.

Two structural notes:

* **Costs are 2.0-3.3% of premium collected** (₹108-146 on ₹3.3-6.4 k of premium).
  Round trip needs ~2.2-2.3 premium points just to break even. At 0-DTE premia this is
  not a rounding error — it is 4-5% of the gross edge.
* **10-27 13:30 is a warning about the pin.** The CE leg lost ₹1,755 (17.50 → 44.50)
  while the PE leg made ₹2,545 — a 69-pt drift inside the "pin" still turned one leg
  against us. The trade only worked because the PE decayed faster.

---

## 5. The filters — what they say, and what they do not

Values at each decision bar (0-DTE; `pin` in points and as a fraction of the straddle
premium; `range` = observed high−low up to the entry, also as a fraction of premium):

| date | entry | spot | max_pain | pin (pts / ×prem) | PCR-OI | net GEX | range ×prem | trend ×prem | pin gate | outcome |
|---|---|---|---:|---:|---:|---:|---:|---:|---|---:|
| 10-19 | morning | 23,083.5 | 23,100 | 16.5 / **0.13** | 1.08 | +1,368 | 1.54 (OR) | 0.80 | pass | **−6,922** |
| 10-27 | morning | 22,796.8 | 22,750 | 46.8 / **0.32** | 1.01 | +166 | n/a¹ | n/a¹ | pass | +5,563 |
| 10-19 | 11:00 | 23,067.3 | 23,050 | 17.2 / **0.14** | 1.01 | +7,262 | 1.56 | 0.68 | pass | **−3,876** |
| 10-27 | 11:00 | 22,769.4 | 22,750 | 19.4 / **0.15** | 1.06 | +0.8 | 0.79 | 0.21 | pass | +4,403 |
| 10-19 | 13:30 | 22,871.2 | 22,900 | 28.8 / **0.32** | 0.75 | +8,303 | 3.37 | 1.25 | pass | +2,134 |
| 10-27 | 13:30 | 22,691.4 | 22,700 | 8.7 / **0.09** | 0.98 | −75 | 1.36 | 1.07 | pass | +674 |

¹ 10-27's tape starts at 10:04:15: there is no 09:15-09:30 range and no 09:30 reference
price on that day, so both gates are uncomputable there, not "passed". The 10-19
"morning" range is the true opening range (09:15-09:30); 10-27's column at 11:00 uses
the range from the first print (10:04) instead.

**The pin filter is folklore on this sample.** It passes everything, and the *tightest*
pins (10-19, 0.13-0.14×) are two of the three losing trades. It also cannot be applied
to 10-13 at all (no chain → no max pain).

To get any statistical traction I ran the same two clocks over **every priceable tape
session** (17 trades, 0-DTE and 1-6 DTE, ATM straddle, 15:15 exit) and bucketed by the
filter value:

| gate | bucket | n | net ₹ | PF |
|---|---|---:|---:|---:|
| pin / premium | < 0.20 | 8 | +111 | **1.01** |
| | 0.20-0.30 | 2 | +766 | 4.57 |
| | 0.30-0.50 | 5 | +6,277 | n/a (5/5) |
| | ≥ 0.50 | 2 | −157 | 0.89 |
| range / premium | < 1.0 | 11 | +3,466 | 1.45 |
| | 1.0-1.5 | 5 | +1,025 | 1.63 |
| trend / premium | < 0.5 | 9 | +3,089 | 1.45 |
| | 0.5-1.0 | 5 | +2,360 | 3.14 |
| net GEX | > 0 | 11 | +5,110 | 1.65 |
| | ≤ 0 | 6 | +1,887 | 2.25 |
| PCR-OI | 0.9-1.1 | 5 | +1,714 | 1.42 |

Nothing is monotonic. The tight-pin bucket — the one everyone wants — has no edge at all
(PF 1.01) and holds the two biggest losers in the sample. GEX sign, PCR band and
day-range ratio fail to separate in the same way. **Conclusion: on this data the filter
does not earn its keep; the entry time does.**

The one exception, and it is economically motivated rather than fitted:

> **Opening-range gate** — if the 09:15-09:30 range already exceeds **1.2×** the
> straddle you are about to sell, the day has realised more than the premium implies;
> do not sell into it.
> 10-13: OR ≈ 207 vs straddle ≈ 143 = **1.45 → reject** (the trend day).
> 10-19 at 10:33 / 11:00: 190 vs 124 / 122 = **1.54 / 1.56 → reject** (the losses).
> 10-27 at 11:00: 103 vs 130 = **0.79 → pass** (the win).
> At 13:30 the ratio is mechanically ≥ 1 late in the day, so the gate is only usable
> before noon — and it rejects two 13:30 *winners* (2.10 and 1.36). Use it as a
> morning veto, never as a 13:30 selector.

---

## 6. Stops — the tail's only real defence

Same trades, ATM straddle, 15:15 exit, add an intraday buy-back at *k* × entry premium:

| trade | no stop | 1.3× | 1.5× | 2.0× |
|---|---:|---:|---:|---:|
| 10-19 morning | −6,922 | **−2,865** (12:02) | −4,278 (12:05) | −8,498 (13:29) |
| 10-19 11:00 | −3,876 | **−2,538** (12:16) | −4,148 (13:20) | −3,876 (no trig) |
| 10-27 morning | +5,563 | +5,563 | +5,563 | +5,563 |
| 10-27 11:00 | +4,403 | +4,403 | +4,403 | +4,403 |
| both 13:30 | +2,970 | +2,970 | +2,970 | +2,970 |

A **tight (1.3×) stop halves the trend-day loss.** A **wide (2.0×) stop is worse than no
stop** on 10-19: it fired at 13:29 for −8,498, the mark then went further against us to
−8,941 at 14:26, and by 15:15 the position had recovered to −6,922 — so the wide stop
locked in a loss near the worst point instead of letting the pin reassert. Stops on short
0-DTE are path-dependent in a way that a 2-session sample cannot resolve — but the *shape*
of the result is robust: you cannot filter your way out of the trend day, you can only
size and stop out of it.

---

## 7. The tail, priced

### 7.1 Analytic — what a short straddle does on a trend day

Premium sold ≈ 130 pts (0.55% of spot at 11:00; 65 qty). P&L ignores the residual time
value at 15:15, which makes the late-day numbers slightly conservative:

| index move from strike | exit value | P&L / lot |
|---|---:|---:|
| 0.5% (~114 pts) | 114 | **+₹1,040** |
| 1.0% (~228) | 228 | **−₹6,370** |
| 1.5% (~342) | 342 | **−₹13,780** |
| 2.0% (~456) | 456 | **−₹21,190** |
| 3.0% (~684) | 684 | **−₹36,010** |

One 2% day costs ~**15 flat 13:30 afternoons**. Two lots cost twice that. There is no
upper bound on the call side; the put side is bounded by the strike (₹14.6 L/lot at
22,500, i.e. the index going to zero). Both bounds are irrelevant next to the fact that
the position is short gamma while it is held into the last 15 minutes of the contract's
life, with no hedge.

### 7.2 Empirical — 2026-10-13 (unpriceable, so indicative only)

No chain was collected, so this day is **excluded from every headline stat**. Premiums
are inferred from the straddle/spot ratio observed at the same clock on 10-19 and
10-27 (0.53-0.57% at 11:00, 0.40-0.43% at 13:30) scaled by √T; assume ±20%. 15:15 spot
≈ 22,705.

| entry | strike | premium (inferred) | 15:15 value | net / lot (indicative) |
|---|---|---:|---:|---:|
| 09:30 | 22,500 | ~143 | ~205 | **≈ −₹4.2 k** |
| 10:00 | 22,550 | ~137 | ~155 | **≈ −₹1.3 k** |
| 11:00 | 22,500 | ~124 | ~205 | **≈ −₹5.4 k** |
| 13:30 | 22,550 | ~94 | ~155 | **≈ −₹4.1 k** |

All four entries lose, and the move was monotone, so **every** entry would have been
stopped out before 15:00 — a stop limits the damage, it does not avoid it. **This single
session would have taken back both priceable winners (+₹2,808) and then some.**

### 7.3 What the two priceable days actually prove

10-19 is the same mechanism in miniature: sold at 11:00 for 122, marked at 211 by
14:26 (−₹5,831 unrealised), finished at 179.65 (−₹3,876 realised). The loss was not a
fluke of the close — it was the *mark* that would have forced a discretionary exit.

---

## 8. Robustness outside 0-DTE (and why the afternoon effect is 0-DTE-specific)

Same trade — ATM straddle, sell, same-day 15:15 exit — on every priceable tape session
(front expiry, **1-6 DTE**, so premiums are 2-3× larger and the P&L is not comparable):

| entry | n | net ₹ | PF | win | maxDD |
|---|---:|---:|---:|---:|---:|
| 11:00 | 8 | +3,067 | 1.45 | 5/8 | −6,239 |
| **13:30** | **9** | **+3,930** | **2.56** | **6/9** | **−1,637** |
| 13:30, 0-DTE only | 2 | +2,970 | n/a | 2/2 | 0 |
| 13:30, 1-6 DTE only | 7 | +959 | 1.38 | 4/7 | −1,637 |
| 11:00, 1-6 DTE only | 6 | +2,540 | 1.85 | 4/6 | −2,363 |

The 1-6 DTE sample does **not** show the afternoon advantage (11:00 +₹2,540 beats 13:30
+₹959). So "sell at 13:30" is **not** a general intraday drift — it is the 0-DTE theta
curve: with two hours left, the premium is decaying at its fastest and the day has
already shown its hand. Treat the 13:30 rule as a 0-DTE rule only.

The desk's own paper book agrees with the mechanic and with the prices: the
`nifty_open_straddle` journal entry for 10-19 bought the 23,100 straddle at
**10:34:21 for 124.00** — the exact premium this replay sells in its morning cell — and
the `nifty_vrp` short straddles on 10-14/10-15/10-16 (1-3 DTE, morning entries) made
+₹1,355 / +₹2,459 / +₹3,060. On 10-19 the desk sold the 22,850 straddle at 14:20-14:23
for 74.20 / 70.85 and covered at 66.85 / 52.50 (+₹419 and +₹2,317) — the same trade as
this study's 13:30 cell, one hour later, at a smaller premium. Independent confirmation
that the fills and the direction are right.

---

## 9. The rule, stated exactly

```
Universe   NIFTY, expiry == today (0-DTE only)
Entry      13:30 IST, decision on the 13:29 bar, fill on the next print
Structure  short ATM ±50 strangle: sell ATM+50 CE and ATM−50 PE
Size       1 lot per leg (65 qty), margin ≈ ₹3.85 L (2 × 13% × spot × 65)
Gate       skip if |spot − max_pain| > 0.35 × straddle premium      (never fired here)
           skip if entry < 12:00 and 09:15-09:30 range > 1.2 × straddle
Stop       buy back at 1.3 × entry premium (intraday mark)
Exit       15:15 IST, or the stop, whichever first
Never      hold past 15:15; never add; never sell the same expiry twice in a day
```

Measured: **+₹2,808 over 2 sessions, 2/2, realized DD ₹0, worst mark −₹65, 0.73% of
margin over the two sessions, costs 3.1-3.3% of premium.** With 1 pt/leg of slippage the
net falls to +₹2,547 (−9%); with 2 pts to +₹2,285. Include 10-13 at its indicative
−₹4.1 k and the three-session total is **−₹1.3 k** — i.e. the rule is a *small* positive
carry that one trend day wipes out.

---

## 10. Caveats (read before quoting any number)

1. **n = 2.** Three 0-DTE sessions exist; 10-13 has no chain. Two trades cannot establish
   an edge, a PF, or a drawdown. PF is reported as *n/a* rather than ∞ because 2/2 wins
   is not a profit factor.
2. **09:30 and 10:00 entries were never observed.** The "morning" row is 10:04:15
   (10-27) / 10:33:29 (10-19). Any claim about the first hour of a 0-DTE session is
   outside this data.
3. **Fills are last-traded prices, not the bid.** A seller receives the bid. The tape has
   no bid/ask, so the headline is LTP-filled; §9 gives the 1-2 pt/leg sensitivity.
   Intraday 0-DTE ATM spreads are ~0.5-2 pts, wider at 09:15 and after 15:15.
4. **Costs** use `option_round_trip_cost(is_short=True)` at `upstox-2026-10-21-v2`
   (₹30/order capped at 2.5% of turnover, 0.15% STT on sell premium, GST, stamp, IPFT).
   They are 2-3% of premium — a 0.2 pt/leg change in the schedule moves the net by ~5%.
5. **Margin** is `sell_margin_estimate` = max(13% of notional, ₹6,000) **summed over the
   two legs** — deliberately conservative. Real SPAN nets the short strangle's legs, so
   the true margin is lower and the return on margin higher.
6. **No look-ahead:** decision bar ≤ clock, fill on the *next* bar; exits fill on the
   first bar at/after the exit clock. max_pain / PCR / GEX are the repo's own
   computation from the same chain, not the exchange's official numbers.
7. **15:15 is `CONTINUOUS_CLOSE`** in `options_paper/spec.py`. Options trade to 15:30, but
   liquidity thins and the underlying's closing auction (15:30) makes the last 15 minutes
   a gap risk. 15:00 is the conservative exit; it costs ~₹626 of the ₹2,808.
8. **10-13 is model-priced**, not tape-priced. Its premium is inferred from the other two
   days' straddle/spot ratio (±20%) and it is excluded from all headline statistics.
9. **Sample period** is one expiry cycle in Oct 2026, with ATM 0-DTE IV of **25-32%** in
   the tape. A high-vol month would double the premium *and* the moves; the ratio, not the
   rupees, is what travels.
10. **The short straddle is unbounded on the call side.** 0-DTE removes the overnight gap
    but not the intraday trend. The 10-13 session is the proof and it is inside this
    sample, not hypothetical.

---

## 11. Reproduce

Everything above is a pure function of the tape rows:

1. load `experiments/data/nifty_tape/<date>.jsonl`, keep rows with a non-empty `chain`;
2. ATM = `round(spot/50)*50` at the decision bar; legs = ATM (straddle) or ATM±50/±100;
3. entry premium = sum of that leg's LTP on the **next** row (CE = `chain[k][0]`,
   PE = `chain[k][1]`);
4. exit premium = same legs' LTP on the first row at/after 15:00 / 15:15;
5. per leg `option_round_trip_cost(entry, exit, 65, is_short=True)`, sum gross/costs/net;
6. margin `2 × sell_margin_estimate(spot, 65, 1)`;
7. max adverse mark = worst `(Σ leg LTP − entry premium) × 65` between fill and exit.

Scripts were run out-of-tree (read-only constraint); only this file was written.
