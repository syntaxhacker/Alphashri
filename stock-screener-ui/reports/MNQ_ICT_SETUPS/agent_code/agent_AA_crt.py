#!/usr/bin/env python
"""
Agent AA - CRT (Candle Range Theory): reference-candle range sweep -> reclaim ->
trade toward the OPPOSITE side of the reference range.

Concept
-------
Pick a REFERENCE CANDLE (RC)  [1h aligned, 4h aligned, 1h shifted-anchor, Asia
session range, London session range, previous-RTH-day, previous-24h].  The RC
defines a range [rc_lo, rc_hi].  In the NEXT period (the "trade window"):

  * price SWEEPS one side (takes out rc_hi or rc_lo), then
  * CLOSES BACK INSIDE the range at bar p  -> SIGNAL
  * trade toward the OPPOSITE rc extreme.

Entry : market on the bar after the reclaim close, or a limit at the reclaim
        candle 50% (CE), the reference-range 50% (rc_mid) or a recent FVG mid.
Stop  : beyond the swept extreme + pad.
Target: opposite rc extreme, fixed 1/1.5/2/3 R, or a partial (1R then opposite).

Conservative sim (no look-ahead)
--------------------------------
* RC is the *completed* block strictly before the trade window (lag >= 1).
* Signal is only known at the close of bar p; entry fills on bar >= p+1.
* Limit fills: if the fill bar opened beyond the limit -> fill at OPEN.
* Inside a bar, STOP is checked BEFORE TARGET.
* One position at a time; cost = fixed NQ points converted to R (=pts/rdist).
* flat at window end (optional) and a hard max-hold.

Data (cached 1m pickles, UTC index -> America/New_York):
  IS  : /tmp/opencode/duka_nq_1m.pkl            (2025-01 -> 2026-10)
  OOS : /tmp/opencode/duka_nq_2022_2024.pkl     (2022-01 -> 2024-06)

Run: .venv/bin/python /tmp/opencode/agent_AA_crt.py
Out: /tmp/opencode/agent_AA_result.json  + one MUSE_LOG.md row
"""

import json
import sys
import time
import warnings
from dataclasses import dataclass, asdict
from typing import Optional

import numpy as np
import pandas as pd

warnings.filterwarnings("ignore")

TZ = "America/New_York"
FILES = {
    "IS_2025_2026": "/tmp/opencode/duka_nq_1m.pkl",
    "OOS_2022_2024": "/tmp/opencode/duka_nq_2022_2024.pkl",
}

# MFF $50k Builder
PROP_TARGET = 3000.0
PROP_DD = 2000.0
PROP_DAILY = 1000.0
PROP_ACCOUNT = 50000.0
PROP_MAX_DAYS = 60
RISK_LEVELS = [0.0025, 0.005, 0.0075]

DAY_NS = 86400 * 10 ** 9


# --------------------------------------------------------------------------- #
# Data
# --------------------------------------------------------------------------- #
def load_1m(path: str) -> pd.DataFrame:
    df = pd.read_pickle(path)
    if not isinstance(df.index, pd.DatetimeIndex):
        df.index = pd.to_datetime(df.index)
    if df.index.tz is None:
        df = df.tz_localize("UTC")
    df = df.tz_convert(TZ)
    df = df[["open", "high", "low", "close", "volume"]].copy()
    df = df[~df.index.duplicated(keep="first")].sort_index()
    return df


def session_day(idx: pd.DatetimeIndex) -> np.ndarray:
    return (idx + pd.Timedelta(hours=7)).date


def _in_iv(sod: np.ndarray, s: int, e: int) -> np.ndarray:
    """membership in the (possibly wrap-around) minute-of-day interval [s,e)."""
    length = (e - s) % 1440
    if length == 0:
        length = 1440
    return ((sod - s) % 1440) < length


# --------------------------------------------------------------------------- #
# Reference-candle windows
# --------------------------------------------------------------------------- #
# HTF alignment refs : name -> (block_minutes, anchor_minutes)
HTF_REFS = {
    "1h":        (60, 0),
    "1h_off30":  (60, 30),
    "1h_off15":  (60, 15),
    "2h":        (120, 0),
    "4h":        (240, 0),
    "4h_off120": (240, 120),
    "3h":        (180, 0),
    "3h_off120": (180, 120),
}
# session refs : name -> (rc_start, rc_end, win_start, win_end, win_day_shift)
SESS_REFS = {
    "asia":        (1200, 120, 120, 480, 1),
    "london":      (120, 300, 300, 690, 0),
    "prevday_rth": (570, 960, 570, 960, 1),
    "prevday_24h": (0, 1440, 0, 1440, 1),
    # ---- attribution: same window (05:00-11:30), different reference interval ----
    "london_rc1":  (60, 300, 300, 690, 0),     # 01:00-05:00
    "london_rc2":  (180, 300, 300, 690, 0),    # 03:00-05:00
    "london_rc3":  (0, 300, 300, 690, 0),      # 00:00-05:00
    "london_rc4":  (120, 240, 300, 690, 0),    # 02:00-04:00
    "london_rc5":  (240, 300, 300, 690, 0),    # 04:00-05:00
    # ---- attribution: same RC, different signal windows ----
    "london_we":   (120, 300, 300, 480, 0),    # window 05:00-08:00
    "london_wl":   (120, 300, 480, 690, 0),    # window 08:00-11:30
    "london_wny":  (120, 300, 570, 690, 0),    # window 09:30-11:30
    "london_wall": (120, 300, 300, 960, 0),    # window 05:00-16:00
    "london_asiawin": (120, 300, 120, 300, 0),  # sweep during the RC itself
}


