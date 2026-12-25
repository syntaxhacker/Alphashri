"""First-class causal portfolio-level backtest engine.

Runs equal-weight NIFTY50 strategies on shared ``CachedUpstoxClient`` daily
candles with exact ``backtest.costs.calculate_trading_costs`` on every buy/sell
leg, 0% cash return, daily mark-to-market equity, a buy-and-hold benchmark,
exposure/rebalance logs and per-symbol P&L attribution.
"""

from __future__ import annotations

import math
from collections import OrderedDict
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta
from typing import Any, Dict, List, Optional

import numpy as np
import pandas as pd

import config as app_config

from .costs import calculate_trading_costs
from .strategies.dd_dip_band import (
    DdDipBandStrategy, STRATEGY_ID as DD_DIP_BAND_ID, STRATEGY_SPEC as DD_DIP_SPEC,
    desired_exposure,
)
from .strategies.momentum12_rotation import (
    Momentum12RotationStrategy, STRATEGY_ID as ROTATION_ID,
    STRATEGY_SPEC as ROTATION_SPEC, rebalance_indices, signal_matrix,
)

DEFAULT_DAYS = 2190
MAX_BACKTEST_DAYS = DEFAULT_DAYS
TRADING_DAYS_PER_YEAR = 252
CHUNK_DAYS = 365
MAX_FETCH_WORKERS = 4
INITIAL_CAPITAL = 5_000_000.0
CAPITAL_PER_SYMBOL = 100_000.0

PORTFOLIO_STRATEGIES: Dict[str, Dict[str, Any]] = {
    DD_DIP_BAND_ID: {"spec": DD_DIP_SPEC, "cls": DdDipBandStrategy},
    ROTATION_ID: {"spec": ROTATION_SPEC, "cls": Momentum12RotationStrategy},
}


def list_portfolio_strategies() -> List[Dict[str, Any]]:
    return [entry["spec"] for entry in PORTFOLIO_STRATEGIES.values()]


def validate_portfolio_request(strategy: str, symbols: List[str], params: Optional[Dict[str, Any]]) -> List[str]:
    entry = PORTFOLIO_STRATEGIES.get(strategy)
    if entry is None:
        return [f"Unknown portfolio strategy: {strategy}"]
    if not symbols:
        return ["symbols must not be empty"]
    errors = entry["cls"]().validate_params(params or {})
    cap = (params or {}).get("capital_per_symbol")
    if cap is not None:
        try:
            cap_val = float(cap)
            if not math.isfinite(cap_val) or not (10_000 <= cap_val <= 10_000_000):
                errors.append("capital_per_symbol must be between 10000 and 10000000")
        except (TypeError, ValueError):
            errors.append("capital_per_symbol must be a number")
    return errors


def _buy_cost(value: float, enabled: bool) -> float:
    if not enabled or value <= 0:
        return 0.0
    return calculate_trading_costs(value, value, 1.0, "LONG")["buy_costs"]


def _sell_cost(value: float, enabled: bool) -> float:
    if not enabled or value <= 0:
        return 0.0
    return calculate_trading_costs(value, value, 1.0, "LONG")["sell_costs"]


def _last_completed_session() -> Any:
    try:
        from trading.calendar import last_completed_session_lenient
        return last_completed_session_lenient(datetime.now(app_config.IST)).date()
    except Exception:
        return (datetime.now(app_config.IST) - timedelta(days=1)).date()


def _chunk_ranges(start: Any, end: Any):
    cur = start
    while cur <= end:
        hi = min(cur + timedelta(days=CHUNK_DAYS - 1), end)
        yield cur, hi
        cur = hi + timedelta(days=1)


def _client_or_raise(client):
    if client is not None:
        return client
    from backtest.utils import get_upstox_client_from_db

    wrapped, error = get_upstox_client_from_db(quiet=True)
    if error or wrapped is None:
        raise RuntimeError(error or "Failed to initialize Upstox candle client")
    return wrapped


