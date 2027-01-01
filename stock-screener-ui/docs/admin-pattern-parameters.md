# Admin — Pattern Parameters Screen

Read-only audit + operator doc for the **Pattern parameters** admin tab (`AdminPage.tsx` tab value `pattern-params`, panel `AdminPatternParamsPanel`). Sources: `pattern_params_catalog.json`, `_agent_artifacts/pattern_params_audit.md`, `src/pages/AdminPage.tsx`, `src/pages/admin/AdminPatternTimeframesPanel.tsx`, `reports/today-w-patterns/live_ws_wm.py`, `reports/today-w-patterns/telegram_chart.py`, `chart_patterns/detectors/structure.py`.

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

Live W/M alerts enforce the following compactness constraints (end-to-end, from bar completion to breakout):

- **B2 → breakout <= 10 min** (scaled by timeframe)
- **B1 → breakout <= 30 min** (scaled by timeframe)
- **Immediate L leg <= 6 min** / **<= 2x depth** (scaled by timeframe)
- **Show 40 extra bars of context per side** of the Telegram chart (`COMPACT_LOOKBACK = 100` vs the base 60)

These gates ensure W/M patterns qualify for live alerts only when the breakout occurs within a compact time window relative to the pattern legs.

---

## 4. Top 10 high-leverage W/M parameters (exact current defaults)

These are the parameters with the highest impact on W/M (Inverse-W) pattern quality, taken from `_agent_artifacts/pattern_params_audit.md` (§Top 10 Leverage Parameters). They are the priority tuning targets.

| Rank | Parameter | Current default | Module:line | What it gates | Leverage rationale |
|:--:|---|:::|:--:|---|---|
| 1 | `PRE_DEPTH_ATR` | `0.8` | `live_ws_wm.py:174` | PRE-forming watch depth | Minimum depth at decision bar: `depth >= 0.8 * ATR(14)`. Directly gates whether a structure qualifies as a W/M. Raising to 1.0 filters tighter; lowering expands the universe. |
| 2 | `NECK_TOL_ATR` | `0.1` | `live_ws_wm.py:170` | Neckline cross tolerance | `max(0.0005 * neck, 0.1 * ATR)`. Tighter tolerance → fewer, higher-quality patterns. |
| 3 | `PRE_SIM_TOL` | `0.18` | `live_ws_wm.py:173` | Paired inner-pivot similarity | `|B1 - B2| <= 0.18 * depth` (loosened from 0.15 to stop missing fast 1m formations). Raising further increases hit rate but lowers average quality. |
| 4 | `PRE_APPROACH_ATR` | `1.0` | `live_ws_wm.py:175` | Approach / breakout timing | LTP must stay within `1.0 * ATR` of neckline without crossing (loosened from 0.35); paired with `PRE_FLIP_BUFFER_ATR = 0.15` so tiny neckline ticks do not flip W→M. |
| 5 | `MIN_DEPTH_ATR` | `0.3` | `structure.py:67` | W/M enumeration depth floor | `depth/ATR >= 0.3`; structures below are suppressed as "too tight". See conflict note in §6. |
| 6 | `_SIM_MAX_PCT` | `4.0` | `local_wm.py:82` | Max W/Inverse-W similarity | Caps inner-pivot similarity at 4.0% of window mean price. Raising admits marginally similar pivots; lowering excludes valid structures. |
| 7 | `_MIN_SIDE_FRAC` | `0.55` | `local_wm.py:83` | Leg depth balance | Both legs must be >= 55% of depth; critical for W symmetry. |
| 8 | `QUALITY_TIERS` | PLATINUM 90 / GOLD 80 / STANDARD 65 / WEAK 50 / REJECT 0 | `local_wm.py:1-5` | Quality scoring | Five-tier scoring (PLATINUM/GOLD/STANDARD/WEAK/REJECT) with `min_score` thresholds. Determines which patterns are acted upon. |
| 9 | `PRE_COOLDOWN_SEC` | `900.0` | `live_ws_wm.py:177` | PRE throttle | One PRE watch per symbol per 15 min (`900.0`); paired with `POST_SIGNAL_PRE_QUIET_SEC = 180.0` (3-min quiet after a real signal) so genuinely new formations are not suppressed. |
| 10 | `FORWARD_CONTEXT` | `6` | `telegram_chart.py:36` | Chart rendering | Forward context bars included after the decision bar in the visual causal chart; affects the P&L attribution window. |