def _agg_blocks(bars, keys, h, l):
    """OHLC high/low per key from the given bar positions (insertion order)."""
    out = {}
    for pos, k in zip(bars, keys):
        a = out.get(k)
        if a is None:
            out[k] = [h[pos], l[pos]]
        else:
            if h[pos] > a[0]:
                a[0] = h[pos]
            if l[pos] < a[1]:
                a[1] = l[pos]
    return out


def _agg_positions(bars, keys):
    out = {}
    for pos, k in zip(bars, keys):
        a = out.get(k)
        if a is None:
            out[k] = [pos, pos]
        else:
            if pos < a[0]:
                a[0] = pos
            if pos > a[1]:
                a[1] = pos
    return out


def _epoch_secs(idx) -> np.ndarray:
    v = idx.view("int64").astype("int64")
    m = int(v.max()) if len(v) else 0
    if m > 10 ** 17:
        v = v // 10 ** 9
    elif m > 10 ** 14:
        v = v // 10 ** 6
    elif m > 10 ** 11:
        v = v // 10 ** 3
    return v


def build_windows(df: pd.DataFrame, ref: str, lag: int = 1):
    """Return list of dict(rc_lo, rc_hi, ws, we, rng).

    lag = number of RC periods between the reference candle and the trade window
          (lag=1 -> RC is the block immediately before the trade window).
    """
    idx = df.index
    h = df["high"].values
    l = df["low"].values
    sod = (idx.hour * 60 + idx.minute).values
    didx = _epoch_secs(idx.floor("D")) // 86400   # ET day counter
    et_min = didx * 1440 + sod                    # minutes since ET epoch-day 0

    if ref in HTF_REFS:
        tf, anchor = HTF_REFS[ref]
        blk = (et_min - anchor) // tf
        rc_agg = _agg_blocks(np.arange(len(idx)), blk, h, l)
        win_agg = _agg_positions(np.arange(len(idx)), blk)
        keys_sorted = np.sort(np.unique(blk))
        pos_of = {k: i for i, k in enumerate(keys_sorted)}
        windows = []
        for k in keys_sorted:
            i = pos_of[k]
            j = i + lag
            if j >= len(keys_sorted):
                continue
            wk = keys_sorted[j]
            if wk not in win_agg:
                continue
            a = rc_agg[k]
            ws, we = win_agg[wk]
            windows.append(dict(rc_lo=float(a[1]), rc_hi=float(a[0]),
                                ws=int(ws), we=int(we), rng=float(a[0] - a[1])))
        return windows

    # ---- session refs ----
    rc_s, rc_e, win_s, win_e, shift = SESS_REFS[ref]
    if ref == "prevday_24h":
        rc_mask = np.ones(len(idx), dtype=bool)
        win_mask = np.ones(len(idx), dtype=bool)
    else:
        rc_mask = _in_iv(sod, rc_s, rc_e)
        win_mask = _in_iv(sod, win_s, win_e)
    rc_key = np.where(sod >= rc_s, didx, didx - 1)
    win_key = np.where(sod >= win_s, didx, didx - 1) + (shift + lag - 1)
    rc_bars = np.where(rc_mask)[0]
    win_bars = np.where(win_mask)[0]
    rc_agg = _agg_blocks(rc_bars, rc_key[rc_bars], h, l)
    win_agg = _agg_positions(win_bars, win_key[win_bars])
    windows = []
    for k in sorted(rc_agg.keys()):
        a = rc_agg[k]
        wk = k + (shift + lag - 1)
        if wk not in win_agg:
            continue
        if a[0] <= a[1]:
            continue
        ws, we = win_agg[wk]
        windows.append(dict(rc_lo=float(a[1]), rc_hi=float(a[0]),
                            ws=int(ws), we=int(we), rng=float(a[0] - a[1])))
    return windows