def load_daily_frames(symbols: List[str], days: int = DEFAULT_DAYS, client=None) -> Dict[str, pd.DataFrame]:
    """Fetch native 1D candles for ``symbols`` via the shared cached Upstox client.

    Requests are split into 365-day chunks (aligned to the existing disk cache)
    and executed with bounded concurrency; cached chunks never touch the network.
    """
    client = _client_or_raise(client)
    end_date = _last_completed_session()
    start_date = end_date - timedelta(days=days)
    chunks = list(_chunk_ranges(start_date, end_date))

    def _one(symbol: str):
        parts = []
        for lo, hi in chunks:
            try:
                frame = client.fetch_historical_data_v3(
                    symbol=symbol, unit="days", interval=1,
                    to_date=hi.isoformat(), from_date=lo.isoformat(),
                )
            except Exception:
                frame = None
            if frame is not None and not getattr(frame, "empty", True):
                parts.append(frame)
        if not parts:
            return symbol, None
        df = pd.concat(parts, axis=0)
        if not isinstance(df.index, pd.DatetimeIndex):
            df.index = pd.to_datetime(df.index)
        if df.index.tz is None:
            df.index = df.index.tz_localize("UTC")
        else:
            df.index = df.index.tz_convert("UTC")
        df = df[~df.index.duplicated(keep="last")].sort_index()
        cols = [c for c in ("open", "high", "low", "close", "volume") if c in df.columns]
        out = df[cols].astype(float)
        if "volume" not in out.columns:
            out["volume"] = 0.0
        return symbol, out

    frames: Dict[str, pd.DataFrame] = {}
    workers = min(MAX_FETCH_WORKERS, max(1, len(symbols)))
    with ThreadPoolExecutor(max_workers=workers) as pool:
        for symbol, frame in pool.map(_one, symbols):
            if frame is not None and not frame.empty:
                frames[symbol] = frame
    if not frames:
        raise RuntimeError("No daily candles available for the requested symbols")
    return frames


class _Basket:
    """Aligned close matrix and fixed-unit equal-weight basket quantities."""

    def __init__(self, frames: Dict[str, pd.DataFrame], symbols: List[str],
                 days: int, capital_per_symbol: float):
        end_date = _last_completed_session()
        start_date = end_date - timedelta(days=days)
        lo = pd.Timestamp(start_date, tz="UTC")
        hi = pd.Timestamp(end_date, tz="UTC") + pd.Timedelta(days=1)
        index = sorted(set().union(*(set(df.index) for df in frames.values())))
        self.index = pd.DatetimeIndex([t for t in index if lo <= t <= hi], name="UTC")
        if self.index.empty:
            raise RuntimeError("No daily bars in the requested backtest window")
        self.symbols = list(symbols)
        self.n_syms = len(self.symbols)
        self.capital_per_symbol = float(capital_per_symbol)
        n = len(self.index)
        closes = pd.DataFrame(index=self.index, columns=self.symbols, dtype=float)
        for sym in self.symbols:
            df = frames.get(sym)
            if df is not None and not df.empty:
                closes[sym] = df["close"].reindex(self.index)
        raw = closes.to_numpy(float)
        self.first = np.array(
            [int(np.argmax(np.isfinite(raw[:, j]))) if np.isfinite(raw[:, j]).any() else -1
             for j in range(self.n_syms)], dtype=int,
        )
        self.p0 = np.array(
            [raw[self.first[j], j] if self.first[j] >= 0 and raw[self.first[j], j] > 0 else np.nan
             for j in range(self.n_syms)], dtype=float,
        )
        filled = closes.ffill().fillna(0.0).to_numpy(float)
        self.P = np.where(np.isfinite(filled) & (filled > 0), filled, 0.0)
        self.listed = self.P > 0
        self.Q = np.where(np.isfinite(self.p0) & (self.p0 > 0), self.capital_per_symbol / np.where(
            np.isfinite(self.p0) & (self.p0 > 0), self.p0, 1.0), 0.0)
        self.G = (self.P * self.Q).sum(axis=1)
        self.inj = np.zeros(n, dtype=float)
        for j, f in enumerate(self.first):
            if f >= 0 and np.isfinite(self.p0[j]):
                self.inj[f] += self.capital_per_symbol
        self.initial_capital = self.n_syms * self.capital_per_symbol
        self.dates_ist = [d.date().isoformat() for d in self.index.tz_convert(app_config.IST)]
        self.years = np.array([int(d[:4]) for d in self.dates_ist], dtype=int)


