#!/usr/bin/env python3
"""Forward paper-trade tracker for Card1 + gap-chase (fresh-sample validation).

This is the frozen-definition shadow tracker specified in QUANT-best.md
(§4 Card 1, §6.1) and BT2-refinement.md (NV2): no orders, no broker calls,
no network. It reads only the local lb500 daily cache and appends/refreshes
two gitignored CSV ledgers under ``experiments/data/features/``:

* ``paper_signals.csv`` — one row per (signal date, symbol, strategy).
* ``paper_outcomes.csv`` — one row per signal, refreshed every run with the
  hold20 exit (or a censored mark while the trade is still open).

Strategies (both evaluated at close T using info <= T only, per-symbol
dedupe to the prior exit session; entry next session open, exit close of
the 20th held session counting the entry bar as session 1; net return
``(1+gross)(1-0.0015)-1``):

``card1`` (QUANT-best.md Card 1, [R] own-system PF 1.346 / subset 1.420):
  1. own-series index >= 260 (>=260 prior bars), finite positive OHLC;
  2. ``H252_T`` = max high over the 252 sessions strictly before T;
     ``dist = (H252_T-close_T)/H252_T*100`` in ``[0,5)``;
  3. DSL>10 certifiable-clean: DSL = sessions since the last touched
     session strictly before T, where a session ``s`` is touched when
     ``high_s >= H252_s`` (its own prior-252 high; BT-backtest.md §2.2).
     DSL>10 passes directly; DSL=inf passes only when observable touched
     history ``T_index-252 > 10``;
  4. Wilder ATR14% > 4 (``ATR14/close_T*100``; Wilder TR smoothed with
     ewm alpha=1/14, adjust=False).
  No other gates (no RSI/RelVol/RS/sector/regime filters), no stop.

``gap_chase`` (BT2-refinement.md NV2 on the S2 base — QUANT-best.md §2):
  conditions 1-3 above (the S2 base, *without* the ATR gate) plus
  ``gap_up_last3``: any session ``s`` in ``{T-2,T-1,T}`` with
  ``open_s/close_{s-1}-1 >= 2%``. A symbol may signal in both strategies;
  dedupe is per (symbol, strategy), so the two ledgers stay independent.

Statuses are recomputed from the cache on every run: ``PENDING_ENTRY``
(no bar after T yet), ``OPEN`` (entered, <20 held sessions),
``MATURED_20D`` (20th held session reached; exit at its close), and
``CLOSED`` (censored terminal: the symbol's own series ended and is more
than 20 union-cache sessions behind the latest cache session before the
exit bar exists; exit marked at its last close). Only matured rows count
toward the summary PF/expectancy/win% — everything else is censored.

Operational invocation (EOD, cron/GitHub-Actions friendly: no prompts,
log lines on stdout, exit 0 on success including a zero-signal day,
exit 2 on an unusable cache / unknown --date):

    python scripts/paper_trade_tracker.py [--date YYYY-MM-DD]
        [--cache-dir DIR] [--signals-path PATH] [--outcomes-path PATH]
        [--dry-run|--no-write]
    python scripts/paper_trade_tracker.py --summary [--outcomes-path PATH]

Defaults: cache ``experiments/data/pattern_cache/candles/1D`` (undated
``*.lb500.v3.pkl`` only, NIFTY index excluded), ledgers under
``experiments/data/features/``. The default run evaluates only the
latest cache session (forward means forward — no history backfill; pass
``--date`` explicitly to evaluate one other session). Re-runs are
idempotent per (date, symbol, strategy): existing rows are refreshed in
place (entry fill, touch/MFE/MAE tracking, status), never duplicated.

Kill criteria (QUANT-best.md §4, frozen): stop/reject a strategy whose
forward PF < 1.0 or expectancy <= 0 over its first 200 closed trades;
confirm-eligible only at >= 400 closed trades with PF >= 1.15 (and, for
any live adoption, the realised-slippage budget there — not measured by
this daily-bar tracker). Nightly scheduling is a separate lane; this
script only needs to be safe to run unattended once per session.
"""

from __future__ import annotations

import argparse
import csv
import math
import os
import pickle
import re
import sys
import time
from collections import Counter, deque
from dataclasses import dataclass, field
from pathlib import Path
from typing import Optional

_PROJECT_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(_PROJECT_ROOT))

from chart_patterns._ist_date import ist_session_dates  # noqa: E402

DEFAULT_CACHE_DIR = (
    _PROJECT_ROOT / "experiments" / "data" / "pattern_cache" / "candles" / "1D"
)
DEFAULT_FEATURES_DIR = _PROJECT_ROOT / "experiments" / "data" / "features"
DEFAULT_SIGNALS_PATH = DEFAULT_FEATURES_DIR / "paper_signals.csv"
DEFAULT_OUTCOMES_PATH = DEFAULT_FEATURES_DIR / "paper_outcomes.csv"