# --------------------------------------------------------------------------- #
# Event precomputation (one per window: first sweep + reclaim)
# --------------------------------------------------------------------------- #
def precompute_events(df: pd.DataFrame, windows, atr1m: np.ndarray):
    o = df["open"].values
    h = df["high"].values
    l = df["low"].values
    c = df["close"].values
    idx = df.index
    sod = (idx.hour * 60 + idx.minute).values
    n = len(df)

    rows = []
    for wi, w in enumerate(windows):
        rlo, rhi = w["rc_lo"], w["rc_hi"]
        ws, we = w["ws"], w["we"]
        if we <= ws:
            continue
        swept = None
        ext = np.nan
        extpos = -1
        for p in range(ws, we + 1):
            if p >= n:
                break
            if swept is None:
                if h[p] > rhi:
                    swept = "high"
                    ext = h[p]
                    extpos = p
                elif l[p] < rlo:
                    swept = "low"
                    ext = l[p]
                    extpos = p
            if swept == "high":
                if h[p] > ext:
                    ext = h[p]
                    extpos = p
                if c[p] < rhi and c[p] > rlo:
                    pen = ext - rhi
                    rows.append(dict(
                        wi=wi, pos=p, side="short", rc_lo=rlo, rc_hi=rhi,
                        ext=float(ext), extpos=extpos, pen=float(pen),
                        ws=ws, we=we, atr=float(atr1m[p]) if np.isfinite(atr1m[p]) else np.nan,
                        o=float(o[p]), h=float(h[p]), l=float(l[p]), c=float(c[p]),
                        mins=int(sod[p]),
                    ))
                    break
            elif swept == "low":
                if l[p] < ext:
                    ext = l[p]
                    extpos = p
                if c[p] > rlo and c[p] < rhi:
                    pen = rlo - ext
                    rows.append(dict(
                        wi=wi, pos=p, side="long", rc_lo=rlo, rc_hi=rhi,
                        ext=float(ext), extpos=extpos, pen=float(pen),
                        ws=ws, we=we, atr=float(atr1m[p]) if np.isfinite(atr1m[p]) else np.nan,
                        o=float(o[p]), h=float(h[p]), l=float(l[p]), c=float(c[p]),
                        mins=int(sod[p]),
                    ))
                    break
    ev = pd.DataFrame(rows)
    if ev.empty:
        return ev
    ev["body"] = ev["c"] - ev["o"]
    ev["range"] = ev["rc_hi"] - ev["rc_lo"]
    # 50% levels
    ev["ce"] = (ev["o"] + ev["c"]) / 2.0
    ev["rc_mid"] = (ev["rc_hi"] + ev["rc_lo"]) / 2.0
    # signed reclaim strength relative to RC (how deep inside the reclaim closed)
    ev["closepos"] = np.where(
        ev["side"] == "short",
        (ev["rc_hi"] - ev["c"]) / np.maximum(ev["range"], 1e-9),
        (ev["c"] - ev["rc_lo"]) / np.maximum(ev["range"], 1e-9),
    )
    return ev


# --------------------------------------------------------------------------- #
# Config
# --------------------------------------------------------------------------- #
@dataclass(frozen=True)
class Config:
    name: str
    ref: str = "1h"
    lag: int = 1
    entry: str = "market"          # market | ce | rc_mid | fvg
    target: str = "opp"            # opp | 1r | 1.5r | 2r | 3r | partial
    min_pen_atr: float = 0.0       # sweep must exceed RC by this * atr1m
    disp_mult: float = 0.0         # |reclaim body| >= disp * atr1m
    mss_lb: int = 0                # market-structure-shift lookback (0=off)
    min_rng_atr: float = 0.0       # RC range / htf_atr lower bound
    max_rng_atr: float = 999.0
    min_closepos: float = 0.0      # reclaim close must be >= this fraction inside
    gate: tuple = ()               # (start_min, end_min) ET signal gate
    sl_pad_atr: float = 0.0        # stop pad = sl_pad_atr * atr1m
    min_rr: float = 0.0            # require opposite-target RR >= min_rr
    max_hold: int = 240            # 1m bars
    flat_window_end: bool = True
    limit_wait: int = 60           # bars a limit order stays alive
    direction: str = "both"        # both | long | short
    invert: bool = False           # continuation thesis (flip side)
    swing_lb: int = 5              # swing lookback for invert stop
    max_trades_day: int = 3
    cooldown_min: int = 0
    cost_pts: float = 1.0


