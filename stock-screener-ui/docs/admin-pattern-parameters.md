# Admin — Pattern Parameters Screen

Read-only audit + operator doc for the **Pattern parameters** admin tab (`AdminPage.tsx` tab value `pattern-params`, panel `AdminPatternParamsPanel`). Sources: `pattern_params_catalog.json`, the tracked [`admin-pattern-parameters-audit.md`](./admin-pattern-parameters-audit.md), `src/pages/AdminPage.tsx`, `src/pages/admin/AdminPatternTimeframesPanel.tsx`, `reports/today-w-patterns/live_ws_wm.py`, `reports/today-w-patterns/telegram_chart.py`, `chart_patterns/detectors/structure.py`.

---

## 1. What the screen does

The Pattern Parameters screen lets an admin tune the constants that drive W/M (double-bottom / double-top) pattern detection across the codebase, without editing Python/TypeScript by hand.

Typical operator flow:

1. **Select symbol + timeframe + pattern family** — pick the underlying (e.g. NIFTY / SENSEX / a NIFTY50 heavyweight), the timeframe (`1m` is the live W/M timeframe; `live_ws_wm.py` hardcodes `TF = "1m"`), and the pattern family (`structure`, `reversal`, `continuation`, `consolidation`, `curve_cup`, `candlestick`, `gaps`, `harmonic`, `common`, `local_wm`, `live_ws_wm`, `telegram_chart`, `quick_check`).
2. **Adjust parameters** — edit each parameter's current default (see the top-10 table below and the full family list below). Values are typed (int / float / tuple / dict) per the catalog.
3. **Run causal preview** — re-runs detection over completed bars only (no lookahead) and shows the W/M polyline (L → B1 → P neckline → B2 → R) plus the grade. The preview is causal: it never reads future bars, so what you see is what a live alert would have seen.
4. **Save overrides** — persisted as tuned overrides for the selected symbol/timeframe/family.
5. **Copy tuned JSON** — emit a JSON blob of the tuned parameter set to copy/paste back to the main agent (or into the detector config) so the tuned values take effect in the live pipeline.

---

## 2. API endpoints

### `GET /api/admin/pattern-params/meta` (admin-gated)

Returns canonical data for the admin panel:

- **`symbols`** — list of strings from `chart_patterns.indices.INDEX_KEYS` for NIFTY/SENSEX, plus `api.reports_api.movers.NIFTY50_WEIGHTS`, plus US futures `MNQ=F/MGC=F/CL=F/MES=F/M6E1`
- **`symbol_details`** — `{ universe, segment, instrument_key }` per symbol
- **`timeframes`** — from `chart_patterns.timeframes.TIMEFRAMES`

### `POST /api/admin/pattern-params/preview`

Returns a preview of pattern detection:

- **`candles`** — last ~60 causal IST bars (completed bars up to the decision bar only, `right=0`)
- **`shape`** — W/M geometry indexed into candles (neckline pivot points, B1/B2 markers)
- **`levels`** — marker-only `{ NECKLINE, ENTRY, STOP, TGT }` for the inline dense candlestick chart (full-size 1:2 only: `R = 0.5 × depth`, `STOP = entry − 0.5R`, single `TGT 1R = entry + 1.0R`; no `0.5R` / `1.5R` partials)

The admin screen uses `SymbolAutocomplete` symbol search, `/meta` timeframe selector, an inline dense candlestick chart with W/M geometry and marker-only levels, and preview/save/reset/copy controls for the tuned JSON. **No advisory/disclaimer block on the panel.**

### Opt-in Telegram alert source (`source="telegram"`)