INDEX_SYMBOLS = frozenset({"NIFTY"})
UNDATED_LB500 = re.compile(r"^[^.]+\.lb500\.v3\.pkl$")

STRATEGY_CARD1 = "card1"
STRATEGY_GAP_CHASE = "gap_chase"
STRATEGIES = (STRATEGY_CARD1, STRATEGY_GAP_CHASE)

STATUS_PENDING = "PENDING_ENTRY"
STATUS_OPEN = "OPEN"
STATUS_MATURED = "MATURED_20D"
STATUS_CLOSED = "CLOSED"

EXIT_HOLD20 = "HOLD20"
EXIT_CENSORED_MARK = "CENSORED_MARK"
EXIT_CENSORED_STALE = "CENSORED_STALE"
EXIT_PENDING = "PENDING_ENTRY"

DSL_INF_CSV = 9999  # BT2-trades.csv convention: dsl_value 9999 = infinity

SIGNALS_FIELDNAMES = [
    "date", "symbol", "strategy", "entry_date", "next_open_ref", "close_T",
    "feat_h252", "feat_dist_pct", "feat_dsl", "feat_dsl_is_inf",
    "feat_atr_pct", "feat_gap_up_last3", "feat_gap_max_last3_pct",
    "feat_signal_idx", "feat_deliv_per", "feat_traded_value",
    "entry_open", "sessions_held", "last_date", "last_close",
    "touch_flag", "touch_date", "mfe_pct", "mae_pct",
    "exit_date", "exit_price", "status", "censored", "as_of_date",
]
OUTCOMES_FIELDNAMES = [
    "date", "symbol", "strategy", "entry_date", "entry_open", "close_T",
    "exit_date", "exit_price", "exit_reason", "sessions_held",
    "gross_pct", "net_pct", "touch_flag", "censored", "status", "as_of_date",
]


@dataclass(frozen=True)
class TrackerConfig:
    """Frozen strategy parameters (QUANT-best Card 1 / BT2 NV2)."""

    prior_window: int = 252
    min_prior_bars: int = 260
    dist_max_exclusive_pct: float = 5.0
    dsl_min_exclusive: int = 10
    atr_pct_min_exclusive: float = 4.0
    gap_min: float = 0.02
    gap_lookback_sessions: int = 3  # s in {T-2, T-1, T}
    hold_sessions: int = 20
    cost_rt: float = 0.0015  # 0.15% round-trip, applied multiplicatively
    atr_period: int = 14


DEFAULT_CONFIG = TrackerConfig()

# Kill criteria (QUANT-best.md §4): constants, not CLI knobs — a threshold
# change restarts the forward clock, so it must be a code change.
KILL_INTERIM_N = 200
KILL_PF = 1.0
CONFIRM_N = 400
CONFIRM_PF = 1.15


@dataclass
class SeriesData:
    """One symbol's daily bars as parallel lists aligned by session date."""

    dates: list[str]
    open: list[float]
    high: list[float]
    low: list[float]
    close: list[float]
    volume: list[float] = field(default_factory=list)
    deliv_per: list[float] = field(default_factory=list)

    def date_index(self) -> dict[str, int]:
        return {day: idx for idx, day in enumerate(self.dates)}


def _finite_positive(*values: float) -> bool:
    return all(math.isfinite(v) and v > 0 for v in values)


def load_cache(cache_dir: Path) -> dict[str, SeriesData]:
    """Load undated ``*.lb500.v3.pkl`` daily frames read-only.

    Files that fail to unpickle or lack OHLC columns are skipped with a
    stderr warning, never fatal. Rows with non-finite/non-positive OHLC
    are dropped; dated snapshot variants (``SYM.YYYY-MM-DD.lb500...``)
    and the NIFTY index are excluded. ``deliv_per``/``volume`` are kept
    only when the frame carries them.
    """
    series: dict[str, SeriesData] = {}
    if not cache_dir.is_dir():
        return series
    for path in sorted(cache_dir.glob("*.lb500.v3.pkl")):
        if not UNDATED_LB500.match(path.name):
            continue
        symbol = path.name[: -len(".lb500.v3.pkl")].upper()
        if symbol in INDEX_SYMBOLS:
            continue
        try:
            with path.open("rb") as handle:
                frame = pickle.load(handle)  # noqa: S301 - pinned local cache
        except Exception as exc:  # corrupt/partial file: skip, keep going
            print(f"paper-tracker: warning: skipping unreadable cache file {path.name}: {exc}", file=sys.stderr)
            continue
        try:
            dates = ist_session_dates(frame.index)
            opens = [float(v) for v in frame["open"].tolist()]
            highs = [float(v) for v in frame["high"].tolist()]
            lows = [float(v) for v in frame["low"].tolist()]
            closes = [float(v) for v in frame["close"].tolist()]
            volumes = (
                [float(v) for v in frame["volume"].tolist()]
                if "volume" in frame.columns else []
            )
            deliv = (
                [float(v) for v in frame["deliv_per"].tolist()]
                if "deliv_per" in frame.columns else []
            )
        except Exception as exc:
            print(f"paper-tracker: warning: skipping malformed cache frame {path.name}: {exc}", file=sys.stderr)
            continue
        rows: dict[str, tuple[float, float, float, float, float, float]] = {}
        order: list[str] = []
        for pos, day in enumerate(dates):
            if not day or pos >= len(closes):
                continue
            bar = (opens[pos], highs[pos], lows[pos], closes[pos],
                   volumes[pos] if volumes else math.nan,
                   deliv[pos] if deliv else math.nan)
            if not _finite_positive(bar[0], bar[1], bar[2], bar[3]):
                continue
            if day not in rows:
                order.append(day)
            rows[day] = bar
        if not order:
            continue
        series[symbol] = SeriesData(
            dates=order,
            open=[rows[d][0] for d in order],
            high=[rows[d][1] for d in order],
            low=[rows[d][2] for d in order],
            close=[rows[d][3] for d in order],
            volume=[rows[d][4] for d in order] if volumes else [],
            deliv_per=[rows[d][5] for d in order] if deliv else [],
        )
    return series


