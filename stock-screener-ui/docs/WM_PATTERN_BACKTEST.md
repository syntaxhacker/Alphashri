# W / Inverse W (M) Pattern Backtest on MNQ

Status: implemented final state · Verified 2026-12-19 · Scope: MNQ=F, 5m/15m/30m/60m/1D

## 1. Goal

Run W (bullish double bottom) and Inverse W / M (bearish double top) pattern backtests on **MNQ=F** across **5m / 15m / 30m / 60m / 1D** (the chart registry labels the 60m cadence `1h`; the backtest and futures ids use `60m`), with:

- the shared local W/M scanner as the signal source, and the strict catalog detectors kept for the Patterns page and the other 47 catalog patterns;
- strategy params `timeframe`, `exit_mode` (`hold` / `bracket`), `rr_target`;
- signal on bar close `T`, entry at `T+1` open, structural stop at B2/T2, target = entry ± `rr_target`·R, stop-first intrabar, time cap, records via `build_trade_record`;
- W/M presets plus timeframe, exit-mode and RR controls in the Pattern Strategy Builder.

The strict detector already supports intraday depth floors (`_min_depth_floor` reads `ctx["timeframe"]`, `chart_patterns/detectors/reversal.py:80-102`), but its measured recall on MNQ 5m is near zero (§3.7), so it is not the W/M backtest signal source.

## 2. Implemented state

| Area | Final state | Status |
|---|---|---|
| Shared scanner | `chart_patterns/local_wm.py:scan_local_wm`; the report generator and the backtest adapter consume the same logic | Implemented |
| Strict detector | `chart_patterns/detectors/reversal.py`; paired-span floor lowered 6→4 (`:722`, `:915`); still catalogued for the Patterns page and the other 47 patterns | Implemented |
| Backtest adapter | `backtest/adapters/pattern_trade.py`: `timeframe` 5m/15m/30m/60m/1D, `exit_mode` hold/bracket, `rr_target` 0.5–5; local W/M hits with strict fallback | Implemented |
| Strategy wrapper | `backtest/strategies/pattern_trade.py:203` routes futures through `fetch_futures_frame`; `:212` keeps the India candle path | Implemented |
| Futures data | `market_data/futures_data.py:322 fetch_futures_frame`; Yahoo + disk cache; 5m/15m/30m/60m/1D | Implemented |
| Sibling strategy | `trendline_fvg` (`backtest/strategies/trendline_fvg.py:296` also uses `fetch_futures_frame`) | Implemented |
| UI | `PatternStrategyBuilder.tsx` W/M presets (`pattern-wm-presets`), timeframe, hold/bracket and RR controls; `src/config/patternStrategy.ts` types/normalizers | Implemented |
| Intraday chart payload | `_build_candle_payload` still emits IST midnight labels (`backtest/strategies/pattern_trade.py`) | Open |
| Futures session/time | Trade stamps use IST (daily 09:15/15:30; intraday real bar time converted to IST); no CME Globex trade-date calendar | Open |
| Gap fills | Intrabar exits fill at the level price; a gap through the level fills at the level, not the open | Open |
| Futures costs/multiplier | `build_trade_record` → the Indian equity cost model; no CME fees or contract point value | Open |
| API E2E / screenshots | MNQ integration test replays committed 5m events; no full `/api/backtest/run` MNQ E2E or UI evidence in this doc | Open |

## 3. Architecture

### 3.1 Futures data (implemented)

```python
# market_data/futures_data.py
FUTURES_TIMEFRAMES = ("5m", "15m", "30m", "60m", "1D")
PROVIDER_INTERVALS = {          # tf_id -> (Yahoo interval, period)
    "5m": ("5m", "5d"), "15m": ("15m", "1mo"), "30m": ("30m", "1mo"),
    "60m": ("60m", "3mo"), "1D": ("1d", "1y"),
}

def fetch_futures_frame(symbol: str, tf_id: str, *, from_date=None,
                        to_date=None, force_refresh: bool = False) -> Optional[pd.DataFrame]
def clear_futures_cache(symbol=None, tf_id=None) -> int
```

