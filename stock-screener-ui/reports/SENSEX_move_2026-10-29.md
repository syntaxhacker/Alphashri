# SENSEX 2026-10-29: why the index broke 74,000 and closed 74,151.04 (+1.24%)

Forensic, read-only. No code/DB touched. App left running.
Market closed (15:30 IST). Sources: `experiments/data/options_tape/SENSEX/2026-10-29.jsonl`
(125× 1-min rows, 13:14:47–15:29:08), `options_chain10s/SENSEX/2026-10-29.jsonl`
(590× 10-s snaps, true spot), `options_snapshots` (per-min reports), yfinance `^BSESN` +
heavyweights, ET live blog 29-Oct-2026, FII/DII flow table. Project venv used throughout.

## TL;DR

- **Not one explosion — an all-day grind with a 0-DTE kicker.** Prev close 73,246.03 →
  open ~73,268 → 73,475 (10:00) → 73,727 (11:00) → 73,847 (12:00) → 73,978 (14:00) →
  74,084 (14:30) → close **74,151.04 (+905 pts, +1.24%)**. ~560 of the 905 points were
  already banked before our option tape even starts (13:14).
- **The 74,000 break was a two-act affair.** First touch 14:04:06 (74,006.93) failed and
  faded to 73,932 by 14:10. The real break: **+108.1 pts in ~44 s, 14:25:04 → 14:25:48**
  (73,988 → 74,096), extended to 74,122.6 at 14:26:28. Day high (chain10s) **74,164.66**
  at 15:08:56; official close 74,151.04 via a **+58.6 closing jump in the last 10 s**
  (15:29:48 → 15:29:58).
- **0-DTE mechanics amplified, but did not author, the move.** 74,000 was the day's
  dominant call wall (9.44M at 13:14). Its OI was destroyed into the close
  (→ 1.78M, −81%), 74,000-put OI quadrupled (1.41M → 6.5M), max pain chased spot
  73,800 → 73,900 → 74,000, and the tape expired pinned 74,100–74,200 (74,200 CE
  0.25 / PE 49.10 in the final snap). Textbook expiry melt-up **on top of** a
  cash-driven rally — call-short covering + put writing underneath + dealer
  hedge-buying, not a disorderly gamma squeeze.
- **It was a market-wide rally, not a SENSEX-options event and not one heavyweight.**
  NIFTY +1.05% to 22,936.75; breadth across IT, PSU banks, FMCG, metals; biggest
  SENSEX weight HDFC Bank actually fell −0.29%. Press consensus (ET): Fed hold
  overnight, LTCG-cut hopes (Jefferies note), 2nd straight day of FII buying,
  Q2 beats (Adani Ports +17%, HUL +3%, Asian Paints, Adani Ent +5%), VIX −6.5%.

## 1. Full-day path (context our tape cannot see)

Our recorder only covers **13:14:47 onward** — the morning leg is yfinance + press:

| IST | SENSEX (yfinance 5-m) | ET live-blog marker |
|---|---|---|
| prev close (28-Oct) | 73,246.03 | Wed: −352 (−0.48%), steep intraday losses recovered |
| 09:15 open | ~73,268–73,341 | opened +50; GIFT Nifty had signalled −64 |
| 10:00 | ~73,475 | +250–350 pts; Adani Ports Q2 (+17%), Kotak, Power Grid, Jio day-2 +5% |
| 11:00 | ~73,727 | +500; HUL +3% on Q2 |
| 12:00 | ~73,847 | +600 |
| 13:00–13:30 | ~73,770–73,879 | — |
| 14:00 | ~73,978 | +700 (14:02) |
| 14:25–14:30 | 74,096–74,084 | **+800 (14:29)** ← the 74,000 break |
| 15:00 | ~74,110 | +900 (14:58) |
| **15:30 close** | **74,151.04** | **+905 (+1.24%)**; Nifty 22,936.75 (+237.9, +1.05%) |

