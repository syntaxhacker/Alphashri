# MGC=F (Micro Gold) — causal W/M autoresearch: why it loses, and whether any simple rule survives

Research completed 30 Dec 2026, ~02:40 AM ET / 12:40 PM IST. Data through 29 Dec 2026 16:00 ET (canonical parity set) and 30 Dec 2026 02:00–02:27 ET (fresh yfinance cache). Source: `yfinance Ticker("MGC=F").history(...)`, cached with a SHA-256 manifest at `/workspaces/test-rag/.agent-artifacts/w-m-research/autoresearch_mgc_cache/manifest.json`. Detector: `chart_patterns.detectors.structure.enumerate_structural_patterns` (strictly causal, bars `<= breakout`). Fills: strictly causal **next-bar-open**, stop-first on ambiguous bars, bounded max-hold (20 bars), same-day/EOD cap for intraday TFs, no same-day cap and next-session open for `4h`/`1D`. Costs: **$6/round-turn explicit + $1/pt**, gross and net reported separately. No DB writes, no live orders.

**yfinance interval note:** `2h` is not a supported yfinance interval (`Invalid input - interval=2h`), so `90m` (60d max) is included as the closest available intermediate TF and the gap is stated honestly.

## Verdict — NONE

**No simple causal rule survives the anti-overfit gates on any MGC=F timeframe.** 38 hypotheses across 10 waves were evaluated and logged to `autoresearch-mgc.jsonl`; **0 kept, 38 rejected**. The canonical W/M baseline is not a cost-only problem and not fixable by stop widening, session filtering, trend alignment, extension caps, or switching to oversold mean-reversion: **the executable gross P&L is already negative on every timeframe**, so $6/round-turn fees turn a small negative into a structural loss. Do not deploy a W/M or mean-reversion strategy on MGC=F from this research.

---

## 1. Exact WHY diagnosis (canonical 10m 1h baseline, 4 Mar – 29 Dec 2026)

Baseline parity verified to the cent: **210 trades, WR 26.67%, gross −$425.90, costs $1,260.00, net −$1,685.90, PF 0.52, DD −$1,756.80, 0/10 positive months**; chronological split TRAIN −$942.30 / TEST −$743.60; ex-top-3 −$2,096.10; doubled-fee −$2,945.90.

**Market regime at entry (causal):** 10m window 5,179.4 → 3,556.7 (**−31.3%**) with last daily RSI14 **34.9**, Stoch14 **3.0**, **5.7% of 52w range**, close **below EMA20 3,669.1 and EMA50 3,771.4**. Fresh 30 Dec 02:00 ET data: 3,572.5, RSI 37.0, Stoch 15.0, 6.0% of 52w range. This is a persistent grind lower with an oversold daily bounce — a regime where breakout-continuation geometry is mostly noise.