def latest_session(series_by_symbol: dict[str, SeriesData]) -> Optional[str]:
    """Modal last session across symbols (ties break to the latest date)."""
    lasts = Counter(s.dates[-1] for s in series_by_symbol.values() if s.dates)
    if not lasts:
        return None
    return max(lasts.items(), key=lambda item: (item[1], item[0]))[0]


def global_sessions(series_by_symbol: dict[str, SeriesData]) -> list[str]:
    days = sorted({d for s in series_by_symbol.values() for d in s.dates})
    return days


def _h252_series(highs: list[float], prior_window: int) -> list[Optional[float]]:
    """h252[t] = max(high[t-window:t]) for t>=window else None (deque)."""
    out: list[Optional[float]] = [None] * len(highs)
    window: deque[int] = deque()
    for t in range(len(highs)):
        # Window for h252[t] is highs[t-window:t]; add bar t-1 as it enters.
        enter = t - 1
        if enter >= 0:
            while window and highs[window[-1]] <= highs[enter]:
                window.pop()
            window.append(enter)
        cutoff = t - prior_window
        while window and window[0] < cutoff:
            window.popleft()
        if window and t >= prior_window:
            out[t] = highs[window[0]]
    return out


def _wilder_atr(highs, lows, closes, period: int) -> list[float]:
    """Wilder ATR: TR smoothed by ewm(alpha=1/period, adjust=False)."""
    n = len(closes)
    atr = [math.nan] * n
    if n == 0:
        return atr
    alpha = 1.0 / max(period, 1)
    prev_atr = highs[0] - lows[0]
    atr[0] = prev_atr
    for t in range(1, n):
        tr = max(
            highs[t] - lows[t],
            abs(highs[t] - closes[t - 1]),
            abs(lows[t] - closes[t - 1]),
        )
        prev_atr = (1.0 - alpha) * prev_atr + alpha * tr
        atr[t] = prev_atr
    return atr


def compute_features(
    series: SeriesData,
    idx: int,
    config: TrackerConfig = DEFAULT_CONFIG,
) -> Optional[dict]:
    """Features at close ``idx`` (info <= idx only).

    Returns None when the stock-day is ineligible (fewer than
    ``min_prior_bars`` prior bars, or non-finite/non-positive OHLC up to
    idx). Strategy gates are applied by :func:`strategy_matches` so the
    raw feature values stay auditable for near-misses.
    """
    if idx < config.min_prior_bars or idx >= len(series.dates):
        return None
    for t in range(idx + 1):
        if not _finite_positive(series.open[t], series.high[t], series.low[t], series.close[t]):
            return None
    close_t = series.close[idx]
    h252_by_idx = _h252_series(series.high[: idx + 1], config.prior_window)
    h252 = h252_by_idx[idx]
    if h252 is None or h252 <= 0:
        return None
    dist_pct = (h252 - close_t) / h252 * 100.0

    # DSL: sessions since the last touched session strictly before idx.
    dsl: float = math.inf
    for s in range(idx - 1, config.prior_window - 1, -1):
        prior = h252_by_idx[s]
        if prior is not None and series.high[s] >= prior:
            dsl = float(idx - s)
            break

    atr_series = _wilder_atr(
        series.high[: idx + 1], series.low[: idx + 1], series.close[: idx + 1],
        config.atr_period,
    )
    atr_pct = atr_series[idx] / close_t * 100.0

    gaps: list[float] = []
    for s in range(idx - config.gap_lookback_sessions + 1, idx + 1):
        if s >= 1 and series.close[s - 1] > 0:
            gaps.append(series.open[s] / series.close[s - 1] - 1.0)
    gap_max = max(gaps) if gaps else math.nan

    deliv_per = series.deliv_per[idx] if len(series.deliv_per) == len(series.dates) else math.nan
    volume = series.volume[idx] if len(series.volume) == len(series.dates) else math.nan
    traded_value = close_t * volume if math.isfinite(volume) else math.nan

    return {
        "close_t": close_t,
        "h252": h252,
        "dist_pct": dist_pct,
        "dsl": dsl,  # math.inf when no touched session is observable
        "dsl_is_inf": math.isinf(dsl),
        "atr_pct": atr_pct,
        "gap_up_last3": bool(gaps) and gap_max >= config.gap_min,
        "gap_max_last3_pct": gap_max * 100.0 if math.isfinite(gap_max) else math.nan,
        "deliv_per": deliv_per,
        "traded_value": traded_value,
        "signal_idx": idx,
    }