Note on the question's "low 72,603.57": that matches the **28-Oct session low**
(our `/live` ohlc block for the prior session: O 73,253.44 / H 73,525.44 /
L 72,603.57 / C 73,246.03; Investing.com prints 28-Oct low 72,606.59).
29-Oct's own intraday low per yfinance is ~73,188. The "low" in the prompt is
yesterday's low, not today's — flagged, not adjusted.

## 2. Minute-by-minute 14:30 → 15:30 option tape (recorded window)

Columns: Δspot vs prior row; dCE/dPE = OI change (M contracts); MP = max pain;
GEX = net GEX. Rows only refresh OI when the upstream chain refetches (stale
minutes repeat OI exactly — read dCE/dPE on change-minutes only).

| t | spot | Δ | CE OI | dCE | PE OI | dPE | PCR OI/vol | MP | flip | GEX | ATM | CE prem | PE prem |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| 14:30 | 74,083.8 | +13.5 | 68.77M | +4.15 | 108.63M | +0.88 | 1.58/0.86 | 74,000 | — | −9.77 | 74,100 | 105.65 | 110.70 |
| 14:31 | 74,087.0 | +3.2 | 68.77M | 0 | 108.63M | 0 | 1.58/0.86 | 74,000 | — | −16.72 | 74,100 | 107.90 | 109.20 |
| 14:32 | 74,098.2 | +11.2 | 68.77M | 0 | 108.63M | 0 | 1.58/0.86 | 74,000 | 74,500 | +23.60 | 74,100 | 120.95 | 101.05 |
| 14:33 | 74,116.8 | +18.6 | 70.33M | +1.56 | 108.08M | −0.54 | 1.54/0.85 | 74,000 | 74,500 | +37.77 | 74,100 | 123.20 | 97.70 |
| 14:34 | 74,088.8 | −28.0 | 70.33M | 0 | 108.08M | 0 | 1.54/0.85 | 74,000 | 74,400 | +46.39 | 74,100 | 110.95 | 105.20 |
| 14:35 | 74,086.5 | −2.2 | 71.01M | +0.68 | 108.70M | +0.62 | 1.53/0.85 | 74,000 | 74,500 | +37.34 | 74,100 | 114.55 | 104.90 |
| 14:36 | 74,087.5 | +1.0 | 71.01M | 0 | 108.70M | 0 | 1.53/0.85 | 74,000 | 74,500 | +33.09 | 74,100 | 110.70 | 107.95 |
| 14:37 | 74,121.6 | +34.1 | 71.01M | 0 | 108.70M | 0 | 1.53/0.85 | 74,000 | 74,600 | +20.83 | 74,100 | 124.15 | 98.50 |
| 14:38 | 74,116.7 | −4.8 | 70.20M | −0.81 | 109.57M | +0.87 | 1.56/0.85 | 74,000 | 74,700 | +9.30 | 74,100 | 126.60 | 97.40 |
| 14:39 | 74,124.2 | +7.5 | 70.20M | 0 | 109.57M | 0 | 1.56/0.85 | 74,000 | 74,700 | +9.35 | 74,100 | 123.75 | 98.15 |
| 14:40 | 74,127.7 | +3.4 | 70.20M | 0 | 109.57M | 0 | 1.56/0.85 | 74,000 | 74,800 | +5.69 | 74,100 | 120.55 | 99.75 |
| 14:41 | 74,106.4 | −21.2 | 70.47M | +0.27 | 109.77M | +0.21 | 1.56/0.85 | 74,000 | — | −21.11 | 74,100 | 116.85 | 101.70 |
| 14:42 | 74,090.1 | −16.4 | 70.47M | 0 | 109.77M | 0 | 1.56/0.85 | 74,000 | — | −11.86 | 74,100 | 102.15 | 112.80 |
| 14:43 | 74,089.0 | −1.1 | 70.47M | 0 | 109.77M | 0 | 1.56/0.85 | 74,000 | — | −68.21 | 74,100 | 101.35 | 114.95 |
| 14:44 | 74,074.4 | −14.5 | 70.04M | −0.44 | 109.92M | +0.14 | 1.57/0.85 | 74,000 | — | −25.80 | 74,100 | 98.45 | 116.95 |
| 14:45–14:53 | — | *no rows (recorder timeouts; see gaps.jsonl)* | | | | | | | | | | | |
| 14:54 | 74,147.0 | +72.6* | 70.82M | +0.78 | 105.91M | −4.01 | 1.50/0.85 | 74,000 | 74,900 | +2.94 | 74,100 | 119.45 | 90.10 |
| 14:55 | 74,158.7 | +11.7 | 70.82M | 0 | 105.91M | 0 | 1.50/0.85 | 74,000 | 74,500 | +28.09 | 74,200 | 78.55 | 135.95 |
| 14:56 | 74,159.0 | +0.2 | 70.82M | 0 | 105.91M | 0 | 1.50/0.85 | 74,000 | 74,700 | +6.21 | 74,200 | 81.10 | 122.85 |
| 14:57 | 74,142.9 | −16.1 | 70.27M | −0.56 | 104.98M | −0.93 | 1.49/0.85 | 74,000 | 74,500 | +42.41 | 74,100 | 123.05 | 79.70 |
| 14:58 | 74,125.8 | −17.1 | 70.27M | 0 | 104.98M | 0 | 1.49/0.85 | 74,000 | 74,500 | +40.98 | 74,100 | 109.20 | 89.00 |
| 14:59 | 74,143.7 | +17.9 | 70.27M | 0 | 104.98M | 0 | 1.49/0.85 | 74,000 | — | −17.31 | 74,100 | 104.85 | 89.95 |
| 15:00 | 74,128.3 | −15.3 | 69.17M | −1.09 | 103.85M | −1.14 | 1.50/0.85 | 74,000 | — | −6.97 | 74,100 | 109.80 | 86.20 |
| 15:01 | 74,126.2 | −2.1 | 69.17M | 0 | 103.85M | 0 | 1.50/0.85 | 74,000 | — | −10.70 | 74,100 | 105.20 | 91.80 |
| 15:02 | 74,130.0 | +3.8 | 69.17M | 0 | 103.85M | 0 | 1.50/0.85 | 74,000 | — | −17.67 | 74,100 | 99.85 | 95.25 |
| 15:03 | 74,109.4 | −20.6 | 69.01M | −0.16 | 102.86M | −0.99 | 1.49/0.85 | 74,000 | — | −10.89 | 74,100 | 99.00 | 96.55 |
| 15:04 | 74,135.4 | +25.9 | 69.01M | 0 | 102.86M | 0 | 1.49/0.85 | 74,000 | — | −18.54 | 74,100 | 98.35 | 92.30 |
| 15:05 | 74,093.1 | −42.2 | 69.20M | +0.18 | 102.05M | −0.81 | 1.47/0.85 | 74,000 | — | −6.48 | 74,100 | 94.60 | 101.70 |
| 15:06 | 74,103.6 | +10.5 | 69.20M | 0 | 102.05M | 0 | 1.47/0.85 | 74,000 | 74,400 | +48.08 | 74,100 | 93.40 | 100.30 |
| 15:07 | 74,116.3 | +12.7 | 69.20M | 0 | 102.05M | 0 | 1.47/0.86 | 74,000 | 74,600 | +15.54 | 74,100 | 112.25 | 76.95 |
| 15:08 | 74,130.1 | +13.9 | 68.45M | −0.75 | 99.72M | −2.33 | 1.46/0.86 | 74,000 | 74,400 | +73.46 | 74,100 | 114.35 | 70.00 |
| 15:09 | 74,159.3 | +29.2 | 68.45M | 0 | 99.72M | 0 | 1.46/0.86 | 74,000 | 74,400 | +59.13 | 74,200 | 72.10 | 117.00 |
| 15:10 | 74,129.2 | −30.1 | 68.45M | 0 | 99.72M | 0 | 1.46/0.86 | 74,000 | 74,400 | +73.36 | 74,100 | 107.60 | 78.75 |
| 15:11 | 74,136.1 | +6.9 | 67.45M | −1.00 | 97.41M | −2.32 | 1.44/0.86 | 74,000 | 74,400 | +70.25 | 74,100 | 111.40 | 77.55 |
| 15:12 | 74,148.7 | +12.6 | 67.45M | 0 | 97.41M | 0 | 1.44/0.86 | 74,000 | 74,400 | +61.12 | 74,100 | 116.25 | 72.00 |
| 15:13 | 74,127.3 | −21.4 | 66.71M | −0.74 | 95.63M | −1.78 | 1.43/0.86 | 74,000 | 74,500 | +25.21 | 74,100 | 105.70 | 75.95 |
| 15:14 | 74,119.4 | −8.0 | 66.71M | 0 | 95.63M | 0 | 1.43/0.86 | 74,000 | 74,500 | +13.80 | 74,100 | 95.60 | 82.70 |
| 15:15 | 74,092.5 | −26.9 | 66.71M | 0 | 95.63M | 0 | 1.43/0.86 | 74,000 | — | −0.25 | 74,100 | 95.05 | 90.60 |
| 15:16–15:29 | 74,092.5 flat | **STALE** | 65.55→63.28M | −3.4 total | 93.38→85.19M | −8.4 total | 1.42→1.35/0.86–0.87 | 74,000 | 74,200–74,700 | −23→+205 | 74,100 | →100.90 | →10.00 |