- `MNQ=F` keeps its Yahoo symbol (`=` is valid there) and becomes `MNQ_F` only in the cache key.
- Cache: `experiments/data/futures_cache/{tf_id}/{SAFE_SYMBOL}.pkl` + `.meta.json`; 300 s TTL while the last bar is today's, pinned once it is a completed session; atomic writes under a per-key lock.
- `from_date` / `to_date` are inclusive IST calendar dates. The module imports no Upstox or app config code (a local `IST` zone only), so it is India-agnostic.
- It is **not** a `market_feed` adapter: no futures adapter was added under `market_feed/adapters/`. `market_feed` remains the India/US read gateway.

### 3.2 Market feed decision

Rejected: routing futures through `market_feed` / `chart_patterns/candles.py`. Those paths carry the NSE session pin, Upstox namespace and IST holiday assumptions. Futures are fetched directly from `market_data/futures_data.py` by the strategy wrappers, leaving the India default byte-for-byte unchanged.

### 3.3 Strategy params (implemented)

| Param | Values | Default | Meaning |
|---|---|---|---|
| `timeframe` | `5m`,`15m`,`30m`,`60m`,`1D` | `1D` | Detection + fetch cadence |
| `exit_mode` | `hold`, `bracket` | `hold` (W/M preset: `bracket`) | Time exit vs structural stop/target |
| `rr_target` | 0.5–5.0 | `2.0` | Target = entry ± rr·R in bracket mode |

`holding_bars`, `stop_loss_pct`, `take_profit_pct` and `trade_size` remain: `hold` uses `holding_bars` plus the optional pct levels; `bracket` uses the structural stop and RR target, with `holding_bars` as its time cap. `backtest/strategies/pattern_trade.py` validates timeframe, exit mode and RR range.

### 3.4 Execution semantics (implemented)

1. Detect only on the completed bar `T` (`norm.iloc[:T+1]`). W/M uses `scan_local_wm` with `min_span=4`, `neckline_tol="auto"`, `conf_delay_grace=2`, `outer_pct_max=0.35`; if the scan raises, the strict detector path is kept (`_local_wm_hits` returns `None`).
2. On a new signal transition at `T` while flat, arm entry for `T+1`.
3. Enter at `T+1` open: W = `LONG`, Inverse W = `SHORT` (explicit side wins). No `T+1` bar → no trade.
4. Bracket stop: the hit `stop` when it is on the correct side of entry, else the last matching-extreme pivot (W: B2 low, M: T2 high). No valid stop → skip, never fabricate one. Target = `rr_target` × risk.
5. Intrabar checks start on the entry bar; when stop and target are both touched, stop wins (OHLC cannot order them).
6. Exits fill at the touched level price. Gap-through fills are not modelled yet: a bar that gaps past the stop still books the stop price, which is optimistic.
7. Time cap: exit at the close of the `holding_bars`-th bar or the last bar. `hold` uses it as the primary exit; `bracket` also ends there.
8. `build_trade_record` (`backtest/candle_engine.py:192`) builds records and costs. Daily entries/exits are stamped 09:15/15:30 IST; intraday bars keep their real time converted to IST (`_bar_datetime`, `backtest/adapters/pattern_trade.py:128-135`).

### 3.5 Strict detector rules W vs M (catalog)

Both are strict reversal detectors over a 180-bar trailing window (min 40 bars, `window_slice(df, 180, 40)`).

**W (`w_pattern`, bullish, `reversal.py:673`)**

- Swing lows B1/B2 within 4% of the window mean, ≥4 bars apart (the floor was 6; two 2-bar inner legs are now accepted), ≥2 bars per leg around the central peak P.
- B1/B2 are the true bottoms of the span; support holds after B2 until breakout.
- P is the neckline and the highest high in `[B1,B2]`; both outer peaks sit above it, and the left peak is the nearest qualifying swing high.
- Both bottoms sit ≥55% of the depth below the neckline; ~45% prior descent into B1; depth clears `max(0.5·ATR, 1.5%·price)` daily / `0.2%` intraday; last close holds above `base + 0.35·depth`.
- Breakout = first close above the neckline after B2, within `max(25, 3×span)` bars; returns at most one best-ranked hit.

**M / Inverse W (`inverse_w`, bearish, `reversal.py:864`)** is the exact mirror: swing highs T1/T2, central trough P, breakdown below the neckline, resistance must hold after T2, tops ≥55% of depth above the neckline, ~45% prior rise.

