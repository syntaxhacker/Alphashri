# ES & NQ — What We Learned (Plain English)

**Window:** `2026-08-17 → 2026-08-29` (last week bear, this week bounce) — yfinance `ES=F`/`NQ=F` 1h, sessions in ET.

> **One-line story:** Last week the market fell from overnight selling; this week it bounced from the same overnight lows. NQ fell harder and bounced harder. Europe set the direction, New York did most of the trading.

---

### Pattern 1: Overnight makes the test, New York takes the test

- Every night 18:00-09:30 ET the futures make a high (ONH) and low (ONL) with no US stocks open.
- Next morning NY almost always *touches* ONH or ONL first.
- Last week ES ONH 7,824 / ONL 7,661 — NY broke below ONL and kept falling. This week ONL 7,655 held and NY bounced.
- **Use it:** Before 09:30, write ONH/ONL. If price holds above ONH after the open, stay long. If it hits ONH and rejects, fade toward the middle.

### Pattern 2: Europe (03:00-09:30 ET) picks the lean

- Asia (18:00-03:00) is quiet. Europe is where volume doubles.
- Last week Europe was the weakest leg (NQ -3.37%). This week Europe was strongest (NQ +1.59%). NY followed Europe both weeks.
- **Use it:** If 03:00-09:30 is green and making highs, lean long at 09:30. If red and making lows, lean short.

### Pattern 3: Two greens = trend. Mixed = chop.

- When Asia *and* Europe were both down (last week), NY trended down. Both up (this week), NY trended up.
- When Asia up / Europe down (or vice versa), NY chops and fakes both sides.
- **Use it:** Both sessions same color → trade bigger, hold for continuation. Mixed colors → trade smaller, wait till ~10:00, expect fade/reversion.

### Pattern 4: Plan at night, trade in the day

- New York is 65-67% of volume (ES 9.7M vs 3.1M overnight). But overnight makes ~40% of the range.
- Best fills: 09:30-11:30 and 15:00-16:00 ET. Worst: 12:00-13:00 (lunch) and 17:00-18:00 (dead, no bars).
- **Use it:** Mark levels overnight, wait for NY to trigger. Don't chase thin Asia moves.

### Pattern 5: NQ is a louder ES

- They move together: corr 0.88 (0.99 this week when trending, 0.81 last week when stressed) — same bet.
- NQ moves ~1.6-1.8× as much (NY range 0.98% vs 0.57%). Beta ~0.49 means NQ is ~2× ES.
- 2-week: ES -0.60%, NQ -2.01% — ES held better.
- **Use it:** Want more punch, same idea? Use NQ but 60-70% wider stop. Want calmer ride? Use ES.

---

### Weekly change (simple)

|  | Last week (08/17-22) | This week (08/24-28) |
|---|---|---|
| ES | -1.00% | +0.68% |
| NQ | -2.35% | +1.33% |
| Corr | 0.81 | 0.99 (tight) |

Bear last week → bounce this week. Flip started in Europe/NQ.

### Monday checklist (30 seconds before open)

1. **ONH/ONL** — ES 7824.5 / 7655, NQ 30343 / 28946 (update Friday close; see `sessions_daily.csv:1`).
2. **Europe color** — green/red + Europe high/low. That's your first target.
3. **Agreement** — Asia + Europe same color? → trend, normal size. Mixed? → small size, fade.
4. **Stops** — NQ needs ~1.6× ES width. Trail below Europe low for longs.

*Note:* Only 10 days — these are tendencies, not rules. Re-run next week: `python scripts/eda_futures.py --start 2026-08-31 --end 2026-09-06` → diff `sessions_daily.csv`.

**Files:** `reports/ES_NQ_EDA/es_nq_eda_report.html:1` (charts 1 per row), `WEEK_COMPARISON.md:1`, skill `/.prime/agent/skills/yfinance-futures/SKILL.md:1` + `references/learnings-plain-english.md:1`.