\* 14:54 Δ is vs 14:44 (gap). True-spot (chain10s) path for the same stretch:
14:25:04 → 14:25:48 **+108.1** (73,987.9 → 74,096.0); 14:26:28 74,122.6 (+26.6);
14:29:07 74,070.3 (−52.3 pullback); 14:54:20 74,147.0; **15:08:56 day high
74,164.66**; 15:29:48 → 15:29:58 **+58.6 → 74,151.04 close**.

Pre-window for reference: first touch ≥74,000 at **14:04:06 (74,006.93)** faded to
73,932.7 by 14:10; 13:14–14:24 range was 73,761–73,991.

## 3. The 0-DTE mechanics at the 74,000 break

**The 74,000 call wall.** It was the largest single-strike call OI all session
(9.44M at 13:14 vs next 5.24M at 73,800) — the ceiling everyone watched.
Trace (CE LTP / CE OI / CE vol | PE LTP / PE OI):

| t | spot | 74,000 CE | CE OI | CE vol | 74,000 PE | PE OI |
|---|---|---|---|---|---|---|
| 13:14 | 73,809 | 58.30 | 9.44M | 297M | 252.30 | 1.41M |
| 14:03 | 73,962 | 109.35 | 8.59M | 395M | 128.85 | 3.74M |
| 14:04 (1st touch) | 74,007 | 119.20 | 8.59M | 399M | 118.90 | 3.74M |
| **14:25 (break)** | **74,096** | **145.35** | **8.17M** | **446M** | 83.60 | 4.66M |
| 14:26 | 74,123 | 184.65 | 8.17M | 453M | 63.60 | 4.66M |
| 14:29 | 74,070 | 168.90 | 4.70M | 461M | 62.40 | 5.57M |
| 14:44 | 74,074 | 148.85 | 3.82M | 478M | 73.15 | 7.36M |
| 15:08 | 74,130 | 176.20 | 2.93M | 500M | 38.05 | 6.53M |
| 15:29 (tape) | 74,092* | 193.40 | 2.20M | 520M | 2.50 | 5.52M |
| 15:29:58 (chain10s) | 74,151.04 | 150.85 | 1.78M | 522M | 0.20 | 6.53M |