- **`GET /api/admin/pattern-params/telegram-alerts`** (admin-gated; `symbol` required, `NIFTY` or `SENSEX`; optional `since` / `until`) — read-only hits from `telegram_wm_adapter.py` over `live_ws_wm_alerts.jsonl`: `{ symbol, count, hits }` (400 for other symbols, 502 on adapter failure).
- **`POST /api/admin/pattern-params/preview`** with `source: "telegram"` — bypasses detector overrides and returns `{ count, hits, params_used: {}, source: "telegram-wm-alerts", ..._preview_chart_payload }` for NIFTY/SENSEX. The panel exposes this via the `Data source` selector (`Catalog` / `Telegram alerts`, `data-testid="admin-params-source"`), shown only when the Telegram alert endpoint is available.

---

## 3. Live W/M alerts — end-to-end compactness gate

Live W/M alerts enforce the following compactness constraints from bar completion to the decision/breakout bar:

- **B2 age <= `max(10 min, 2 timeframe bars)`** and **B1 age <= `max(30 min, 6 timeframe bars)`**. At the live `1m` timeframe these are 10 and 30 minutes respectively.
- **A compact W/M shape must exist** in the causal chart window; a non-compact fallback is suppressed.
- **Immediate L marker <= 6 min** / **<= 2x depth** is a separate display rule: if the immediate reversal extreme does not qualify, the L marker is omitted rather than stretched across a trend.
- **Chart context:** `COMPACT_LOOKBACK = 100` remains the causal compact-shape/swing search window. Rendering separately requires **40 extra bars per side**. `FORWARD_CONTEXT = 6` is only the base component, not the total rendered forward context; the exact formulas below add the additional 40-bar right context. This is visualization, not detection lookahead.

The compact-shape branch (`telegram_chart.py:275-278`) uses the exact `-43` left geometry and `FORWARD_CONTEXT + 40` right geometry:

```text
vis_lo = max(0, min(shape['l'], shape['b1']) - 43)
vis_hi = min(len(frame)-1, max(dec_idx, shape['r']) + FORWARD_CONTEXT + 40)
```

The fallback branch (`telegram_chart.py:279-281`) uses:

```text
vis_lo = max(0, dec_idx - COMPACT_LOOKBACK - 40)
vis_hi = min(len(frame)-1, dec_idx + FORWARD_CONTEXT + 40)
```

The compact left bound is exactly `-43` (not `-40`). Both right bounds add `FORWARD_CONTEXT + 40` to their anchors before frame clamping, so the current right-hand addition is `6 + 40 = 46` bars, not six total forward bars.