def _costs_for(values: np.ndarray, side: str, enabled: bool) -> float:
    if not enabled:
        return 0.0
    fn = _buy_cost if side == "buy" else _sell_cost
    return float(sum(fn(float(v), True) for v in values if v > 0))


class _Ledger:
    """Cash + share inventory with exact per-order Indian trading costs."""

    def __init__(self, basket: _Basket, costs_on: bool):
        self.b = basket
        self.costs_on = costs_on
        self.cash = basket.initial_capital
        self.shares = np.zeros(basket.n_syms, dtype=float)
        self.costs = 0.0
        self.turnover = 0.0
        self.bought = np.zeros(basket.n_syms, dtype=float)
        self.sold = np.zeros(basket.n_syms, dtype=float)
        self.sym_costs = np.zeros(basket.n_syms, dtype=float)
        self.sym_legs = np.zeros(basket.n_syms, dtype=int)
        self.hold_days = np.zeros(basket.n_syms, dtype=int)
        self.events: List[Dict[str, Any]] = []

    def equity(self, t: int) -> float:
        return float(self.cash + np.dot(self.shares, self.b.P[t]))

    def _trade(self, t: int, buys: np.ndarray, sells: np.ndarray,
               action: str, **extra) -> float:
        """Execute per-symbol buy/sell notionals at close[t], charging costs."""
        buys = np.where(self.b.listed[t] & np.isfinite(buys) & (buys > 0), buys, 0.0)
        sells = np.where(self.b.listed[t] & np.isfinite(sells) & (sells > 0), sells, 0.0)
        c_buy = _costs_for(buys, "buy", self.costs_on)
        c_sell = _costs_for(sells, "sell", self.costs_on)
        if not np.any(buys) and not np.any(sells):
            return 0.0
        px = np.where((self.b.P[t] > 0) & np.isfinite(self.b.P[t]), self.b.P[t], np.nan)
        delta = buys - sells
        self.cash -= float(np.sum(delta)) + c_buy + c_sell
        self.shares = np.where(np.isfinite(px) & (px > 0),
                               self.shares + delta / px, 0.0)
        per_sym_cost = np.array([
            _buy_cost(float(buys[j]), self.costs_on) + _sell_cost(float(sells[j]), self.costs_on)
            for j in range(self.b.n_syms)
        ], dtype=float)
        self.sym_costs += per_sym_cost
        self.bought += buys
        self.sold += sells
        self.sym_legs += ((buys > 0) | (sells > 0)).astype(int)
        cost = c_buy + c_sell
        self.costs += cost
        turnover = float(np.sum(buys) + np.sum(sells))
        self.turnover += turnover
        rec = {
            "date": self.b.dates_ist[t],
            "index": int(t),
            "action": action,
            "turnover": round(turnover, 2),
            "costs": round(cost, 2),
            "buy_value": round(float(np.sum(buys)), 2),
            "sell_value": round(float(np.sum(sells)), 2),
            "equity": round(self.equity(t), 2),
            "holdings": {self.b.symbols[j]: round(float(self.shares[j] * self.b.P[t, j]), 2)
                         for j in np.flatnonzero(self.shares > 1e-9)},
        }
        rec.update(extra)
        self.events.append(rec)
        return cost

    def ingest_listings(self, t: int, exposure: float) -> None:
        for j, f in enumerate(self.b.first):
            if f == t and exposure > 0:
                self._trade(t, np.eye(1, self.b.n_syms, j)[0] * (exposure * self.b.capital_per_symbol),
                            np.zeros(self.b.n_syms), action="listing")


