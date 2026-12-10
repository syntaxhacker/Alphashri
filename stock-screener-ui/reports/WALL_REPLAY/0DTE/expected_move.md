# 0-DTE straddle: implied vs realized move (NIFTY weekly, Oct 2026)

**Scope:** paper only. No live orders, no code changes. Data: `experiments/data/nifty_tape/<date>.jsonl`
(1-min: spot, chain, max-pain, PCR), `experiments/data/nifty_reports/<date>.json` (1-min spot bars),
costs from `options_paper/costs.py`. Lot 65 per leg, 1 lot.

---

## 0. Verdict (read this first)

**There are only 2 tradable 0-DTE sessions in the window, and neither has a 09:30 print.**
The tape starts at **10:04:15** on 2026-10-27 and **10:33:29** on 2026-10-19, so the literal
"09:30 straddle" cannot be measured from observed premiums on either day. What *can* be measured is
the straddle at the first available print, held to 15:00 — same structure, ~35-80 minutes later.

On those two sessions the 0-DTE straddle was **not systematically cheap or rich — it was fair on
average and wildly wrong day to day**:

| | implied move | realized \|ΔS\| entry→15:00 | ratio | long straddle | short straddle |
|---|---|---|---|---|---|
| 2026-10-19 | 0.546% | 0.829% | **1.52× (cheap)** | **+₹5,454.73** | −₹5,723.55 |
| 2026-10-27 | 0.638% | 0.210% | **0.33× (rich)** | −₹5,629.31 | **+₹5,321.64** |
| mean | 0.592% | 0.519% | 0.88× | **−₹174.58** | **−₹401.91** |

Strict break-even test (the long pays only if \|S−K\| at 15:00 exceeds the straddle + costs, i.e. 0.557 %
on 10-19 and 0.649 % on 10-27): realized **1.62×** and **0.34×** of the requirement.

- **Long the 0-DTE straddle every day:** n=2, net **−₹175**, win 1/2, PF 0.97, maxDD −₹5,629.
- **Short the 0-DTE straddle every day:** n=2, net **−₹402**, win 1/2, PF 0.93, maxDD −₹5,724.
- Neither side is a base rate. The premium is priced at roughly the unconditional daily move, and the
  outcome is decided entirely by **whether the session trends or pins** — the two observations are the
  two extremes of that distribution (a 0.83 % one-way slide vs a 0.21 % pin at max-pain).
- **The requested "implied vs realized" rule (IV vs trailing RV) loses money** in the only sample
  available: −₹9,084, PF 0.58, 3/9 — the filter picked the losing side on 6 of 9 days.
- The best in-sample filter (narrow 09:15–09:30 range → short, wide → long) is +₹14,475 over 8 sessions,
  PF 3.18, maxDD −₹4,063, but permutation **p = 0.13** *before* correcting for the 12-cell search grid.
  That is noise, not a rule.

**One-line answer:** on this data the 0-DTE straddle is neither cheap nor rich — it is fairly priced,
and any "edge" is a bet on the day's shape that the available features did not predict.

---

## 1. Data reality: how many 0-DTE sessions actually exist here

The tape's own `expiry` field gives 3 sessions where `expiry == session date` in 2026-10-13..30:

| session | dow | expiry | tape window | option chain? | usable? |
|---|---|---|---|---|---|
| 2026-10-13 | Tue | 2026-10-13 | 12:04:50 – 15:29:06 | **no** (no `atm_strike`, no `chain`, no IV) | **no — spot only** |
| 2026-10-19 | Mon | 2026-10-19 | **10:33:29** – 15:28:02 | yes (104 strikes) | yes |
| 2026-10-27 | Tue | 2026-10-27 | **10:04:15** – 15:29:36 | yes (144 strikes) | yes |

Why only three:

- Weekly NIFTY expiry in this window is **Tuesday** (10-13, 10-27, 11-03). 2026-10-20 was a market
  holiday, so the 10-20 weekly was pulled forward to **Monday 10-19** — the `pivots.prev` of the
  2026-10-21 report points at 2026-10-19, skipping 10-20 entirely. There is no 10-20 tape because
  there was no session.
- 10-13 is a genuine 0-DTE but the recorder wrote **spot-only** rows: `atm_strike` is `null` on all
  140 rows, `chain` is empty, so no premium exists to trade. (It also has no report `intraday`, and
  its report `spot` field is a placeholder `25000.0` — that file is junk.)
- 10-14/15/16 tapes have **no option chain at all** (they are spot + OI only) and 10-15 has a 61-minute
  tape hole (09:23 → 10:24).

So the honest sample is **n = 2**, and it is a *late-entry* sample. Everything below is therefore a
**case study with base-rate context**, not a backtest.

---

## 2. Method (no look-ahead)

- **Entry:** first tape print at or after 09:30:00. On both 0-DTE days the tape starts later, so the
  entry is the first print of the day (10:04:15 / 10:33:29). ATM strike = the tape's `atm_strike`;
  legs = that strike's CE and PE `chain` prices at the entry row. Straddle = CE + PE.
- **Implied move** = straddle / spot. (Strictly the ATM straddle ≈ E|S_T − K| under the risk-neutral
  measure, so this is the expected absolute move to 15:30, not a standard deviation.)
- **Exit:** first print inside the **15:00** minute (the 15:00 bar, i.e. ≤ 15:00:59), marked at the
  **same strike** that was bought (not the drifted ATM).
- **Costs:** `options_paper.costs.option_round_trip_cost` per leg, qty = 65 → 4 executed orders for the
  straddle (₹30 brokerage cap per order + 0.15% STT on sell premium + txn/GST/stamp). Round-trip cost
  was **₹138.52** (10-19) and **₹149.81** (10-27) = **1.58–1.69 % of the premium** at 1 lot.
- **Vol units** (for the IV-vs-RV filters): 375 one-minute bars/session, 252 sessions/yr;
  `T = (minutes_to_expiry) / (375×252)`, `RV = stdev(1-min log returns) × sqrt(375×252)`.
  Premium-implied IV is inverted from the entry straddle with that same `T`, so IV and RV are on one
  scale.
- **Filters use only information available at the entry:** 09:15–09:30 range (OR15), gap
  (open vs previous close), PCR-OI and max-pain at the entry row, IV from the entry straddle,
  30-min RV on bars strictly before the entry, and previous-session RV.
  *One deliberate exception, flagged where used:* the 09:15–**09:45** opening range is **not** causal
  at a 09:30 entry and is reported only as a diagnostic.
- Both sides are simulated on identical fills: **long** = buy CE + buy PE, **short** = sell CE + sell PE.

### Two data-quality notes that change how you read this

1. **The tape's `atm_ce_iv` / `atm_pe_iv` fields are unusable on the 0-DTE.** Inverted from the same
   row's own premiums, the 0-DTE IV is **12.2 %** (10-19) and **13.6 %** (10-27) while the tape records
   **28.4 %** and **32.0 %** — a **2.33× / 2.36×** discrepancy. On the 4–6 DTE sessions the same test
   gives a consistent 1.16–1.43× (the 365- vs 252-day convention), so the field is not broken in
   general — it breaks specifically on expiry day. All IVs in this report are inverted from the
   straddle, never taken from the tape.
2. **The tape's `chain` quotes lag spot.** Put-call parity on the exit row is off by −4 to +55 points
   (e.g. `(C−P) − (S−K)` = +15.8 pts on 10-27 at 15:00). That is a stale-quote offset, not an
   arbitrage. It matters little for a **straddle sum** (the structure is delta-neutral at the strike, so
   a shift in S moves the sum only at second order: ≈0.6 pt for a 16-pt spot lag at 15:00 on the
   0-DTE), but it makes the individual legs unusable for per-leg analysis.

---

## 3. The 0-DTE day table (the deliverable)

