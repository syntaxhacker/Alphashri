#!/usr/bin/env python
"""
Agent M — HTF FVG mitigation -> LTF entry (NQ/MNQ).

Model (top-down FVG):
  1. On a HIGHER TF (15m or 1h) detect an FVG (3-candle imbalance).
  2. When price returns to MITIGATE it (first touch), drop to the LTF (1m).
  3. Enter on an LTF confirmation (close above prior high / MSS / small 1m FVG).
  4. SL beyond the HTF FVG; TP = rr*R (or next HTF swing).

Conservative sim: signal on bar i close -> entry at i+1 open, stop checked
BEFORE target inside a bar, one position at a time, first touch only.

Read-only on repo. Writes only under /tmp/opencode.
Run: .venv/bin/python /tmp/opencode/agent_M_htffvg.py [round]
"""
from __future__ import annotations
import json
import sys
import numpy as np
import pandas as pd

NY = "America/New_York"
FILES = {
    "IS_2025_2026": "/tmp/opencode/duka_nq_1m.pkl",
    "OOS_2022_2024": "/tmp/opencode/duka_nq_2022_2024.pkl",
}

# ---- prop eval params ($50k MFF) ----
PROP_START = 50_000.0
PROP_TARGET = 3_000.0
PROP_TRAIL_DD = 2_000.0
PROP_DAILY_LOSS = 1_000.0
DAILY_CB = 800.0
MAX_DAYS = 20

_CACHE: dict[str, dict] = {}


# --------------------------------------------------------------------------- data
def load(path: str) -> pd.DataFrame:
    df = pd.read_pickle(path)[["open", "high", "low", "close", "volume"]].copy()
    if df.index.tz is None:
        df.index = df.index.tz_localize("UTC")
    df.index = df.index.tz_convert(NY)
    df = df.sort_index()
    df["date"] = df.index.date
    df["minute"] = df.index.hour * 60 + df.index.minute
    return df


def months_in(df: pd.DataFrame) -> float:
    return max((df.index.max() - df.index.min()).days / 30.44, 0.1)


def get_1m(path: str) -> dict:
    """Precompute numpy arrays used by the fast scan loop."""
    if path in _CACHE:
        return _CACHE[path]
    df = load(path)
    d = dict(
        ts=df.index.values.astype("datetime64[ns]").astype("int64"),
        O=df["open"].values.astype(float),
        H=df["high"].values.astype(float),
        L=df["low"].values.astype(float),
        C=df["close"].values.astype(float),
        M=df["minute"].values.astype(int),
        D=df.index.date,
        n=len(df),
        months=months_in(df),
        path=path,
    )
    pc = np.roll(d["C"], 1); pc[0] = d["C"][0]
    tr = np.maximum.reduce([np.abs(d["H"] - d["L"]), np.abs(d["H"] - pc), np.abs(d["L"] - pc)])
    d["ATR1"] = pd.Series(tr).rolling(14, min_periods=3).mean().values
    # last bar of each day (for eod exit)
    last = np.zeros(d["n"], dtype=bool)
    last[-1] = True
    last[:-1] = np.asarray(d["D"][:-1]) != np.asarray(d["D"][1:])
    d["is_last"] = last
    d["total_days"] = int(pd.Series(d["D"]).nunique())
    _CACHE[path] = d
    return d


def resample_htf(df: pd.DataFrame, tf: int) -> pd.DataFrame:
    origin = pd.Timestamp("2000-01-01", tz=NY)
    out = df.resample(f"{tf}min", origin=origin, label="left", closed="left").agg(
        open=("open", "first"), high=("high", "max"), low=("low", "min"),
        close=("close", "last"), volume=("volume", "sum")).dropna()
    return out