| Diagnosis dimension | Exact evidence | Verdict |
|---|---|---|
| **Cost floor** | Median 1R (`0.5×depth`) = **12.27 pts**, median ATR(bo) = **17.87 pts**; $6 fee = **48.9% of median 1R**, **67.1% of median 0.5·ATR**. Avg win +37.37 pts, avg loss −17.06 pts → breakeven WR **31.3% gross / 42.4% net** vs **26.67% actual**. Cost is **$1,260 = 3× the gross loss ($425.90)**. | Major amplifier, **not** root cause: gross is negative before fees. |
| **Stop placement** | Median stop = **12.27 pts = 0.69 ATR(14)**; **137/210 (65.2%) exit at STOP**, gross −$1,797.20 / net −$2,619.20. Widening to 1.0/1.5/2.0 ATR lifts WR to 40.5%/46.7%/50.5% but **gross falls to −$437.1 / −$586.9 / −$638.0** — losers grow faster than winners. | Noise-level stop triggers the losses, but there is no payoff edge behind it. |
| **1R-before-stop research-vs-executable gap** | `confluence_v2.outcome` (from **neckline**, ±`1×depth`, starting **at the breakout bar**, no stop-first, no same-day cap, no costs): **76.2% (160/210)** at offset 0, **75.2% (158/210)** at offset 1. Re-measured executable-scale from **next open** (+`depth` before −`0.5×depth`, stop-first, same-day 20-bar cap): **23.3% (49/210)**; +1R before −0.5R from breakout close **23.8% (50/210)**. Executive net WR **26.7%** (incl. EOD winners). **Gap = +49.5pp**. | **Root cause of the false promise.** The 76% research label counts distance already travelled past the neckline at the breakout bar and uses a full-depth adverse threshold; executable entry has only 0.5·depth of room and pays $6. |
| **Trend vs mean-reversion mismatch** | Prev-day downtrend: M shorts n=92 net **−$999.60** (WR 24%), W longs n=62 net **−$449.15** (WR 27%); `pos52<0.5` n=198 net **−$1,740.30**, `pos52>=0.5` n=12 net **+$54.40**; prev-day RSI<45 n=108 net **−$1,288.20**. **Both directions lose**; trend-aligned filter (W3A) still −$908.80. | Breakout direction has no edge in either direction in this regime. |
| **Session / volatility** | ET entry hours: Asia 00–08 n=50 **−$455.55** (WR 28%), **RTH 08–13 n=65 −$1,032.50 (WR 15%)**, RTH 13–16 n=13 **−$188.80** (WR 15%), Eve 16–22 n=51 **−$195.65** (WR 31%), Late 22–24 n=31 **+$186.60** (WR 45%). RTH 08–13 is 31% of trades and **61% of the net loss**. | Session concentration explains *where* it loses, not a tradable edge: even the best session pocket (22–24 ET) is −$110.30 after costs on 1.0/1.0 ATR rules (W2B). |
| **Entry extension** | ext_atr `[−∞,0.2)` n=66 **−$439.60**; `[0.2,0.5)` n=73 **−$913.80**; `[0.5,1.0)` n=44 **−$247.10**; `[1.0,∞)` n=27 **−$85.40**. No bucket is positive; extension cap (W5A) −$822.90, fade-extended (W5B) −$309.00. | Not an entry-extension problem alone. |
| **W vs M asymmetry** | W n=91 WR 29.7% gross −$9.2 net **−$555.20** PF 0.61; M n=119 WR 24.4% gross **−$416.7** net **−$1,130.70** PF 0.46. M shorts are 57% of trades and 67% of net loss — squeezed by oversold daily bounces. | Asymmetry present (M worse), but filtering W-only (W3B) still −$1,029.10. |
| **Signal grade / confluence** | APEX n=18 **−$68.55** (WR 33%), EDGE n=5 **−$49.25** (WR 20%), PLATINUM n=41 **−$234.15** (27%), GOLD n=29 **−$305.40** (31%), STANDARD n=117 **−$1,028.55** (25%). | Confluence does not rescue execution. |

**Loss buckets by exit:** `0.5R+1.5R` n=33 gross +$802.20 net **+$604.20**; `EOD` n=40 gross +$569.10 net **+$329.10**; `STOP` n=137 gross −$1,797.20 net **−$2,619.20**. To break even net at this payoff requires ~42.4% WR; the executable strategy delivers 26.7%.

---

## 2. All-timeframe baselines and best-rule table (MGC=F)

For every TF: baseline = grades `PLATINUM/GOLD/STANDARD`, 0.5×depth stop / 1.0×depth target, stop-first, next-bar-open, 20-bar cap; `eod=True` (same ET day) for intraday, `eod=False` (multi-bar, no same-day restriction) for `4h`/`1D`. "Best rule" = highest net among all 38 logged hypotheses on that TF; **none has positive net, and none passes the robustness gates**. Short TFs (`1m`, `5m`, `15m`, `30m`, `90m`) are regime checks only, not long OOS proof.

