# ES & NQ Futures — Session EDA
**Window:** 2026-08-17 → 2026-08-29  |  ES=F · NQ=F · yfinance · sessions ET
## Insights
- **ES weekly -0.60%** — last close 7,722.0 (H 7,824.5 / L 7,655.0)
- **NQ weekly -2.01%** — last close 29,491.8 (H 30,343.0 / L 28,946.8)
- **ES NY RTH -1.03%** — range 154.5 pts, vol 9.7M
- **ES Overnight ONH/ONL 7,824.5 / 7,655.0** — pre-markets set the open
- **NQ NY RTH -2.34%** — range 1340.8 pts, vol 3.9M
- **NQ Overnight ONH/ONL 30,343.0 / 28,946.8** — pre-markets set the open
- **ES/NQ corr 0.88** beta(ES|NQ) 0.49  ES/NQ rel +0.42% — tightly coupled
- ES and NQ move together — same directional bet. Use NQ for beta/amplification, ES for cleaner fills.
- 💡 *In plain English:* Check Asia ONH/ONL before NY open — NY often revisits or breaks overnight extremes. London (03:00-09:30 ET) sets the lean into the open.
## Key Levels
| Metric | ES | NQ |
|---|---|---|
| Last close | 7,722.00 | 29,491.75 |
| Window high | 7,824.50 | 30,343.00 |
| Window low | 7,655.00 | 28,946.75 |
| 5d MA | 7,703.25 | 29,371.90 |
## Session Stats
| Symbol | Session | Bars | Open→Close % | Avg daily range % | Total vol |
|---|---|---|---|---|---|
| ES | Asia (18:00-03:00 ET) | 84 | -0.89% | 0.53% | 550,655 |
| ES | Europe (03:00-09:30 ET) | 70 | -0.94% | 0.45% | 2,622,909 |
| ES | NY RTH (09:30-16:00 ET) | 70 | -1.03% | 0.57% | 9,740,737 |
| ES | Post-RTH (16:00-17:00 ET) | 10 | -0.60% | 0.11% | 433,975 |
| ES | Overnight (18:00-09:30 ET) | 154 | -0.85% | 0.64% | 3,173,564 |
| NQ | Asia (18:00-03:00 ET) | 84 | -1.99% | 1.00% | 512,389 |
| NQ | Europe (03:00-09:30 ET) | 70 | -2.29% | 0.90% | 1,399,594 |
| NQ | NY RTH (09:30-16:00 ET) | 70 | -2.34% | 0.98% | 3,891,555 |
| NQ | Post-RTH (16:00-17:00 ET) | 10 | -1.99% | 0.21% | 141,766 |
| NQ | Overnight (18:00-09:30 ET) | 154 | -2.04% | 1.21% | 1,911,983 |
## Cross-Symbol
| Metric | Value |
|---|---|
| ES/NQ correlation | 0.884 |
| Beta (ES|NQ) | 0.490 |
| ES/NQ rel strength | +0.42% |
## Next week
```bash
python scripts/eda_futures.py --start 2026-08-24 --end 2026-08-30
```