# --------------------------------------------------------------------------- helpers
def _find_fvgs(h: pd.DataFrame, cfg: dict, d1: dict, tf: int):
    H = h["high"].values.astype(float)
    L = h["low"].values.astype(float)
    C = h["close"].values.astype(float)
    O = h["open"].values.astype(float)
    nb = len(h)

    ema = None
    if cfg["trend"] != "none":
        ema = h["close"].ewm(span=cfg["ema_len"], adjust=False).mean().values.astype(float)

    # HTF ATR for gap-size filter
    pc = np.roll(C, 1); pc[0] = C[0]
    tr = np.maximum.reduce([np.abs(H - L), np.abs(H - pc), np.abs(L - pc)])
    atr = pd.Series(tr).rolling(cfg["atr_len"], min_periods=3).mean().values

    # bar end timestamps (ns) -> first 1m bar index at/after
    end_ns = (h.index + pd.Timedelta(minutes=tf)).values.astype("datetime64[ns]").astype("int64")
    start_idx = np.searchsorted(d1["ts"], end_ns, side="left")

    fvgs = []
    min_gap = cfg["min_gap_pts"]
    sw_lb = cfg.get("swing_lb", 10)
    for i in range(2, nb):
        if start_idx[i] >= d1["n"]:
            continue
        g = atr[i - 1]
        if not np.isfinite(g) or g <= 0:
            g = 0.0
        if L[i] > H[i - 2]:  # bullish FVG
            top, bot, direction = L[i], H[i - 2], 1
        elif H[i] < L[i - 2]:  # bearish FVG
            top, bot, direction = L[i - 2], H[i], -1
        else:
            continue
        gap = top - bot
        if gap < min_gap:
            continue
        if cfg["min_gap_atr"] is not None and g > 0 and gap < cfg["min_gap_atr"] * g:
            continue
        if cfg["disp_body"] is not None:
            rng = H[i - 1] - L[i - 1]
            if rng <= 0:
                continue
            body = C[i - 1] - O[i - 1] if direction == 1 else O[i - 1] - C[i - 1]
            if body / rng < cfg["disp_body"]:
                continue
        if cfg["trend"] == "with":
            if ema is None:
                continue
            if direction == 1 and not (C[i] > ema[i]):
                continue
            if direction == -1 and not (C[i] < ema[i]):
                continue
        lo = max(0, i - sw_lb)
        swing_top = float(H[lo:i].max()) if i > lo else top
        swing_bot = float(L[lo:i].min()) if i > lo else bot
        fvgs.append((direction, top, bot, gap, swing_top, swing_bot, int(start_idx[i])))
    return fvgs