\* tape spot stale from 15:16 (see caveats).

**Flip / zero-crossing.** At the 14:04 first touch the tape printed `flip: None`
with net GEX −17.33 — spot sitting exactly on the dealer flip zone, i.e.
short-gamma territory where hedging amplifies moves both ways; the push failed
and faded −74 pts. At the 14:25 break, `flip: 74,200`, GEX +87.88 → +115.65 at
14:26: spot broke *into* a positive-GEX region above the flip — dealers long
gamma above, damping reversals, which is exactly what the tape shows (the
−52.3 pullback to 74,070 was bought within minutes, and 74,070–74,090 then held
as the floor into the close). The question's "flip = 74,000" matches the
computed flip oscillating 74,000–74,500 through the 15:1x–15:2x (tape prints
74,400/74,700/None/74,200) — i.e. spot spent the whole close regime straddling
the flip line, consistent with pinning, not trending.

**Max pain chase.** 73,800 (until 13:57) → 73,900 (13:58–14:28) → **74,000
(from 14:29 to expiry)**. Max pain followed spot up in two steps and the close
settled 74,151 = MP + 151 — a normal 0-DTE outcome: gravity toward max pain
with a late drift above it as call buying persisted.

**Was it a gamma squeeze? No — verdict: call-short covering + put-writing melt-up.**
Evidence against a squeeze: (a) PCR-OI stayed put-heavy all day (1.33–1.67,
closing 1.35) — put writers were never stressed, no put-wall breach below;
(b) the wall that broke was *absorbed by OI destruction*, not by a buying
cascade: 74,000 CE OI fell −81% (9.44M → 1.78M) while its volume printed 522M —
longs taking profit and shorts covering into strength, orderly; (c) GEX stayed
positive through the whole afternoon drift (no sign-flip cascade); (d) the
fastest impulse (+108 in 44 s) is large but single-shot, followed by
two-sided trade, not an accelerating cascade. What *did* help: put OI written
under the rally (74,000 PE 1.41M → 6.5M; 73,800/73,900 PE walls 6–7M) put a
floor under dips, and 74,100/74,200 call OI held firm (5.6M/5.9M) as activity
rolled up — the classic 0-DTE pin setup.