| TF (yfinance period, window end) | Baseline n | Baseline WR | Baseline gross | **Baseline net** | Baseline PF | Baseline DD | Baseline TR / TE | Best rule (id) | Best n | Best WR | **Best net** | Best PF | Best DD |
|---|---:|---:|---:|---:|---:|---:|---:|---|---:|---:|---:|---:|---:|
| `1m` (7d, 30 Dec 02:27 ET) | 407 | 0.0% | −$61.1 | **−$2,503.1** | 0.00 | −$2,503.1 | −$1,248.3 / −$1,254.8 | W7_1m (1R/1R) | 407 | 0.0% | **−$2,493.9** | 0.00 | −$2,493.9 |
| `5m` (1mo, 30 Dec 02:25 ET) | 366 | 20.5% | −$14.7 | **−$2,210.7** | 0.09 | −$2,210.7 | −$1,174.8 / −$1,035.9 | W9_5m (1.5 ATR stop/1R) | 365 | 10.1% | **−$2,163.4** | 0.03 | −$2,163.4 |
| `15m` (60d, 30 Dec 02:15 ET) | 250 | 32.0% | +$71.4 | **−$1,428.6** | 0.26 | −$1,432.2 | −$834.4 / −$594.2 | W9_15m (1.5 ATR stop/1R) | 250 | 44.4% | **−$1,397.8** | 0.19 | −$1,400.6 |
| `30m` (60d, 30 Dec 02:00 ET) | 115 | 33.0% | +$32.1 | **−$657.9** | 0.39 | −$672.2 | −$336.2 / −$321.6 | W7_30m (1R/1R) | 115 | 43.5% | **−$773.1** | 0.28 | −$780.6 |
| `1h` (1y, 30 Dec 02:00 ET) | 258 | 30.2% | −$166.8 | **−$1,714.8** | 0.46 | −$1,759.1 | −$907.9 / −$806.9 | W5C (16–20 ET, ext≤1, ALL grades, 1R/1R) | 62 | 59.7% | **−$14.8** | 0.97 | −$110.3 |
| `90m` (60d, 30 Dec 01:30 ET) | 25 | 24.0% | −$99.2 | **−$254.7** | 0.30 | −$259.2 | −$66.5 / −$188.2 | W7_90m (1R/1R) | 25 | 48.0% | **−$166.2** | 0.48 | −$191.0 |
| `4h` (1y, 30 Dec 00:00 ET, multi-bar) | 35 | 31.4% | −$84.1 | **−$294.1** | 0.63 | −$308.8 | −$308.8 / +$14.7 | W10_4h (W-only, RSI≤45, n=9 tiny; next-best W6_4h_C n=17 −$209.6) | 9 | 22.2% | **−$201.7** | 0.19 | −$224.0 |
| `1D` (10y, 29 Dec ET, next-session open, 20-bar hold) | 46 | 26.1% | −$278.6 | **−$554.5** | 0.26 | −$554.5 | −$184.6 / −$370.0 | W6_1D_C (trend-aligned prev-day EMA50, 1R/1R) | 36 | 44.4% | **−$258.9** | 0.47 | −$316.8 |

Canonical 10m 1h reference (4 Mar – 29 Dec 2026, exact parity set): **210 trades, WR 26.7%, gross −$425.90, net −$1,685.90, PF 0.52, DD −$1,756.80, 0/10 positive months**. 1D 10y baseline positive months **11/40 (27.5%)**, held-out 50% net **−$370.00**, ex-top-3 **−$647.50**, doubled-fee **−$554.50** — no daily edge either. Short TFs are dominated by the fee floor: `1m` 407 trades → **$2,442 in fees** on −$61.1 gross; `5m` 366 trades → **$2,196 in fees** on −$14.7 gross.

---

## 3. Wave-by-wave results (all 38 hypotheses)

Anti-overfit gate applied to every hypothesis: chronological TRAIN/TEST both positive; 40/60 and 60/40 chronological **date and trade-count** splits positive; **≥70% positive months overall and in held-out**; bounded DD; **top-3-winner exclusion positive**; **doubled-fee ($12/round-turn) stress positive**; shorter-TF sanity; ≥25 trades (≥10 for short-TF regime checks). Each rule has ≤3 tuned parameters. Gross/net, TRAIN/TEST, splits, monthly P&L, and decision reasons are in `autoresearch-mgc.jsonl`.