# --------------------------------------------------------------------------- #
# Candidate generation
# --------------------------------------------------------------------------- #
def generate(df, ev: pd.DataFrame, cfg: Config) -> pd.DataFrame:
    if ev.empty:
        return ev
    o = df["open"].values
    h = df["high"].values
    l = df["low"].values
    c = df["close"].values
    n = len(df)

    e = ev
    if cfg.direction == "long":
        e = e[e["side"] == "long"]
    elif cfg.direction == "short":
        e = e[e["side"] == "short"]

    # toggles (all causal, evaluated at the reclaim bar)
    if cfg.min_pen_atr > 0:
        e = e[e["pen"] >= cfg.min_pen_atr * e["atr"]]
    if cfg.disp_mult > 0:
        e = e[e["body"].abs() >= cfg.disp_mult * e["atr"]]
    if cfg.min_closepos > 0:
        e = e[e["closepos"] >= cfg.min_closepos]
    if cfg.gate:
        g0, g1 = cfg.gate
        e = e[(e["mins"] >= g0) & (e["mins"] < g1)]
    if e.empty:
        return e

    # MSS: for short, reclaim close < min(low[pos-lb:pos]); long mirror.
    if cfg.mss_lb > 0:
        lb = cfg.mss_lb
        keep = np.zeros(len(e), dtype=bool)
        pos = e["pos"].values
        side = e["side"].values
        for k in range(len(e)):
            p = pos[k]
            a = max(p - lb, 0)
            if side[k] == "short":
                keep[k] = c[p] < np.min(l[p - lb:p]) if p - lb >= 0 else False
            else:
                keep[k] = c[p] > np.max(h[p - lb:p]) if p - lb >= 0 else False
        e = e[keep]
        if e.empty:
            return e

    # range filter (needs htf ATR stored on events as 'htfatr')
    if cfg.min_rng_atr > 0 or cfg.max_rng_atr < 999:
        hf = e["htfatr"].values
        ratio = e["range"].values / np.maximum(hf, 1e-9)
        e = e[(ratio >= cfg.min_rng_atr) & (ratio <= cfg.max_rng_atr)]
        if e.empty:
            return e

    rows = []
    for _, r in e.iterrows():
        p = int(r["pos"])
        side = r["side"]
        rc_lo, rc_hi = r["rc_lo"], r["rc_hi"]
        atr = r["atr"]
        pad = cfg.sl_pad_atr * atr if cfg.sl_pad_atr > 0 else 0.0

        # ---- stop ----
        orig_side = side
        if cfg.invert:
            side = "long" if orig_side == "short" else "short"
            a = max(p - cfg.swing_lb + 1, 0)
            if side == "long":
                stop = float(np.min(l[a:p + 1])) - pad
            else:
                stop = float(np.max(h[a:p + 1])) + pad
        else:
            if side == "short":
                stop = r["ext"] + pad
            else:
                stop = r["ext"] - pad

        # ---- entry level ----
        ent_pos = -1
        ent_px = None
        limit_px = None
        trig = None
        if cfg.entry == "market":
            ent_pos = p + 1
            if ent_pos >= n:
                continue
            ent_px = float(o[ent_pos])
        else:
            if cfg.entry == "ce":
                limit_px = float(r["ce"])
            elif cfg.entry == "rc_mid":
                limit_px = float(r["rc_mid"])
            elif cfg.entry == "fvg":
                limit_px = r.get("fvg_mid", np.nan)
                if not np.isfinite(limit_px):
                    continue
            # sanity: limit must sit on the profitable side of the reclaim close
            if side == "short" and limit_px < c[p] - 1e-9:
                continue
            if side == "long" and limit_px > c[p] + 1e-9:
                continue
            end = min(p + 1 + cfg.limit_wait, n)
            for q in range(p + 1, end):
                if side == "short":
                    if h[q] >= limit_px:
                        # sell limit: if bar opened above -> fill at open (better)
                        ent_px = max(limit_px, float(o[q]))
                        ent_pos = q
                        trig = q
                        break
                else:
                    if l[q] <= limit_px:
                        ent_px = min(limit_px, float(o[q]))
                        ent_pos = q
                        trig = q
                        break
            if ent_pos < 0:
                continue

        if ent_px is None or not np.isfinite(ent_px):
            continue
        rdiff = abs(ent_px - stop)
        if rdiff <= 1e-9:
            continue
        # stop must be on the correct side
        if side == "short" and stop <= ent_px:
            continue
        if side == "long" and stop >= ent_px:
            continue

        # ---- targets ----
        tgt = cfg.target
        if cfg.invert and tgt in ("opp", "half", "partial"):
            tgt = "2r"
        if side == "short":
            t_opp = rc_lo
            opp_rr = (ent_px - t_opp) / rdiff
        else:
            t_opp = rc_hi
            opp_rr = (t_opp - ent_px) / rdiff
        t_mid = 0.5 * (rc_lo + rc_hi)
        if tgt == "opp":
            if opp_rr <= 0 or opp_rr < cfg.min_rr:
                continue
            t1 = t_opp
            t2 = None
        elif tgt == "half":
            if (side == "short" and t_mid >= ent_px) or (side == "long" and t_mid <= ent_px):
                continue
            t1 = t_mid
            t2 = None
        elif tgt == "partial":
            if opp_rr <= 0:
                continue
            if side == "short":
                t1 = ent_px - 1.0 * rdiff
                t2 = t_opp
            else:
                t1 = ent_px + 1.0 * rdiff
                t2 = t_opp
            if (side == "short" and t2 > t1) or (side == "long" and t2 < t1):
                t2 = t1
        else:
            mult = {"1r": 1.0, "1.5r": 1.5, "2r": 2.0, "3r": 3.0}[tgt]
            if side == "short":
                t1 = ent_px - mult * rdiff
            else:
                t1 = ent_px + mult * rdiff
            t2 = None

        rows.append(dict(
            side=side, ent_pos=int(ent_pos), ent_px=float(ent_px), stop=float(stop),
            t1=float(t1), t2=(float(t2) if t2 is not None else np.nan),
            rdiff=float(rdiff), pos=p, wi=int(r["wi"]), atr=float(atr),
            rc_lo=float(rc_lo), rc_hi=float(rc_hi), range=float(r["range"]),
            pen=float(r["pen"]), mins=int(r["mins"]), we=int(r["we"]),
        ))
    return pd.DataFrame(rows)