def _dsl_clean(features: dict, idx: int, config: TrackerConfig) -> bool:
    if features["dsl_is_inf"]:
        # Observable touched history = idx-252 must exceed 10 (BT §2.2).
        return (idx - config.prior_window) > config.dsl_min_exclusive
    return features["dsl"] > config.dsl_min_exclusive


def strategy_matches(strategy: str, features: dict, idx: int, config: TrackerConfig = DEFAULT_CONFIG) -> bool:
    """Frozen gates: S2 base ([0,5)% + DSL>10) plus the strategy condition."""
    base = (
        0.0 <= features["dist_pct"] < config.dist_max_exclusive_pct
        and _dsl_clean(features, idx, config)
    )
    if not base:
        return False
    if strategy == STRATEGY_CARD1:
        return features["atr_pct"] > config.atr_pct_min_exclusive
    if strategy == STRATEGY_GAP_CHASE:
        return bool(features["gap_up_last3"])
    return False


def _fmt(value) -> str:
    if value is None:
        return ""
    if isinstance(value, float):
        if math.isnan(value):
            return ""
        if math.isinf(value):
            return "inf"
        return f"{value:.6f}".rstrip("0").rstrip(".")
    if isinstance(value, bool):
        return "1" if value else "0"
    return str(value)


def _signal_key(row: dict) -> tuple[str, str, str]:
    return (str(row.get("date", "")), str(row.get("symbol", "")), str(row.get("strategy", "")))


def _is_blocked(
    symbol: str, strategy: str, idx: int, series: SeriesData, existing_rows,
    hold_sessions: int = DEFAULT_CONFIG.hold_sessions,
) -> bool:
    """True when a prior row for (symbol, strategy) blocks a signal at idx.

    Blocking runs to the prior signal's exit session: a new signal needs
    idx > prior_idx + hold_sessions (common20 dedupe, BT2 §1).
    """
    index = series.date_index()
    for row in existing_rows:
        if row.get("symbol") != symbol or row.get("strategy") != strategy:
            continue
        prior_idx: Optional[int] = index.get(str(row.get("date", "")))
        if prior_idx is None:
            try:
                prior_idx = int(float(row.get("feat_signal_idx") or ""))
            except (TypeError, ValueError):
                continue
            if prior_idx > idx:  # stale stored idx from a shifted cache
                continue
        if idx <= prior_idx + hold_sessions:
            return True
    return False