def _candidates(d1: dict, fvgs, cfg: dict):
    O, H, L, C, M, is_last = d1["O"], d1["H"], d1["L"], d1["C"], d1["M"], d1["is_last"]
    ATR1 = d1["ATR1"]
    n = d1["n"]
    ss, se = cfg["sess_start"], cfg["sess_end"]
    confirm = cfg["confirm"]
    mss_look = cfg["mss_look"]
    sl_buf = cfg["sl_buf"]
    rr = cfg["rr"]
    min_risk = cfg["min_risk_pts"]
    max_risk = cfg["max_risk_pts"]
    max_age = cfg["max_age_bars"]
    max_hold = cfg["max_hold"]
    confirm_win = cfg["confirm_win"]
    cost = cfg["cost_pts"]
    depth_frac = cfg.get("depth_frac", 0.0)
    tight_lb = cfg.get("tight_lb", 5)
    atr1m_mult = cfg.get("atr1m_mult", 1.5)
    target_mode = cfg.get("target_mode", "rr")
    dircfg = cfg.get("direction", "both")

    cands = []
    for direction, top, bot, gap, swing_top, swing_bot, ci in fvgs:
        if dircfg == "long" and direction == -1:
            continue
        if dircfg == "short" and direction == 1:
            continue
        end = min(n, ci + max_age)
        touched = False
        t_idx = -1
        mit_ext = None
        b = ci
        while b < end:
            m = M[b]
            if m < ss or m > se:
                b += 1
                continue
            if not touched:
                if direction == 1:
                    if L[b] <= top and H[b] >= bot:
                        touched = True; t_idx = b; mit_ext = L[b]
                else:
                    if H[b] >= bot and L[b] <= top:
                        touched = True; t_idx = b; mit_ext = H[b]
                if not touched:
                    b += 1
                    continue
            else:
                if direction == 1:
                    mit_ext = min(mit_ext, L[b])
                else:
                    mit_ext = max(mit_ext, H[b])
            # invalidation: close through the far side -> FVG broken
            if direction == 1 and C[b] < bot:
                break
            if direction == -1 and C[b] > top:
                break
            if (b - t_idx) > confirm_win:
                break  # mitigation window expired, no entry
            # LTF confirmation
            ok = False
            if direction == 1:
                if confirm == "prev_high":
                    ok = C[b] > H[b - 1]
                elif confirm == "mss":
                    ok = C[b] > H[max(0, b - mss_look):b].max()
                elif confirm == "ltf_fvg":
                    ok = (L[b] > H[b - 2]) and (C[b] > O[b])
                elif confirm == "engulf":
                    ok = (C[b] > O[b]) and (O[b] <= C[b - 1]) and (C[b] >= H[b - 1])
                elif confirm == "close_in_fvg":
                    ok = C[b] > O[b]
            else:
                if confirm == "prev_high":
                    ok = C[b] < L[b - 1]
                elif confirm == "mss":
                    ok = C[b] < L[max(0, b - mss_look):b].min()
                elif confirm == "ltf_fvg":
                    ok = (H[b] < L[b - 2]) and (C[b] < O[b])
                elif confirm == "engulf":
                    ok = (C[b] < O[b]) and (O[b] >= C[b - 1]) and (C[b] <= L[b - 1])
                elif confirm == "close_in_fvg":
                    ok = C[b] < O[b]
            if not ok:
                b += 1
                continue
            if depth_frac > 0 and gap > 0:
                pen = (top - mit_ext) / gap if direction == 1 else (mit_ext - bot) / gap
                if pen < depth_frac:
                    b += 1
                    continue
            e = b + 1
            if e >= n:
                break
            if M[e] < ss or M[e] > se:
                b += 1
                continue
            entry = O[e]
            a_ok = np.isfinite(ATR1[b]) and ATR1[b] > 0
            if direction == 1:
                if cfg["sl_mode"] == "fvg":
                    sl = bot - sl_buf
                elif cfg["sl_mode"] == "mit":
                    sl = mit_ext - sl_buf
                elif cfg["sl_mode"] == "tight":
                    sl = L[max(0, b - tight_lb):b + 1].min() - sl_buf
                elif cfg["sl_mode"] == "atr1m" and a_ok:
                    sl = entry - atr1m_mult * ATR1[b]
                else:
                    sl = min(bot, mit_ext) - sl_buf
                risk = entry - sl
                tgt = entry + rr * risk
            else:
                if cfg["sl_mode"] == "fvg":
                    sl = top + sl_buf
                elif cfg["sl_mode"] == "mit":
                    sl = mit_ext + sl_buf
                elif cfg["sl_mode"] == "tight":
                    sl = H[max(0, b - tight_lb):b + 1].max() + sl_buf
                elif cfg["sl_mode"] == "atr1m" and a_ok:
                    sl = entry + atr1m_mult * ATR1[b]
                else:
                    sl = max(top, mit_ext) + sl_buf
                risk = sl - entry
                tgt = entry - rr * risk
            if risk <= 0 or not np.isfinite(risk) or risk < min_risk:
                break
            if max_risk is not None and risk > max_risk:
                break
            if target_mode == "htf_swing":
                if direction == 1 and swing_top > entry:
                    tgt = swing_top
                elif direction == -1 and swing_bot < entry:
                    tgt = swing_bot
                min_tgt = cfg.get("min_tgt_R", 0.5)
                dist_R = (tgt - entry) / risk if direction == 1 else (entry - tgt) / risk
                if dist_R < min_tgt or dist_R > cfg.get("max_tgt_R", 8.0):
                    break
            # conservative exit: stop before target
            exit_px = None; reason = None
            j = e
            while j < n:
                if is_last[j]:
                    exit_px = C[j]; reason = "eod"; break
                if max_hold is not None and (j - e) > max_hold:
                    exit_px = C[j]; reason = "time"; break
                if direction == 1:
                    if L[j] <= sl:
                        exit_px = sl; reason = "stop"; break
                    if H[j] >= tgt:
                        exit_px = tgt; reason = "target"; break
                else:
                    if H[j] >= sl:
                        exit_px = sl; reason = "stop"; break
                    if L[j] <= tgt:
                        exit_px = tgt; reason = "target"; break
                j += 1
            if exit_px is None:
                exit_px = C[min(j, n) - 1]; reason = "eod"
            jj = min(j, n) - 1
            pnl = (exit_px - entry) if direction == 1 else (entry - exit_px)
            pnl -= cost
            R = pnl / risk
            cands.append((e, jj, direction, R, risk, reason, M[e], d1["D"][e]))
            break
    return cands