def _simulate_exposure(basket: _Basket, params: Dict[str, Any]) -> _Ledger:
    exposure, reb = desired_exposure(basket.G, basket.index, params)
    cfg = DdDipBandStrategy().resolve_params(params)
    costs_on = cfg["include_costs"]
    band = cfg["band"]
    ledger = _Ledger(basket, costs_on)
    n = len(basket.index)
    e_held = 0.0
    equity = np.zeros(n, dtype=float)
    expo_curve = np.zeros(n, dtype=float)

    for t in range(n):
        if t == 0:
            buys = exposure[0] * basket.P[0] * basket.Q
            ledger._trade(0, buys, np.zeros(basket.n_syms), action="entry",
                          exposure_before=0.0, exposure_after=float(exposure[0]))
            e_held = float(exposure[0])
        else:
            ledger.ingest_listings(t, e_held)
        if reb[t] and t < n - 1:
            delta_exp = float(exposure[t]) - e_held
            if abs(delta_exp) >= max(band, 1e-9):
                v = abs(delta_exp) * basket.P[t] * basket.Q
                buys = v if delta_exp > 0 else np.zeros(basket.n_syms)
                sells = v if delta_exp < 0 else np.zeros(basket.n_syms)
                action = "switch" if (e_held < 1e-9) != (exposure[t] < 1e-9) else "rebalance"
                ledger._trade(t, buys, sells, action=action,
                              exposure_before=e_held, exposure_after=float(exposure[t]),
                              reason=f"dd_band:{exposure[t]:.2f}")
                e_held = float(exposure[t])
        expo_curve[t] = e_held
        equity[t] = ledger.equity(t)
        ledger.hold_days += (ledger.shares > 1e-9).astype(int)
    ledger._trade(n - 1, np.zeros(basket.n_syms), ledger.shares * basket.P[-1],
                  action="final_liquidation", exposure_before=e_held, exposure_after=0.0)
    equity[-1] = ledger.equity(n - 1)
    ledger.equity_curve = equity
    ledger.exposure_curve = expo_curve
    return ledger


def _simulate_topk(basket: _Basket, params: Dict[str, Any]) -> _Ledger:
    cfg = Momentum12RotationStrategy().resolve_params(params)
    score, mom = signal_matrix(basket.P, cfg)
    reb = set(rebalance_indices(len(basket.index), cfg))
    k = cfg["top_k"]
    gate = cfg["gate"]
    costs_on = cfg["include_costs"]
    ledger = _Ledger(basket, costs_on)
    n, m = len(basket.index), basket.n_syms
    equity = np.zeros(n, dtype=float)
    expo_curve = np.zeros(n, dtype=float)
    init_events: Dict[int, List[int]] = {}
    for j, f in enumerate(basket.first):
        if f >= 0:
            init_events.setdefault(f, []).append(j)

    for t in range(n):
        if t in init_events:
            for j in init_events[t]:
                if basket.P[t, j] > 0:
                    ledger._trade(t, np.eye(1, m, j)[0] * basket.capital_per_symbol,
                                  np.zeros(m), action="listing")
        is_reb = t in reb and t < n - 1
        is_final = t == n - 1
        if is_reb or is_final:
            cur_val = np.nan_to_num(ledger.shares * basket.P[t])
            equ_t = ledger.cash + float(np.sum(cur_val))
            if is_final:
                ledger._trade(t, np.zeros(m), cur_val, action="final_liquidation",
                              exposure_before=float(np.sum(cur_val) / equ_t) if equ_t > 0 else 0.0,
                              exposure_after=0.0)
            else:
                sc = score[t]
                valid = np.isfinite(sc)
                order = [int(i) for i in np.argsort(-np.where(valid, sc, -np.inf))[:k] if valid[i]]
                if gate == "pos":
                    order = [i for i in order if mom[t, i] > 0]
                elif gate == "all":
                    if not order or float(np.mean(mom[t, order])) <= 0:
                        order = []
                target = np.zeros(m, dtype=float)
                if order:
                    target[order] = equ_t / k
                delta = target - cur_val
                buys = np.maximum(delta, 0.0)
                sells = np.maximum(-delta, 0.0)
                c_buy = _costs_for(buys, "buy", costs_on)
                c_sell = _costs_for(sells, "sell", costs_on)
                avail = equ_t - c_sell
                need = float(np.sum(buys)) + c_buy
                if need > avail and need > 0:
                    scale = max(0.0, avail / need)
                    buys *= scale
                    c_buy = _costs_for(buys, "buy", costs_on)
                    delta = buys - sells
                    target = cur_val + delta
                exposure_after = float(np.sum(target) / equ_t) if equ_t > 0 else 0.0
                ledger._trade(t, buys, sells, action="rebalance",
                              exposure_before=float(np.sum(cur_val) / equ_t) if equ_t > 0 else 0.0,
                              exposure_after=exposure_after,
                              holdings_target={basket.symbols[i]: round(float(target[i]), 2) for i in order},
                              reason="mom12_topk")
        expo_curve[t] = float(np.sum(ledger.shares * basket.P[t])) / max(1e-9, ledger.equity(t))
        equity[t] = ledger.equity(t)
        ledger.hold_days += (ledger.shares > 1e-9).astype(int)
    equity[0] = basket.initial_capital
    ledger.equity_curve = equity
    ledger.exposure_curve = expo_curve
    return ledger


