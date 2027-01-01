# Admin pattern parameters — current source audit

**Audit snapshot:** 1 Jan 2027  
**Authority:** the current Python source and [`pattern_params_catalog.json`](../pattern_params_catalog.json), read directly. This document is the tracked audit referenced by the [operator guide](./admin-pattern-parameters.md) and the catalog exactness test. Untracked scratch artifacts are not authorities for these values.

## 1. Cross-module `MIN_DEPTH_ATR` conflict

The cross-module `MIN_DEPTH_ATR` **conflict is intentional**: the name is inconsistent across detector and alerting stages, so the values must not be collapsed into one supposedly universal threshold.

| Stage | Source | Constant and current value | Why this stage differs |
|---|---|---|---|
| Structure enumeration | [`chart_patterns/detectors/structure.py`](../chart_patterns/detectors/structure.py) | `MIN_DEPTH_ATR = 0.3` | A permissive candidate-enumeration floor. The structure detector rejects a candidate when `depth < MIN_DEPTH_ATR * ATR`; later breakout and grade logic still applies. |
| Reversal detection | [`chart_patterns/detectors/reversal.py`](../chart_patterns/detectors/reversal.py) | `MIN_DEPTH_ATR = 0.5` | `_min_depth_floor()` combines this ATR multiple with the applicable percentage floor. The ATR component scales with `min_depth_pct`, so this is a reversal-detector floor, not the live-WS alert gate. |
| Live WebSocket W/M alerts | [`reports/today-w-patterns/live_ws_wm.py`](../reports/today-w-patterns/live_ws_wm.py) | `MIN_DEPTH_ATR = 1.0` | `qualifies_structure()` requires both a grade in `QUALIFYING_GRADES` and `depth_atr >= 1.0`. This is the literal `MIN_DEPTH_ATR` value that governs the live-WS FORMING/CONFIRMED qualification gate. |
| Quick-check row qualification | [`reports/today-w-patterns/quick_check.py`](../reports/today-w-patterns/quick_check.py) | `GEOMETRY_MIN_DEPTH_ATR = 1.0` | `row_qualifies()` applies this separate geometry gate together with its quality/structural-tier checks. **Quick-check has no separate literal `MIN_DEPTH_ATR` assignment**; `GEOMETRY_MIN_DEPTH_ATR` is its `MIN_DEPTH_ATR`-equivalent for the four-module comparison. |

Thus `structure.py` at `0.3` and `reversal.py` at `0.5` do not weaken the live-WS `1.0` gate. The quick-check `1.0` value is real, but its constant name is intentionally different and should not be reported as a fourth literal `MIN_DEPTH_ATR` definition.

## 2. Top leverage parameters and related current gates

These are the current source values, not historical tuning suggestions. Line references are a snapshot; the constant names and source files are the stable identifiers. The requested assignments are `PRE_SIM_TOL = 0.18`, `PRE_APPROACH_ATR = 1.0`, `PRE_FLIP_BUFFER_ATR = 0.15`, `PRE_COOLDOWN_SEC = 900.0`, `POST_SIGNAL_PRE_QUIET_SEC = 180.0`, `COMPACT_LOOKBACK = 100`, and `FORWARD_CONTEXT = 6`. `FORWARD_CONTEXT = 6` is only the base component, not the total rendered forward context: the required **40 extra bars per side** are added by the exact rendering formulas below.