### 3.6 Report gallery and shared scanner (implemented)

Final December report (`reports/MNQ_W_PATTERN/`, summarized in `changelog/2026-12-19.md:115-124`): **197 raw** (100 W / 97 IW), **159 compact**, **128 charted** (73 W / 55 IW) across **16 charted dates**; quality A+ 6 / A 62 / B 36 / C 1 / D 23. The fixed 1:2 bracket (entry at breakout close, stop B2/T2, target ±2R, same-day stop-first) gives **38 TP / 72 SL / 18 open, net +4R**.

Improved scanner policy: min paired span **4**; neckline = central pivot **P** with wick tolerance `max(0.05% price, 0.1 ATR)`; confirmation delay `max(12, span) + 2`; Inverse-W outer symmetry **0.35%**.

`chart_patterns/local_wm.py` exposes `scan_local_wm(df, tf, *, direction=None, variant=None, min_span=4, include_gates=True, neckline_tol=None, conf_delay_grace=0, outer_pct_max=0.20)`. The improved policy passes `neckline_tol="auto"`, `conf_delay_grace=2`, `outer_pct_max=0.35`; legacy parity is `min_span=6`, exact neckline, grace 0, outer 0.20.

The report generator `reports/MNQ_W_PATTERN/generate_mnq_w_report.py` is gitignored, but its logic is the validated one. Extracting it into `local_wm` means one implementation is now consumed by both the report and the backtest adapter instead of duplicated rules.

### 3.7 Measured recall gap

On real MNQ=F 5m data (1304 bars, fetched through `market_data/futures_data.py`), a bar-by-bar scan of the strict catalog detectors `detect_w_pattern` / `detect_inverse_w` produced **0 distinct W and 1 distinct Inverse W**. The W report's local scanner over the same period found **120 raw 5m events (59 W + 61 IW), 59 of them charted**. Command context: `futures_data.fetch_futures_frame("MNQ=F", "5m", ...)` then a walk-forward `df.iloc[:i+1]` call to each strict detector for every bar. (The full report period is 197 raw / 128 charted, §3.6.) Implication: the strict reversal detector alone cannot drive the W/M backtest; the shared local scanner is the signal source, and acceptance requires trades produced from it on the committed MNQ CSVs.

## 4. Verification (implemented tests)

- `tests/test_chart_patterns_local_wm.py`: improved policy reproduces the current events CSV; legacy counts pinned; span-4/5 inclusion; neckline tolerance; outer 0.35 case; direction/variant filters; IST output.
- `tests/test_futures_data.py`: MultiIndex/lowercase normalization, unsupported timeframe, empty/failure, inclusive date filter, cache hit / force refresh / TTL / session pin, metadata, clear cache, `is_futures_symbol`.
- `tests/test_backtest_strategy_pattern_trade.py`: local W/M seam, strict fallback, bracket W long / M short, stop-first, pivot vs detector stop, RR bounds, timeframe forwarded to the detector ctx, supported timeframes `1D/60m/30m/15m/5m`.
- `tests/test_backtest_wm_mnq_integration.py`: committed MNQ 5m frame + charted events replayed through the local seam; both W and Inverse W trades; no-look-ahead entry assertions; bracket RR invariants; repeatability; hold-mode fields; wrapper futures fetch path.
- `tests/test_backtest_trendline_fvg.py`, `tests/test_backtest_strategy_trendline_fvg.py`, `tests/test_trendline_fvg.py`: sibling `trendline_fvg` strategy.
- UI: `src/components/backtest/PatternStrategyBuilder.test.tsx`, `src/config/patternStrategy.test.ts`: presets, timeframe/exit/RR normalization and params round-trip.

Remaining (open): API-level MNQ E2E, intraday chart payload, screenshot evidence, futures cost/multiplier model.

## 5. Acceptance criteria