def refresh_signal_row(
    row: dict,
    series: Optional[SeriesData],
    *,
    hold_sessions: int = DEFAULT_CONFIG.hold_sessions,
    global_session_index: Optional[dict[str, int]] = None,
    global_latest: Optional[str] = None,
) -> dict:
    """Recompute entry/exit/tracking fields for one signal row in place-copy.

    Entry = open of the next own-series bar after the signal; the exit bar
    is signal_idx+hold (20th held session). Touch/MFE/MAE are tracked over
    entry..as-of-last-bar (observational only — the frozen spec has no
    stop or touch exit).
    """
    out = dict(row)
    for name in SIGNALS_FIELDNAMES:
        out.setdefault(name, "")
    if series is None or not series.dates:
        return out
    index = series.date_index()
    sig_idx = index.get(str(out.get("date", "")))
    if sig_idx is None:
        return out
    out["feat_signal_idx"] = _fmt(sig_idx)
    as_of = global_latest or series.dates[-1]
    out["as_of_date"] = as_of

    entry_idx = sig_idx + 1
    if entry_idx >= len(series.dates):
        out.update({
            "entry_date": "", "next_open_ref": "", "entry_open": "",
            "sessions_held": _fmt(0), "last_date": series.dates[-1],
            "last_close": _fmt(series.close[-1]),
            "touch_flag": "", "touch_date": "", "mfe_pct": "", "mae_pct": "",
            "exit_date": "", "exit_price": "",
            "status": STATUS_PENDING, "censored": "1",
        })
        return out

    entry_open = series.open[entry_idx]
    exit_idx = sig_idx + hold_sessions
    upto = min(len(series.dates) - 1, exit_idx)
    held = upto - sig_idx  # entry bar (sig+1) is held session 1
    h252_raw = out.get("feat_h252")
    try:
        h252 = float(h252_raw) if h252_raw not in (None, "") else math.nan
    except (TypeError, ValueError):
        h252 = math.nan

    touch_flag = ""
    touch_date = ""
    if math.isfinite(h252):
        touch_flag = "0"
        for s in range(entry_idx, upto + 1):
            if series.high[s] >= h252:
                touch_flag = "1"
                touch_date = series.dates[s]
                break
    max_high = max(series.high[entry_idx: upto + 1])
    min_low = min(series.low[entry_idx: upto + 1])

    matured = len(series.dates) - 1 >= exit_idx
    stale_closed = False
    if not matured and global_session_index and global_latest:
        last_pos = global_session_index.get(series.dates[-1])
        latest_pos = global_session_index.get(global_latest)
        if last_pos is not None and latest_pos is not None:
            stale_closed = (latest_pos - last_pos) > hold_sessions

    if matured:
        status, censored = STATUS_MATURED, "0"
        exit_date, exit_price = series.dates[exit_idx], _fmt(series.close[exit_idx])
    elif stale_closed:
        status, censored = STATUS_CLOSED, "1"
        exit_date, exit_price = series.dates[-1], _fmt(series.close[-1])
    else:
        status, censored = STATUS_OPEN, "1"
        exit_date, exit_price = "", ""

    out.update({
        "entry_date": series.dates[entry_idx],
        "next_open_ref": _fmt(entry_open),
        "entry_open": _fmt(entry_open),
        "sessions_held": _fmt(held),
        "last_date": series.dates[-1],
        "last_close": _fmt(series.close[-1]),
        "touch_flag": touch_flag,
        "touch_date": touch_date,
        "mfe_pct": _fmt((max_high / entry_open - 1.0) * 100.0) if entry_open > 0 else "",
        "mae_pct": _fmt((min_low / entry_open - 1.0) * 100.0) if entry_open > 0 else "",
        "exit_date": exit_date,
        "exit_price": exit_price,
        "status": status,
        "censored": censored,
    })
    return out


def detect_signals(
    series_by_symbol: dict[str, SeriesData],
    signal_date: str,
    existing_rows=(),
    config: TrackerConfig = DEFAULT_CONFIG,
) -> list[dict]:
    """Refreshed signal rows for ``signal_date`` (new keys only, deduped)."""
    sessions = global_sessions(series_by_symbol)
    session_index = {day: pos for pos, day in enumerate(sessions)}
    cache_latest = latest_session(series_by_symbol) or (sessions[-1] if sessions else signal_date)
    existing_keys = {_signal_key(r) for r in existing_rows}
    rows: list[dict] = []
    for symbol in sorted(series_by_symbol):
        series = series_by_symbol[symbol]
        idx = series.date_index().get(signal_date)
        if idx is None:
            continue
        features = compute_features(series, idx, config)
        if features is None:
            continue
        for strategy in STRATEGIES:
            if not strategy_matches(strategy, features, idx, config):
                continue
            if (signal_date, symbol, strategy) in existing_keys:
                continue
            if _is_blocked(symbol, strategy, idx, series, existing_rows, config.hold_sessions):
                continue
            row = {
                "date": signal_date,
                "symbol": symbol,
                "strategy": strategy,
                "close_T": _fmt(features["close_t"]),
                "feat_h252": _fmt(features["h252"]),
                "feat_dist_pct": _fmt(features["dist_pct"]),
                "feat_dsl": _fmt(DSL_INF_CSV if features["dsl_is_inf"] else int(features["dsl"])),
                "feat_dsl_is_inf": _fmt(features["dsl_is_inf"]),
                "feat_atr_pct": _fmt(features["atr_pct"]),
                "feat_gap_up_last3": _fmt(features["gap_up_last3"]),
                "feat_gap_max_last3_pct": _fmt(features["gap_max_last3_pct"]),
                "feat_signal_idx": _fmt(idx),
                "feat_deliv_per": _fmt(features["deliv_per"]),
                "feat_traded_value": _fmt(features["traded_value"]),
            }
            rows.append(refresh_signal_row(
                row, series,
                hold_sessions=config.hold_sessions,
                global_session_index=session_index,
                global_latest=cache_latest,
            ))
    return rows


def returns_pct(entry_open: float, exit_price: float, config: TrackerConfig = DEFAULT_CONFIG) -> tuple[float, float]:
    """(gross_pct, net_pct) in percent units; net = (1+gross)(1-c_RT)-1."""
    gross = exit_price / entry_open - 1.0
    net = (1.0 + gross) * (1.0 - config.cost_rt) - 1.0
    return gross * 100.0, net * 100.0