| Rank | Parameter | Current value | Source | Current role |
|:--:|---|---:|---|---|
| 1 | `PRE_DEPTH_ATR` | `0.8` | `live_ws_wm.py:175` | PRE-forming watch requires `depth >= 0.8 * ATR(14)`. |
| 2 | `NECK_TOL_ATR` | `0.1` | `live_ws_wm.py:171` | Neckline tolerance uses `max(0.0005 * neck, 0.1 * ATR)` when a valid ATR is available. |
| 3 | `PRE_SIM_TOL` | `0.18` | `live_ws_wm.py:174` | PRE paired-pivot similarity requires `abs(B1 - B2) <= 0.18 * depth`; this is a fraction of depth, not a percentage-price setting. |
| 4 | `PRE_APPROACH_ATR` | `1.0` | `live_ws_wm.py:176` | Upper bound for the causal PRE neckline gap, in ATR units. |
| 5 | `MIN_DEPTH_ATR` | `0.3` | `structure.py:67` | Structure candidate-enumeration floor; see the stage conflict above. |
| 6 | `_SIM_MAX_PCT` | `4.0` | `local_wm.py:82` | Local W/M scanner's maximum inner-pivot similarity percentage. |
| 7 | `_MIN_SIDE_FRAC` | `0.55` | `local_wm.py:83` | Local W/M scanner's minimum side fraction for leg-depth balance. |
| 8 | `QUALITY_TIERS` | PLATINUM 90 / GOLD 80 / STANDARD 65 / WEAK 50 / REJECT 0 | `local_wm.py:47-53` | Geometry-quality score ladder (`A+` through `D`). |
| 9 | `PRE_COOLDOWN_SEC` | `900.0` | `live_ws_wm.py:178` | Minimum 900 seconds (15 minutes) between PRE watches for a symbol. |
| 10 | `FORWARD_CONTEXT` | `6` | `telegram_chart.py:36` | Base forward-context component only, not the total rendered forward context. The render formulas add 40 extra bars per side; this is visualization, not detection lookahead. |

Additional current PRE and chart gates are:

| Parameter | Current value | Source | Meaning |
|---|---:|---|---|
| `PRE_FLIP_BUFFER_ATR` | `0.15` | `live_ws_wm.py:177` | Lower ATR buffer for the PRE neckline gap. Together with `PRE_APPROACH_ATR = 1.0`, the accepted gap is between `0.15 * ATR` and `1.0 * ATR`; this prevents a tiny neckline tick from flipping the PRE kind. |
| `POST_SIGNAL_PRE_QUIET_SEC` | `180.0` | `live_ws_wm.py:179` | A 180-second (3-minute) quiet period after a real signal before another PRE watch. It is separate from the 900-second PRE cooldown. |
| `COMPACT_LOOKBACK` | `100` | `telegram_chart.py:37` | The compact shape and swing-reference searches use a 100-bar causal window ending at the decision bar (`dec_idx - COMPACT_LOOKBACK + 1` through `dec_idx`). |
| `FORWARD_CONTEXT` | `6` | `telegram_chart.py:36` | Base component only, not the total rendered forward context. It is combined with the additional 40-bar right context in the formulas below; detection still uses the causal prefix. |

### Rendered chart context — exact source geometry

The required policy is **40 extra bars per side**, and `FORWARD_CONTEXT = 6` is not the total rendered forward context. In `telegram_chart.py:275-281`, the compact-shape branch uses this exact left `-43` geometry and right `FORWARD_CONTEXT + 40` geometry:

```text
vis_lo = max(0, min(shape['l'], shape['b1']) - 43)
vis_hi = min(len(frame)-1, max(dec_idx, shape['r']) + FORWARD_CONTEXT + 40)
```

The fallback branch uses `COMPACT_LOOKBACK` on the left and the same base-plus-40 right component:

```text
vis_lo = max(0, dec_idx - COMPACT_LOOKBACK - 40)
vis_hi = min(len(frame)-1, dec_idx + FORWARD_CONTEXT + 40)
```

Thus the compact left bound is exactly `-43` (it must not be rewritten as `-40`), while both right bounds add `FORWARD_CONTEXT + 40` to their respective anchors before frame clamping. With the current base value, that right-hand addition is `6 + 40 = 46` bars, not six total forward bars. `COMPACT_LOOKBACK = 100` remains the causal compact-shape/swing search window; it is not a reason to omit the separate 40-bar rendering context. All of this is chart visualization only and does not add detection lookahead.

