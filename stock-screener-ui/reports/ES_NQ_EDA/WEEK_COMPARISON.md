# ES/NQ — Last Week vs This Week (yfinance, ET sessions)

**Last week** `2026-08-17 → 2026-08-22` vs **This week** `2026-08-24 → 2026-08-28`  ·  ES=F (S&P 500) · NQ=F (Nasdaq-100)

## Weekly returns

| Symbol | Last week | This week | 2-week |
|---|---|---|---|
| ES | -1.00% (7691.2) | +0.68% (7722.0) | -0.60% |
| NQ | -2.35% (29387.8) | +1.33% (29491.8) | -2.01% |

Bear → bounce. NQ leads both directions (beta ~0.5-0.6 ES|NQ; NQ ≈ 1.6-2× ES move).

## Session breakdown (Open→Close %)

| Session | ES last wk | ES this wk | NQ last wk | NQ this wk |
|---|---|---|---|---|
| Asia 18-03 ET | -1.78% | +0.79% | -2.84% | +1.27% |
| Europe 03-09:30 ET | -1.78% | +0.95% | -3.37% | +1.59% |
| NY RTH 09:30-16 ET | -1.44% | +0.58% | -2.67% | +0.99% |
| Overnight 18-09:30 ET | -1.69% | +0.82% | -3.12% | +1.22% |
| Post 16-17 ET | -0.99% | +0.68% | -2.34% | +1.35% |

**Reading:** Last week Asia+Europe already down — set bearish lean into NY. This week Asia+Europe up — NY followed. Europe strongest leg for NQ both weeks (most sensitive).

## Volume (total over week, 1h bars)

| Session | ES last wk | ES this wk | NQ last wk | NQ this wk |
|---|---|---|---|---|
| NY RTH | 4.94M (65%) | 4.80M (67%) | 1.93M (64%) | 1.96M (64%) |
| Overnight | 1.72M | 1.40M | 0.96M | 0.90M |

NY dominates (~2.8-3.5× overnight). Even though overnight sets levels, execution quality is in NY.

## Key levels

- Last week ONH/ONL: ES 7824.5/7661.2, NQ 30343/29240 — NY broke down below prior overnight low.
- This week ONH/ONL: ES 7758/7655, NQ 29707/28946 — NY bounced off overnight low, reclaimed.

## Correlation / relative strength

- Last week corr 0.81 (diverging), beta 0.60 — NQ drove downside harder.
- This week corr 0.99 (tight), beta 0.47 — basically same trade, NQ ≈ 2× ES move.
- 2-week corr 0.88, beta 0.49, ES/NQ rel +0.42% (ES resilient).

💡 *In plain English:* Last week was risk-off led by NQ/Europe; this week risk-on led by same. Check 18:00-03:00 Asia first, then 03:00-09:30 Europe lean — if both agree, NY continuation odds rise. If they fought, fade the open. Overnight high/low are your first NY targets.

## How to trade it
- **Asia sets ONH/ONL** → NY often revisits/breaks those levels at open.
- **Europe (03-09:30 ET)** is your bias filter — its high/low becomes NY's first liquidity target.
- **NY RTH is where tosize** — tight spreads; overnight is for levels, not entries.

## Move to next week

```bash
# Next Mon-Fri (example):
.venv/bin/python scripts/eda_futures.py --start 2026-08-31 --end 2026-09-05

# Then compare:
diff reports/ES_NQ_EDA/sessions_last_week.csv reports/ES_NQ_EDA/sessions_daily.csv
```

Or without flags for auto last-7-days. Sessions are ET-fixed — no code change. Archive `summary.json`/`sessions_daily.csv` each Friday and diff.