# --------------------------------------------------------------------------- #
# Sequential execution
# --------------------------------------------------------------------------- #
def run(df, cand: pd.DataFrame, cfg: Config) -> pd.DataFrame:
    if cand.empty:
        return pd.DataFrame()
    o = df["open"].values
    h = df["high"].values
    l = df["low"].values
    c = df["close"].values
    idx = df.index
    sday = np.array(session_day(idx))
    n = len(df)

    cand = cand.sort_values("ent_pos").reset_index(drop=True)
    trades = []
    last_exit = -10 ** 9
    day_count = {}
    for _, t in cand.iterrows():
        ep = int(t["ent_pos"])
        if ep <= last_exit + cfg.cooldown_min:
            continue
        if ep >= n:
            continue
        d = sday[ep]
        if day_count.get(d, 0) >= cfg.max_trades_day:
            continue
        side = t["side"]
        entry = float(t["ent_px"])
        stop = float(t["stop"])
        t1 = float(t["t1"])
        t2 = float(t["t2"]) if np.isfinite(t["t2"]) else None
        rdiff = float(t["rdiff"])
        win_end = int(t["we"])
        hi = min(ep + cfg.max_hold, n)

        booked = []          # R values already booked (partial exits)
        exit_px = None
        exit_pos = None
        reason = None
        for j in range(ep, hi):
            # ---- stop is checked FIRST inside every bar ----
            hit_stop = (h[j] >= stop) if side == "short" else (l[j] <= stop)
            if hit_stop:
                booked.append(-1.0)
                exit_px = stop; exit_pos = j; reason = "stop"
                break
            if t2 is None:
                hit_t1 = (l[j] <= t1) if side == "short" else (h[j] >= t1)
                if hit_t1:
                    booked.append(abs(t1 - entry) / rdiff)
                    exit_px = t1; exit_pos = j; reason = "target"
                    break
            else:
                if not booked:
                    hit_t1 = (l[j] <= t1) if side == "short" else (h[j] >= t1)
                    if hit_t1:
                        booked.append(abs(t1 - entry) / rdiff)
                        # do NOT break -> run remaining half toward t2
                        if j >= win_end:
                            booked.append((c[j] - entry) / rdiff * (1 if side == "long" else -1))
                            exit_px = float(c[j]); exit_pos = j; reason = "window_end"
                            break
                        continue
                else:
                    hit_t2 = (l[j] <= t2) if side == "short" else (h[j] >= t2)
                    if hit_t2:
                        booked.append(abs(t2 - entry) / rdiff)
                        exit_px = t2; exit_pos = j; reason = "target2"
                        break
            # ---- window / session end flat ----
            if cfg.flat_window_end and j >= win_end and j > ep:
                booked.append((c[j] - entry) / rdiff * (1 if side == "long" else -1))
                exit_px = float(c[j]); exit_pos = j; reason = "window_end"
                break
            if cfg.flat_window_end and j > ep and sday[j] != d:
                booked.append((c[j] - entry) / rdiff * (1 if side == "long" else -1))
                exit_px = float(c[j]); exit_pos = j; reason = "session_end"
                break
        if exit_px is None:
            exit_pos = hi - 1
            exit_px = float(c[exit_pos])
            booked.append((exit_px - entry) / rdiff * (1 if side == "long" else -1))
            reason = "time_exit"

        if len(booked) == 1:
            realised = booked[0]
        elif len(booked) == 2:
            realised = 0.5 * booked[0] + 0.5 * booked[1]
        else:
            realised = float(np.mean(booked))
        cost_R = cfg.cost_pts / rdiff
        R = float(realised) - cost_R
        trades.append(dict(
            day=d, side=side, entry_time=idx[ep], exit_time=idx[exit_pos],
            entry=entry, stop=stop, rdiff=rdiff, R=R, rawR=float(realised),
            reason=reason, pen=float(t["pen"]), rng=float(t["range"]), atr=float(t["atr"]),
        ))
        last_exit = exit_pos
        day_count[d] = day_count.get(d, 0) + 1
    return pd.DataFrame(trades)


# --------------------------------------------------------------------------- #
# Placebo: random entries at matched frequency inside the same reference windows
# --------------------------------------------------------------------------- #
def placebo_trades(df, windows, atr1m, seed=0, rr=2.0, ret_atr=2.0,
                   cost_pts=1.0, max_hold=240):
    rng = np.random.default_rng(seed)
    o = df["open"].values
    h = df["high"].values
    l = df["low"].values
    c = df["close"].values
    n = len(df)
    sday = np.array(session_day(df.index))
    rows = []
    for w in windows:
        ws, we = w["ws"], w["we"]
        if we - ws < 3 or ws + 1 >= n:
            continue
        p = int(rng.integers(ws, we))
        side = "long" if rng.random() < 0.5 else "short"
        a = atr1m[p]
        if not np.isfinite(a) or a <= 0:
            continue
        rd = ret_atr * a
        ep = p + 1
        if ep >= n:
            continue
        entry = float(o[ep])
        stop = entry - rd if side == "long" else entry + rd
        t1 = entry + rr * rd if side == "long" else entry - rr * rd
        rows.append(dict(side=side, ent_pos=ep, ent_px=entry, stop=stop, t1=t1,
                         t2=np.nan, rdiff=rd, pos=p, wi=-1, atr=float(a),
                         rc_lo=w["rc_lo"], rc_hi=w["rc_hi"], range=w["rng"],
                         pen=0.0, mins=0, we=we))
    cand = pd.DataFrame(rows)
    cfg = Config("placebo", cost_pts=cost_pts, max_hold=max_hold, max_trades_day=99)
    return run(df, cand, cfg)