Entry = first tape print ≥ 09:30. Exit = the 15:00 print, same strike. Costs from the repo model, 1 lot × 65/leg.

| date | entry | K | spot | CE | PE | **straddle** | **implied %** | exit straddle | multiple | realized \|ΔS\| % (entry→15:00) | max excursion % | **long P&L** | **short P&L** |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 2026-10-13 | 12:04 | — | 22,514.90 | — | — | — | — | — | — | +0.92 (12:04→15:29) | n/a | **no premiums** | **no premiums** |
| 2026-10-19 | 10:33 | 23,100 | 23,083.50 | 51.10 | 75.05 | **126.15** | **0.546** | 212.20 | 1.682 | 0.829 | 1.021 | **+5,454.73** | **−5,723.55** |
| 2026-10-27 | 10:04 | 22,800 | 22,796.75 | 79.10 | 66.35 | **145.45** | **0.638** | 61.15 | 0.420 | 0.210 | 0.533 | **−5,629.31** | **+5,321.64** |

The full-session \|open→close\| where the open is known: **10-27 = 0.180 %** (22,708.80 → 22,749.75).
10-19 has no pre-10:33 data, so only the trade window can be measured there.

Supporting detail for the two tradable days:

| | 2026-10-19 | 2026-10-27 |
|---|---|---|
| premium at risk (long) | ₹8,200 | ₹9,454 |
| costs, round trip | ₹138.52 (1.69%) | ₹149.81 (1.58%) |
| break-even premium move | +2.48 pts | +2.53 pts |
| spot move needed to break even (from K) | \|S−K\| > 129 pts = 0.557% | \|S−K\| > 148 pts = 0.649% |
| realized \|S−K\| at 15:00 | 207.8 pts = 0.90% | 51.0 pts = 0.224% |
| ↔ vs requirement | **1.62× — paid** | **0.34× — failed** |
| best long mark | +135.4 pts (14:26) | +26.75 pts (10:21) |
| worst long mark | −11.85 pts (11:20) | −86.20 pts (14:59) |
| naked-short margin (1 leg) | ≈₹1.95 L | ≈₹1.93 L |
| official close / settlement vs K | 22,888.95 → 211.05 pts | 22,749.75 → **0.25 pts** |
| realized source | tape spot only (10:33→15:28) | report 1-min bars (09:15+) |

What the two days actually were:

- **10-19 (cheap, long wins).** A Monday after a 3-day break, holiday-shifted expiry. The index was
  already 92 pts below its 23,175 day high when the tape begins at 23,083; it then ground to 22,845 at
  14:26 and closed **22,888.95** (official range 22,845–23,175 = 1.43 % of spot). The 23,100 straddle
  went 126 → 212 (1.68×) and was worth **211 at settlement**. Premium had priced 0.55 % for the rest of
  the day; the index delivered 0.90 % from the strike.
- **10-27 (rich, short wins).** Max-pain 22,750 pinned the index all afternoon; spot went 22,797 at
  10:04 → 22,749 at 15:00 and **closed 22,749.75 — 25 paise from the 22,750 strike**. The 22,800
  straddle went 145 → 61 and would have settled at ~51. The long's only escape was 10:21 at +26.75 pts;
  from there it bled all day. The session's entire range was 22,636.85–22,829.75 (0.85 %).

**The payoff shape people expect from a long straddle does not appear at this horizon.** Because the
exit is at 15:00 (30 min before expiry) and the premium is only 0.64% of spot, the observed daily
distribution is roughly symmetric: worst −58% of premium, best +68%. It is a coin flip minus 1.6%.

---

## 4. The 09:30 question, answered only where it can be

**10-27** is the one 0-DTE session with full-day 1-min spot bars, so the 09:30 *level* is known even
though the 09:30 *premium* is not. Reconstructing the 09:30 ATM (K = 22,750, S = 22,745.35, 6 h to
expiry) with the day's premium-implied IV bracketed by its own observed range (13.6 % at 10:04 to
16.5 % at the 10:21 peak):

