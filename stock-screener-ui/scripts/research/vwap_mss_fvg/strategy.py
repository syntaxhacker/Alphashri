#!/usr/bin/env python
"""MSS shift -> FVG-in-HTF-bias, NY-VWAP filter, fixed 1:1 R:R (research only).

Honesty conventions mirror ``scripts/research/double_vwap/strategy.py`` H0-H5:
entry on the bar that touches the zone, no profit exit on the entry bar, a bar
opening through the stop fills at its open, stop checked before target, one
position at a time, and the full ``spread_pts`` of the fill bar as round-turn
cost. The ICT events come from ``scripts.research.ict_pine``; no detection
logic is duplicated here.
"""
from __future__ import annotations

import math
import os
import sys
from dataclasses import dataclass
from typing import Any

import numpy as np
import pandas as pd

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(HERE, "..", "..", ".."))
if ROOT not in sys.path:
    sys.path.insert(0, ROOT)

BARS = os.path.join(ROOT, "experiments", "data", "duka_cache", "usatechidxusd_1m.parquet")
OUTDIR = os.path.join(ROOT, "reports", "VWAP_MSS_FVG")

TZ = "America/New_York"
RTH_OPEN, RTH_CLOSE = 9 * 60 + 30, 16 * 60
LAST_ENTRY = 15 * 60 + 30
EOD = 15 * 60 + 55
MAX_HOLD_BARS = 240
TAIL_BARS = 40
ATR_N = 14
ATR_FRAC = 0.25
RR = 1.0
SEED = 20261129


@dataclass
class Day:
    date: object
    t: np.ndarray
    o: np.ndarray
    h: np.ndarray
    l: np.ndarray
    c: np.ndarray
    vol: np.ndarray
    vwap: np.ndarray
    atr: np.ndarray
    spread: np.ndarray


def load_bars(path: str = BARS, drop_tail: int = TAIL_BARS) -> pd.DataFrame:
    """Load the Dukascopy NQ 1m file in ET, dropping the incomplete tail."""
    df = pd.read_parquet(path)
    df.index = pd.to_datetime(df.index, utc=True).tz_convert(TZ)
    df = df.sort_index()
    if drop_tail:
        df = df.iloc[:-drop_tail]
    return df.copy()


def session_vwap(df: pd.DataFrame) -> pd.Series:
    """Cumulative RTH typical-price VWAP, restarted at every ET session."""
    out = np.full(len(df), np.nan, dtype=float)
    for _, positions in df.groupby(df.index.date).indices.items():
        group = df.iloc[positions]
        hm = group.index.hour * 60 + group.index.minute
        rth = (hm >= RTH_OPEN) & (hm < RTH_CLOSE)
        volume = np.where(rth, group["vol"].to_numpy(float), 0.0)
        typical = (group["h"].to_numpy(float) + group["l"].to_numpy(float)
                   + group["c"].to_numpy(float)) / 3.0
        cum_v = np.cumsum(volume)
        cum_pv = np.cumsum(np.where(rth, typical * volume, 0.0))
        values = np.where(rth & (cum_v > 0), cum_pv / np.maximum(cum_v, 1e-12), np.nan)
        out[np.asarray(positions, dtype=int)] = values
    return pd.Series(out, index=df.index)


def htf_close_time(htf_index: pd.DatetimeIndex, idx: int) -> pd.Timestamp:
    """Right edge of an HTF bar: the instant its close becomes observable."""
    if idx + 1 < len(htf_index):
        return htf_index[idx + 1]
    if len(htf_index) >= 2:
        return htf_index[-1] + (htf_index[-1] - htf_index[-2])
    return htf_index[0] + pd.Timedelta(minutes=15)