def _portfolio(d1: dict, cands):
    """Non-overlapping selection in chronological order."""
    cands = sorted(cands, key=lambda x: x[0])
    rows = []
    last_exit = -1
    for e, jj, direction, R, risk, reason, m, d in cands:
        if e <= last_exit:
            continue
        rows.append((d, "long" if direction == 1 else "short",
                     R, risk, reason, int(m)))
        last_exit = jj
    return pd.DataFrame(rows, columns=["date", "side", "R", "risk_pts", "exit_reason", "entry_minute"])


_HTF_CACHE: dict = {}


def get_htf(path: str, tf: int) -> pd.DataFrame:
    key = (path, tf)
    if key not in _HTF_CACHE:
        d1 = get_1m(path)
        df = pd.DataFrame(index=pd.to_datetime(d1["ts"]).tz_localize("UTC").tz_convert(NY))
        df["open"] = d1["O"]; df["high"] = d1["H"]; df["low"] = d1["L"]
        df["close"] = d1["C"]; df["volume"] = 1.0
        _HTF_CACHE[key] = resample_htf(df, tf)
    return _HTF_CACHE[key]


def simulate(d1: dict, cfg: dict) -> pd.DataFrame:
    tf = cfg["htf_min"]
    tfs = tf if isinstance(tf, (list, tuple)) else [tf]
    fvgs = []
    for t in tfs:
        h = get_htf(d1["path"], t)
        fvgs.extend(_find_fvgs(h, cfg, d1, t))
    fvgs.sort(key=lambda x: x[6])  # by create index
    cands = _candidates(d1, fvgs, cfg)
    return _portfolio(d1, cands)


# --------------------------------------------------------------------------- stats
def stats(tr: pd.DataFrame, months: float, total_days: int | None = None) -> dict:
    if len(tr) == 0:
        return dict(n=0, trades_per_day=0, days=0, win_pct=0, avgR=0, medR=0,
                    PF=0, total_R=0, tstat=0, R_per_month=0)
    R = tr["R"].values
    wins = R > 0
    gw = R[wins].sum(); gl = -R[~wins].sum()
    pf = gw / gl if gl > 0 else float("inf")
    days = tr["date"].nunique()
    sd = float(np.std(R, ddof=1)) if len(R) > 1 else 0.0
    tstat = round(float(R.mean()) / (sd / np.sqrt(len(R))), 2) if sd > 0 else 0.0
    tpd = round(len(tr) / total_days, 3) if total_days else 0
    return dict(
        n=int(len(tr)),
        trades_per_day=tpd,
        trades_per_active_day=round(len(tr) / days, 2) if days else 0,
        days=int(days),
        win_pct=round(100.0 * wins.mean(), 1),
        avgR=round(float(R.mean()), 3),
        medR=round(float(np.median(R)), 3),
        PF=round(pf, 3) if np.isfinite(pf) else 999.0,
        total_R=round(float(R.sum()), 1),
        tstat=tstat,
        R_per_month=round(float(R.sum()) / months, 1) if months > 0 else 0,
    )