**Leverage summary:** The top 4 (`PRE_DEPTH_ATR`, `NECK_TOL_ATR`, `PRE_SIM_TOL`, `PRE_APPROACH_ATR`) all live in `live_ws_wm.py` and collectively control the W/M qualification gate. The next 3 (`MIN_DEPTH_ATR`, `_SIM_MAX_PCT`, `_MIN_SIDE_FRAC`) live in `structure.py` / `local_wm.py` and govern geometric constraints. The last 3 (`QUALITY_TIERS`, `PRE_COOLDOWN_SEC`, `FORWARD_CONTEXT`) are post-detection filters and presentation parameters.

**Additional PRE gates (`live_ws_wm.py`):** `PRE_SIM_TOL = 0.18`, `PRE_APPROACH_ATR = 1.0`, `PRE_FLIP_BUFFER_ATR = 0.15` requires a real neckline breach beyond `0.15 * ATR` before an opposite-kind PRE (W→M flip on tiny ticks), and the best candidate is chosen by nearest neckline to LTP. `POST_SIGNAL_PRE_QUIET_SEC = 180.0` and `PRE_COOLDOWN_SEC = 900.0` are unchanged; `_check_pre_formation` logs `PRE suppressed by post-signal quiet` / `PRE suppressed by 15m throttle` once per formation via `_pre_suppressed_logged`. Telegram chart context uses `COMPACT_LOOKBACK = 100` (40 extra bars per side).

---

## 5. Full family list with parameter counts

Parameter counts below are derived from `pattern_params_catalog.json` (one entry per family key). The audit (`pattern_params_audit.md`) reports 83 unique entries / 107 per-file (counting cross-family duplicates separately); totals differ because the audit and the catalog count shared/private keys differently.

| Family | Source file | Parameter count | Notes |
|---|---|---:|---|
| `structure` | `chart_patterns/detectors/structure.py` | 18 | W/M gap/similarity/depth/EDGE/APEX/PLATINUM tiers, breakout horizons |
| `reversal` | `chart_patterns/detectors/reversal.py` | 15 | Lookbacks, R², convergence, depth %, wedge/diamond fit |
| `continuation` | `chart_patterns/detectors/continuation.py` | 12 | Channel/triangle, pennant poles/flags/retracement/converge |
| `consolidation` | `chart_patterns/detectors/consolidation.py` | 16 | Base windows, range/position/touch tolerances, breakout |
| `curve_cup` | `chart_patterns/detectors/curve_cup.py` | 14 | Zigzag, Gartley/Bat tolerances, C/AB Fibonacci, stop ATR |
| `candlestick` | `chart_patterns/detectors/candlestick.py` | 12 | Candle readiness, shadow/body ratios, R²/epsilon |
| `gaps` | `chart_patterns/detectors/gaps.py` | 8 | Lookback, base/island/exhaustion thresholds |
| `harmonic` | `chart_patterns/detectors/harmonics.py` | 15 | Zigzag, harmonic tolerances, C/AB Fibonacci, stop ATR |
| `common` | `chart_patterns/detectors/common.py` | 3 | Proximity %, volume mult, ATR stop K |
| `local_wm` | `chart_patterns/local_wm.py` | 11 | Quality tiers (PLATONUM…REJECT), pair span, similarity, cooldown |
| `live_ws_wm` | `reports/today-w-patterns/live_ws_wm.py` | 9 | Qualifying grades, MIN_DEPTH_ATR, neck tolerances, PRE watch params |
| `telegram_chart` | `reports/today-w-patterns/telegram_chart.py` | 6 | Forward context, compact lookback/span/sim, swing radius, pivot gap |
| `quick_check` | `reports/today-w-patterns/quick_check.py` | 2 | Quality settings, geometry min depth ATR |