def map_mss_to_1m(
    htf_index: pd.DatetimeIndex,
    mss_events: list[dict[str, Any]],
    minute_index: pd.DatetimeIndex,
) -> list[dict[str, Any]]:
    """Map each confirmed MSS to the first 1m bar at/after its HTF close."""
    mapped: list[dict[str, Any]] = []
    for event in mss_events:
        close = htf_close_time(htf_index, int(event["idx"]))
        pos = minute_index.searchsorted(close, side="left")
        if pos >= len(minute_index):
            continue
        mapped.append({
            "idx": int(pos),
            "htf_idx": int(event["idx"]),
            "dir": int(event["dir"]),
            "level": float(event["level"]),
            "close_time": close,
        })
    return sorted(mapped, key=lambda e: e["idx"])


def fvg_aligned(mss_dir: int, zone_dir: str) -> bool:
    return (mss_dir > 0 and zone_dir == "bull") or (mss_dir < 0 and zone_dir == "bear")


def fvg_entry(
    zone: dict[str, Any],
    o: np.ndarray,
    h: np.ndarray,
    l: np.ndarray,
    j: int,
    mode: str,
) -> dict[str, Any] | None:
    """Fill of a resting entry at the near edge of an FVG on a later bar.

    ``edge`` fills at the near edge unless the bar opens through it (then the
    open, as the honest worse-case assumption); ``next_open`` always fills at
    that bar's open.
    """
    if j <= int(zone["idx"]):
        return None
    top, bottom = float(zone["top"]), float(zone["bottom"])
    if top <= bottom:
        return None
    bull = zone["dir"] == "bull"
    if bull and l[j] > top:
        return None
    if not bull and h[j] < bottom:
        return None
    edge = top if bull else bottom
    gap = o[j] < edge if bull else o[j] > edge
    if mode == "edge":
        fill = float(o[j]) if gap else float(edge)
    elif mode == "next_open":
        fill = float(o[j])
    else:
        raise ValueError(f"unknown fill_mode: {mode}")
    return {"fill": fill, "gap": bool(gap), "idx": j}


def trade_levels(side: int, entry: float, stop: float, rr: float = RR) -> float:
    return float(entry + side * rr * abs(entry - stop))


def r_multiple(gross_points: float, spread_pts: float, risk_points: float) -> float:
    if risk_points <= 0:
        raise ValueError("risk_points must be positive")
    return float((gross_points - spread_pts) / risk_points)


def simulate(
    side: int,
    entry: float,
    stop: float,
    target: float,
    o: np.ndarray,
    h: np.ndarray,
    l: np.ndarray,
    c: np.ndarray,
    t: np.ndarray,
    entry_idx: int,
    spread_pts: float,
    eod: int = EOD,
) -> dict[str, Any]:
    """One 1:1 trade; stop before target, gap opens at the open, force close at EOD."""
    risk = abs(entry - stop)
    if risk <= 0:
        raise ValueError("entry and stop must differ")
    exit_px = exit_kind = None
    exit_j = len(t) - 1
    for j in range(entry_idx, len(t)):
        exit_j = j
        if (side > 0 and o[j] <= stop) or (side < 0 and o[j] >= stop):
            exit_px, exit_kind = float(o[j]), "stop_gap"
            break
        if side > 0:
            if l[j] <= stop:
                exit_px, exit_kind = stop, "stop"
                break
            if j > entry_idx and h[j] >= target:
                exit_px, exit_kind = target, "target"
                break
        else:
            if h[j] >= stop:
                exit_px, exit_kind = stop, "stop"
                break
            if j > entry_idx and l[j] <= target:
                exit_px, exit_kind = target, "target"
                break
        if t[j] >= eod:
            exit_px, exit_kind = float(c[j]), "time"
            break
    if exit_px is None:
        exit_px, exit_kind = float(c[-1]), "time"
    gross = float((exit_px - entry) * side)
    return {
        "R": r_multiple(gross, spread_pts, risk),
        "gross": gross,
        "net": gross - spread_pts,
        "risk": float(risk),
        "exit": exit_kind,
        "exit_px": float(exit_px),
        "exit_t": int(t[exit_j]),
        "bars": int(exit_j - entry_idx),
    }