def build_outcome_row(signal_row: dict, config: TrackerConfig = DEFAULT_CONFIG) -> dict:
    """Outcome ledger row from a refreshed signal row."""
    status = str(signal_row.get("status") or STATUS_PENDING)
    base = {
        "date": signal_row.get("date", ""),
        "symbol": signal_row.get("symbol", ""),
        "strategy": signal_row.get("strategy", ""),
        "entry_date": signal_row.get("entry_date", ""),
        "entry_open": signal_row.get("entry_open", ""),
        "close_T": signal_row.get("close_T", ""),
        "sessions_held": signal_row.get("sessions_held", ""),
        "touch_flag": signal_row.get("touch_flag", ""),
        "censored": signal_row.get("censored", "1"),
        "status": status,
        "as_of_date": signal_row.get("as_of_date", ""),
    }
    if status == STATUS_PENDING or not signal_row.get("entry_open"):
        base.update({"exit_date": "", "exit_price": "", "exit_reason": EXIT_PENDING,
                     "gross_pct": "", "net_pct": "", "censored": "1"})
        return base
    try:
        entry_open = float(signal_row["entry_open"])
    except (TypeError, ValueError, KeyError):
        base.update({"exit_date": "", "exit_price": "", "exit_reason": EXIT_PENDING,
                     "gross_pct": "", "net_pct": "", "censored": "1"})
        return base
    if status == STATUS_MATURED:
        exit_date = signal_row.get("exit_date", "")
        exit_price_raw = signal_row.get("exit_price", "")
        reason, censored = EXIT_HOLD20, "0"
    elif status == STATUS_CLOSED:
        exit_date = signal_row.get("last_date", "")
        exit_price_raw = signal_row.get("last_close", "")
        reason, censored = EXIT_CENSORED_STALE, "1"
    else:  # OPEN: censored mark at the symbol's last close as of the cache
        exit_date = signal_row.get("last_date", "")
        exit_price_raw = signal_row.get("last_close", "")
        reason, censored = EXIT_CENSORED_MARK, "1"
    try:
        exit_price = float(exit_price_raw)
    except (TypeError, ValueError):
        exit_price = math.nan
    if not (math.isfinite(exit_price) and entry_open > 0):
        base.update({"exit_date": exit_date, "exit_price": _fmt(exit_price_raw),
                     "exit_reason": reason, "gross_pct": "", "net_pct": "",
                     "censored": censored})
        return base
    gross_pct, net_pct = returns_pct(entry_open, exit_price, config)
    base.update({"exit_date": exit_date, "exit_price": _fmt(exit_price),
                 "exit_reason": reason, "gross_pct": _fmt(gross_pct),
                 "net_pct": _fmt(net_pct), "censored": censored})
    return base


def read_csv_rows(path: Path) -> list[dict]:
    if not path.is_file():
        return []
    with path.open(newline="", encoding="utf-8") as handle:
        reader = csv.DictReader(handle)
        if reader.fieldnames is None:
            return []
        rows = []
        for raw in reader:
            rows.append({k: (v if v is not None else "") for k, v in raw.items() if k is not None})
        return rows


def write_csv_atomic(path: Path, rows: list[dict], fieldnames: list[str]) -> None:
    """Write CSV via sibling temp + rename (last good ledger survives)."""
    path.parent.mkdir(parents=True, exist_ok=True)
    extra: list[str] = []
    for row in rows:
        for key in row:
            if key not in fieldnames and key not in extra:
                extra.append(key)
    header = list(fieldnames) + extra
    temporary = path.with_name(path.name + ".tmp")
    with temporary.open("w", newline="", encoding="utf-8") as handle:
        writer = csv.DictWriter(handle, fieldnames=header, extrasaction="ignore")
        writer.writeheader()
        for row in rows:
            writer.writerow({name: row.get(name, "") for name in header})
        handle.flush()
        os.fsync(handle.fileno())
    os.replace(temporary, path)


def summarize_outcomes(rows) -> dict[str, dict]:
    """Per-strategy PF/expectancy/win% over closed (matured) trades only."""
    summary: dict[str, dict] = {}
    for strategy in STRATEGIES:
        summary[strategy] = {
            "n_closed": 0, "n_open": 0, "n_pending": 0, "n_total": 0,
            "pf": None, "expectancy_pct": None, "win_pct": None,
        }
    wins = Counter()
    win_sum: Counter = Counter()
    loss_sum: Counter = Counter()
    net_sum: Counter = Counter()
    for row in rows:
        strategy = str(row.get("strategy") or "")
        if strategy not in summary:
            summary[strategy] = {
                "n_closed": 0, "n_open": 0, "n_pending": 0, "n_total": 0,
                "pf": None, "expectancy_pct": None, "win_pct": None,
            }
        entry = summary[strategy]
        entry["n_total"] += 1
        status = str(row.get("status") or "")
        censored = str(row.get("censored") or "") in ("1", "true", "True")
        if status == STATUS_PENDING:
            entry["n_pending"] += 1
            continue
        if censored or status == STATUS_OPEN:
            entry["n_open"] += 1
            continue
        try:
            net_pct = float(row.get("net_pct") or "")
        except (TypeError, ValueError):
            entry["n_open"] += 1
            continue
        if not math.isfinite(net_pct):
            entry["n_open"] += 1
            continue
        entry["n_closed"] += 1
        net_sum[strategy] += net_pct
        if net_pct > 0:
            wins[strategy] += 1
            win_sum[strategy] += net_pct
        elif net_pct < 0:
            loss_sum[strategy] += -net_pct
    for strategy, entry in summary.items():
        n = entry["n_closed"]
        if n == 0:
            continue
        entry["expectancy_pct"] = net_sum[strategy] / n
        entry["win_pct"] = wins[strategy] / n * 100.0
        if loss_sum[strategy] > 0:
            entry["pf"] = win_sum[strategy] / loss_sum[strategy]
        elif win_sum[strategy] > 0:
            entry["pf"] = math.inf
        else:
            entry["pf"] = None
    return summary