def metrics(tr: pd.DataFrame) -> dict:
    if tr.empty:
        return dict(n=0, trades_per_day=0.0, win_pct=0.0, avgR=0.0, pf=0.0,
                    R_per_month=0.0, days=0, t_stat=0.0, stop_rate=0.0,
                    target_rate=0.0, medR=0.0)
    n = len(tr)
    ndays = tr["day"].nunique()
    wins = tr["R"] > 0
    gw = tr.loc[tr["R"] > 0, "R"].sum()
    gl = -tr.loc[tr["R"] < 0, "R"].sum()
    pf = gw / gl if gl > 0 else 999.0
    t2 = tr.copy()
    t2["month"] = pd.to_datetime(t2["day"]).dt.to_period("M")
    rpm = t2.groupby("month")["R"].sum().mean()
    sd = tr["R"].std(ddof=1)
    tstat = tr["R"].mean() / (sd / np.sqrt(n)) if (n > 2 and sd > 0) else 0.0
    return dict(
        n=int(n), trades_per_day=round(float(n / max(ndays, 1)), 3),
        win_pct=round(float(100.0 * wins.mean()), 2),
        avgR=round(float(tr["R"].mean()), 4),
        pf=round(float(pf), 3) if np.isfinite(pf) else 999.0,
        R_per_month=round(float(rpm), 2), days=int(ndays),
        t_stat=round(float(tstat), 2), medR=round(float(tr["R"].median()), 3),
        stop_rate=round(float(100.0 * (tr["reason"] == "stop").mean()), 1),
        target_rate=round(float(100.0 * tr["reason"].isin(["target", "target2"]).mean()), 1),
    )


def prop_eval(tr: pd.DataFrame, risk: float) -> dict:
    """MFF $50k Builder: +$3k target, $2k EOD-trailing DD, $1k daily loss."""
    if tr.empty:
        return dict(pass_rate=0.0, fail_dd_rate=0.0, fail_daily_rate=0.0,
                    timeout_rate=0.0, median_days=None, n_starts=0)
    t = tr.sort_values("entry_time").reset_index(drop=True)
    rd = risk * PROP_ACCOUNT
    day_groups = [(d, g["R"].values * rd) for d, g in t.groupby("day")]
    days_seq = [d for d, _ in day_groups]
    pnl_seq = [v for _, v in day_groups]
    nd = len(days_seq)
    outcomes = []
    pass_days = []
    for s in range(nd):
        equity = 0.0
        eod_peak = 0.0
        outcome = "TIMEOUT"
        dcount = 0
        for di in range(s, min(nd, s + PROP_MAX_DAYS)):
            dcount += 1
            day_pnl = 0.0
            for r in pnl_seq[di]:
                equity += r
                day_pnl += r
                if equity >= PROP_TARGET:
                    outcome = "PASS"
                    break
                if equity <= eod_peak - PROP_DD:
                    outcome = "FAIL_DD"
                    break
            if outcome in ("PASS", "FAIL_DD"):
                break
            if day_pnl <= -PROP_DAILY:
                outcome = "FAIL_DAILY"
                break
            if equity > eod_peak:
                eod_peak = equity
        outcomes.append(outcome)
        if outcome == "PASS":
            pass_days.append(dcount)
    n = len(outcomes)
    return dict(
        pass_rate=round(100.0 * outcomes.count("PASS") / n, 1),
        fail_dd_rate=round(100.0 * outcomes.count("FAIL_DD") / n, 1),
        fail_daily_rate=round(100.0 * outcomes.count("FAIL_DAILY") / n, 1),
        timeout_rate=round(100.0 * outcomes.count("TIMEOUT") / n, 1),
        median_days=int(np.median(pass_days)) if pass_days else None,
        n_starts=n,
    )


def year_breakdown(tr: pd.DataFrame) -> dict:
    if tr.empty:
        return {}
    t = tr.copy()
    t["year"] = pd.to_datetime(t["day"]).dt.year
    out = {}
    for y, g in t.groupby("year"):
        gw = g.loc[g["R"] > 0, "R"].sum()
        gl = -g.loc[g["R"] < 0, "R"].sum()
        out[int(y)] = dict(n=int(len(g)), win_pct=round(float(100 * (g["R"] > 0).mean()), 1),
                           avgR=round(float(g["R"].mean()), 4),
                           PF=round(float(gw / gl), 2) if gl > 0 else 999.0)
    return out


def halves_breakdown(tr: pd.DataFrame) -> dict:
    if tr.empty:
        return {}
    t = tr.sort_values("entry_time").reset_index(drop=True)
    mid = len(t) // 2
    out = {}
    for nm, g in (("h1", t.iloc[:mid]), ("h2", t.iloc[mid:])):
        if len(g) == 0:
            out[nm] = dict(n=0, avgR=0.0)
            continue
        out[nm] = dict(n=int(len(g)), avgR=round(float(g["R"].mean()), 4),
                       win_pct=round(float(100 * (g["R"] > 0).mean()), 1))
    return out