def entry_allowed(
    t: int, close: float, vwap: float, side: int, vwap_on: bool
) -> bool:
    if t >= LAST_ENTRY or t < RTH_OPEN:
        return False
    if not vwap_on:
        return True
    if not np.isfinite(vwap):
        return False
    return (close > vwap) if side > 0 else (close < vwap)


def entry_window_ok(mss_idx: int, j: int, t: np.ndarray) -> bool:
    return bool(0 <= j - mss_idx <= MAX_HOLD_BARS and t[j] < LAST_ENTRY)


def valid_zone(zone: dict[str, Any], spread_pts: float, atr: float) -> bool:
    floor = max(float(spread_pts), ATR_FRAC * float(atr))
    return (float(zone["top"]) - float(zone["bottom"])) > floor


def first_aligned_fvg(
    mss_idx: int,
    mss_dir: int,
    zones: list[dict[str, Any]],
    spread: np.ndarray | None = None,
    atr: np.ndarray | None = None,
) -> dict[str, Any] | None:
    """One candidate per MSS: the first aligned zone created after the MSS."""
    for zone in zones:
        if zone["idx"] <= mss_idx or not fvg_aligned(mss_dir, zone["dir"]):
            continue
        if spread is not None and atr is not None:
            if not valid_zone(zone, spread[zone["idx"]], atr[zone["idx"]]):
                continue
        return zone
    return None


def _atr14(g: pd.DataFrame) -> np.ndarray:
    high, low, close = (g[k].to_numpy(float) for k in ("h", "l", "c"))
    prev = np.concatenate([[close[0]], close[:-1]])
    tr = np.maximum(high - low, np.maximum(np.abs(high - prev), np.abs(low - prev)))
    return pd.Series(tr).rolling(ATR_N, min_periods=3).mean().bfill().to_numpy()


def build_days(df: pd.DataFrame) -> list[Day]:
    """One causal 1m frame per ET session with RTH VWAP and ATR14."""
    vwap_all = session_vwap(df)
    days: list[Day] = []
    for date, g in df.groupby(df.index.date):
        hm = (g.index.hour * 60 + g.index.minute).to_numpy()
        if len(g) < 60 or int(((hm >= RTH_OPEN) & (hm < RTH_CLOSE)).sum()) < 60:
            continue
        o, h, l, c = (g[k].to_numpy(float) for k in ("o", "h", "l", "c"))
        days.append(Day(
            date=date,
            t=hm,
            o=o,
            h=h,
            l=l,
            c=c,
            vol=g["vol"].to_numpy(float),
            vwap=vwap_all.loc[g.index].to_numpy(float),
            atr=_atr14(g),
            spread=g["spread_pts"].to_numpy(float),
        ))
    return days


def resample_htf(df: pd.DataFrame, minutes: int) -> pd.DataFrame:
    return df.resample(f"{minutes}min", origin="start_day").agg(
        {"o": "first", "h": "max", "l": "min", "c": "last"}
    ).dropna()