| 09:30 straddle (synthetic) | implied move | realized 09:30→15:00 | max excursion from 09:30 | settlement \|close − K\| |
|---|---|---|---|---|
| **152 – 185 pts** (σ 13.6 – 16.5 %) | **0.67 – 0.81 %** | **0.074 %** | 0.477 % | **0.25 pts (0.001 %)** |

That is the strongest single fact in this study: on 10-27 the market paid **0.67–0.81 %** for the rest
of the day and the index finished **25 paise from the strike** — the long was never even close (the
day's maximum excursion from the 09:30 level was 0.48 %, below the implied move, let alone the
break-even). The short of the 09:30 straddle would have collected ~152–185 points gross (~₹9.9k–12.0k)
on ~₹1.9 L of margin.

**10-19 cannot be reconstructed at 09:30** — no intraday bars, no pre-10:33 tape, no opening print.
The nearest measurable entry is 10:33 and it says the opposite (cheap). So the two 0-DTE days disagree
in sign, and one of them is only measurable 4.5 h before the close.

---

## 5. Base rates: long every day, short every day

1 lot × 65/leg, entered at the first print ≥ 09:30, exited on the 15:00 print. Costs included.

| group | side | n | net | win | PF | avg | median | best | worst | maxDD |
|---|---|---|---|---|---|---|---|---|---|---|
| **0-DTE (10-19, 10-27)** | long | 2 | **−174.58** | 1/2 | 0.97 | −87 | −87 | +5,454.73 | −5,629.31 | −5,629.31 |
| **0-DTE** | short | 2 | **−401.91** | 1/2 | 0.93 | −201 | −201 | +5,321.64 | −5,723.55 | −5,723.55 |
| **DTE ≤ 1 (adds 10-26 at 09:30)** | long | 3 | **+2,837.53** | 2/3 | 1.50 | +946 | +3,012.11 | +5,454.73 | −5,629.31 | −5,629.31 |
| DTE ≤ 1 | short | 3 | −3,787.59 | 1/3 | 0.58 | −1,263 | −3,385.68 | +5,321.64 | −5,723.55 | −9,109.23 |
| DTE 4–6 (6 sessions) | long | 6 | +3,660.35 | 2/6 | 1.45 | +610 | −1,265.18 | +9,183.63 | −2,949.32 | −5,523.28 |
| **all 9 sessions** | long | 9 | **+6,497.88** | 4/9 | 1.48 | +722 | −1,148.42 | +9,183.63 | −5,629.31 | −8,140.48 |
| **all 9 sessions** | short | 9 | **−9,779.12** | 5/9 | 0.55 | −1,087 | +748.19 | +5,321.64 | −9,594.06 | −15,519.02 |

How fragile that "all 9" +₹6,498 is:

- The two best days (10-21 +₹9,184, 10-19 +₹5,455) are **₹14,638 of ₹21,105 of gross wins (69 %)**.
- Leave-one-out: drop 10-21 → **−₹2,686**; drop 10-19 → **+₹1,043**; drop either of the two biggest and
  the "edge" is gone.
- Permutation (random 4-of-9 long assignment): **P(net ≥ +₹6,498) = 0.31**. Indistinguishable from
  picking sides at random.
- Win rate 44 % with a **negative median (−₹1,148)** and a positive mean: the classic long-premium
  shape — a few trend days pay for many theta days. That is a *lottery*, not an edge, unless the trend
  days are forecastable (they were not).

**The 10-26 09:30 sanity check (DTE = 1, the closest thing to a real 09:30 0-DTE entry):** implied
1.188 %, realized |O→C| 0.855 %, long +₹3,012.11 (1.18× on the premium). It is a *1-DTE* straddle, so
most of that P&L is gamma minus one day of theta, not the 0-DTE expected move. Do not add it to the
0-DTE count.

---

## 6. Filter hypotheses — all tested, all reported