def prop_eval(tr: pd.DataFrame, risk_pct: float, mode: str = "intraday") -> dict:
    if len(tr) == 0:
        return dict(starts=0, pass_n=0, dd_n=0, timeout_n=0, daily_n=0,
                    pass_rate=0.0, dd_rate=0.0, median_days=None)
    days = sorted(tr["date"].unique())
    by_day = {d: g for d, g in tr.groupby("date")}
    risk_dollars = PROP_START * risk_pct
    passes = dd = timeout = daily_fails = 0
    days_to_pass = []
    for si, start in enumerate(days):
        equity = PROP_START; peak = PROP_START; status = "timeout"; n_days_used = 0
        for k in range(si, min(si + MAX_DAYS, len(days))):
            d = days[k]; n_days_used = k - si + 1
            day_pnl = 0.0
            for R in by_day.get(d, pd.DataFrame()).get("R", []):
                if day_pnl <= -DAILY_CB:
                    break
                pnl = R * risk_dollars
                day_pnl += pnl; equity += pnl
                if mode == "intraday":
                    peak = max(peak, equity)
                if equity <= peak - PROP_TRAIL_DD:
                    status = "dd"; break
                if day_pnl <= -PROP_DAILY_LOSS:
                    status = "daily"; break
                if equity >= PROP_START + PROP_TARGET:
                    status = "pass"; break
            if status in ("dd", "daily", "pass"):
                break
            if mode == "eod":
                peak = max(peak, equity)
                if equity <= peak - PROP_TRAIL_DD:
                    status = "dd"; break
        if status == "pass":
            passes += 1; days_to_pass.append(n_days_used)
        elif status == "dd":
            dd += 1
        elif status == "daily":
            daily_fails += 1
        else:
            timeout += 1
    starts = len(days)
    return dict(starts=starts, pass_n=passes, dd_n=dd, timeout_n=timeout, daily_n=daily_fails,
                pass_rate=round(100.0 * passes / starts, 1) if starts else 0.0,
                dd_rate=round(100.0 * dd / starts, 1) if starts else 0.0,
                median_days=float(np.median(days_to_pass)) if days_to_pass else None)


# --------------------------------------------------------------------------- variants
BASE = dict(
    htf_min=15, confirm="prev_high", mss_look=5, ltf="1m",
    sess_start=9 * 60 + 30, sess_end=15 * 60 + 58,
    sl_mode="hybrid", sl_buf=1.0, rr=2.0,
    trend="none", ema_len=50,
    min_gap_pts=1.0, min_gap_atr=0.0, disp_body=None,
    atr_len=14, min_risk_pts=2.0, max_risk_pts=60.0,
    max_age_bars=240, max_hold=120, confirm_win=30, cost_pts=1.0,
    depth_frac=0.0, tight_lb=5, atr1m_mult=1.5, direction="both",
)

ROUND1 = [
    ("h60_prev", dict(htf_min=60)),
    ("h15_prev", dict()),
    ("h15_mss", dict(confirm="mss")),
    ("h60_mss", dict(htf_min=60, confirm="mss")),
    ("h15_ltffvg", dict(confirm="ltf_fvg")),
    ("h60_ltffvg", dict(htf_min=60, confirm="ltf_fvg")),
    ("h15_engulf", dict(confirm="engulf")),
    ("h15_prev_rr3", dict(rr=3.0)),
    ("h60_prev_rr3", dict(htf_min=60, rr=3.0)),
    ("h15_prev_slfvg", dict(sl_mode="fvg")),
    ("h60_prev_slfvg", dict(htf_min=60, sl_mode="fvg")),
    ("h15_prev_slmit", dict(sl_mode="mit")),
    ("h15_trend", dict(trend="with")),
    ("h60_trend", dict(htf_min=60, trend="with")),
    ("h15_trend_mss", dict(trend="with", confirm="mss")),
    ("h15_confirmwin10", dict(confirm_win=10)),
]