# --------------------------------------------------------------------------- #
# Caches
# --------------------------------------------------------------------------- #
class DataCache:
    def __init__(self, path):
        self.df = load_1m(path)
        self.windows = {}
        self.events = {}
        tr = np.maximum(
            self.df["high"].values[1:] - self.df["low"].values[1:],
            np.maximum(np.abs(self.df["high"].values[1:] - self.df["close"].values[:-1]),
                       np.abs(self.df["low"].values[1:] - self.df["close"].values[:-1])))
        a = np.empty(len(self.df))
        a[0] = tr[0] if len(tr) else 1.0
        a[1:] = tr
        self.atr1m = pd.Series(a).rolling(14, min_periods=3).mean().shift(1).bfill().values

    def get_events(self, ref, lag):
        key = (ref, lag)
        if key not in self.events:
            w = build_windows(self.df, ref, lag)
            ev = precompute_events(self.df, w, self.atr1m)
            # attach htf ATR (mean RC true range over last 14 RC windows, shifted)
            if not ev.empty:
                # window order index from wi
                wmap = {i: ww for i, ww in enumerate(w)}
                # RC true range per window (range is a decent proxy); use rolling mean
                uniq = sorted(ev["wi"].unique())
                # build htf atr per wi using all windows ordered
                rngs = np.array([w[i]["rng"] for i in range(len(w))]) if w else np.array([])
                htf = pd.Series(rngs).rolling(14, min_periods=3).mean().shift(1).bfill().values
                ev["htfatr"] = ev["wi"].map(lambda i: htf[i] if i < len(htf) else np.nan)
                # attach window end
                ev["we"] = ev["wi"].map(lambda i: w[i]["we"])
                ev["ws"] = ev["wi"].map(lambda i: w[i]["ws"])
            self.events[key] = ev
        return self.events[key]


def eval_variant(D: dict, cfg: Config, cache: dict):
    out = {"name": cfg.name, "config": asdict(cfg), "periods": {}}
    for key, dc in D.items():
        ev = dc.get_events(cfg.ref, cfg.lag)
        cand = generate(dc.df, ev, cfg)
        tr = run(dc.df, cand, cfg)
        m = metrics(tr)
        out["periods"][key] = m
        cache[(cfg.name, key)] = tr
    a = out["periods"]["IS_2025_2026"]
    b = out["periods"]["OOS_2022_2024"]
    out["both_positive"] = bool(a["avgR"] > 0 and b["avgR"] > 0 and a["n"] >= 30 and b["n"] >= 30)
    out["min_avgR"] = round(min(a["avgR"], b["avgR"]), 4)
    return out


# --------------------------------------------------------------------------- #
# Variant sets
# --------------------------------------------------------------------------- #
def round_reference():
    """Head-to-head reference candles, plain market entry + opposite target."""
    V = []
    for ref in ["1h", "1h_off30", "1h_off15", "2h", "4h", "4h_off120",
                "asia", "london", "prevday_rth", "prevday_24h"]:
        for tgt in ["opp", "2r"]:
            V.append(Config(f"R1_{ref}_{tgt}", ref=ref, entry="market", target=tgt))
    return V


def round_entry():
    """Entry-mode comparison on the two best refs."""
    V = []
    for ref in ["1h", "4h"]:
        for entry in ["market", "ce", "rc_mid"]:
            for tgt in ["opp", "2r"]:
                V.append(Config(f"R2_{ref}_{entry}_{tgt}", ref=ref, entry=entry, target=tgt))
    return V


def round_toggles():
    """Toggle attribution on the leading ref/entry."""
    V = []
    B = dict(ref="1h", entry="market", target="opp")

    def m(name, **kw):
        d = dict(B); d.update(kw)
        V.append(Config(name, **d))

    m("R3_base")
    # sweep buffer
    for bp in [0.2, 0.5, 1.0, 2.0]:
        m(f"R3_pen{bp}", min_pen_atr=bp)
    # displacement on reclaim
    for dm in [0.3, 0.6, 1.0, 1.5]:
        m(f"R3_disp{dm}", disp_mult=dm)
    # MSS
    for lb in [3, 5, 10]:
        m(f"R3_mss{lb}", mss_lb=lb)
    # range size filter (vol-normalised)
    for lo, hi_ in [(0.0, 1.5), (0.8, 3.0), (1.5, 99), (0.0, 0.8)]:
        m(f"R3_rng{lo}_{hi_}", min_rng_atr=lo, max_rng_atr=hi_)
    # CLOSE position inside range
    for cp in [0.25, 0.5]:
        m(f"R3_cp{cp}", min_closepos=cp)
    # session gate
    for a, b in [(570, 690), (690, 960), (0, 690), (690, 1440)]:
        m(f"R3_gate{a}_{b}", gate=(a, b))
    # stop pad
    for sp in [0.25, 0.5, 1.0]:
        m(f"R3_slpad{sp}", sl_pad_atr=sp)
    # min rr
    for mr in [0.5, 1.0, 1.5]:
        m(f"R3_minrr{mr}", min_rr=mr)
    # direction split
    m("R3_long", direction="long")
    m("R3_short", direction="short")
    # trades/day
    m("R3_mt1", max_trades_day=1)
    m("R3_mt5", max_trades_day=5)
    # cost
    m("R3_cost05", cost_pts=0.5)
    m("R3_cost2", cost_pts=2.0)
    # lag attribution (REFERENCE CANDLE adjacency)
    m("R3_lag2", lag=2)
    m("R3_lag3", lag=3)
    # target variants
    for tg in ["1r", "1.5r", "3r", "partial"]:
        m(f"R3_tgt{tg}", target=tg)
    return V