| Wave / id | TF | Hypothesis (≤3 params) | n | WR | Gross | **Net** | PF | DD | TRAIN / TEST | posM | Ex-top3 | Fee24 | Decision & reason |
|---|---|---:|---:|---:|---:|---:|---:|---:|---|---:|---:|---:|---|
| 1 W1_BASE | 1h | Canonical 0.5·depth stop, 0.5R/1.5R (reference) | 210 | 26.7% | −$425.9 | −$1,685.9 | 0.52 | −$1,756.8 | −$942.3 / −$743.6 | 0/10 | −$2,096.1 | −$2,945.9 | REJECT — 137/210 STOP, gross negative |
| 1 W1A | 1h | 1.5 ATR stop / 1R target | 258 | 49.2% | −$331.5 | −$1,879.5 | 0.47 | −$1,946.4 | −$820.7 / −$1,058.8 | 0/12 | −$1,992.7 | −$1,879.5 | REJECT — WR up, gross still negative |
| 1 W1B | 1h | 2.0 ATR stop / 1R target | 258 | 52.3% | −$506.3 | −$2,054.3 | 0.46 | −$2,102.7 | −$987.9 / −$1,066.4 | 0/12 | −$2,167.6 | −$2,054.3 | REJECT — wider stop loses more |
| 1 W1C | 1h | 1.5 ATR stop / 1.5R target | 258 | 42.6% | −$233.0 | −$1,781.0 | 0.56 | −$1,860.3 | −$701.3 / −$1,079.7 | 0/12 | −$1,941.0 | −$1,781.0 | REJECT |
| 2 W2A | 1h | Evening/NY-late 16–24 ET, 1R/1R | 97 | 41.2% | +$189.8 | −$392.2 | 0.56 | −$448.2 | −$207.5 / −$184.7 | 1/12 | −$503.4 | −$392.2 | REJECT — gross +$189.8 < $582 fees |
| 2 W2B | 1h | Late 22–24 ET only, 1R/1R | 34 | 29.4% | +$93.7 | −$110.3 | 0.51 | −$132.1 | −$38.2 / −$72.1 | 3/12 | −$171.3 | −$110.3 | REJECT — small sample, fee floor |
| 2 W2C | 1h | RTH 08–16 ET only, 1R/1R | 101 | 44.5% | −$245.3 | −$851.3 | 0.42 | −$920.2 | −$287.6 / −$563.7 | 2/12 | −$939.4 | −$851.3 | REJECT |
| 3 W3A | 1h | Prev-day EMA50 trend-aligned, 1.5 ATR/1R | 143 | 49.6% | −$50.8 | −$908.8 | 0.50 | −$1,033.2 | −$259.3 / −$649.4 | 3/12 | −$1,016.3 | −$908.8 | REJECT |
| 3 W3B | 1h | W-only (fade M shorts), 1.5 ATR/1R | 112 | 47.3% | −$357.1 | −$1,029.1 | 0.39 | −$1,113.6 | −$497.8 / −$531.3 | 1/12 | −$1,127.2 | −$1,029.1 | REJECT |
| 3 W3C | 1h | M-only (downtrend cont.), 1.5 ATR/1R | 146 | 50.7% | +$25.6 | −$850.4 | 0.54 | −$894.5 | −$322.9 / −$527.5 | 2/12 | −$946.7 | −$850.4 | REJECT |
| 4 W4A | 1h | **Oversold daily RSI≤40 + fresh bullish 1h FVG long**, 1R/1R | 257 | 42.0% | −$372.6 | −$1,914.6 | 0.46 | −$2,060.1 | −$1,004.0 / −$910.6 | 0/10 | −$2,070.5 | −$1,914.6 | REJECT — non-breakout structure also loses |
| 4 W4B | 1h | Same FVG, RSI≤35, 1.5 ATR/1R | 135 | 47.4% | −$215.5 | −$1,025.5 | 0.52 | −$1,166.9 | −$620.8 / −$404.7 | 1/9 | −$1,171.0 | −$1,025.5 | REJECT |
| 4 W4C | 1h | Same FVG, RSI≤40, 1R/1.5R | 257 | 35.4% | −$482.8 | −$2,024.8 | 0.50 | −$2,292.9 | −$1,265.3 / −$759.5 | 1/10 | −$2,249.9 | −$2,024.8 | REJECT |
| 5 W5A | 1h | `ext_atr <= 0.2`, 1R/1R | 82 | 35.4% | −$330.9 | −$822.9 | 0.29 | −$834.0 | −$459.9 / −$362.9 | 1/12 | −$901.2 | −$822.9 | REJECT |
| 5 W5B | 1h | Fade extended (`ext_atr >= 0.5`), 1R/1R | 88 | 53.4% | +$219.0 | −$309.0 | 0.67 | −$400.9 | −$30.5 / −$278.5 | 4/12 | −$401.2 | −$309.0 | REJECT |
| 5 W5C | 1h | Reproduce narrow evening (16–20 ET, ext≤1, ALL grades, 1R/1R) | 62 | 59.7% | +$357.2 | −$14.8 | 0.97 | −$110.3 | −$37.8 / +$22.9 | 6/12 | −$132.1 | −$14.8 | REJECT — top-3 & fee24 fail; see §4 |
| 6 W6_1D_A | 1D | Next-session open, 1R/1R, 20-bar hold | 46 | 39.1% | −$147.4 | −$423.4 | 0.37 | −$470.7 | −$161.8 / −$261.7 | 13/40 | −$559.8 | −$423.4 | REJECT — 32.5% pos months |
| 6 W6_1D_B | 1D | 1.5 ATR stop / 1R, 20-bar hold | 46 | 45.6% | −$255.2 | −$531.2 | 0.36 | −$559.0 | −$237.4 / −$293.8 | 16/40 | −$667.6 | −$531.2 | REJECT |
| 6 W6_1D_C | 1D | Prev-day EMA50 trend-aligned, 1R/1R | 36 | 44.4% | −$42.9 | −$258.9 | 0.47 | −$316.8 | −$79.0 / −$179.9 | 13/32 | −$394.2 | −$258.9 | REJECT |
| 6 W6_4h_A | 4h | Multi-bar 1R/1R, 20-bar hold | 35 | 37.1% | −$374.1 | −$584.1 | 0.40 | −$606.5 | −$411.7 / −$172.4 | 3/12 | −$704.6 | −$584.1 | REJECT |
| 6 W6_4h_B | 4h | 1.5 ATR stop / 1R, 20-bar hold | 35 | 42.9% | −$650.6 | −$860.6 | 0.34 | −$883.0 | −$589.9 / −$270.7 | 3/12 | −$981.1 | −$860.6 | REJECT |
| 6 W6_4h_C | 4h | Prev-day EMA50 trend-aligned, 1R/1R | 17 | 41.2% | −$107.6 | −$209.6 | 0.51 | −$240.4 | −$129.7 / −$79.9 | 4/12 | −$324.7 | −$209.6 | REJECT |
| 7 W7_1m..W7_1D | all 8 TFs | 1R/1R regime sanity (`1m` −$2,493.9, `5m` −$2,188.1, `15m` −$1,524.0, `30m` −$773.1, `1h` −$1,875.5, `90m` −$166.2, `4h` −$584.1, `1D` −$423.4) | 25–407 | 0–48% | — | all negative | ≤0.48 | all negative | both halves negative | ≤1/3 on short TFs | all negative | all negative | REJECT (8 rows) |
| 8 W8A | 1D | **1D oversold mean-reversion**: RSI≤35 & pos52≤0.20, long next-session open | 64 | 31.2% | −$486.8 | −$870.8 | 0.41 | −$984.0 | −$364.6 / −$506.3 | 3/8 | −$1,159.0 | −$870.8 | REJECT |
| 8 W8B | 1D | Same, RSI≤40 | 105 | 37.1% | −$630.4 | −$1,260.4 | 0.51 | −$1,749.6 | −$514.9 / −$745.4 | 5/13 | −$1,608.4 | −$1,260.4 | REJECT |
| 9 W9_5m | 5m | Wider 1.5 ATR stop / 1R | 365 | 10.1% | +$26.6 | −$2,163.4 | 0.03 | −$2,163.4 | −$1,135.3 / −$1,028.0 | 0/2 | −$2,183.9 | −$2,163.4 | REJECT |
| 9 W9_15m | 15m | Wider 1.5 ATR stop / 1R | 250 | 44.4% | +$102.2 | −$1,397.8 | 0.19 | −$1,400.6 | −$857.1 / −$540.6 | 0/3 | −$1,447.8 | −$1,397.8 | REJECT |
| 9 W9_30m | 30m | Wider 1.5 ATR stop / 1R | 115 | 47.0% | −$269.0 | −$959.0 | 0.25 | −$966.5 | −$413.8 / −$545.2 | 0/3 | −$1,017.8 | −$959.0 | REJECT |
| 10 W10_1h | 1h | W-only, prev-day RSI≤45, 1R/1R | 49 | 38.8% | −$148.5 | −$442.5 | 0.30 | −$442.5 | −$295.7 / −$146.8 | 0/9 | −$493.6 | −$442.5 | REJECT |
| 10 W10_4h | 4h | W-only, prev-day RSI≤45, 1R/1R | 9 | 22.2% | −$147.7 | −$201.7 | 0.19 | −$224.0 | −$137.4 / −$64.3 | 1/4 | −$220.5 | −$201.7 | REJECT — tiny sample |
| 10 W10_1D | 1D | W-only, prev-day RSI≤45, 1R/1R | **0** | — | — | — | — | — | — | — | — | — | REJECT — zero signals (min prev-day RSI on 1D W = 46.6) |