def kill_criterion_status(entry: dict) -> str:
    """QUANT-best §4 kill/confirm status for one strategy summary."""
    n = int(entry.get("n_closed") or 0)
    pf = entry.get("pf")
    expectancy = entry.get("expectancy_pct")
    pf_val = math.inf if pf == math.inf else pf
    if n >= KILL_INTERIM_N and (
        (pf_val is not None and pf_val < KILL_PF)
        or (expectancy is not None and expectancy <= 0)
    ):
        return (
            f"KILL (interim @{KILL_INTERIM_N}: PF<1.0 or expectancy<=0 at n_closed={n})"
        )
    if n >= CONFIRM_N and pf_val is not None and pf_val >= CONFIRM_PF:
        return (
            f"CONFIRM-ELIGIBLE (n_closed={n} >= {CONFIRM_N} and PF>=1.15; "
            "live adoption also requires the QUANT-best realised-slippage budget)"
        )
    if n >= CONFIRM_N:
        return f"NOT CONFIRMED (n_closed={n} >= {CONFIRM_N} but PF<1.15)"
    if n >= KILL_INTERIM_N:
        return f"INTERIM PASS so far (n_closed={n}; confirm needs >={CONFIRM_N} at PF>=1.15)"
    return f"ACCUMULATING (n_closed={n}; kill check at {KILL_INTERIM_N}, confirm at >={CONFIRM_N} PF>=1.15)"


def format_summary(summary: dict[str, dict]) -> str:
    lines = []
    order = [s for s in STRATEGIES if s in summary] + sorted(
        s for s in summary if s not in STRATEGIES
    )
    for strategy in order:
        entry = summary[strategy]
        pf = entry.get("pf")
        pf_text = "n/a" if pf is None else ("inf" if pf == math.inf else f"{pf:.3f}")
        exp = entry.get("expectancy_pct")
        exp_text = "n/a" if exp is None else f"{exp:+.2f}%"
        win = entry.get("win_pct")
        win_text = "n/a" if win is None else f"{win:.1f}%"
        lines.append(
            f"{strategy}: n_closed={entry.get('n_closed', 0)} PF={pf_text} "
            f"expectancy={exp_text} win={win_text} "
            f"n_open={entry.get('n_open', 0)} n_pending={entry.get('n_pending', 0)} "
            f"n_total={entry.get('n_total', 0)} kill: {kill_criterion_status(entry)}"
        )
    return "\n".join(lines)