ROUND2 = [
    ("disp06", dict(disp_body=0.6)),
    ("disp06_h60", dict(disp_body=0.6, htf_min=60)),
    ("gapatr05", dict(min_gap_atr=0.5)),
    ("disp06_gapatr05", dict(disp_body=0.6, min_gap_atr=0.5)),
    ("disp06_gapatr05_h60", dict(disp_body=0.6, min_gap_atr=0.5, htf_min=60)),
    ("depth05", dict(depth_frac=0.5)),
    ("depth08", dict(depth_frac=0.8)),
    ("depth05_h60", dict(depth_frac=0.5, htf_min=60)),
    ("tight_sl", dict(sl_mode="tight")),
    ("tight_sl_h60", dict(sl_mode="tight", htf_min=60)),
    ("atr_sl", dict(sl_mode="atr1m", atr1m_mult=1.5)),
    ("am_only", dict(sess_end=11 * 60 + 30)),
    ("trend200", dict(trend="with", ema_len=200)),
    ("trend200_h60", dict(trend="with", ema_len=200, htf_min=60)),
    ("trend200_disp06", dict(trend="with", ema_len=200, disp_body=0.6)),
    ("disp06_depth05_tight", dict(disp_body=0.6, depth_frac=0.5, sl_mode="tight")),
    ("trend200_depth05", dict(trend="with", ema_len=200, depth_frac=0.5)),
    ("trend200_am", dict(trend="with", ema_len=200, sess_end=11 * 60 + 30)),
    ("tight_rr15", dict(sl_mode="tight", rr=1.5)),
    ("tight_rr25", dict(sl_mode="tight", rr=2.5)),
]

ROUND3 = [
    ("gapatr05", dict(min_gap_atr=0.5)),
    ("gapatr075", dict(min_gap_atr=0.75)),
    ("gapatr10", dict(min_gap_atr=1.0)),
    ("gapatr15", dict(min_gap_atr=1.5)),
    ("gapatr075_disp06", dict(min_gap_atr=0.75, disp_body=0.6)),
    ("gapatr10_disp06", dict(min_gap_atr=1.0, disp_body=0.6)),
    ("gapatr075_trend200", dict(min_gap_atr=0.75, trend="with", ema_len=200)),
    ("gapatr10_trend200", dict(min_gap_atr=1.0, trend="with", ema_len=200)),
    ("gapatr10_disp06_trend200", dict(min_gap_atr=1.0, disp_body=0.6, trend="with", ema_len=200)),
    ("h30_gapatr075", dict(min_gap_atr=0.75, htf_min=30)),
    ("h30_gapatr10", dict(min_gap_atr=1.0, htf_min=30)),
    ("h30_gapatr10_disp06", dict(min_gap_atr=1.0, disp_body=0.6, htf_min=30)),
    ("gapatr10_rr3", dict(min_gap_atr=1.0, rr=3.0)),
    ("gapatr10_rr15", dict(min_gap_atr=1.0, rr=1.5)),
    ("gapatr10_swing", dict(min_gap_atr=1.0, target_mode="htf_swing")),
    ("gapatr10_disp06_swing", dict(min_gap_atr=1.0, disp_body=0.6, target_mode="htf_swing")),
    ("gapatr075_fresh120", dict(min_gap_atr=0.75, max_age_bars=120)),
    ("gapatr10_mss", dict(min_gap_atr=1.0, confirm="mss")),
    ("gapatr10_trend200_swing", dict(min_gap_atr=1.0, trend="with", ema_len=200, target_mode="htf_swing")),
    ("gapatr10_mit_sl", dict(min_gap_atr=1.0, sl_mode="mit")),
]