**Total catalog entries:** ~141 keys across 13 families (counts above). Use the per-family count to know how many knobs a given family exposes; the top-10 table (§4) is where to start for W/M.

---

## 6. `MIN_DEPTH_ATR` conflict — which value governs live alerts?

`MIN_DEPTH_ATR` is defined with **different values in four modules**:

| Module | File:line | Value | Role |
|---|---|:--:|---|
| `structure` | `chart_patterns/detectors/structure.py:67` | `0.3` | Tight depth floor for W/M enumeration (`depth/ATR >= 0.3`); most permissive — allows shallow structures |
| `reversal` | `chart_patterns/detectors/reversal.py:82` | `0.5` | Minimum depth as fraction of ATR (scales with percentage floor) |
| `live_ws_wm` | `reports/today-w-patterns/live_ws_wm.py:157` | `1.0` | **Live-alert qualifying depth threshold** |
| `quick_check` | `reports/today-w-patterns/quick_check.py:211` | `1.0` | `GEOMETRY_MIN_DEPTH_ATR` — geometry minimum depth ATR at decision |

**Which governs live alerts:** `live_ws_wm.py`'s `MIN_DEPTH_ATR = 1.0`. It is used in `qualifies_structure()` (`live_ws_wm.py:309–316`), the gate that decides whether a completed/f forming W/M structure emits a live FORMING/CONFIRMED alert (combined with `QUALIFYING_GRADES = APEX, EDGE, PLATINUM, GOLD` at line 154). `structure.py`'s `0.3` is only the enumeration floor inside the detector and is **not** the live gate — do not assume the 0.3 value applies to live alerts.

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
- **Causal prefix.** Detection and chart rendering are causal: they use completed bars up to the decision bar only (`right=0` keeps the decision bar eligible without reading future bars; `telegram_chart._compact_shape` uses `COMPACT_LOOKBACK=100`, `COMPACT_MAX_SPAN=24` causal bars). The chart's forward context (`FORWARD_CONTEXT=6`) adds bars after the decision bar purely for P&L attribution visualization — it is not lookahead in detection.
- **No orders.** The screen tunes parameters; it does not route to a broker. Any execution decision remains manual and out of scope.
- **Qualifying grades.** Live alerts require grade in `QUALIFYING_GRADES = (APEX, EDGE, PLATINUM, GOLD)` (`live_ws_wm.py:154`) AND `depth_atr >= MIN_DEPTH_ATR (1.0)` (`qualifies_structure`, line 315). STANDARD/WEAK are excluded after geometry proofing.
- **Dedup / PRE gating.** Alerts are deduped on `(symbol, tf, kind, t_breakout)` in `live_ws_wm_seen.json`; PRE watches are throttled to one per symbol per 15 min (`PRE_COOLDOWN_SEC = 900.0`) with a brief 3-min quiet after a real signal (`POST_SIGNAL_PRE_QUIET_SEC = 180.0`) and `_seen` formation dedupe unchanged. The short quiet window lets newly forming W/M structures PRE minutes after a real signal instead of being strangled by a 900s quiet. Suppression is logged once per formation (`PRE suppressed by post-signal quiet` / `PRE suppressed by 15m throttle`).
- **Compactness gate (live W/M).** Live W/M alerts enforce end-to-end timing gates: B2→breakout <=10 min, B1→breakout <=30 min (scaled by TF), immediate L leg <=6 min / <=2x depth (scaled by TF), and 40 extra bars of context per side of the Telegram chart (`COMPACT_LOOKBACK = 100`).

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