def _benchmark(basket: _Basket, costs_on: bool) -> _Ledger:
    """Buy-and-hold equal ₹capital_per_symbol per symbol, no rebalancing."""
    ledger = _Ledger(basket, costs_on)
    n, m = len(basket.index), basket.n_syms
    equity = np.zeros(n, dtype=float)
    init_events: Dict[int, List[int]] = {}
    for j, f in enumerate(basket.first):
        if f >= 0:
            init_events.setdefault(f, []).append(j)
    for t in range(n):
        if t in init_events:
            for j in init_events[t]:
                if basket.P[t, j] > 0:
                    ledger._trade(t, np.eye(1, m, j)[0] * basket.capital_per_symbol,
                                  np.zeros(m), action="entry")
        if t == n - 1:
            ledger._trade(t, np.zeros(m), ledger.shares * basket.P[-1],
                          action="final_liquidation")
        equity[t] = ledger.equity(t)
    equity[0] = basket.initial_capital
    ledger.equity_curve = equity
    ledger.exposure_curve = np.ones(n, dtype=float)
    return ledger


def compute_portfolio_metrics(equity: np.ndarray, dates: List[str],
                              year_basis: str = "calendar",
                              base: Optional[float] = None) -> Dict[str, Any]:
    arr = np.asarray(equity, dtype=float)
    base = float(arr[0] if base is None else base)
    pnl = float(arr[-1] - base)
    pct = float(pnl / base * 100.0) if base > 0 else 0.0
    if year_basis == "trading_bars":
        years = (len(arr) - 1) / float(TRADING_DAYS_PER_YEAR)
    else:
        years = (pd.Timestamp(dates[-1]) - pd.Timestamp(dates[0])).days / 365.25
    cagr = float(((arr[-1] / base) ** (1.0 / years) - 1.0) * 100.0) if years > 0 and arr[-1] > 0 and base > 0 else 0.0
    rets = np.diff(arr) / np.maximum(1e-9, arr[:-1])
    ddof = 1 if year_basis == "trading_bars" else 0
    std = float(np.std(rets, ddof=ddof)) if len(rets) > ddof else 0.0
    sharpe = float(np.mean(rets) / std * math.sqrt(TRADING_DAYS_PER_YEAR)) if std > 0 else 0.0
    peak = np.maximum.accumulate(arr)
    dd = arr / np.maximum(1.0, peak) - 1.0
    mdd_pct = float(dd.min() * 100.0)
    calmar = (cagr / abs(mdd_pct)) if mdd_pct < -1e-6 else 0.0
    return {
        "total_pnl": round(pnl, 2),
        "total_pnl_pct": round(pct, 4),
        "cagr": round(cagr, 4),
        "max_drawdown_pct": round(mdd_pct, 4),
        "max_drawdown": round(float((peak - arr).max()), 2),
        "sharpe_ratio": round(sharpe, 4),
        "calmar_ratio": round(float(calmar), 4),
        "initial_capital": round(float(base), 2),
        "final_capital": round(float(arr[-1]), 2),
    }