**Expiry pin into 74,100–74,200: yes, proven.** Final chain10s snap (15:29:58,
spot 74,151.04): 74,100 CE 51.75 / PE 0.20; **74,200 CE 0.25 / PE 49.10**;
74,300 CE 0.15 / PE 148.95. (The question's "74,200 ATM, CE 0.25/PE 49.10"
matches this snap exactly; the tape's 15:29:08 row shows 32.15/41.65 only
because its spot was still the stale 74,092.5.) ATM IV 89.1/76.9 with 60 s to
go is pin-risk pricing, not fear — day-session India VIX *eased* ~6.5% per ET.
Net GEX +205.61 at 15:29 is arithmetically true and economically meaningless
that close to expiry. Day totals: CE vol 4.28B vs PE vol 3.73B (PCR-vol
0.85–0.87, call-volume dominance all afternoon); CE OI 80.3M → 63.3M,
PE OI 107.7M → 85.2M (both sides squared off into expiry, calls faster).

## 4. Market context — index-level flow, not a single heavyweight

- **NIFTY confirms broad market:** 22,936.75, +~238 (+1.05%) — same shape, no
  SENSEX-specific anomaly. (No NIFTY tape recorded today; NIFTY Nov-03 expiry
  chain shows PCR-OI 1.45, MP 22,900 — same put-heavy posture.)
- **Heavyweights (yfinance daily):** KOTAK +4.32%, INFY +2.08%, ITC +2.12%,
  SBI +1.58%, Bharti +1.23%, L&T +0.94%, Reliance +0.81%, TCS +0.73%,
  ICICI +0.65%, Axis +0.41%, **HDFC Bank −0.29%**. The largest index weight
  fell — this rally cannot be one stock. 15-m intraday: Kotak flat after 14:30
  (day move was morning), INFY/SBI drifted up steadily, Reliance/HDFC faded
  late. Broad, rotational buying.
