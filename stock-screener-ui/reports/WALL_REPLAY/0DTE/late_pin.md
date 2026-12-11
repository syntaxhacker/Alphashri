# 0-DTE late-day pin — is there a trade in it?

*Paper replay only, no live orders. Signal read on bar `t`, fill on `t+1`. Costs from
`options_paper/costs.py` (`option_round_trip_cost(..., is_short=True)`), margin from
`sell_margin_estimate`. 1 lot = 65 qty. Nothing in `scripts/`, `options_paper/` or `api/`
was modified.*

---

## TL;DR

| | |
|---|---|
| **Sessions that are actually 0-DTE** | **3** — 2026-10-13, 10-19, 10-27 (`expiry == session date`). **10-13 has no option chain**, so only **2 sessions are priceable**. |
| **Best rule** | **Short the straddle at the max-pain strike at 13:30, buy back at 14:45.** |
| **Net (2 priceable 0-DTE days)** | **+₹3,069** — 10-19 **+₹1,732**, 10-27 **+₹1,337**. 2/2, PF ∞ (no losing trade), DD ₹0, **+23.6 pts/trade**. |
| **Pooled with 5 non-0-DTE control sessions** | **+₹4,702**, 7 trades, win **86%**, **PF 7.4**, max DD **−₹736**, worst day **−₹736** (10-21). |
| **Adding 10-13 (P&L modelled)** | **+₹3,316** over 8 sessions, win **75%**, **PF 2.56**, max DD **−₹736**, worst day **2026-10-13 ≈ −₹1,386** (range −₹517 … −₹2,250 by IV). |
| **The pin filters** | **All four fail.** `\|spot−MP\| ≤ 15` and "MP stable 30 min" are *anti*-predictive (mean −₹446 and +₹126 when they fire, vs +₹481/+₹715 when they don't). `≤ 50`, "30-min range < straddle" and "spot inside walls" fire on **100%** of 0-DTE cells — no information at all. |
| **What actually earns** | **Time in the trade**, not the pin: entry 13:00/13:30 → +₹700 avg, 14:00 → +₹235, **14:30 → −₹319**. Exit at 14:45 → +₹501, 15:15 → +₹531, but 15:15 doubles the tail. |
| **Worst day** | **2026-10-13** — max pain *chased* the spot up 172 pts into the close; the same entry/exit loses ≈ −₹1.4k (and ≈ −₹4.5k if held to 15:15). It passes the `≤25`, stable-MP and inside-walls tests — only `≤15` rejects it. |

**Verdict:** the late-day pin is real as a *tape* phenomenon but not as an *edge*. What pays is
selling 0-DTE premium at 13:00–13:30 and being flat by 14:45; the max-pain distance adds nothing,
and the tightest pins were the worst trades. On 2 priceable sessions this is a hypothesis, not a book.

---

## 1. Sessions

Expiry is taken from the tape's own `expiry` field, not a calendar guess.

| session | dow | tape expiry | DTE | bars | window | chain? | class |
|---|---|---|---|---|---|---|---|
| 2026-10-13 | Tue | 2026-10-13 | 0 | 140 | 12:04–15:29 | **no** (`walls`/`max_pain` only, no `chain`, no `atm_strike`) | **0-DTE, pin-only** |
| 2026-10-14 | Wed | 2026-10-19 | 5 | 305 | 09:26–14:52 | no | control-less |
| 2026-10-15 | Thu | 2026-10-19 | 4 | 253 | 09:15–15:29 | no | control-less |
| 2026-10-16 | Fri | 2026-10-19 | 3 | 276 | 09:27–15:29 | no | control-less |
| 2026-10-19 | Mon | 2026-10-19 | **0** | 217 | 10:33–15:28 | yes (1-min) | **0-DTE (Monday expiry — holiday-shifted)** |
| 2026-10-21 | Wed | 2026-10-27 | 6 | 377 | 09:15–15:29 | yes | control |
| 2026-10-22 | Thu | 2026-10-27 | 5 | 338 | 09:18–15:29 | yes | control |
| 2026-10-23 | Fri | 2026-10-27 | 4 | 358 | 09:32–15:29 | yes | control |
| 2026-10-26 | Mon | 2026-10-27 | 1 | 360 | 09:23–15:22 | yes (+10 s) | near-0-DTE, excluded from control |
| 2026-10-27 | Tue | 2026-10-27 | **0** | 308 | 10:04–15:29 | yes (1-min **and** 10 s) | **0-DTE** |
| 2026-10-28 | Wed | 2026-11-03 | 6 | 251 | 11:19–15:29 | yes (+10 s) | control |
| 2026-10-29 | Thu | 2026-11-03 | 5 | 356 | 09:16–15:29 | yes (+10 s) | control |
| 2026-10-30 | Fri | 2026-11-03 | 4 | 369 | 09:21–15:29 | yes (+10 s) | control |

Two hard data limits, stated up front:

1. **10-13 cannot be priced.** Its tape carries `spot / ce_oi / pe_oi / max_pain / flip / walls`
   but no `chain` and no `atm_strike`, and no `nifty_snapshots/2026-10-13` and no option candles
   covering October (the per-strike parquet archive ends 2026-09-25). Every leg prices as missing.
   I model it in §7 with Black-Scholes and label it as an estimate.
2. **The 10 s chain only exists for 10-26 … 10-30.** 10-19 is priced off the 1-min tape chain,
   10-27 gets the 10 s median fills. Both are LTP (no bid/ask).

---

## 2. Method

```
decision  : bar close at t ∈ {13:00, 13:30, 14:00, 14:30}   (spot, max_pain, walls, chain)
fill      : first 30 s window at/after t+60s  → price = MEDIAN LTP of that window
exit      : first 30 s window at/after the exit clock, same median rule
structure : 1 lot short, 65 qty, per-leg round trip via option_round_trip_cost(is_short=True)
margin    : sell_margin_estimate(spot, 65) per leg  (13% of notional, floor ₹6,000)
```

Median-over-30 s instead of a single snapshot matters: on 10-27 the 22,700 CE printed 104.45 at
15:00:03 and 87.55 at 15:00:20 with the spot moving 8 points. A single tick moves the P&L by ₹1,100.

Structures tested (all short):

| tag | legs |
|---|---|
| `MP_STRAD` | CE + PE at `round(max_pain/50)*50` |
| `ATM_STRAD` | CE + PE at `round(spot/50)*50` |
| `MP_STR50` / `MP_STR100` | strangle at MP ±50 / ±100 |
| `WALL_STR` | CE at the nearest call-wall strike **above** spot + PE at the nearest put-wall strike **below** spot (correct-side selection; the raw `walls[0]` list is often on the wrong side near expiry) |
| `CE_WALL` / `PE_WALL` | one-sided short at the wall |

Grid = 7 structures × 4 entries × 5 exits × 2 priceable days (up to 280); **266 cells actually
fill** — the rest are missing a max-pain strike in the chain, a same-clock exit, or an unsellable
leg. Plus 798 control cells on the non-0-DTE sessions.

---

## 3. The card, 13:30 and 14:00

Levels are index points; `strad` and `rng30` are premium/range points. `strad` = ATM CE+PE at the
nearest 50. `walls` = nearest put/call wall on the correct side.

| day | t | spot | max pain | dist | straddle | rng30 | put/call wall | MP stable 30 m | IV | GEX | PCR |
|---|---|---|---|---|---|---|---|---|---|---|---|
| **10-13** | 13:30 | 22,530 | 22,550 | −19 | n/a | 29 | 22,500 / 22,550 | ✔ | n/a | n/a | 1.18 |
| | 14:00 | 22,552 | 22,550 | **+2** | n/a | 34 | 22,550 / 22,600 | ✔ | n/a | n/a | 1.20 |
| **10-19** | 13:30 | 22,870 | 22,900 | −30 | 90.7 | 70 | 22,800 / 22,950 | ✘ | 26.9 | +9,046 | 0.74 |
| | 14:00 | 22,871 | 22,900 | −29 | 80.4 | 42 | 22,800 / 23,000 | ✔ | 29.8 | +7,171 | 0.77 |
| **10-27** | 13:30 | 22,682 | 22,700 | −18 | 98.6 | 77 | 22,600 / 22,700 | ✘ | 34.2 | −163 | 0.97 |
| | 14:00 | 22,694 | 22,700 | **−6** | 81.6 | 18 | 22,600 / 22,800 | ✔ | 35.2 | −50 | 0.96 |

The tightest pin of the whole study (10-27, `dist = −6` at 14:00, 30-min range 18.2) was **not**
the best trade: the same-day 13:30 entry with a 12-point wider distance made +₹1,337 vs +₹746.

### Did the pin hold?

| day | MP at 13:30 | close | miss |
|---|---|---|---|
| 10-13 | 22,550 | 22,722 | **+172** |
| 10-19 | 22,900 | 22,874 | −27 |
| 10-27 | 22,700 | 22,750 | +50 |

Max pain on a 0-DTE is a **lagging centre of open interest, not a magnet**. On 10-13 it walked
22,550 → 22,600 → 22,650 → 22,700 through the afternoon, chasing the spot upward the whole way, and
still finished 22 points behind it. Fraction of post-13:00 minutes with `|spot − MP| ≤ 15`:
**50% (10-13), 11% (10-19), 52% (10-27)**; `≤ 50`: **87% / 92% / 96%**. A "pin filter" at 50 points therefore fires on essentially every minute of every expiry afternoon.

---

## 4. 0-DTE matrix (₹ net per lot, 65 qty) — selected structures

Two rows per structure/entry: 10-19 then 10-27. `MP_STRAD` covers all four entries; the other
structures are shown at 13:30 (the entry the rest of the report argues for). The full 266-cell grid
is aggregated in §4's dose-response and §5.

| structure | entry | day | 14:30 | 14:45 | 15:00 | 15:10 | 15:15 |
|---|---|---|---|---|---|---|---|
| `MP_STRAD` | 13:00 | 10-19 | −938 | +556 | +1,361 | −59 | +870 |
| | | 10-27 | −3,113 | +918 | +2,146 | +2,050 | +2,344 |
| | 13:30 | 10-19 | +956 | **+1,732** | +2,470 | +2,045 | +2,791 |
| | | 10-27 | +934 | **+1,337** | −376 | +172 | −75 |
| | 14:00 | 10-19 | +249 | +1,025 | +1,763 | +1,338 | +2,084 |
| | | 10-27 | +343 | +746 | −966 | −418 | −665 |
| | 14:30 | 10-19 | — | +849 | +1,587 | +1,162 | +1,907 |
| | | 10-27 | — | −71 | −1,783 | −1,236 | −1,482 |
| `ATM_STRAD` | 13:30 | 10-19 | +1,236 | +1,083 | +1,494 | +2,420 | +2,499 |
| | | 10-27 | +934 | +1,337 | −376 | +172 | −75 |
| | 14:30 | 10-19 | — | −331 | +80 | +1,005 | +1,085 |
| | | 10-27 | — | **−1,716** | **−4,163** | −3,533 | −3,895 |
| `MP_STR50` | 13:30 | 10-19 | +876 | +1,571 | +2,175 | +1,902 | +2,429 |
| | | 10-27 | +884 | +1,229 | −115 | +330 | +156 |
| `MP_STR100` | 13:30 | 10-19 | +704 | +1,162 | +1,480 | +1,410 | +1,618 |
| | | 10-27 | +662 | +916 | +229 | +514 | +451 |
| `WALL_STR` | 13:30 | 10-19 | +892 | +1,173 | +1,541 | +1,729 | +1,906 |
| | | 10-27 | +1,360 | −190 | −2,358 | −1,737 | −2,097 |
| `CE_WALL` | 13:30 | 10-19 | +505 | +227 | +388 | +779 | +729 |
| | | 10-27 | +1,126 | −1,023 | −3,228 | −2,613 | −2,993 |
| `PE_WALL` | 13:30 | 10-19 | +387 | +946 | +1,154 | +949 | +1,177 |
| | | 10-27 | +234 | +833 | +870 | +876 | +896 |

**Grid health: 72% of the 266 cells are profitable** (10-19: 89%, median +₹956; 10-27: 55%, median
+₹172). That number is itself the finding — on these two days almost *any* short-premium structure
made money, so a rule that is "positive on both days" is not evidence of anything.

### Dose-response (mean ₹, `ATM_STRAD`, n=2 per cell)

| entry \ exit | 14:30 | 14:45 | 15:00 | 15:10 | 15:15 |
|---|---|---|---|---|---|
| **13:00** | −1,150 | +1,254 | +2,237 | +1,976 | +2,496 |
| **13:30** | +1,085 | +1,210 | +559 | +1,296 | +1,212 |
| **14:00** | +378 | +503 | −148 | +589 | +505 |
| **14:30** | — | **−1,024** | **−2,042** | −1,264 | −1,405 |

Monotone in entry time, flat-to-rising in exit time. That shape — not any single cell — is the
result: **the later you enter, the worse it gets; the later you exit (up to ~15:15), the better it gets.**

---

## 5. Filter verdict — every hypothesis fails

Tested on all 266 0-DTE cells (mean ₹ of the trades the filter takes vs the ones it rejects). The
distance hypothesis is tested at all three thresholds the brief asked for.

| filter | fires on | mean ₹ taken | mean ₹ skipped | verdict |
|---|---|---|---|---|
| `\|spot − MP\| ≤ 15` | **0/8** entries at 13:30 (35/266 cells) | **−446** | +481 | **anti-predictive** — the tightest pins are the worst trades |
| `\|spot − MP\| ≤ 25` | 2/8 entries (105/266) | +104 | +524 | no edge |
| `\|spot − MP\| ≤ 50` | **266/266 (100%)** | +359 | — | **no information** |
| last-30-min range < straddle | **266/266 (100%)** | +359 | — | **no information** |
| max pain stable for 30 min | 161/266 | **+126** | +715 | **anti-predictive** |
| spot inside walls | **266/266 (100%)** | +359 | — | **no information** |

Two of the filters are tautologically true on a 0-DTE afternoon: the ATM straddle (60–99 points) is
always larger than the prior 30-minute range (18–77), and the walls are 25–200 points out with the
spot between them by construction. They cannot select anything.

The `≤15` and "stable MP" results are the interesting ones, and they have a mechanical reading:
a short straddle wants the **strike offset from the spot**. `dist ≈ 0` means you start at maximum
gamma with zero cushion and pay the full move 1:1 from the first point; `dist = −30` gives 30 points
of directional cushion for the same premium. Beware the confound: on both days the spot sat *below*
max pain all afternoon and rallied on both days, so the sign of this effect is partly a directional
accident in a 2-day sample.

Would the filters have taken the worst day? On 10-13 at 13:30: `≤25` ✔, `MP stable` ✔,
`inside walls` ✔, `range < straddle` ✔ (once a modelled straddle price exists). **Yes — everything
except the `≤15` test, which would have missed the day for the wrong reason.**

---

## 6. Best rule and its numbers

```
ENTRY  13:30   short straddle at K = round(max_pain / 50) * 50
EXIT   14:45   buy back, no stop, no adjustment
SIZE   1 lot (65)
```

| day | legs | entry | exit | gross | costs | **net** | pts | margin |
|---|---|---|---|---|---|---|---|---|
| 2026-10-19 | 22,900 CE + 22,900 PE | 98.25 | 69.20 | +1,888 | 156 | **+1,732** | +26.6 | ₹3.87 L |
| 2026-10-27 | 22,700 CE + 22,700 PE | 89.90 | 67.10 | +1,482 | 145 | **+1,337** | +20.6 | ₹3.83 L |
| | | | | **+3,370** | **301** | **+3,069** | +23.6 | |

- **PF ∞ (2/2), win 100%, max DD ₹0** — degenerate by construction, n=2.
- Costs are **8–10% of gross** (₹145–156 per straddle) — much lighter in relative terms than the
  26% drag the sibling wall-book study measured (`wall_book.md`), because the 0-DTE premium is
  90 points, not 370.
- **Return on margin: 0.35–0.45% per trade** on ≈₹3.85 L blocked. Once a week, so ~0.4%/week, not
  a business on its own.

### Same rule on the 5 non-0-DTE control sessions

| day | DTE | dist | straddle | entry → exit | net |
|---|---|---|---|---|---|
| 10-21 | 6 | −169 | 350.1 | 372.65 → 380.90 | −736 |
| 10-23 | 4 | −186 | 293.8 | 298.80 → 289.00 | +449 |
| 10-26 | 1 | −50 | 217.9 | 211.05 → 207.35 | +66 |
| 10-28 | 6 | +25 | 374.5 | 373.60 → 356.40 | +919 |
| 10-30 | 4 | +63 | 249.2 | 254.70 → 237.55 | +934 |
| | | | | | **+1,633** |

PF 3.22, win 80%, worst −₹736, **+5.0 pts/trade vs +23.6 on 0-DTE**. This is the sanity check that
matters: the *same* structure, same entry, same exit, earns ~5× more per trade when the option has
only hours to live. The edge is 0-DTE theta, not the pin.

### Pooled

| sample | n | net | win | PF | max DD | worst |
|---|---|---|---|---|---|---|
| 0-DTE priced | 2 | **+3,069** | 100% | ∞ | 0 | +1,337 |
| + 5 control (≙ +1,633) | 7 | **+4,702** | 86% | 7.4 | −736 | −736 |
| + 10-13 modelled (−1,386) | 8 | **+3,316** | 75% | **2.56** | −736 | **−1,386** |

Slippage sensitivity: 1 point against you on each leg at entry **and** another point on each leg at
exit (1 point each way, per leg) costs **₹260 per straddle** — 10-19 +1,732 → +1,472, 10-27
+1,337 → +1,075. The rule survives, but ~8% of the net is fill quality.

---

## 7. Worst day — the late-day gamma tail

### 2026-10-13 (P&L modelled; the tape has no chain)

The path is real, only the premiums are estimated:

| t | spot | max pain | dist | rng30 | walls |
|---|---|---|---|---|---|
| 13:30 | 22,530 | 22,550 | −19 | 29 | 22,500 / 22,550 |
| 14:00 | 22,552 | 22,550 | +2 | 34 | 22,550 / 22,600 |
| 14:30 | 22,597 | 22,600 | −3 | 49 | 22,550 / 22,600 |
| 15:15 | 22,702 | 22,650 | +52 | 53 | 22,650 / 22,750 |

**+172 points between the 13:30 entry and 15:15**, straight through a 22,550 strike. Black-Scholes
(entry at 120 min to close, exit at intrinsic + 15 min):

| entry IV | entry straddle | exit 14:45 | net @14:45 | exit 15:15 | net @15:15 |
|---|---|---|---|---|---|
| 25% | 69.7 | 104.3 | **−2,250** | 152.1 | −5,353 |
| 30% | 83.0 | 104.3 | **−1,386** | 152.1 | −4,488 |
| 35% | 96.4 | 104.3 | **−517** | 152.1 | −3,619 |

The 14:45 exit cuts the loss by **3–4×** versus holding to 15:15. That single day is the tiebreaker
between the two exits that otherwise look statistically identical (§4).

### The tail lives in the last 30 minutes

| day | ATM straddle 13:30 → 14:45 → 15:15 | max excursion 14:45→close | IV 13:30 → 15:15 |
|---|---|---|---|
| 10-19 | 90.7 → 69.2 → 49.9 | 29 pts | 26.9% → **45.4%** |
| 10-27 | 98.6 → 67.3 → 59.7 | **51 pts** | 34.2% → **59.8%** |

On 10-27 you are short a 60-point straddle with 30 minutes left and the spot prints a 51-point
excursion. The 14:30 entries are the same tail from the other side: `ATM_STRAD` 14:30 on 10-27 lost
**−₹1,716 / −₹4,163 / −₹3,895** at 14:45 / 15:00 / 15:15, because with 60 minutes left the premium
(68–74 points) no longer covers the realised move (87 points) and there is no theta left to pay for it.

And IV *rises* into the close (26.9 → 45.4, 34.2 → 59.8). The exit is not a clean theta harvest:
you buy back at 15:15 in a 45–60% vol market, and the 15:00 prints are erratic for that reason
(10-27 `MP_STRAD` 13:30: +1,337 at 14:45 → −376 at 15:00 → −75 at 15:15, on a spot that moved 25 points).

---

## 8. Caveats

1. **n = 2 priceable 0-DTE sessions.** The headline PF is infinite because there is no losing trade
   to divide by. The pooled 8-session PF of **2.56** is the only number here with a non-degenerate
   denominator, and it leans on 5 sessions that are *not* 0-DTE. Treat the whole thing as a
   description of two Tuesdays.
2. **72% of all 266 grid cells were profitable.** When almost every short-premium cell wins, "it won
   on both days" is the base rate, not an edge. The dose-response (§4) and the structure comparison
   (0-DTE vs 4-6 DTE, +23.6 vs +5.0 pts) are the only signals that survive that observation.
3. **10-13's P&L is modelled** (BS at 25/30/35%, intrinsic-converging exit). Direction and rough size
   are reliable — a 172-point move through the strike is a disaster at any IV — but do not quote the
   rupee figure as data.
4. **Quote/spot synchronisation is worse than the trade size.** Put-call parity on the 10-27 15:00
   tape implies a forward **23 points above** the printed spot, while agreeing to within 3 points at
   14:00/14:30. Across the sample the implied-forward basis ranges **−29 … +24**. A 20–30 point sync
   error is 25–35% of a 90-point straddle: **any single-cell difference below ~₹1,500 is noise.**
5. **LTP fills, no bid/ask.** Median-over-30 s removes tick noise but not the spread. A
   1-point-each-way haircut on each leg costs ₹260/trade (§6). Deep-OTM wall legs (premium < 0.5)
   were rejected as unsellable rather than filled at a fantasy price.
6. **Margin, not risk capital.** ₹3.85 L blocked for ₹1.3–1.7k = 0.35–0.45%. One expiry a week. The
   strategy has no stop, so the real risk is the 10-13 shape (−₹4.5k if held to 15:15), not the
   ₹3.85 L margin.
7. **Settlement basis.** Nifty options cash-settle on the exchange's closing value, not the 15:15
   print. The repo already hard-codes `FORCE_EXIT = (15,10)` for this reason; exiting at 14:45 is
   inside continuous trading and avoids the 15:30 Closing Auction Session problem entirely.
8. **Vendor expiry drift is real here.** 10-19 was a **Monday** expiry (holiday-shifted off Tuesday)
   and the tape's own `expiry` field is the only thing that got it right. Never infer 0-DTE from the
   weekday.

---

## 9. Recommended playbook entry (paper only)

> **0-DTE short-premium: sell the max-pain straddle at 13:00–13:30, be flat by 14:45.**
> Do **not** screen on the max-pain distance, max-pain stability, "range < straddle" or "inside the
> walls" — none of them selected anything on 0-DTE and two were backwards.
> **Never enter after 14:00** (14:30 entries: −₹319 avg across structures, −₹1.0k to −₹4.2k for the
> ATM straddle).
> **Size for a one-straddle adverse move, not for a stop you don't have.** Nothing observable at
> 13:30 separated 10-13 (−0.1 to −0.5 straddle at 14:45, −0.8 if held to 15:15) from 10-19 and
> 10-27 (+0.25 … +0.3 straddle): same distance, same MP stability, inside the walls, range <
> straddle. The filters cannot protect you, so the size has to.

---

## 10. Reproduce

Harness (private copies, nothing in the repo touched):
`/tmp/opencode/sub_pin0dte/pin.py` (data + fills), `final.py` (grid), `extra.py` (costs/margin/filters).
Data: `experiments/data/nifty_tape/<date>.jsonl`, `experiments/data/nifty_chain10s/<date>.jsonl`
(10-26…10-30 only). Costs: `options_paper/costs.py`.