Panel = the 9 sessions with a chain (2026-10-19 … 10-30). Every rule is applied to the same fills,
long or short. "Correct" means the rule's chosen side made money.

| hypothesis | rule (causal) | n | net | PF | win | maxDD | verdict |
|---|---|---|---|---|---|---|---|
| **IV vs 30-min RV** | IV/RV30 > 1 → short, else long | 8 | +2,939.76 | 1.23 | 4/8 | −6,564.70 | weak; only **one** short fires (10-28, +₹748), the other 7 are long at 3/7 |
| **IV vs prior-day RV** (the requested "cheap vs realized") | IV/RV_prev > 1.05 → short, else long | 9 | **−9,084.15** | 0.58 | 3/9 | −15,128.84 | **loses — the filter is anti-predictive here** |
| | IV/RV_prev > 1.00 → short, else long | 9 | −4,336.13 | 0.77 | 4/9 | −12,563.27 | still loses |
| | IV/RV_prev < 0.95 → long, else short | 9 | −4,336.13 | 0.77 | 4/9 | −12,563.27 | same trades |
| **Opening range, causal (09:15–09:30)** | OR15 > 0.45 % → long, else short | 8 | **+14,475** | **3.18** | 5/8 | −4,062.97 | best in-sample; **p = 0.13**, 12-cell grid → not a rule |
| | OR15 > 0.40 % → long, else short | 8 | +3,524 | 1.62 | 4/8 | — | threshold-sensitive ⇒ noise |
| | OR15 ≤ 0.50 % → short, else long | 8 | +1,290 | 1.09 | 4/8 | — | flips sign with the threshold |
| Opening range, **non-causal** (09:15–09:45) | OR45 > 0.55 % → long, else short | 9 | +8,751.73 | 1.71 | 5/9 | −5,723.55 | **has look-ahead** (uses 09:30–09:45 at a 09:30 entry) — diagnostic only |
| **Day of week** | Mon → long, else short | 9 | +7,796.95 | 1.62 | 7/9 | −9,594.06 | looks good only because Mon=long: Mon contributes **+₹8,467** of it, the other 7 days net **−₹670**. n=2 per cell |
| **Gap** | gap < 0 → long, else short | 9 | −4,362.13 | 0.77 | 5/9 | −14,923.43 | wrong sign (10-22 gapped −0.54 % and went nowhere) |
| **Max-pain distance** | \|S−MP\| > 0.25 % → long | 9 | −16,047.03 | 0.36 | 3/9 | −19,265.11 | worst of all — distance from max-pain carries no vol info |
| **PCR (OI)** | PCR > 1.0 → long, else short | 9 | −9,649.22 | 0.55 | 5/9 | −15,424.78 | loses; PCR was 0.72–1.41, no separation |
| **Absolute IV level** | IV_prem < 13 % → long | 6 | +10,263.50 | 2.49 | 3/6 | −4,374.86 | cheap-IV days did trend, but n=6, 3/6 win, and it is one Oct cluster |

The IV-vs-RV screen deserves the emphasis because it is the one the brief asked for. On this sample it
picks the *losing* side on 6 of 9 days. Mechanically: the two "richest" 0-DTE-ish days are 10-19
(IV/RV_prev = 1.21 → short → **−₹5,724**) and 10-26 (1.11 → short → −₹3,386), and shorting those two
is exactly what a variance-risk-premium rule says to do. It is also exactly what the market punished,
because both days trended. With n=9 the VRP filter cannot be distinguished from flipping a coin —
which is the point.

---

## 7. Best rule (with its own disclaimers)

**Rule:** short the straddle when the 09:15–09:30 range is **< 0.45 %** of spot (a coiled open, the
pin setup), long it when the range is **≥ 0.45 %** (an expansion open). Entry at the first print
≥ 09:30, exit 15:00, 1 lot.

| n | net | win | PF | avg | maxDD | best | worst |
|---|---|---|---|---|---|---|---|
| 8 | **+₹14,475** | 5/8 (62.5 %) | **3.18** | +₹1,809 | **−₹4,063** | +₹9,184 (10-21) | −₹2,915 (10-29) |

