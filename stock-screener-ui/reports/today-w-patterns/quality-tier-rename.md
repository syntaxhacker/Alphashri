# Quality tier rename — geometry-only W / Inverse-W score

Verified 30 Dec 2026, 02:34 PM IST.

The `A+ / A / B / C / D` grades describe a geometry-only 0–100 score, not an `A+` setup rating or a probability of profit. `chart_patterns/local_wm.py` now owns the single-source `QUALITY_TIERS` registry and `quality_tier_for(score, wick_dominated)` helper; `reports/MNQ_W_PATTERN/generate_mnq_w_report.py` imports them for its badge text and colours (`PLATINUM · 94/100 (A+)`).

## Grade → tier mapping and thresholds

| Legacy `quality_grade` | `quality_tier` | `quality_label` (meaning) | Score threshold |
| --- | --- | --- | --- |
| `A+` | `PLATINUM` | tight, symmetric, clean-wick | ≥ 90 |
| `A` | `GOLD` | strong geometry | ≥ 80 |
| `B` | `STANDARD` | clean tradable structure | ≥ 65 |
| `C` | `WEAK` | loose/marginal | ≥ 50 |
| `D` | `REJECT` | wick-dominated or poor geometry | < 50 (or wick-dominated override) |

Wick override: if the five pivot bars are wick-dominated (average extreme wick ≥ 0.40 of bar range and maximum ≥ 0.65), `quality_grade` is forced to `D`, `quality_tier` to `REJECT`, and `quality_score` capped at 49 regardless of the raw formula score.

## Component weights (0–100)

| Component | Weight | Definition |
| --- | --- | --- |
| Side symmetry | 35% | `min(1, min_side_frac / 0.80)` (paired bottom/top balance) |
| Tightness | 30% | `1 − min(sim_pct, 1)` (paired price tightness) |
| Compactness | 10% | `1 − span_bars / 60` |
| Outer M-symmetry | 10% | `1` for W; `1 − min(1, outer_pct / 0.50)` for Inverse W |
| Wick cleanliness | 15% | `1 − min(1, avg_wick / 0.50)` |

No returns, target-hit or outlook inputs enter the score.

## Backward compatibility

`quality_grade`, `quality_score`, and `quality_raw_score` are unchanged and still emitted on every enriched record. `quality_tier` and `quality_label` are additive fields alongside them, so pinned tests (`LEGACY_CHARTED_GRADES`), API/DB consumers, `events.csv`, and `rr_by_event.csv` keep working without migration. The MNQ report badge, table cell, and figure caption show the descriptive tier with the legacy grade in parentheses; the existing grade-keyed CSS classes and colour mapping are retained and derived from the `QUALITY_TIERS` keys.

## Verification

From `stock-screener-ui/`:

```bash
CI_MODE=1 .venv/bin/python -m pytest tests/test_chart_patterns_local_wm.py -q
```

Result: **44 collected, 43 passed, 1 skipped** (the skip is the optional MNQ report-artifact guard). Added tests cover `QUALITY_TIERS` thresholds, `quality_tier_for` wick override, tier/grade agreement across all scanned records, and wick-dominated → `REJECT`; no existing assertion was weakened or removed.

```bash
.venv/bin/python scripts/market/reports_index.py
.venv/bin/python scripts/market/reports_index.py --check
```