def _event_win_rate(events: List[Dict[str, Any]], equity: np.ndarray) -> Dict[str, Any]:
    decided = [e for e in events if e["action"] not in ("listing", "final_liquidation")]
    wins = 0
    losses = 0
    for i, ev in enumerate(decided):
        end = decided[i + 1]["index"] if i + 1 < len(decided) else len(equity) - 1
        if end > ev["index"]:
            delta = equity[end] - equity[ev["index"]]
            if delta > 0:
                wins += 1
            elif delta < 0:
                losses += 1
    total = wins + losses
    return {
        "wins": wins,
        "losses": losses,
        "win_rate": round(100.0 * wins / total, 2) if total else 0.0,
    }


def _splits(equity: np.ndarray, dates: List[str], years: np.ndarray,
            costs: float, turnover: float, year_basis: str,
            initial_capital: float) -> Dict[str, Any]:
    out: Dict[str, Any] = {}
    windows = {
        "FULL_6Y": (int(years.min()), int(years.max())),
        "TRAIN_2021_2023": (2021, 2023),
        "TEST_2024_2026": (2024, 2026),
    }
    for label, (y0, y1) in windows.items():
        idx = np.flatnonzero((years >= y0) & (years <= y1))
        if len(idx) < 2:
            continue
        lo, hi = int(idx[0]), int(idx[-1])
        seg = equity[lo: hi + 1]
        m = compute_portfolio_metrics(seg, dates[lo: hi + 1], year_basis=year_basis,
                                      base=initial_capital if lo == 0 else equity[lo - 1])
        m["costs"] = round(float(costs), 2) if label == "FULL_6Y" else None
        m["turnover"] = round(float(turnover), 2) if label == "FULL_6Y" else None
        out[label] = m
    for year in sorted(set(int(y) for y in years)):
        idx = np.flatnonzero(years == year)
        if len(idx) < 2:
            continue
        lo, hi = int(idx[0]), int(idx[-1])
        seg = equity[lo: hi + 1]
        out[str(year)] = compute_portfolio_metrics(seg, dates[lo: hi + 1],
                                                   year_basis=year_basis,
                                                   base=initial_capital if lo == 0 else equity[lo - 1])
    return out


def _per_symbol(basket: _Basket, ledger: _Ledger, equity: np.ndarray) -> Dict[str, Dict[str, Any]]:
    initial = basket.initial_capital
    final = float(equity[-1])
    out: "OrderedDict[str, Dict[str, Any]]" = OrderedDict()
    for j, sym in enumerate(basket.symbols):
        contribution = float(ledger.sold[j] - ledger.bought[j] - ledger.sym_costs[j])
        first_px = float(basket.P[basket.first[j], j]) if basket.first[j] >= 0 else 0.0
        last_px = float(basket.P[-1, j])
        out[sym] = {
            "symbol": sym,
            "contribution_pnl": round(contribution, 2),
            "contribution_pct": round(contribution / initial * 100.0, 4) if initial else 0.0,
            "total_costs": round(float(ledger.sym_costs[j]), 2),
            "turnover": round(float(ledger.bought[j] + ledger.sold[j]), 2),
            "legs": int(ledger.sym_legs[j]),
            "hold_days": int(ledger.hold_days[j]),
            "first_close": round(first_px, 4),
            "last_close": round(last_px, 4),
            "price_return_pct": round((last_px / first_px - 1.0) * 100.0, 4) if first_px > 0 else 0.0,
            "active": bool(basket.first[j] >= 0),
        }
    return out


def _curve(basket: _Basket, ledger: _Ledger, benchmark: _Ledger) -> List[Dict[str, Any]]:
    eq = ledger.equity_curve
    bh = benchmark.equity_curve
    peak = np.maximum.accumulate(eq)
    dd = (eq / np.maximum(1.0, peak) - 1.0) * 100.0
    return [
        {
            "date": basket.dates_ist[t],
            "equity": round(float(eq[t]), 2),
            "benchmark_equity": round(float(bh[t]), 2),
            "exposure": round(float(ledger.exposure_curve[t]), 4),
            "drawdown_pct": round(float(dd[t]), 4),
        }
        for t in range(len(eq))
    ]