These gates ensure W/M patterns qualify for live alerts only when the breakout occurs within a compact time window relative to the pattern legs. See the [tracked audit](./admin-pattern-parameters-audit.md#2-top-leverage-parameters-and-related-current-gates) for the current constant values and source roles.

---

## 4. Top 10 high-leverage W/M parameters (exact current defaults)

These are the priority tuning targets. The authoritative source-by-source derivation is in the tracked [current audit](./admin-pattern-parameters-audit.md#2-top-leverage-parameters-and-related-current-gates); the values below were checked against the current Python assignments and catalog.

| Rank | Parameter | Current default | Module:line | What it gates | Leverage rationale |
|:--:|---|---:|:--:|---|---|
| 1 | `PRE_DEPTH_ATR` | `0.8` | `live_ws_wm.py:175` | PRE-forming watch depth | Minimum depth at decision bar: `depth >= 0.8 * ATR(14)`. This is the PRE watch floor, distinct from the live confirmed-alert floor. |
| 2 | `NECK_TOL_ATR` | `0.1` | `live_ws_wm.py:171` | Neckline cross tolerance | `max(0.0005 * neck, 0.1 * ATR)` when a valid ATR is available. |
| 3 | `PRE_SIM_TOL` | `0.18` | `live_ws_wm.py:174` | Paired inner-pivot similarity | `|B1 - B2| <= 0.18 * depth`; the value is a fraction of depth, not a percentage-price setting. |
| 4 | `PRE_APPROACH_ATR` | `1.0` | `live_ws_wm.py:176` | Approach / breakout timing | Upper ATR bound for the causal PRE neckline gap; paired with `PRE_FLIP_BUFFER_ATR = 0.15` as the lower bound so tiny neckline ticks do not flip W→M. |
| 5 | `MIN_DEPTH_ATR` | `0.3` | `structure.py:67` | W/M enumeration depth floor | `depth/ATR >= 0.3` for structure candidate enumeration. See the stage-specific conflict note in §6. |
| 6 | `_SIM_MAX_PCT` | `4.0` | `local_wm.py:82` | Max W/Inverse-W similarity | Caps inner-pivot similarity at 4.0% of window mean price. |
| 7 | `_MIN_SIDE_FRAC` | `0.55` | `local_wm.py:83` | Leg depth balance | Both legs must be >= 55% of depth; critical for W symmetry. |
| 8 | `QUALITY_TIERS` | PLATINUM 90 / GOLD 80 / STANDARD 65 / WEAK 50 / REJECT 0 | `local_wm.py:47-53` | Quality scoring | Five-tier geometry-quality scoring (`A+` through `D`) with `min_score` thresholds. |
| 9 | `PRE_COOLDOWN_SEC` | `900.0` | `live_ws_wm.py:178` | PRE throttle | One PRE watch per symbol per 15 minutes (`900.0` seconds); `POST_SIGNAL_PRE_QUIET_SEC = 180.0` is a separate 3-minute quiet period after a real signal. |
| 10 | `FORWARD_CONTEXT` | `6` | `telegram_chart.py:36` | Chart rendering | Base component only, not the total rendered forward context. The exact compact/fallback formulas in §3 add **40 extra bars per side**, including compact `-43` left geometry and `FORWARD_CONTEXT + 40` right geometry; this is not detection lookahead. |

**Leverage summary:** The top 4 (`PRE_DEPTH_ATR`, `NECK_TOL_ATR`, `PRE_SIM_TOL`, `PRE_APPROACH_ATR`) live in `live_ws_wm.py` and control the PRE watch/qualification path. `MIN_DEPTH_ATR`, `_SIM_MAX_PCT`, and `_MIN_SIDE_FRAC` govern geometric constraints in their respective stages. `QUALITY_TIERS`, `PRE_COOLDOWN_SEC`, and `FORWARD_CONTEXT` cover quality classification, throttling, and presentation respectively.

**Additional PRE and chart gates:** `PRE_SIM_TOL = 0.18` controls paired-pivot similarity; `PRE_FLIP_BUFFER_ATR = 0.15` and `PRE_APPROACH_ATR = 1.0` bound the accepted PRE neckline gap in ATR units. `POST_SIGNAL_PRE_QUIET_SEC = 180.0` and `PRE_COOLDOWN_SEC = 900.0` are independent throttles; `_check_pre_formation` logs `PRE suppressed by post-signal quiet` / `PRE suppressed by 15m throttle` once per formation via `_pre_suppressed_logged`. Telegram chart search uses `COMPACT_LOOKBACK = 100` causal bars, while rendering retains **40 extra bars per side**. `FORWARD_CONTEXT = 6` is only the base component, not the total rendered forward context; §3 quotes the exact compact `-43` / `FORWARD_CONTEXT + 40` and fallback `- COMPACT_LOOKBACK - 40` / `FORWARD_CONTEXT + 40` formulas.

---

## 5. Full family list with parameter counts

Counts below are derived by parsing `pattern_params_catalog.json`; the tracked [audit](./admin-pattern-parameters-audit.md#3-catalog-parameter-counts) records the counting method. **Family-scoped entries** are unique `(family, parameter)` keys. **Source-backed per-file entries** count entries with a `source_file` as `(source_file, parameter)` occurrences; they are not distinct parameter names.

| Family | Source file | Family-scoped entries | Source-backed per-file entries | Notes |
|---|---|---:|---:|---|
| `structure` | `chart_patterns/detectors/structure.py` | 18 | 18 | W/M gap/similarity/depth/EDGE/APEX/PLATINUM tiers, breakout horizons |
| `reversal` | `chart_patterns/detectors/reversal.py` | 15 | 15 | Lookbacks, R², convergence, depth %, wedge/diamond fit |
| `continuation` | `chart_patterns/detectors/continuation.py` | 12 | 12 | Channel/triangle, pennant poles/flags/retracement/converge |
| `consolidation` | `chart_patterns/detectors/consolidation.py` | 16 | 16 | Base windows, range/position/touch tolerances, breakout |
| `curve_cup` | `chart_patterns/detectors/curve_cup.py` | 1 | 1 | The catalog currently exposes `LOOKBACK` only; this is not a total source-constant count |
| `candlestick` | `chart_patterns/detectors/candlestick.py` | 12 | 12 | Candle readiness, shadow/body ratios, R²/epsilon |
| `gaps` | `chart_patterns/detectors/gaps.py` | 8 | 8 | Lookback, base/island/exhaustion thresholds |
| `harmonic` | `chart_patterns/detectors/harmonics.py` | 15 | 15 | Zigzag, harmonic tolerances, C/AB Fibonacci, stop ATR |
| `common` | `chart_patterns/detectors/common.py` | 3 | 3 | Proximity %, volume mult, ATR stop K |
| `local_wm` | `chart_patterns/local_wm.py` | 12 | 11 | Includes the special nested `QUALITY_TIERS` entry plus 11 source-backed constants |
| `live_ws_wm` | `reports/today-w-patterns/live_ws_wm.py` | 11 | 11 | Qualifying grades, depth/neck tolerances, and all current PRE watch params |
| `telegram_chart` | `reports/today-w-patterns/telegram_chart.py` | 6 | 6 | Forward context, compact lookback/span/sim, swing radius, pivot gap |
| `quick_check` | `reports/today-w-patterns/quick_check.py` | 2 | 2 | Quality settings and `GEOMETRY_MIN_DEPTH_ATR` |
| **Total** | **13 families / 13 source files** | **131** | **130** | Catalog coverage, not an AST inventory of every source constant |

There are **131 unique family-scoped catalog keys**, **130 source-backed per-file occurrences**, and **117 distinct parameter names** among the source-backed entries (**118** including `local_wm.QUALITY_TIERS`). `local_wm.QUALITY_TIERS` has no `source_file`/`value` wrapper, which explains its 12-versus-11 counts. Repeated names across families are intentionally separate family entries but only one distinct name. Use the top-10 table (§4) as the W/M starting point and the audit for the full derivation.

---

## 6. `MIN_DEPTH_ATR` conflict — which value governs live alerts?

The cross-module `MIN_DEPTH_ATR` **conflict is intentional**: the name is inconsistent across stages, and quick-check uses a differently named equivalent. The current values are:

| Module | File:line | Constant and value | Role |
|---|---|---|---|
| `structure` | `chart_patterns/detectors/structure.py:67` | `MIN_DEPTH_ATR = 0.3` | Permissive W/M candidate-enumeration floor (`depth/ATR >= 0.3`), before later breakout and grade logic |
| `reversal` | `chart_patterns/detectors/reversal.py:82` | `MIN_DEPTH_ATR = 0.5` | Reversal `_min_depth_floor()` ATR component, scaled with the applicable percentage floor |
| `live_ws_wm` | `reports/today-w-patterns/live_ws_wm.py:157` | `MIN_DEPTH_ATR = 1.0` | **Live-WS alert qualifying depth threshold** in `qualifies_structure()` |
| `quick_check` | `reports/today-w-patterns/quick_check.py:209` | `GEOMETRY_MIN_DEPTH_ATR = 1.0` | Quick-check `row_qualifies()` geometry gate; this is the `MIN_DEPTH_ATR`-equivalent, not a separate literal `MIN_DEPTH_ATR` assignment |

**Which governs live alerts:** `live_ws_wm.py`'s literal `MIN_DEPTH_ATR = 1.0`. `qualifies_structure()` requires that depth floor together with `QUALIFYING_GRADES = (APEX, EDGE, PLATINUM, GOLD)`. The `structure.py` `0.3` and `reversal.py` `0.5` values govern their own detector stages and do not replace the live-WS gate. Quick-check independently applies its `GEOMETRY_MIN_DEPTH_ATR = 1.0` row-qualification gate. See the [tracked audit](./admin-pattern-parameters-audit.md#1-cross-module-min_depth_atr-conflict) for the source-derived comparison.

---

## 7. Wiring checklist — does `AdminPage.tsx` render the panel?

| # | Check | `src/pages/AdminPage.tsx` | Status |
|---|---|---|---|
| 1 | `AdminPatternParamsPanel` is imported | Line 9: `import { AdminPatternParamsPanel } from "./admin/AdminPatternParamsPanel";` | **PASS** |
| 2 | `pattern-params` tab is registered | Lines 85–87: `<Tabs.Tab value="pattern-params" ...>Pattern parameters</Tabs.Tab>` | **PASS** |
| 3 | Panel renders in `Tabs.Panel value="pattern-params"` | Lines 112–116: `<Tabs.Panel value="pattern-params" ...><AdminPatternParamsPanel /></Tabs.Panel>` | **PASS** |

**Wiring verdict: PASS.** `AdminPage.tsx` already imports the panel, registers the `pattern-params` tab, and renders `<AdminPatternParamsPanel />` inside the matching `Tabs.Panel`. No additional line is needed — the panel is wired. (The parallel panel agent's work is present in this checkout.)

Note: the sibling timeframes panel (`AdminPatternTimeframesPanel`) is wired identically at import line 8, tab line 82–84, panel lines 109–111.

---

## 8. Advisory / no-orders + causal-prefix caveats

- **Advisory only, no orders.** `live_ws_wm.py` is explicitly advisory: read-only GET/WS, **no orders, no DB writes**, no `signals.json` / `nifty-sensex-tomorrow.html` writes, credentials never logged. Pattern parameter changes affect detection/alerts only — they never place or modify orders.
- **Causal prefix.** Detection and chart rendering are causal: they use completed bars up to the decision bar only (`right=0` keeps the decision bar eligible without reading future bars; `telegram_chart._compact_shape` uses `COMPACT_LOOKBACK=100`, `COMPACT_MAX_SPAN=24` causal bars). `FORWARD_CONTEXT = 6` is only the base component, not the total rendered forward context: rendering also retains **40 extra bars per side**, including the exact compact `-43` left geometry and `FORWARD_CONTEXT + 40` right geometry quoted in §3. This is visualization/outcome display, not lookahead in detection.
- **No orders.** The screen tunes parameters; it does not route to a broker. Any execution decision remains manual and out of scope.
- **Qualifying grades.** Live alerts require grade in `QUALIFYING_GRADES = (APEX, EDGE, PLATINUM, GOLD)` (`live_ws_wm.py:154`) AND `depth_atr >= MIN_DEPTH_ATR (1.0)` in `qualifies_structure()`. STANDARD/WEAK are excluded after geometry proofing.
- **Dedup / PRE gating.** Alerts are deduped on `(symbol, tf, kind, t_breakout)` in `live_ws_wm_seen.json`; PRE watches are throttled to one per symbol per 15 minutes (`PRE_COOLDOWN_SEC = 900.0`) with a separate 3-minute quiet after a real signal (`POST_SIGNAL_PRE_QUIET_SEC = 180.0`) and `_seen` formation dedupe. Suppression is logged once per formation (`PRE suppressed by post-signal quiet` / `PRE suppressed by 15m throttle`).
- **Compactness gate (live W/M).** Live W/M alerts enforce B2/decision and B1/decision age caps of `max(10 min, 2 TF bars)` and `max(30 min, 6 TF bars)`, respectively, and require a compact shape. The immediate L marker has a separate <=6-minute / <=2x-depth display rule; it is omitted when it does not qualify. Telegram chart searches use `COMPACT_LOOKBACK = 100` causal bars. Rendering separately requires **40 extra bars per side**: compact uses `vis_lo = max(0, min(shape['l'], shape['b1']) - 43)` and `vis_hi = min(len(frame)-1, max(dec_idx, shape['r']) + FORWARD_CONTEXT + 40)`; fallback uses `vis_lo = max(0, dec_idx - COMPACT_LOOKBACK - 40)` and `vis_hi = min(len(frame)-1, dec_idx + FORWARD_CONTEXT + 40)`. `FORWARD_CONTEXT = 6` is only the base component, not the total rendered forward context.

---

## 9. Decoupled Telegram W/M adapter (`telegram_wm_adapter.py`)

`reports/today-w-patterns/telegram_wm_adapter.py` is a read-only adapter over `live_ws_wm_alerts.jsonl`, `telegram_pre_messages.json` and `ws_charts` for `NIFTY` / `SENSEX` (`DEFAULT_SYMBOLS`). It parses human IST / ISO timestamps, filters by symbol and `since` / `until`, excludes failed sends by default, and exposes `load_telegram_alerts()` + `to_preview_hits()` so consumers can read the exact alerts sent to Telegram without importing the legacy HTML monitor (`live_nifty_sensex.py`) or live WS engine.

Wiring: `api/admin_pattern_params.py` loads the adapter by file path for `GET /api/admin/pattern-params/telegram-alerts` and opt-in `POST /api/admin/pattern-params/preview` with `source="telegram"`; the HTML terminal (`live_nifty_sensex.py:export_telegram_alerts`) exports today's adapter hits to `live_data/telegram_alerts.json` for its Telegram-alerts source toggle. The terminal also offers a 1m/5m chart TF toggle and shows CE/PE side + entry ask / exit bid on ledger row click.

---

## 10. Full-size 1:2 policy and real premium P&L (cross-level sync)

All levels — live WS engine (`live_ws_wm.py`), Telegram chart (`telegram_chart.py`), REST monitor (`live_nifty_sensex.py`) and admin preview — use the single full-size **1:2, no partials** bracket:

- `R = 0.5 × depth`; `STOP = entry − 0.5R`; single `TGT 1R = entry + 1.0R` (= entry ± depth); 60-min causal time exit (`TIME EXIT 60m`).
- Outcome key `100%@1.0R (1:2)`; discrete `ENTRY / STOP / TGT` markers only (no `0.5R` / `1.5R` partial markers or horizontal lines).

**Real premium P&L only:** the Δ0.70 index-point proxy is removed from the HTML terminal header, the ledger `Real ₹` column and Telegram captions. Entry is the cheapest eligible real ask (`|delta| 0.40–0.70`, spread ≤2% of ask, OI ≥50k, volume ≥5k), with a nearest-ITM fallback; while LIVE, the best (highest) causal bid on the same `instrument_key` is tracked and `real_net_rs = (exit_bid − entry_ask) × lot − calculate_trading_costs(...)`. Instrument-key mismatch or missing quote clears the exit leg; for **bid/ask chain quotes and `real_net_rs` only**, no fabricated or backfilled historical premiums — `n/a` / `REAL PREMIUM UNAVAILABLE` when no causal decision-time entry was recorded (`premium_is_causal` enforces ≤2 min from breakout).

**`V3 LTP ₹` is independent:** historical backfills use real Upstox V3 option-OHLC candle prices — `open` at entry, `close` at the exact exit bar, and the exact `instrument_key`. It is explicitly labelled `V3 OPTION OHLC (not bid/ask fill)` and does not substitute for `real_net_rs`. When no decision-time chain bid/ask exists, the standard `Margin ₹ / Costs ₹ / Gross ₹ / Net ₹ / ROI %` columns are populated from that real V3 LTP realization, with no Δ0.70 proxy and no Black-Scholes synthetic.