---

## 4. Why the previously "promising" narrow MGC rule is overfit

`sym_cmd_mgc.json` reported `narrow_evening_1to1_ext1` (16–20 ET, `ext_atr<=1.0`, 1.0 ATR stop/target) as **52 trades, WR 67.3%, gross +$401.99, net +$89.99, PF 1.22, 6/10 positive months** on the canonical 10m 1h set. Stress reveals it is not tradable:

- **67% of its trades (35/52) are `WEAK` grade**, 9 STANDARD, 5 GOLD, 3 PLATINUM, **0 EDGE/APEX** — it relies on the lowest-quality detector tier, contradicting the confluence research.
- **Net excluding the 3 biggest winners: −$6.33**; **doubled-fee ($12) net: −$846.01** (gross +$401.99 − $624).
- **Shorter-TF transfer fails**: 15m **−$435.19**, 5m **−$506.76**, 1m **−$744.04** (from `sym_cmd_mgc.json`).
- On the fresh 2-year 1h cache with the same rule (W5C, all grades): 62 trades, WR 59.7%, gross +$357.2, net **−$14.84**, PF 0.97, TRAIN **−$37.8** / TEST +$22.9, ex-top-3 **−$132.1**, fee24 **−$14.8**. Still rejected.

This is textbook threshold mining on a narrow hour/extension box, not an edge.