| date | OR15 | side | net |
|---|---|---|---|
| 2026-10-19 | n/a (tape starts 10:33) | — | not measurable |
| 2026-10-21 | 0.481 % | long | +9,183.63 |
| 2026-10-22 | 0.615 % | long | −2,565.57 |
| 2026-10-23 | 0.385 % | short | +1,001.82 |
| 2026-10-26 | 0.608 % | long | +3,012.11 |
| 2026-10-27 | 0.410 % | short | +5,321.64 |
| 2026-10-28 | 0.616 % | long | −1,148.42 |
| 2026-10-29 | 0.392 % | short | −2,914.54 |
| 2026-10-30 | 0.263 % | short | +2,584.61 |

**Why this is not a finding:**

- Exact permutation over all 70 ways to choose 4 of the 8 days as long: **P(net ≥ +₹14,475) = 0.129**. A
  one-sided p of 0.13 on the *best* of 12 threshold variants (6 cut-offs × 2 directions) is what noise
  looks like.
- The threshold is unstable: 0.40 % → +₹3,524; 0.45 % → +₹14,475; 0.50 % (as "≤") → +₹1,290. A real
  effect does not invert between 0.40 and 0.45.
- Three of the four "narrow" shorts won **+₹5,994** in total, and the four "wide" longs made **+₹8,482**
  — of which **one day (10-21) is ₹9,184**. Drop 10-21 and the wide-open side is −₹702.
- It covers **1 of the 2 0-DTE sessions** (10-27, short, +₹5,322). The other (10-19) has no measurable
  09:15–09:30 window. So on the actual question — the 0-DTE — the rule has **n = 1**.

Verdict: reportable, not tradeable. It is the best of a small grid on 8 sessions, and it is the kind of
rule that will look excellent in a 3-month sample and vanish in a 3-year one.

---

## 8. Caveats

1. **Sample size is the whole story.** n = 2 (0-DTE), n = 3 (DTE ≤ 1), n = 9 (all sessions). With the
   observed day-to-day dispersion (σ ≈ ₹4–5 k), detecting a ₹1 k/day edge at 80 % power needs on the
   order of **100+ sessions**. Nothing here can separate a real edge from noise; every "PF" above is a
   description of 2–9 draws, not an estimate.
2. **No 09:30 entry exists on either 0-DTE day.** Entries are 10:04 and 10:33. The 09:30 (09:30-implied)
   comparison exists **only** synthetically and **only for 10-27**. The reported P&L therefore
   understates the day's total decay the short would have collected and overstates the long's chance
   (the option had already lost 10–25 % of its value by the first print).
3. **The tail is the trade.** The short's risk is unbounded; the sample's worst 0-DTE realized move is
   only 0.83 % (entry→exit; 0.90 % from the strike), and even that cost the short 70 % of the premium
   collected (−₹5,724 on ₹8,200). A single
   1.5–2 % 0-DTE trend day (a gap-and-go, an RBI/SBIN-type event) would cost multiples of every gain in
   this table. **Size for a −20 % index day, never for the stop.**
4. **Margin economics.** A naked short straddle is ~₹1.9–2.0 L per leg at 13 % of notional
   (`sell_margin_estimate`), so +₹5,322 on 10-27 is **+2.8 % of margin**, and the sample's worst short
   day is **−4.9 % of margin**. This is a 2–3 %/day-of-margin business with a fat left tail — the
   premium-based PF above flatters it.
5. **One regime.** IV 11–17 % annualised, realized |O→C| 0.09–1.21 %, India VIX ~16. October 2026 is a
   quiet tape. The "fair" verdict is a statement about a quiet tape; in a high-vol regime the 0-DTE
   premium spikes and the answer can flip to "rich".