ROUND4 = [
    ("gapatr09", dict(min_gap_atr=0.9)),
    ("gapatr11", dict(min_gap_atr=1.1)),
    ("gapatr125", dict(min_gap_atr=1.25)),
    ("gapatr10_rr25", dict(min_gap_atr=1.0, rr=2.5)),
    ("gapatr10_rr4", dict(min_gap_atr=1.0, rr=4.0)),
    ("gapatr10_rr3_trend200", dict(min_gap_atr=1.0, rr=3.0, trend="with", ema_len=200)),
    ("gapatr10_rr3_disp06", dict(min_gap_atr=1.0, rr=3.0, disp_body=0.6)),
    ("gapatr10_rr3_mss", dict(min_gap_atr=1.0, rr=3.0, confirm="mss")),
    ("gapatr10_rr3_closeinfvg", dict(min_gap_atr=1.0, rr=3.0, confirm="close_in_fvg")),
    ("gapatr10_rr3_maxrisk30", dict(min_gap_atr=1.0, rr=3.0, max_risk_pts=30.0)),
    ("gapatr10_rr3_maxrisk45", dict(min_gap_atr=1.0, rr=3.0, max_risk_pts=45.0)),
    ("gapatr10_rr3_slmit", dict(min_gap_atr=1.0, rr=3.0, sl_mode="mit")),
    ("gapatr10_rr3_am", dict(min_gap_atr=1.0, rr=3.0, sess_end=11 * 60 + 30)),
    ("gapatr10_rr3_fresh120", dict(min_gap_atr=1.0, rr=3.0, max_age_bars=120)),
    ("gapatr10_rr3_onlylong", dict(min_gap_atr=1.0, rr=3.0, direction="long")),
    ("gapatr10_rr3_onlyshort", dict(min_gap_atr=1.0, rr=3.0, direction="short")),
    ("gapatr125_rr3", dict(min_gap_atr=1.25, rr=3.0)),
    ("gapatr10_rr3_win10", dict(min_gap_atr=1.0, rr=3.0, confirm_win=10)),
    ("gapatr10_rr3_nosession", dict(min_gap_atr=1.0, rr=3.0, sess_start=0, sess_end=24 * 60)),
    ("gapatr10_rr3_depth05", dict(min_gap_atr=1.0, rr=3.0, depth_frac=0.5)),
]

CI = "close_in_fvg"
ROUND5 = [
    ("ci_rr3", dict(min_gap_atr=1.0, rr=3.0, confirm=CI)),
    ("ci_rr3_union", dict(min_gap_atr=1.0, rr=3.0, confirm=CI, htf_min=[15, 60])),
    ("ci_rr3_union_gap075", dict(min_gap_atr=0.75, rr=3.0, confirm=CI, htf_min=[15, 60])),
    ("ci_rr3_trend200", dict(min_gap_atr=1.0, rr=3.0, confirm=CI, trend="with", ema_len=200)),
    ("ci_rr3_disp06", dict(min_gap_atr=1.0, rr=3.0, confirm=CI, disp_body=0.6)),
    ("ci_rr35", dict(min_gap_atr=1.0, rr=3.5, confirm=CI)),
    ("ci_rr25", dict(min_gap_atr=1.0, rr=2.5, confirm=CI)),
    ("ci_rr3_maxrisk45", dict(min_gap_atr=1.0, rr=3.0, confirm=CI, max_risk_pts=45.0)),
    ("ci_rr3_onlylong", dict(min_gap_atr=1.0, rr=3.0, confirm=CI, direction="long")),
    ("ci_rr3_onlyshort", dict(min_gap_atr=1.0, rr=3.0, confirm=CI, direction="short")),
    ("ci_gap09", dict(min_gap_atr=0.9, rr=3.0, confirm=CI)),
    ("ci_gap11", dict(min_gap_atr=1.1, rr=3.0, confirm=CI)),
    ("ci_rr3_hold240", dict(min_gap_atr=1.0, rr=3.0, confirm=CI, max_hold=240)),
    ("ci_rr3_hold60", dict(min_gap_atr=1.0, rr=3.0, confirm=CI, max_hold=60)),
    ("ci_rr3_slmit", dict(min_gap_atr=1.0, rr=3.0, confirm=CI, sl_mode="mit")),
    ("ci_rr3_swing", dict(min_gap_atr=1.0, confirm=CI, target_mode="htf_swing")),
    ("ci_rr3_swing20", dict(min_gap_atr=1.0, confirm=CI, target_mode="htf_swing", swing_lb=20)),
    ("ci_rr3_union_swing", dict(min_gap_atr=1.0, confirm=CI, htf_min=[15, 60], target_mode="htf_swing")),
    ("ci_rr3_h5_gap2", dict(min_gap_atr=2.0, rr=3.0, confirm=CI, htf_min=5)),
    ("ci_rr3_union_trend200", dict(min_gap_atr=1.0, rr=3.0, confirm=CI, htf_min=[15, 60], trend="with", ema_len=200)),
]