1. Five timeframes run through futures data: met at module/strategy/integration-test level; full API E2E open.
2. `timeframe` / `exit_mode` / `rr_target` round-trip: met (config + adapter tests).
3. Structural stop, RR target and green `validate_trades`: met (adapter + MNQ integration tests).
4. Stop-first: met; gap-fill: not implemented (open).
5. Deterministic MNQ scanner snapshots: met via `local_wm` parity tests; the 5m integration replay covers determinism at the backtest level.
6. The local scanner produces W and Inverse W trades on the committed MNQ 5m CSV: met by `tests/test_backtest_wm_mnq_integration.py` (asserts both variants; report-wide 73 W / 55 IW charted).
7. Docs updated; default India daily behaviour unchanged.

## 6. Honest limitations

- **Yahoo intraday windows**: `PROVIDER_INTERVALS` caps 5m at 5d, 15m/30m at 1mo, 60m at 3mo and 1D at 1y. Sample sizes per timeframe are small and unequal.
- **No tick data**: OHLC cannot order a stop and target touched in the same bar; stop-first is a conservative assumption, not a measurement.
- **Gap fills**: exits book the level price even through a gap; real fills would be worse.
- **Session model**: trade timestamps and `days` filtering use IST, not CME Globex trade dates; overnight bars are not bucketed by an exchange calendar.
- **Chart payload**: intraday candle indexes are still IST midnight labels, so bars collapse to one label per day in the backtest chart payload.
- **Costs/multiplier**: `build_trade_record` prices `(exit−entry)×qty` and calls the Indian equity cost model (without a side argument); CME commission/fees and the MNQ point value are not modeled.
- **Data quality**: Yahoo is unofficial/delayed; `MNQ=F` is a continuous front-month series with roll artifacts; partial/forming bars are handled by the cache TTL but not by an exchange calendar.
- **Statistical power**: 128 charted setups is a small descriptive sample; the separate research wave found W/IW indistinguishable from zero (+20-bar edge +0.001%, CI −0.093..+0.092, p=.51, `reports/MNQ_PATTERN_RESEARCH/`). The +4R bracket total is not an edge claim.
- **Reproducibility**: the report generator is gitignored; `chart_patterns/local_wm.py` is now the tracked implementation of its validated logic.

## 7. Implementation map

| Area | Files | Status |
|---|---|---|
| Futures data | `market_data/futures_data.py`, `tests/test_futures_data.py` | Implemented |
| Shared scanner | `chart_patterns/local_wm.py`, `tests/test_chart_patterns_local_wm.py` | Implemented |
| Strict detector | `chart_patterns/detectors/reversal.py` (span floor 4) | Implemented |
| Adapter | `backtest/adapters/pattern_trade.py`, `tests/test_backtest_strategy_pattern_trade.py`, `tests/test_backtest_wm_mnq_integration.py` | Implemented |
| Strategy | `backtest/strategies/pattern_trade.py`, `backtest/strategies/trendline_fvg.py`, `backtest/adapters/trendline_fvg.py`, trendline tests | Implemented |
| UI | `src/types/patternStrategy.ts`, `src/config/patternStrategy.ts`, `src/components/backtest/PatternStrategyBuilder.tsx` + tests | Implemented |
| Chart/session/costs | `backtest/strategies/pattern_trade.py`, `backtest/costs.py`, `backtest/candle_engine.py` | Open |
| Evidence | `docs/WM_PATTERN_BACKTEST.md`, `docs/screenshots/wm-pattern-backtest/` | This doc; screenshots open |

## References

- `chart_patterns/local_wm.py`, `chart_patterns/detectors/reversal.py`, `chart_patterns/engine.py`
- `market_data/futures_data.py`, `market_data/providers/yahoo.py`, `market_feed/`
- `backtest/adapters/pattern_trade.py`, `backtest/strategies/pattern_trade.py`, `backtest/strategies/trendline_fvg.py`, `backtest/candle_engine.py`, `backtest/costs.py`
- `reports/MNQ_W_PATTERN/` (gitignored gallery + cached MNQ CSVs), `reports/MNQ_PATTERN_RESEARCH/` (edge study)
- `src/components/backtest/PatternStrategyBuilder.tsx`, `src/config/patternStrategy.ts`, `src/types/patternStrategy.ts`
- `tests/test_backtest_strategy_pattern_trade.py`, `tests/test_backtest_wm_mnq_integration.py`, `tests/test_chart_patterns_local_wm.py`, `tests/test_futures_data.py`