---

## 5. Root-cause statement and honest conclusion

1. **The research hit rate did not survive the executable contract.** The detector's 76.2% "1R-before-stop" label measures a full `1×depth` excursion from the *neckline*, starting on the *breakout bar* (which has already closed beyond the neckline), with no stop-first or same-day cap. At next-bar-open with a `0.5×depth` stop, the same signals reach +`depth` before −`0.5×depth` only **23.3%** of the time — a **49.5pp** gap. That gap, not execution slippage, is why the causal detector looked strong in research and lost in trading.
2. **There is no gross continuation or mean-reversion edge on MGC=F.** Every TF from `1m` to `1D` (10y) has negative gross or gross too small to clear $6/trade: `1h` −$425.90 (10m) / −$166.80 (1y), `4h` −$84.10, `1D` −$278.60. Widening stops improves win rate to ~50% but lowers gross because losers enlarge faster than winners.
3. **Costs are an unforgiving floor, not a fixable parameter.** $6/round-turn is 48.9% of the median 1R (12.27 pts). At ~26–50% WR you need ~12–18 pts of *net* average edge per trade; none of the 38 simple causal rules produces it. On `1m`/`5m` fees alone are $2,442 / $2,196.
4. **Regime fit is negative for both directions.** In a −31.3% 10-month grind to 5.7% of the 52w range with daily RSI 34.9 / Stoch 3.0, W breakouts get rejected by the trend and M breakouts get squeezed by oversold bounces. Filtering to one side, aligning with EMA50, avoiding RTH open, capping extension, and switching to daily-oversold + 1h FVG or 1D oversold mean-reversion all fail held-out gates.

**Final chosen rule: NONE.** The correct action is to avoid trading this causal W/M policy on MGC=F; any future work would need a *different* executable signal whose gross edge is proven under next-open/stop-first/same-day accounting before costs are even considered, rather than further parameter tuning of W/M geometry.

### Reproducibility
- Engine: `/workspaces/test-rag/.agent-artifacts/w-m-research/autoresearch_mgc.py` (`--diag`, `--tf-baselines`, `--waves`).
- Full wave ledger: `autoresearch-mgc.jsonl` (38 JSONL records, chronological, with TRAIN/TEST, WR, net, PF, DD, splits, ex-top-3, doubled-fee, keep/reject + reason).
- Machine-readable diagnosis + tables: `autoresearch-mgc.json`.
- Data cache + SHA-256 manifest: `autoresearch_mgc_cache/`.
