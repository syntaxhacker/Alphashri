# STANDARD grade exclusion — geometry audit (31 Dec 2026)

**Decision (user-approved, 31 Dec 2026):** discard `STANDARD` from `quick_check.py` alerting
(`--telegram`, `--telegram-charts`). Final alert tiers: quality `PLATINUM` / `GOLD` or structural
`PLATINUM` / `GOLD` / `EDGE` / `APEX` (plus the unchanged geometric PRE-FORMING watch).
One-shot research rows stay visible; detector, fills, costs and dedupe state are unchanged.

## Proof — `STANDARD` is the worst meaningful geometry tier

**Today 31 Dec 2026 India live book** (`reports/today-w-patterns/signals.json`, 40 signals,
**Δ0.70 ITM option-premium proxy, after costs** — not real premiums):

| Grade | n | Share | Win rate | Points | Net ₹ | PF |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| **STANDARD** | **20** | **50.0%** | **20.0%** | **−88.52** | **−₹2,090.1** | **0.62** |
| PLATINUM | 9 | 22.5% | 22.2% | +65.72 | +₹1,555.2 | 1.64 |
| GOLD | 10 | 25.0% | 0.0% | −289.48 | −₹6,713.9 | 0.00 |
| APEX | 1 | 2.5% | 0.0% | −46.48 | −₹2,120.3 | 0.00 |

Half of all live signals were `STANDARD`, with 20.0% WR and PF 0.62 — the **worst positive-PF
executable tier** (GOLD/APEX have zero wins on today's small samples, n=10 / n=1).

**10-month 1h US futures (existing verified reports, no new backtests):**

| Source | Tier | Result |
| --- | --- | --- |
| `autoresearch-mnq.md` / `telegram-message-format.md` (NQ 1h, 10 months; baseline 186 trades) | `STANDARD` | **n=97, −$48,470.5, PF 0.59** |
| same | `PLATINUM` non-EDGE | **n=30, +$42,652.5, PF 2.88** (46.7% WR) |
| `autoresearch-mgc.md` (MGC 1h) | `STANDARD` | **n=117, −$1,028.55, WR 25%** — worst tier in the grade table |
| `autoresearch-mnq.md` (MNQ baseline) | `STANDARD` | **−$4,269.0** — largest losing bucket (vs `PLATINUM` non-EDGE +$3,743.2, `EDGE` +$1,727.5) |

## Why `STANDARD` fails as an alert tier

`STANDARD` only passes the tight geometry gates (depth ≤ 2×ATR, similarity ≤ 0.15%) **without**
aligned-FVG, body, close-margin or breakout-displacement confirmation. That admits roughly half
the signals while consistently producing the worst executable profit factor across the live India
book and the 10-month 1h US futures benchmarks. Grade gate to keep: `PLATINUM`, `GOLD`, `EDGE`,
`APEX`, plus the unchanged geometric PRE-FORMING watch; discard `STANDARD` from alerting.

## Honesty / limitations

This is a **geometry-quality exclusion**, not an out-of-sample alpha claim for `GOLD` or `APEX`:
today's `GOLD` (n=10, −₹6,713.9) and `APEX` (n=1, −₹2,120.3) are net-negative, and the India
numbers use a Δ0.70 ITM proxy rather than real option premiums. `STANDARD` is dropped because its
geometry is the least discriminating across both the live book and the 10-month 1h benchmarks,
not because another retained tier is proven profitable out of sample.

## 11-symbol geometry audit (31 Dec 2026, 13:00–14:00 IST)

Source: Upstox 1m candles, 31 Dec 2026, 1:00 PM IST → 2:00 PM IST (11 symbols).
The `chart_patterns.local_wm` quality grader emitted **0 records on all 11 symbols (0/11)** in
this window; only structural `STANDARD`/`WEAK` noise survived, clustered at **1.2–2.0×ATR**.
Every genuine `PLATINUM`/`GOLD` breakout had **depth ≥ 1.0×ATR(14 at decision)**:

| Symbol | Decision time (IST) | Kind | Grade | Depth / ATR(14) |
| --- | --- | --- | --- | ---: |
| NIFTY | 31 Dec 2026, 1:20 PM IST | W | PLATINUM | 1.61 |
| BHARTIARTL | 31 Dec 2026, 1:40 PM IST | W | PLATINUM | 1.78 |
| SBIN | 31 Dec 2026, 1:13 PM IST | W | PLATINUM | 1.00 |
| AXISBANK | 31 Dec 2026, 1:21 PM IST | W | GOLD | 1.07 |
| SENSEX | 31 Dec 2026, 1:54 PM IST | W | GOLD | 1.27 |
| INFY | 31 Dec 2026, 1:24 PM IST | M | GOLD | 1.68 |

**Rationale for the causal floor:** add `depth_atr >= 1.0` (depth ÷ ATR(14) at the decision bar,
bars `<= decision`) to `row_qualifies()` alongside the kept grade gate
(`QUALIFYING_QUALITY_TIERS = {'PLATINUM','GOLD'}` or
`QUALIFYING_STRUCTURAL_GRADES = {'PLATINUM','GOLD','EDGE','APEX'}`). It removes small-depth
`STANDARD`/`WEAK` noise while admitting all six verified breakouts above; no verified causal ATR
means no alert (fail closed). Geometric PRE-FORMING watch and one-shot research rows are unchanged.