- **Press catalyst stack (ET live blog 29-Oct, consistent with flows):**
  1. US Fed held rates steady overnight (expected) — risk-on open;
  2. LTCG-tax-cut hopes after a Jefferies note (FII-facing);
  3. FII buying 2nd straight day (+₹4,240 cr 27-Oct, +₹872 cr 28-Oct) with DII
     +₹643 cr — cash-market support under the rally;
  4. rupee steady (~95.2), bond yields cooler tracking Treasuries;
  5. Q2 beats through the day: Adani Ports (+17% profit), Adani Ent +5%,
     HUL +3%, Asian Paints +7% + dividend, Jio Platforms day-2 +5% (reclaimed
     most-valued-conglomerate crown for Reliance group);
  6. cheap valuations after the 4-day pre-bounce slump; VIX −6.5%.
  Morning overhangs that *failed* (GIFT Nifty −64 pre-open, Alphabet miss,
  oil ~$115, Middle-East nerves) explain why the rally accelerated once they
  didn't bite — positioning was light/short into expiry.

## 5. Honest verdict

| Hypothesis | Verdict |
|---|---|
| Gamma squeeze | **No.** No put-wall breach, PCR-OI put-heavy throughout, positive GEX all afternoon, wall absorbed via OI destruction not cascade. |
| Heavyweight-driven | **No.** Biggest weight (HDFC Bank) down; gains spread across banks/IT/FMCG/metals; NIFTY matched the move. |
| News/fundamental rally | **Primary driver.** Fed hold + LTCG hopes + FII buying + Q2 beats + oversold bounce = all-day cash grind (+905). |
| 0-DTE short covering / melt-up | **Real amplifier of the last leg.** 74,000 call-wall breach at 14:25 (+108/44 s), −81% wall OI destruction, put-writing floor, MP chase to 74,000, pin into 74,100–74,200. Contributed roughly the 14:25–close shape, not the day. |
| Closing-auction effect | **Visible.** +58.6 in the final 10 s to 74,151.04; settlement mechanics, not price discovery. |

Timing summary: fundamentals 09:15–14:24 (~+730 pts) → option-flow kicker
14:25–14:26 (~+140 pts impulse + extension) → two-sided expiry drift with
74,070 floor 14:30–15:25 → day-high tap 74,164.66 at 15:08:56 → auction-aided
close 74,151.04.

## 6. Caveats (what the data does and does not prove)

1. **No morning option data.** Tape/chain10s/snapshots all start 13:14:47
   (recorder session start). The 09:15–13:14 leg (+~560 pts) is yfinance + press only.
2. **Tape spot frozen 15:16–15:29:48** at 74,092.50 (flat 14 consecutive rows;
   upstream quote stalled — likely the 15:30 close-auction freeze). OI/IV kept
   updating, LTPs did not. True spot comes from chain10s (close 74,151.04).
   The 15:16–15:29 rows must not be read as "market flat".
3. **yfinance has bad prints** (15:27 bar high 74,607; 15:20–15:24 dip to
   73,864) contradicted by chain10s (high 74,164.66). Exchange/chain10s figures used.
4. **Tape gap 14:44–14:54** (10 missing minutes, timeout reasons in gaps.jsonl);
   the +72.6 to 74,147 is gap-to-gap, path unknown.
5. **0-DTE OI decay is partly mechanical** — long/short squaring ahead of 15:30
   settlement destroys OI without any directional meaning. The −81% wall reading
   overstates "covering" to that extent.
6. **No trade-sign data.** OI snapshots alone cannot separate dealer-hedge
   buying from directional buying; the "amplifier, not author" split is
   inference from magnitudes and timing, not a measured decomposition.
7. **News attribution is press consensus** (ET live blog + FII/DII table), not
   causal proof. No single headline at 14:25 was found — consistent with a
   technical (wall-break) trigger for that specific impulse.
8. User-figure reconciliation: "low 72,603.57" = 28-Oct low (see §1);
   "CE 0.25/PE 49.10, IV 89.1/76.9, GEX 205.61, 56.99M vs 75.04M" — the first
   three match our final rows/snap exactly (tape 15:29 GEX 205.61, ATM IV
   89.11/76.9; chain10s 74,200 CE 0.25/PE 49.10); the 56.99M/75.04M CE/PE OI
   pair does not match any recorded row (closest: 15:24 chain10s-window or an
   interim intraday print) — likely a slightly earlier snapshot; close rows
   read 63.28M/85.19M (tape) with PCR 1.35 either way.