def run_variant(cfg: dict) -> dict:
    out = {}
    for name, path in FILES.items():
        d1 = get_1m(path)
        tr = simulate(d1, cfg)
        s = stats(tr, d1["months"], d1.get("total_days"))
        s["prop_025"] = prop_eval(tr, 0.0025)
        s["prop_050"] = prop_eval(tr, 0.005)
        s["prop_075"] = prop_eval(tr, 0.0075)
        out[name] = s
    return out


def rank_key(res: dict) -> float:
    a, b = res["IS_2025_2026"], res["OOS_2022_2024"]
    if a.get("n", 0) < 30 or b.get("n", 0) < 30:
        return -1e9
    if a["avgR"] <= 0 or b["avgR"] <= 0:
        return -1e9
    edge = min(a["avgR"], b["avgR"])
    rmo = min(a["R_per_month"], b["R_per_month"])
    pr = min(a["prop_050"]["pass_rate"], b["prop_050"]["pass_rate"])
    return edge * 100 + rmo * 0.5 + pr * 0.2


def main():
    arg = sys.argv[1] if len(sys.argv) > 1 else "1"
    variants = {"1": ROUND1, "2": ROUND2, "3": ROUND3, "4": ROUND4, "5": ROUND5}.get(arg, ROUND1)
    suffix = arg
    print("=" * 84)
    print(f"Agent M — HTF FVG mitigation -> LTF entry — ROUND {suffix}")
    print("=" * 84)
    results = []
    for tag, over in variants:
        cfg = dict(BASE); cfg.update(over)
        res = run_variant(cfg)
        results.append((rank_key(res), tag, cfg, res))
        a, b = res["IS_2025_2026"], res["OOS_2022_2024"]
        print(f"\n{tag:20s} score={results[-1][0]:7.2f}")
        for nm, s in (("IS ", a), ("OOS", b)):
            if s["n"] == 0:
                print(f"   {nm}: n=0"); continue
            print(f"   {nm}: n={s['n']:5d} t/day={s['trades_per_day']:.2f} win={s['win_pct']:4.1f}% "
                  f"avgR={s['avgR']:+.3f} t={s.get('tstat',0):+.2f} PF={s['PF']:.2f} "
                  f"R/mo={s['R_per_month']:+.1f} | 0.5% pass {s['prop_050']['pass_rate']:4.1f}% "
                  f"dd {s['prop_050']['dd_n']} md {s['prop_050']['median_days']}")

    print("\n" + "=" * 84)
    print("RANKED (positive edge required in BOTH periods)")
    print("=" * 84)
    for sc, tag, cfg, res in sorted(results, key=lambda x: x[0], reverse=True):
        a, b = res["IS_2025_2026"], res["OOS_2022_2024"]
        ok = a.get("avgR", 0) > 0 and b.get("avgR", 0) > 0
        print(f" {sc:8.2f} {tag:20s} avgR[{a.get('avgR')},{b.get('avgR')}] "
              f"Rm[{a.get('R_per_month')},{b.get('R_per_month')}] both+={ok}")

    with open(f"/tmp/opencode/agent_M_grid{suffix}.json", "w") as f:
        json.dump({"variants": [
            {"tag": tag, "config": cfg, "score": sc, "periods": res}
            for sc, tag, cfg, res in sorted(results, key=lambda x: x[0], reverse=True)
        ]}, f, indent=2, default=str)
    print(f"Wrote /tmp/opencode/agent_M_grid{suffix}.json")


if __name__ == "__main__":
    main()