For the live alert compactness check, `live_ws_wm.py` uses `b2_cap = max(600, 2 * tf_minutes * 60)` seconds and `b1_cap = max(1800, 6 * tf_minutes * 60)` seconds, and also requires a compact shape. At the live `1m` timeframe these are 10 and 30 minutes respectively. The immediate L marker is a separate display rule: it is drawn only within 6 minutes and at most `2 * depth`; otherwise the marker is omitted rather than treating that display rule as another universal detector threshold.

## 3. Catalog parameter counts

### Counting contract

The counts below are derived by parsing `pattern_params_catalog.json` as JSON:

- **Family-scoped catalog entries:** unique `(family, parameter)` keys. There are **131** across **13 families**.
- **Source-backed per-file entries:** entries with a `source_file`, counted as `(source_file, parameter)` occurrences. There are **130** across **13 source files**. These are per-file occurrences, not distinct parameter names.
- **Distinct parameter names:** **117** among the 130 source-backed entries, or **118** when the special `local_wm.QUALITY_TIERS` entry is included. Repeated names such as `LOOKBACK` and `MIN_DEPTH_ATR` are intentionally counted once in this distinct-name metric.
- `local_wm.QUALITY_TIERS` is one nested family entry but has no `source_file`/`value` wrapper. Consequently `local_wm` has **12 family entries** but **11 source-backed per-file entries**.

These are **catalog coverage counts**, not an AST count of every uppercase constant or every hard-coded threshold in a module. In particular, a family with one catalog entry does not imply that its source file contains only one constant.

### Per-family and per-file counts

| Family | Source file | Family-scoped entries | Source-backed per-file entries |
|---|---|---:|---:|
| `structure` | `chart_patterns/detectors/structure.py` | 18 | 18 |
| `reversal` | `chart_patterns/detectors/reversal.py` | 15 | 15 |
| `continuation` | `chart_patterns/detectors/continuation.py` | 12 | 12 |
| `consolidation` | `chart_patterns/detectors/consolidation.py` | 16 | 16 |
| `curve_cup` | `chart_patterns/detectors/curve_cup.py` | 1 | 1 |
| `candlestick` | `chart_patterns/detectors/candlestick.py` | 12 | 12 |
| `gaps` | `chart_patterns/detectors/gaps.py` | 8 | 8 |
| `harmonic` | `chart_patterns/detectors/harmonics.py` | 15 | 15 |
| `common` | `chart_patterns/detectors/common.py` | 3 | 3 |
| `local_wm` | `chart_patterns/local_wm.py` | 12 | 11 |
| `live_ws_wm` | `reports/today-w-patterns/live_ws_wm.py` | 11 | 11 |
| `telegram_chart` | `reports/today-w-patterns/telegram_chart.py` | 6 | 6 |
| `quick_check` | `reports/today-w-patterns/quick_check.py` | 2 | 2 |
| **Total** | **13 families / 13 source files** | **131** | **130** |

The 130 source-backed occurrences represent 130 distinct `(source_file, parameter)` pairs. They represent only 117 distinct names because the catalog repeats these names across families: `MIN_DEPTH_ATR` (3 occurrences), `LOOKBACK` (6), `MIN_R2` (2), `_BOUND_MARGIN` (2), `WINDOWS` (2), `MIN_BARS` (3), and `TREND_MIN_PCT` (2). The quick-check geometry constant is named `GEOMETRY_MIN_DEPTH_ATR`, so it is not included in the three literal `MIN_DEPTH_ATR` occurrences.

## 4. Verification notes

- The requested PRE, chart, and depth values above match both the current source assignments and their corresponding catalog values.
- The catalog's `curve_cup` family currently exposes only `LOOKBACK`; the older description of a larger curve/cup parameter set is not a valid catalog count.
- The catalog is a display/override contract. A complete source-code parameter inventory would require a separate AST audit and must not be substituted for these JSON-derived counts.