def run_update(
    cache_dir: Path = DEFAULT_CACHE_DIR,
    signals_path: Path = DEFAULT_SIGNALS_PATH,
    outcomes_path: Path = DEFAULT_OUTCOMES_PATH,
    *,
    date: Optional[str] = None,
    dry_run: bool = False,
    config: TrackerConfig = DEFAULT_CONFIG,
) -> dict:
    """One EOD run: detect at ``date`` (default latest session) + refresh all."""
    started = time.monotonic()
    series_by_symbol = load_cache(cache_dir)
    if not series_by_symbol:
        raise ValueError(f"no usable lb500 cache under {cache_dir}")
    sessions = global_sessions(series_by_symbol)
    session_index = {day: pos for pos, day in enumerate(sessions)}
    # Modal last session: one future-dated outlier file must not move the
    # EOD signal date away from the session the universe actually ended on.
    global_latest = latest_session(series_by_symbol) or (sessions[-1] if sessions else None)
    signal_date = date or global_latest
    if signal_date not in session_index:
        raise ValueError(f"signal date {signal_date} is not in the cache sessions")

    existing_raw = read_csv_rows(Path(signals_path))
    existing: list[dict] = []
    seen: set[tuple[str, str, str]] = set()
    dupes = 0
    for row in existing_raw:
        key = _signal_key(row)
        if key in seen:
            dupes += 1
            continue
        seen.add(key)
        existing.append(row)

    new_rows = detect_signals(series_by_symbol, signal_date, existing, config)
    refreshed: list[dict] = []
    unrefreshable = 0
    for row in [*existing, *new_rows]:
        series = series_by_symbol.get(str(row.get("symbol", "")))
        if series is None or str(row.get("date", "")) not in series.date_index():
            unrefreshable += 1
            refreshed.append({name: row.get(name, "") for name in SIGNALS_FIELDNAMES} | {
                k: v for k, v in row.items() if k not in SIGNALS_FIELDNAMES
            })
            continue
        refreshed.append(refresh_signal_row(
            row, series,
            hold_sessions=config.hold_sessions,
            global_session_index=session_index,
            global_latest=global_latest,
        ))
    refreshed.sort(key=lambda r: (str(r.get("date", "")), str(r.get("symbol", "")), str(r.get("strategy", ""))))
    new_rows_sorted = sorted(new_rows, key=lambda r: (str(r.get("symbol", "")), str(r.get("strategy", ""))))
    # Refresh new rows against the same global as-of the existing rows got.
    by_key = {_signal_key(r): r for r in refreshed}
    new_rows_sorted = [by_key[_signal_key(r)] for r in new_rows_sorted if _signal_key(r) in by_key]
    outcomes = [build_outcome_row(row, config) for row in refreshed]

    counts_by_strategy = Counter(str(r.get("strategy", "")) for r in new_rows_sorted)
    status_counts = Counter(str(r.get("status", "")) for r in refreshed)
    stats = {
        "cache_dir": str(cache_dir),
        "symbols_loaded": len(series_by_symbol),
        "signal_date": signal_date,
        "as_of_date": global_latest,
        "existing_rows": len(existing),
        "duplicate_rows_dropped": dupes,
        "new_signals": len(new_rows_sorted),
        "new_by_strategy": dict(counts_by_strategy),
        "total_signals": len(refreshed),
        "status_counts": dict(status_counts),
        "unrefreshable_rows": unrefreshable,
        "dry_run": dry_run,
        "new_rows": new_rows_sorted,
        "signals_path": str(signals_path),
        "outcomes_path": str(outcomes_path),
    }

    if dry_run:
        print(
            f"paper-tracker: dry-run date={signal_date} as_of={global_latest} "
            f"symbols={len(series_by_symbol)} would_add={len(new_rows_sorted)} "
            f"by_strategy={dict(counts_by_strategy)} existing={len(existing)} "
            f"total_would_be={len(refreshed)}",
            flush=True,
        )
        for row in new_rows_sorted:
            print(
                f"paper-tracker: would-signal date={row.get('date')} symbol={row.get('symbol')} "
                f"strategy={row.get('strategy')} close_T={row.get('close_T')} "
                f"dist_pct={row.get('feat_dist_pct')} dsl={row.get('feat_dsl')} "
                f"atr_pct={row.get('feat_atr_pct')} gap_up_last3={row.get('feat_gap_up_last3')} "
                f"status={row.get('status')}",
                flush=True,
            )
    else:
        write_csv_atomic(Path(signals_path), refreshed, SIGNALS_FIELDNAMES)
        write_csv_atomic(Path(outcomes_path), outcomes, OUTCOMES_FIELDNAMES)
        print(
            f"paper-tracker: date={signal_date} as_of={global_latest} "
            f"symbols={len(series_by_symbol)} new={len(new_rows_sorted)} "
            f"by_strategy={dict(counts_by_strategy)} existing={len(existing)} "
            f"duplicates_dropped={dupes} total={len(refreshed)} "
            f"statuses={dict(status_counts)} unrefreshable={unrefreshable} "
            f"elapsed={time.monotonic() - started:.1f}s",
            flush=True,
        )
    return stats


def main(argv: Optional[list[str]] = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--cache-dir", type=Path, default=DEFAULT_CACHE_DIR)
    parser.add_argument("--signals-path", type=Path, default=DEFAULT_SIGNALS_PATH)
    parser.add_argument("--outcomes-path", type=Path, default=DEFAULT_OUTCOMES_PATH)
    parser.add_argument("--date", default=None, help="signal session YYYY-MM-DD (default: latest cache session)")
    parser.add_argument("--dry-run", "--no-write", action="store_true", dest="dry_run",
                        help="print would-be signals for the evaluated date, write nothing")
    parser.add_argument("--summary", action="store_true",
                        help="print per-strategy PF summary + kill-criterion status from the outcomes ledger")
    args = parser.parse_args(argv)

    try:
        if args.summary:
            rows = read_csv_rows(Path(args.outcomes_path))
            if not rows:
                print(f"paper-tracker: warning: no outcomes rows at {args.outcomes_path}", file=sys.stderr)
            print(format_summary(summarize_outcomes(rows)), flush=True)
            return 0
        run_update(
            args.cache_dir, args.signals_path, args.outcomes_path,
            date=args.date, dry_run=args.dry_run,
        )
    except (ValueError, OSError) as exc:
        print(f"paper-tracker: error: {exc}", file=sys.stderr, flush=True)
        return 2
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