6. **Data gaps.** (a) 10-13 has no premiums; (b) 10-20 was a holiday (no session, expiry moved to Monday);
   (c) 10-14/15/16 tapes carry no chain; (d) 10-15 has a 61-minute hole; (e) 10-14's tape records 5
   different `expiry` values across 305 rows; (f) exiting at 15:00 instead of holding to settlement is
   worth **+1.2 to +10.9 points to the long** (10-19: 212.20 at 15:00 vs 211.05 at settlement; 10-27:
   61.15 vs 50.25) — i.e. the 15:00 exit flatters the long slightly.
7. **Costs at 1 lot are 1.6–1.7 % of premium, 80 % of which is the ₹30 × 4 flat brokerage.** At 5 lots
   the drag falls to 0.43–0.65 % (₹201–268 on ₹41–47 k). A real book would trade more than one lot; the
   per-lot numbers here are the *worst case* for the strategy. It does not flip any of the signs above
   (the 0-DTE long is −₹175, not −₹5 k), but it matters for the marginal filters.
8. **Quotes, not trades.** The tape's `chain` is last-traded LTP with a 4–55 pt lag to spot at the exit
   (parity check). Straddle sums are second-order robust to that, individual legs are not.

---

## 9. What would make this answerable

1. **Capture the 09:30 chain on expiry days.** The recorder already writes the full chain every minute
   from 09:15 on normal days; the two 0-DTE days are the two where it started late (10:04, 10:33). A
   single 0-DTE session of full-day chain data would double the usable sample and make the literal
   09:30 test possible.
2. **Hold the entry fixed at 09:30:00 and record the ATM CE/PE LTP for that strike at that instant** —
   the current tape re-picks `atm_strike` every row, so a strike-drift-free study needs the strike
   recorded at entry (this study already marks the entry strike, but only because the chain carries all
   strikes).
3. **Get to ~100 0-DTE sessions** (2 years of Tuesdays) before believing any filter. At ~125 0-DTE days
   per 2.5 years, that is the realistic horizon for a PF claim.
4. **Only then test the two ideas that survived the sign test here**: (a) narrow 09:15–09:30 range →
   short, and (b) the 09:30 synthetic says the first-hour premium is where the decay is (10-27:
   0.67–0.81 % paid, 25 paise delivered). If anything is real, it is *selling the open*, not buying the
   close.

---

## Appendix — reproduction

Scratch scripts (not committed, outside the repo): `/tmp/opencode/0dte/analyze2.py` (per-day build +
P&L) and `/tmp/opencode/0dte/final2.py` (filters, permutation, 09:30 reconstruction), run with
`.venv/bin/python`. Core of it:

```python
# entry: first tape row with time >= 09:30:00 (else the first row)
# strike/legs: row["atm_strike"], row["chain"][str(int(K))][0:2]  -> CE, PE   (float keys)
straddle0 = ce0 + pe0 ; implied_pct = 100 * straddle0 / spot
# exit: last row with time <= "15:00:59", same strike K
for leg in ((ce0, ce1), (pe0, pe1)):
    rc = option_round_trip_cost(leg[0], leg[1], qty=65, is_short=...)   # options_paper/costs.py
    gross += rc["gross_pnl"]; net += rc["net_pnl"]
# vol (session basis): T = mins_to_expiry / (375*252), RV = stdev(1-min logret)*sqrt(375*252)
# IV: invert BS straddle price to sigma at that T  (tape's atm_ce_iv is NOT used: 2.3x off on 0-DTE)
# filters: OR15 = (max high - min low) of 09:15-09:30 bars / open; gap = (open - prev_close)/prev_close
#          mp_dist = spot - max_pain; pcr = row["pcr_oi"]; rv_prev = RV of the previous tape session
```

Cost model: `COSTS_VERSION = upstox-2026-10-21-v2`, brokerage `min(₹30, 2.5 % × turnover)` per order,
STT 0.15 % on sell premium, NSE txn 0.03553 %, stamp 0.003 % buy, GST 18 % on brokerage+txn+sebi+ipft.