def run_portfolio_backtest(strategy: str, symbols: List[str], days: int = DEFAULT_DAYS,
                           params: Optional[Dict[str, Any]] = None,
                           client=None, frames: Optional[Dict[str, pd.DataFrame]] = None) -> Dict[str, Any]:
    """Run one validated portfolio strategy and return the full API response payload."""
    errors = validate_portfolio_request(strategy, symbols, params)
    if errors:
        raise ValueError("; ".join(errors))
    entry = PORTFOLIO_STRATEGIES[strategy]
    resolved = entry["cls"]().resolve_params(params or {})
    year_basis = entry["spec"]["metric_convention"]
    if frames is None:
        frames = load_daily_frames(symbols, days=days, client=client)
    basket = _Basket(frames, symbols, days=days, capital_per_symbol=resolved["capital_per_symbol"])
    ledger = _simulate_exposure(basket, resolved) if entry["spec"]["mode"] == "exposure" else _simulate_topk(basket, resolved)
    benchmark = _benchmark(basket, costs_on=resolved["include_costs"])

    stats = compute_portfolio_metrics(ledger.equity_curve, basket.dates_ist,
                                      year_basis=year_basis, base=basket.initial_capital)
    wr = _event_win_rate(ledger.events, ledger.equity_curve)
    stats.update({
        "total_costs": round(ledger.costs, 2),
        "turnover": round(ledger.turnover, 2),
        "rebalances": len([e for e in ledger.events if e["action"] in ("rebalance", "switch", "final_liquidation")]),
        "rebalance_decisions": len([e for e in ledger.events if e["action"] in ("rebalance", "switch")]),
        "switches": len([e for e in ledger.events if e["action"] == "switch"]),
        "trades": len(ledger.events),
        "avg_exposure": round(float(np.mean(ledger.exposure_curve)), 4),
        "start_date": basket.dates_ist[0],
        "end_date": basket.dates_ist[-1],
        "trading_days": len(basket.index),
        "symbol_count": basket.n_syms,
        **wr,
    })
    stats["splits"] = _splits(ledger.equity_curve, basket.dates_ist, basket.years,
                              ledger.costs, ledger.turnover, year_basis, basket.initial_capital)
    stats["yearly"] = {k: v for k, v in stats["splits"].items() if len(k) == 4 and k.isdigit()}

    bh_stats = compute_portfolio_metrics(benchmark.equity_curve, basket.dates_ist,
                                         year_basis=year_basis, base=basket.initial_capital)
    bh_stats.update({
        "total_costs": round(benchmark.costs, 2),
        "turnover": round(benchmark.turnover, 2),
        "rebalances": 0,
        "trades": len(benchmark.events),
        "avg_exposure": 1.0,
        "start_date": basket.dates_ist[0],
        "end_date": basket.dates_ist[-1],
        "trading_days": len(basket.index),
        "symbol_count": basket.n_syms,
    })
    bh_stats["splits"] = _splits(benchmark.equity_curve, basket.dates_ist, basket.years,
                                 benchmark.costs, benchmark.turnover, year_basis,
                                 basket.initial_capital)
    bh_stats["yearly"] = {k: v for k, v in bh_stats["splits"].items() if len(k) == 4 and k.isdigit()}
    bh_stats["equity_curve"] = _curve(basket, benchmark, benchmark)

    per_symbol = _per_symbol(basket, ledger, ledger.equity_curve)
    results = list(per_symbol.values())
    totals = {k: v for k, v in stats.items() if k not in ("splits", "yearly")}
    return {
        "strategy": strategy,
        "config": {
            "strategy": strategy,
            "name": entry["spec"]["name"],
            "days": days,
            "symbols": symbols,
            "symbol_count": basket.n_syms,
            "params": resolved,
            "initial_capital": basket.initial_capital,
            "capital_per_symbol": resolved["capital_per_symbol"],
            "include_costs": resolved["include_costs"],
            "start_date": basket.dates_ist[0],
            "end_date": basket.dates_ist[-1],
        },
        "results": results,
        "totals": totals,
        "stats": stats,
        "buy_hold": bh_stats,
        "equity_curve": _curve(basket, ledger, benchmark),
        "portfolio_trades": ledger.events,
        "per_symbol": per_symbol,
    }