def round_refine():
    """Combinations of the useful toggles on the best refs."""
    V = []
    combos = [
        ("cmp_pen1_disp0.6", dict(ref="1h", min_pen_atr=1.0, disp_mult=0.6)),
        ("cmp_pen1_mss5", dict(ref="1h", min_pen_atr=1.0, mss_lb=5)),
        ("cmp_disp0.6_mss5", dict(ref="1h", disp_mult=0.6, mss_lb=5)),
        ("cmp_pen1_disp0.6_mss5", dict(ref="1h", min_pen_atr=1.0, disp_mult=0.6, mss_lb=5)),
        ("cmp_pen2_disp1_mss5", dict(ref="1h", min_pen_atr=2.0, disp_mult=1.0, mss_lb=5)),
        ("cmp_pen1_gateRTH", dict(ref="1h", min_pen_atr=1.0, gate=(570, 960))),
        ("cmp_disp1_gateRTH", dict(ref="1h", disp_mult=1.0, gate=(570, 960))),
        ("cmp_pen1_rng08_3", dict(ref="1h", min_pen_atr=1.0, min_rng_atr=0.8, max_rng_atr=3.0)),
        ("cmp_4h_pen1_disp0.6", dict(ref="4h", min_pen_atr=1.0, disp_mult=0.6)),
        ("cmp_4h_pen1_mss5", dict(ref="4h", min_pen_atr=1.0, mss_lb=5)),
        ("cmp_4h_pen1_disp0.6_mss5", dict(ref="4h", min_pen_atr=1.0, disp_mult=0.6, mss_lb=5)),
        ("cmp_4h_ce", dict(ref="4h", entry="ce", min_pen_atr=1.0, target="opp")),
        ("cmp_1h_ce_pen1", dict(ref="1h", entry="ce", min_pen_atr=1.0, target="opp")),
        ("cmp_asia_pen1_disp0.6", dict(ref="asia", min_pen_atr=1.0, disp_mult=0.6)),
        ("cmp_london_pen1_disp0.6", dict(ref="london", min_pen_atr=1.0, disp_mult=0.6)),
        ("cmp_pdrth_pen1_disp0.6", dict(ref="prevday_rth", min_pen_atr=1.0, disp_mult=0.6)),
    ]
    for nm, kw in combos:
        B = dict(entry="market", target="opp")
        B.update(kw)
        V.append(Config(nm, **B))
    return V


# --------------------------------------------------------------------------- #
# Main
# --------------------------------------------------------------------------- #
def main(argv):
    t0 = time.time()
    only = argv[1] if len(argv) > 1 else None
    D = {}
    for key, path in FILES.items():
        D[key] = DataCache(path)
        print(f"loaded {key}: {len(D[key].df)} bars  {D[key].df.index.min()} .. {D[key].df.index.max()}")

    all_res = {}
    all_tr = {}
    rounds = {
        "R1": round_reference(),
        "R2": round_entry(),
        "R3": round_toggles(),
        "R4": round_refine(),
    }
    for rname, V in rounds.items():
        if only and only != rname:
            continue
        print(f"\n===== {rname} ({len(V)} variants) =====")
        for cfg in V:
            r = eval_variant(D, cfg, all_tr)
            all_res[cfg.name] = r
            a = r["periods"]["IS_2025_2026"]; b = r["periods"]["OOS_2022_2024"]
            flag = "BOTH+" if r["both_positive"] else "     "
            print(f"{flag} {cfg.name:30s} IS avgR={a['avgR']:+.3f} PF={a['pf']:.2f} "
                  f"t={a['t_stat']:+.2f} n={a['n']:5d} | OOS avgR={b['avgR']:+.3f} "
                  f"PF={b['pf']:.2f} t={b['t_stat']:+.2f} n={b['n']:5d}")

    # summary of both-positive
    both = [n for n, r in all_res.items() if r["both_positive"]]
    print(f"\n{len(both)}/{len(all_res)} variants positive in BOTH periods")
    for n in sorted(both, key=lambda n: -all_res[n]["min_avgR"])[:15]:
        r = all_res[n]
        a = r["periods"]["IS_2025_2026"]; b = r["periods"]["OOS_2022_2024"]
        print(f"   {n:30s} minR={r['min_avgR']:+.3f}  IS {a['avgR']:+.3f}/{a['pf']:.2f} "
              f"OOS {b['avgR']:+.3f}/{b['pf']:.2f}")

    with open("/tmp/opencode/agent_AA_grid.json", "w") as f:
        json.dump(all_res, f, indent=2, default=str)
    print(f"\nwrote grid ({time.time()-t0:.0f}s)")
    return D, all_res, all_tr


if __name__ == "__main__":
    main(sys.argv)