def collect(
    days: list[Day],
    mss_by_day: dict[object, list[dict[str, Any]]],
    fvg_by_day: dict[object, list[dict[str, Any]]],
    cfg: dict[str, Any],
) -> list[dict[str, Any]]:
    """Simulate every usable MSS once, respecting one position at a time."""
    vwap_on = cfg["vwap_filter"] == "on"
    trades: list[dict[str, Any]] = []
    for day in days:
        zones = fvg_by_day.get(day.date, [])
        events = mss_by_day.get(day.date, [])
        busy_until = -1
        for event in events:
            mss_idx = event["idx"]
            if mss_idx <= busy_until or not entry_window_ok(mss_idx, mss_idx, day.t):
                continue
            side = event["dir"]
            zone = first_aligned_fvg(
                mss_idx, side, zones, spread=day.spread, atr=day.atr
            )
            if zone is None:
                continue
            if not entry_allowed(
                int(day.t[zone["idx"]]), float(day.c[zone["idx"]]),
                float(day.vwap[zone["idx"]]), side, vwap_on,
            ):
                continue
            stop = float(zone["bottom"] if side > 0 else zone["top"])
            for j in range(zone["idx"] + 1, len(day.t)):
                if not entry_window_ok(mss_idx, j, day.t):
                    break
                fill = fvg_entry(zone, day.o, day.h, day.l, j, cfg["fill_mode"])
                if fill is None:
                    continue
                entry = fill["fill"]
                if (side > 0 and entry <= stop) or (side < 0 and entry >= stop):
                    break
                tr = simulate(
                    side, entry, stop, trade_levels(side, entry, stop),
                    day.o, day.h, day.l, day.c, day.t, j, day.spread[j],
                )
                trades.append({
                    **tr,
                    "date": day.date,
                    "entry_t": int(day.t[j]),
                    "side": side,
                    "mss_htf_idx": event["htf_idx"],
                    "fvg_idx": zone["idx"],
                    "fill_gap": fill["gap"],
                })
                busy_until = j + tr["bars"]
                break
    trades.sort(key=lambda tr: (tr["date"], tr["entry_t"]))
    return trades


def grid_configs() -> list[dict[str, Any]]:
    """All 48 cells; every cell is run and reported, never cherry-picked."""
    return [
        {
            "swing_length": swing,
            "htf_min": htf,
            "strict_fvg": strict,
            "fill_mode": fill,
            "vwap_filter": vwap,
        }
        for swing in (3, 5, 7)
        for htf in (5, 15)
        for strict in (True, False)
        for fill in ("edge", "next_open")
        for vwap in ("on", "off")
    ]


def metrics(trades: list[dict[str, Any]]) -> dict[str, Any]:
    if not trades:
        return {
            "n": 0, "expectancy_R": None, "mean_R": None, "win_rate": None,
            "profit_factor": None, "max_drawdown_R": None, "total_R": None,
            "binomial_p": None,
        }
    r = np.asarray([tr["R"] for tr in trades], dtype=float)
    wins, losses = r[r > 0], r[r <= 0]
    pf = float(wins.sum() / -losses.sum()) if losses.sum() < 0 else 99.0
    curve = np.r_[0.0, np.cumsum(r)]
    peak = np.maximum.accumulate(curve)
    return {
        "n": int(len(r)),
        "expectancy_R": round(float(r.mean()), 5),
        "mean_R": round(float(r.mean()), 5),
        "win_rate": round(100.0 * float((r > 0).mean()), 3),
        "profit_factor": round(pf, 3),
        "max_drawdown_R": round(float(np.max(peak - curve)), 5),
        "total_R": round(float(r.sum()), 4),
        "binomial_p": round(binomial_p(int((r > 0).sum()), len(r)), 6),
    }


def binomial_p(wins: int, n: int) -> float:
    if n <= 0:
        return float("nan")
    from scipy.stats import binomtest
    return float(binomtest(wins, n, 0.5).pvalue)


def bootstrap_ci(
    values: list[float] | np.ndarray, n_resamples: int = 2000, seed: int = SEED
) -> tuple[float, float]:
    a = np.asarray(values, dtype=float)
    if len(a) == 0:
        return (float("nan"), float("nan"))
    rng = np.random.default_rng(seed)
    means = rng.choice(a, size=(n_resamples, len(a)), replace=True).mean(axis=1)
    return (float(np.percentile(means, 2.5)), float(np.percentile(means, 97.5)))


def cell_id(cfg: dict[str, Any]) -> str:
    return (
        f"sl{cfg['swing_length']}_htf{cfg['htf_min']}_"
        f"{'strict' if cfg['strict_fvg'] else 'bare'}_"
        f"{cfg['fill_mode']}_vwap{cfg['vwap_filter']}"
    )
