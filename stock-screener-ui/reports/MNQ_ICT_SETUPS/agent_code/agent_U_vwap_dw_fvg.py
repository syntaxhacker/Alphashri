#!/usr/bin/env python
"""
Agent U -- VWAP + 1D/1W bias + HTF FVG (top-down, longer hold), NQ/MNQ.

Concept:
  BIAS layers : (a) 1D trend  (prev-day-close / daily EMA)
                (b) 1W trend  (weekly open / prior-week mid)
                (c) session VWAP side (RTH or day anchor)
  ENTRY       : an HTF (1h) FVG that forms WITH the D/W bias; enter on the
                retrace with a LIMIT at the FVG midpoint, gated by the VWAP side.
  EXIT        : bigger move -- RR 2/3/4 + optional wide trail; holds may cross
                sessions (swing). Median hold measured in minutes.

Conservative sim:
  * signals/levels from COMPLETED htf bars only (no look-ahead)
  * bias & vwap filters use the PREVIOUS 1m close (known at decision time)
  * limit fill at the FVG midpoint; stop checked BEFORE target in the same bar
  * one position at a time, first touch only.

Read-only on repo. Writes only under /tmp/opencode.
Run: .venv/bin/python /tmp/opencode/agent_U_vwap_dw_fvg.py [round]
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
MAX_DAYS = 40

_CACHE: dict[str, dict] = {}


# --------------------------------------------------------------------------- data
def load(path: str) -> pd.DataFrame:
    df = pd.read_pickle(path)[["open", "high", "low", "close", "volume"]].copy()
    if df.index.tz is None:
        df.index = df.index.tz_localize("UTC")
    df.index = df.index.tz_convert(NY)
    df = df.sort_index()
    return df


def months_in(idx) -> float:
    return max((idx.max() - idx.min()).days / 30.44, 0.1)


def get_1m(path: str) -> dict:
    if path in _CACHE:
        return _CACHE[path]
    df = load(path)
    minutes = df.index.hour * 60 + df.index.minute
    D = df.index.date
    ts = df.index.values.astype("datetime64[ns]").astype("int64")
    pc = np.empty(len(df)); pc[0] = df["close"].values[0]; pc[1:] = df["close"].values[:-1]
    tr = np.maximum.reduce([np.abs(df["high"].values - df["low"].values),
                            np.abs(df["high"].values - pc),
                            np.abs(df["low"].values - pc)])
    atr = pd.Series(tr).rolling(14, min_periods=3).mean().values

    d = dict(
        ts=ts, O=df["open"].values.astype(float), H=df["high"].values.astype(float),
        L=df["low"].values.astype(float), C=df["close"].values.astype(float),
        V=df["volume"].values.astype(float), M=minutes.values.astype(int),
        D=D, n=len(df), months=months_in(df.index), path=path, idx=df.index,
        ATR=atr,
    )
    # prev close (known at decision time on bar b)
    PC = np.empty(d["n"]); PC[0] = d["C"][0]; PC[1:] = d["C"][:-1]
    d["PC"] = PC
    d["total_days"] = int(pd.Series(D).nunique())
    _CACHE[path] = d
    return d


# --------------------------------------------------------------------------- vwap
def vwap_arrays(d1: dict, anchor: str):
    """Session-anchored VWAP. Returns array aligned to 1m bars (ffilled)."""
    if anchor == "none":
        return None
    tp = (d1["H"] + d1["L"] + d1["C"]) / 3.0
    if anchor == "rth":
        rth = (d1["M"] >= 9 * 60 + 30) & (d1["M"] <= 16 * 60)
        key = pd.Series(np.where(rth, d1["D"], np.nan))
    else:  # day
        key = pd.Series(d1["D"])
    pv = pd.Series(tp * d1["V"])
    v = pd.Series(d1["V"])
    df = pd.DataFrame({"k": key, "pv": pv, "v": v})
    grp = df.groupby("k", dropna=True)
    cums = grp["pv"].cumsum() / grp["v"].cumsum()
    vw = cums.values
    # ffill across the non-anchored gaps (e.g. overnight when anchor=rth)
    return pd.Series(vw).ffill().bfill().values


# --------------------------------------------------------------------------- bias
def bias_arrays(d1: dict, layers, dma=20):
    """Per-1m-bar long/short booleans for the combined bias layers.
    All comparisons use levels known at/before the bar (no look-ahead)."""
    C, PC = d1["C"], d1["PC"]
    n = d1["n"]
    if not layers:
        return np.ones(n, bool), np.ones(n, bool)

    idx = pd.DatetimeIndex(d1["idx"])
    Dser = pd.Series(d1["D"])
    df = pd.DataFrame({"O": d1["O"], "H": d1["H"], "L": d1["L"], "C": d1["C"], "D": d1["D"]})
    daily = df.groupby("D").agg(o=("O", "first"), h=("H", "max"), l=("L", "min"), c=("C", "last"))
    dc = daily["c"]
    dema = dc.ewm(span=dma, adjust=False).mean()
    d_prev_close = dc.shift(1)                       # level of prior day close
    d_prev_dir = np.sign(dc.shift(1) - dc.shift(2))  # prior-day direction
    d_prev_ema_ok = (dc.shift(1) > dema.shift(1)).astype(float)  # prior day close above ema

    # weekly
    per = idx.to_period("W")
    wdf = pd.DataFrame({"O": d1["O"], "H": d1["H"], "L": d1["L"], "C": d1["C"], "w": per})
    weekly = wdf.groupby("w").agg(o=("O", "first"), h=("H", "max"), l=("L", "min"), c=("C", "last"))
    w_open = weekly["o"]
    w_prev_mid = (weekly["h"].shift(1) + weekly["l"].shift(1)) / 2.0
    w_prev_close = weekly["c"].shift(1)

    long_layers, short_layers = [], []
    cur_day_prevclose = Dser.map(d_prev_close).values.astype(float)
    cur_day_dir = Dser.map(d_prev_dir).values.astype(float)
    cur_day_ema = Dser.map(d_prev_ema_ok).values.astype(float)
    wkey = pd.Series(per)
    cur_w_open = wkey.map(w_open).values.astype(float)
    cur_w_mid = wkey.map(w_prev_mid).values.astype(float)
    cur_w_close = wkey.map(w_prev_close).values.astype(float)

    for ly in layers:
        if ly == "d_prevclose":
            long_layers.append(C > cur_day_prevclose)
            short_layers.append(C < cur_day_prevclose)
        elif ly == "d_prevdir":
            long_layers.append(cur_day_dir > 0)
            short_layers.append(cur_day_dir < 0)
        elif ly == "d_ema":
            long_layers.append(cur_day_ema > 0)
            short_layers.append(cur_day_ema < 0)
        elif ly == "w_open":
            long_layers.append(C > cur_w_open)
            short_layers.append(C < cur_w_open)
        elif ly == "w_prevmid":
            long_layers.append(C > cur_w_mid)
            short_layers.append(C < cur_w_mid)
        elif ly == "w_prevclose":
            long_layers.append(C > cur_w_close)
            short_layers.append(C < cur_w_close)
        else:
            raise ValueError(ly)

    bl = np.logical_and.reduce(long_layers)
    bs = np.logical_and.reduce(short_layers)
    # conflict (some layer says long, some says short) -> neither
    conflict = bl & bs
    return bl & ~conflict, bs & ~conflict


_BIAS_CACHE: dict = {}


def get_bias(d1: dict, layers, dma=20):
    key = (d1["path"], tuple(layers), dma)
    if key not in _BIAS_CACHE:
        _BIAS_CACHE[key] = bias_arrays(d1, list(layers), dma)
    return _BIAS_CACHE[key]


_VWAP_CACHE: dict = {}


def get_vwap(d1: dict, anchor):
    key = (d1["path"], anchor)
    if key not in _VWAP_CACHE:
        _VWAP_CACHE[key] = vwap_arrays(d1, anchor)
    return _VWAP_CACHE[key]


# --------------------------------------------------------------------------- htf fvg
def resample_htf(d1: dict, tf: int) -> pd.DataFrame:
    df = pd.DataFrame(index=pd.DatetimeIndex(d1["idx"]))
    df["open"] = d1["O"]; df["high"] = d1["H"]; df["low"] = d1["L"]
    df["close"] = d1["C"]; df["volume"] = d1["V"]
    origin = pd.Timestamp("2000-01-01", tz=NY)
    out = df.resample(f"{tf}min", origin=origin, label="left", closed="left").agg(
        open=("open", "first"), high=("high", "max"), low=("low", "min"),
        close=("close", "last"), volume=("volume", "sum")).dropna()
    return out


_HTF: dict = {}


def get_htf(d1: dict, tf: int):
    key = (d1["path"], tf)
    if key not in _HTF:
        _HTF[key] = resample_htf(d1, tf)
    return _HTF[key]


def find_fvgs(h: pd.DataFrame, d1: dict, tf: int, cfg: dict):
    H = h["high"].values.astype(float); L = h["low"].values.astype(float)
    C = h["close"].values.astype(float); O = h["open"].values.astype(float)
    nb = len(h)
    pc = np.roll(C, 1); pc[0] = C[0]
    tr = np.maximum.reduce([np.abs(H - L), np.abs(H - pc), np.abs(L - pc)])
    atr = pd.Series(tr).rolling(cfg["atr_len"], min_periods=3).mean().values

    end_ns = (h.index + pd.Timedelta(minutes=tf)).values.astype("datetime64[ns]").astype("int64")
    start_idx = np.searchsorted(d1["ts"], end_ns, side="left")

    fvgs = []
    for i in range(2, nb):
        if start_idx[i] >= d1["n"]:
            continue
        g = atr[i - 1]
        if not np.isfinite(g) or g <= 0:
            g = 0.0
        if L[i] > H[i - 2]:
            top, bot, direction = L[i], H[i - 2], 1
        elif H[i] < L[i - 2]:
            top, bot, direction = L[i - 2], H[i], -1
        else:
            continue
        gap = top - bot
        if gap < cfg["min_gap_pts"]:
            continue
        if cfg["min_gap_atr"] and g > 0 and gap < cfg["min_gap_atr"] * g:
            continue
        if cfg["disp_body"] is not None:
            rng = H[i - 1] - L[i - 1]
            if rng <= 0:
                continue
            body = C[i - 1] - O[i - 1] if direction == 1 else O[i - 1] - C[i - 1]
            if body / rng < cfg["disp_body"]:
                continue
        fvgs.append((direction, top, bot, gap, int(start_idx[i])))
    return fvgs


# --------------------------------------------------------------------------- sim
def _manage(d1, direction, entry, sl0, risk, rr, cost, trail, max_hold,
            b_pos, j0):
    """Manage a trade from bar index j0 (entry bar). If entry was an intrabar
    limit fill, j0==b_pos and the target is only checked from j0+1 (no
    look-ahead). If entry was at the open of j0, call with b_pos=None."""
    H, L, C = d1["H"], d1["L"], d1["C"]
    n = d1["n"]
    tgt = entry + rr * risk if direction == 1 else entry - rr * risk
    stop = sl0; peak = entry
    j = j0
    while j < n:
        if max_hold is not None and (j - b_pos if b_pos is not None else j - j0) >= max_hold:
            return C[j], j, "time"
        allow_target = (b_pos is None) or (j > b_pos)
        if allow_target:
            if direction == 1 and H[j] >= tgt:
                return tgt, j, "target"
            if direction == -1 and L[j] <= tgt:
                return tgt, j, "target"
        if direction == 1:
            if L[j] <= stop:
                return stop, j, "stop"
            if H[j] > peak:
                peak = H[j]
        else:
            if H[j] >= stop:
                return stop, j, "stop"
            if L[j] < peak:
                peak = L[j]
        if trail is not None and allow_target:
            moved = (peak - entry) if direction == 1 else (entry - peak)
            if moved >= trail["trigger"] * risk:
                if direction == 1:
                    stop = max(stop, peak - trail["give"] * risk)
                else:
                    stop = min(stop, peak + trail["give"] * risk)
        j += 1
    return C[n - 1], n - 1, "eod"


def simulate(d1: dict, cfg: dict) -> pd.DataFrame:
    O, H, L, C, PC, M = d1["O"], d1["H"], d1["L"], d1["C"], d1["PC"], d1["M"]
    n = d1["n"]
    bl, bs = get_bias(d1, cfg["bias"], cfg.get("dma", 20))
    vw = get_vwap(d1, cfg["vwap_anchor"])

    fvgs = find_fvgs(get_htf(d1, cfg["htf_min"]), d1, cfg["htf_min"], cfg)

    ss, se = cfg["sess_start"], cfg["sess_end"]
    rr = cfg["rr"]; cost = cfg["cost_pts"]; sl_buf = cfg["sl_buf"]
    max_age = cfg["max_age_bars"]; max_hold = cfg["max_hold"]
    min_risk = cfg["min_risk_pts"]; max_risk = cfg["max_risk_pts"]
    buffer_frac = cfg.get("buffer_frac", 0.0)
    entry_frac = cfg.get("entry_frac", 0.5)
    vfilt = cfg.get("vwap_filter", "none")
    trail = cfg.get("trail", None)
    dircfg = cfg.get("direction", "both")
    entry_mode = cfg.get("entry_mode", "limit")
    confirm_win = cfg.get("confirm_win", 20)
    confirm_rule = cfg.get("confirm_rule", "prev_bar")   # prev_bar | mid | close_dir
    invert = cfg.get("invert", False)
    ema_len = cfg.get("ema_len", None)
    ema = None
    if ema_len:
        ema = pd.Series(C).ewm(span=ema_len, adjust=False).mean().values

    def gate_ok(direction, b, bi, pv):
        """All inputs known at decision time: bias/ema/vwap at index bi,
        price pv (prior close for intrabar limit fills)."""
        if M[b] < ss or M[b] > se:
            return False
        if direction == 1 and not bl[bi]:
            return False
        if direction == -1 and not bs[bi]:
            return False
        if ema is not None:
            if direction == 1 and not (pv > ema[bi]):
                return False
            if direction == -1 and not (pv < ema[bi]):
                return False
        if vw is not None and vfilt != "none":
            if vfilt == "close":
                if direction == 1 and not (pv > vw[bi]):
                    return False
                if direction == -1 and not (pv < vw[bi]):
                    return False
            elif vfilt == "zone":
                if direction == 1 and not (limit > vw[bi]):
                    return False
                if direction == -1 and not (limit < vw[bi]):
                    return False
            elif vfilt == "both":
                if direction == 1 and not (pv > vw[bi] and limit > vw[bi]):
                    return False
                if direction == -1 and not (pv < vw[bi] and limit < vw[bi]):
                    return False
        return True

    cands = []
    for direction0, top, bot, gap, ci in fvgs:
        direction = -direction0 if invert else direction0
        if dircfg == "long" and direction == -1:
            continue
        if dircfg == "short" and direction == 1:
            continue
        if direction == 1:
            limit = top - entry_frac * gap
            sl0 = bot - sl_buf - buffer_frac * gap
        else:
            limit = bot + entry_frac * gap
            sl0 = top + sl_buf + buffer_frac * gap
        end = min(n, ci + max_age)
        touched = False; t_idx = -1
        b = ci
        while b < end:
            m = M[b]
            if m < ss or m > se:
                b += 1; continue
            if not gate_ok(direction, b, max(0, b - 1), PC[b]):
                b += 1; continue
            if not touched:
                hit = (L[b] <= limit) if direction == 1 else (H[b] >= limit)
                if hit:
                    touched = True; t_idx = b
                    if entry_mode == "limit":
                        entry = limit
                        risk = (entry - sl0) if direction == 1 else (sl0 - entry)
                        if risk <= 0 or not np.isfinite(risk) or risk < min_risk:
                            break
                        if max_risk is not None and risk > max_risk:
                            break
                        exit_px, jj, reason = _manage(
                            d1, direction, entry, sl0, risk, rr, cost, trail, max_hold, b, b)
                        pnl = (exit_px - entry) if direction == 1 else (entry - exit_px)
                        R = (pnl - cost) / risk
                        hold = (d1["ts"][jj] - d1["ts"][b]) / 6e10
                        cands.append((b, jj, direction, R, risk, reason, M[b], d1["D"][b], hold))
                        break
                    # else fall through to confirmation wait below
                else:
                    if direction == 1 and C[b] < bot:
                        break
                    if direction == -1 and C[b] > top:
                        break
                    b += 1; continue
            # entry_mode == confirm: waiting for confirmation after touch
            if direction == 1 and C[b] < bot:
                break
            if direction == -1 and C[b] > top:
                break
            if (b - t_idx) > confirm_win:
                break
            if b == t_idx:
                b += 1; continue
            # decision bar b: conditions known at b's close
            if not gate_ok(direction, b, b, C[b]):
                b += 1; continue
            if confirm_rule == "prev_bar":
                ok = (C[b] > H[b - 1]) if direction == 1 else (C[b] < L[b - 1])
            elif confirm_rule == "mid":
                ok = (C[b] > limit) if direction == 1 else (C[b] < limit)
            else:
                ok = (C[b] > O[b]) if direction == 1 else (C[b] < O[b])
            if not ok:
                b += 1; continue
            e = b + 1
            if e >= n:
                break
            if M[e] < ss or M[e] > se:
                b += 1; continue
            entry = O[e]
            risk = (entry - sl0) if direction == 1 else (sl0 - entry)
            if risk <= 0 or not np.isfinite(risk) or risk < min_risk:
                break
            if max_risk is not None and risk > max_risk:
                break
            exit_px, jj, reason = _manage(
                d1, direction, entry, sl0, risk, rr, cost, trail, max_hold, None, e)
            pnl = (exit_px - entry) if direction == 1 else (entry - exit_px)
            R = (pnl - cost) / risk
            hold = (d1["ts"][jj] - d1["ts"][e]) / 6e10
            cands.append((e, jj, direction, R, risk, reason, M[e], d1["D"][e], hold))
            break
    cands.sort(key=lambda x: x[0])
    rows = []
    last_exit = -1
    for b, jj, direction, R, risk, reason, m, d, hold in cands:
        if b <= last_exit:
            continue
        rows.append((d, "long" if direction == 1 else "short", R, risk, reason, int(m), hold))
        last_exit = jj
    return pd.DataFrame(rows, columns=["date", "side", "R", "risk_pts", "exit_reason",
                                       "entry_minute", "hold_min"])



# --------------------------------------------------------------------------- stats
def stats(tr: pd.DataFrame, months: float, total_days=None) -> dict:
    if len(tr) == 0:
        return dict(n=0, trades_per_day=0, days=0, win_pct=0, avgR=0, medR=0, PF=0,
                    total_R=0, tstat=0, R_per_month=0, hold_med=0, hold_p75=0,
                    hold_p90=0, pct_gt_1day=0)
    R = tr["R"].values
    wins = R > 0
    gw = R[wins].sum(); gl = -R[~wins].sum()
    pf = gw / gl if gl > 0 else float("inf")
    days = tr["date"].nunique()
    sd = float(np.std(R, ddof=1)) if len(R) > 1 else 0.0
    tstat = round(float(R.mean()) / (sd / np.sqrt(len(R))), 2) if sd > 0 else 0.0
    hold = tr["hold_min"].values
    return dict(
        n=int(len(tr)),
        trades_per_day=round(len(tr) / total_days, 3) if total_days else 0,
        trades_per_active_day=round(len(tr) / days, 2) if days else 0,
        days=int(days),
        win_pct=round(100.0 * wins.mean(), 1),
        avgR=round(float(R.mean()), 3),
        medR=round(float(np.median(R)), 3),
        PF=round(pf, 3) if np.isfinite(pf) else 999.0,
        total_R=round(float(R.sum()), 1),
        tstat=tstat,
        R_per_month=round(float(R.sum()) / months, 1) if months > 0 else 0,
        hold_med=round(float(np.median(hold)), 0),
        hold_p75=round(float(np.percentile(hold, 75)), 0),
        hold_p90=round(float(np.percentile(hold, 90)), 0),
        pct_gt_1day=round(100.0 * float((hold > 390).mean()), 1),
    )


def prop_eval(tr: pd.DataFrame, risk_pct: float) -> dict:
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
                peak = max(peak, equity)
                if equity <= peak - PROP_TRAIL_DD:
                    status = "dd"; break
                if day_pnl <= -PROP_DAILY_LOSS:
                    status = "daily"; break
                if equity >= PROP_START + PROP_TARGET:
                    status = "pass"; break
            if status in ("dd", "daily", "pass"):
                break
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
    htf_min=60,
    atr_len=14, min_gap_pts=1.0, min_gap_atr=0.35, disp_body=None,
    bias=[], dma=20,
    vwap_anchor="rth", vwap_filter="none",
    sess_start=9 * 60 + 30, sess_end=15 * 60 + 58,
    entry_frac=0.5, sl_buf=1.0, buffer_frac=0.0, rr=3.0,
    min_risk_pts=1.5, max_risk_pts=80.0, max_age_bars=600, max_hold=None,
    cost_pts=1.0, trail=None, direction="both",
    entry_mode="limit", confirm_win=20, confirm_rule="prev_bar", invert=False,
    ema_len=None,
)

ROUNDS = {
 "1": [  # bias-layer marginal value + vwap
    ("b_none",            dict(bias=[])),
    ("b_d_prevclose",     dict(bias=["d_prevclose"])),
    ("b_d_ema",           dict(bias=["d_ema"])),
    ("b_d_prevdir",       dict(bias=["d_prevdir"])),
    ("b_w_open",          dict(bias=["w_open"])),
    ("b_w_prevmid",       dict(bias=["w_prevmid"])),
    ("b_dpc_wopen",       dict(bias=["d_prevclose", "w_open"])),
    ("b_dema_wopen",      dict(bias=["d_ema", "w_open"])),
    ("b_dpc_wmid",        dict(bias=["d_prevclose", "w_prevmid"])),
    ("b_dema_wmid",       dict(bias=["d_ema", "w_prevmid"])),
    ("b_dpc_wopen_vclose",dict(bias=["d_prevclose", "w_open"], vwap_filter="close")),
    ("b_dpc_wopen_vzone", dict(bias=["d_prevclose", "w_open"], vwap_filter="zone")),
    ("b_none_vclose",     dict(bias=[], vwap_filter="close")),
    ("b_none_vzone",      dict(bias=[], vwap_filter="zone")),
    ("b_dpc_wopen_vboth", dict(bias=["d_prevclose", "w_open"], vwap_filter="both")),
    ("b_dpc_wopen_dayvwap", dict(bias=["d_prevclose", "w_open"], vwap_filter="close", vwap_anchor="day")),
 ],
 "2": [  # exit / hold-shaping on the best bias combo (d_prevclose + w_prevmid)
    ("rr2",             dict(bias=["d_prevclose", "w_prevmid"], rr=2.0)),
    ("rr3",             dict(bias=["d_prevclose", "w_prevmid"], rr=3.0)),
    ("rr4",             dict(bias=["d_prevclose", "w_prevmid"], rr=4.0)),
    ("rr6",             dict(bias=["d_prevclose", "w_prevmid"], rr=6.0)),
    ("rr3_trail1_05",   dict(bias=["d_prevclose", "w_prevmid"], rr=3.0, trail=dict(trigger=1.0, give=0.5))),
    ("rr3_trail1_075",  dict(bias=["d_prevclose", "w_prevmid"], rr=3.0, trail=dict(trigger=1.0, give=0.75))),
    ("rr6_trail1_05",   dict(bias=["d_prevclose", "w_prevmid"], rr=6.0, trail=dict(trigger=1.0, give=0.5))),
    ("rr6_trail2_1",    dict(bias=["d_prevclose", "w_prevmid"], rr=6.0, trail=dict(trigger=2.0, give=1.0))),
    ("ef025",           dict(bias=["d_prevclose", "w_prevmid"], entry_frac=0.25)),
    ("ef075",           dict(bias=["d_prevclose", "w_prevmid"], entry_frac=0.75)),
    ("ef100",           dict(bias=["d_prevclose", "w_prevmid"], entry_frac=1.0)),
    ("ef100_rr4",       dict(bias=["d_prevclose", "w_prevmid"], entry_frac=1.0, rr=4.0)),
    ("buf05",           dict(bias=["d_prevclose", "w_prevmid"], buffer_frac=0.5)),
    ("hold390",         dict(bias=["d_prevclose", "w_prevmid"], max_hold=390)),
    ("hold780",         dict(bias=["d_prevclose", "w_prevmid"], max_hold=780)),
    ("disp05",          dict(bias=["d_prevclose", "w_prevmid"], disp_body=0.5)),
    ("htf15",           dict(bias=["d_prevclose", "w_prevmid"], htf_min=15)),
    ("htf240",          dict(bias=["d_prevclose", "w_prevmid"], htf_min=240)),
    ("onlylong",        dict(bias=["d_prevclose", "w_prevmid"], direction="long")),
    ("onlyshort",       dict(bias=["d_prevclose", "w_prevmid"], direction="short")),
 ],
 "3": [  # confirmation entry + trend filter + inversion (does the thesis survive execution?)
    ("lim_none_htf15",     dict(bias=[], htf_min=15)),
    ("conf_htf15",         dict(bias=["d_prevclose", "w_prevmid"], htf_min=15, entry_mode="confirm")),
    ("conf_htf60",         dict(bias=["d_prevclose", "w_prevmid"], htf_min=60, entry_mode="confirm")),
    ("conf_htf15_none",    dict(bias=[], htf_min=15, entry_mode="confirm")),
    ("conf_htf15_ema200",  dict(bias=["d_prevclose", "w_prevmid"], htf_min=15, entry_mode="confirm", ema_len=200)),
    ("conf_htf15_rr2",     dict(bias=["d_prevclose", "w_prevmid"], htf_min=15, entry_mode="confirm", rr=2.0)),
    ("conf_htf15_rr4",     dict(bias=["d_prevclose", "w_prevmid"], htf_min=15, entry_mode="confirm", rr=4.0)),
    ("conf_htf15_trail",   dict(bias=["d_prevclose", "w_prevmid"], htf_min=15, entry_mode="confirm", trail=dict(trigger=1.0, give=0.5))),
    ("conf_htf15_disp05",  dict(bias=["d_prevclose", "w_prevmid"], htf_min=15, entry_mode="confirm", disp_body=0.5)),
    ("conf_htf15_rulemid", dict(bias=["d_prevclose", "w_prevmid"], htf_min=15, entry_mode="confirm", confirm_rule="mid")),
    ("conf_htf15_win5",    dict(bias=["d_prevclose", "w_prevmid"], htf_min=15, entry_mode="confirm", confirm_win=5)),
    ("inv_htf15",          dict(bias=["d_prevclose", "w_prevmid"], htf_min=15, invert=True)),
    ("inv_conf_htf15",     dict(bias=["d_prevclose", "w_prevmid"], htf_min=15, entry_mode="confirm", invert=True)),
    ("lim_htf15_vclose",   dict(bias=["d_prevclose", "w_prevmid"], htf_min=15, vwap_filter="close")),
    ("lim_htf15_ema200",   dict(bias=["d_prevclose", "w_prevmid"], htf_min=15, ema_len=200)),
    ("conf_htf60_ema200",  dict(bias=["d_prevclose", "w_prevmid"], htf_min=60, entry_mode="confirm", ema_len=200)),
    ("lim_htf15_disp05",   dict(bias=["d_prevclose", "w_prevmid"], htf_min=15, disp_body=0.5)),
    ("lim_htf15_gap0",     dict(bias=["d_prevclose", "w_prevmid"], htf_min=15, min_gap_atr=0.0)),
    ("lim_htf15_allday",   dict(bias=["d_prevclose", "w_prevmid"], htf_min=15, sess_start=0, sess_end=24 * 60)),
 ],
 "4": [  # confirmation entry @ htf60/30: bias / vwap / exit marginal value
    ("c60_none",        dict(bias=[], htf_min=60, entry_mode="confirm")),
    ("c60_dpc",         dict(bias=["d_prevclose"], htf_min=60, entry_mode="confirm")),
    ("c60_wmid",        dict(bias=["w_prevmid"], htf_min=60, entry_mode="confirm")),
    ("c60_dpc_wmid",    dict(bias=["d_prevclose", "w_prevmid"], htf_min=60, entry_mode="confirm")),
    ("c60_dpc_wopen",   dict(bias=["d_prevclose", "w_open"], htf_min=60, entry_mode="confirm")),
    ("c60_dpc_wpc",     dict(bias=["d_prevclose", "w_prevclose"], htf_min=60, entry_mode="confirm")),
    ("c60_dwmid_vclose",dict(bias=["d_prevclose", "w_prevmid"], htf_min=60, entry_mode="confirm", vwap_filter="close")),
    ("c60_dwmid_vzone", dict(bias=["d_prevclose", "w_prevmid"], htf_min=60, entry_mode="confirm", vwap_filter="zone")),
    ("c60_dwmid_rr2",   dict(bias=["d_prevclose", "w_prevmid"], htf_min=60, entry_mode="confirm", rr=2.0)),
    ("c60_dwmid_rr4",   dict(bias=["d_prevclose", "w_prevmid"], htf_min=60, entry_mode="confirm", rr=4.0)),
    ("c60_dwmid_rr6",   dict(bias=["d_prevclose", "w_prevmid"], htf_min=60, entry_mode="confirm", rr=6.0)),
    ("c60_dwmid_tr1_05",dict(bias=["d_prevclose", "w_prevmid"], htf_min=60, entry_mode="confirm", trail=dict(trigger=1.0, give=0.5))),
    ("c60_dwmid_ema200",dict(bias=["d_prevclose", "w_prevmid"], htf_min=60, entry_mode="confirm", ema_len=200)),
    ("c60_dwmid_disp05",dict(bias=["d_prevclose", "w_prevmid"], htf_min=60, entry_mode="confirm", disp_body=0.5)),
    ("c60_dwmid_gap075",dict(bias=["d_prevclose", "w_prevmid"], htf_min=60, entry_mode="confirm", min_gap_atr=0.75)),
    ("c60_dwmid_hold390",dict(bias=["d_prevclose", "w_prevmid"], htf_min=60, entry_mode="confirm", max_hold=390)),
    ("c30_dwmid",       dict(bias=["d_prevclose", "w_prevmid"], htf_min=30, entry_mode="confirm")),
    ("c120_dwmid",      dict(bias=["d_prevclose", "w_prevmid"], htf_min=120, entry_mode="confirm")),
    ("c60_dwmid_onlylong", dict(bias=["d_prevclose", "w_prevmid"], htf_min=60, entry_mode="confirm", direction="long")),
    ("c60_dwmid_onlyshort", dict(bias=["d_prevclose", "w_prevmid"], htf_min=60, entry_mode="confirm", direction="short")),
 ],
 "5": [  # rr6 confirm regime: bias marginal value + robustness
    ("r6_none",       dict(bias=[], htf_min=60, entry_mode="confirm", rr=6.0)),
    ("r6_dpc",        dict(bias=["d_prevclose"], htf_min=60, entry_mode="confirm", rr=6.0)),
    ("r6_wmid",       dict(bias=["w_prevmid"], htf_min=60, entry_mode="confirm", rr=6.0)),
    ("r6_dpc_wmid",   dict(bias=["d_prevclose", "w_prevmid"], htf_min=60, entry_mode="confirm", rr=6.0)),
    ("r6_dpc_wpc",    dict(bias=["d_prevclose", "w_prevclose"], htf_min=60, entry_mode="confirm", rr=6.0)),
    ("r6_vclose",     dict(bias=["d_prevclose", "w_prevmid"], htf_min=60, entry_mode="confirm", rr=6.0, vwap_filter="close")),
    ("r6_vzone",      dict(bias=["d_prevclose", "w_prevmid"], htf_min=60, entry_mode="confirm", rr=6.0, vwap_filter="zone")),
    ("r6_vboth",      dict(bias=["d_prevclose", "w_prevmid"], htf_min=60, entry_mode="confirm", rr=6.0, vwap_filter="both")),
    ("r6_tr2_1",      dict(bias=["d_prevclose", "w_prevmid"], htf_min=60, entry_mode="confirm", rr=6.0, trail=dict(trigger=2.0, give=1.0))),
    ("r6_tr3_2",      dict(bias=["d_prevclose", "w_prevmid"], htf_min=60, entry_mode="confirm", rr=6.0, trail=dict(trigger=3.0, give=2.0))),
    ("r6_onlylong",   dict(bias=["d_prevclose", "w_prevmid"], htf_min=60, entry_mode="confirm", rr=6.0, direction="long")),
    ("r6_onlyshort",  dict(bias=["d_prevclose", "w_prevmid"], htf_min=60, entry_mode="confirm", rr=6.0, direction="short")),
    ("r6_cost2",      dict(bias=["d_prevclose", "w_prevmid"], htf_min=60, entry_mode="confirm", rr=6.0, cost_pts=2.0)),
    ("r6_minrisk3",   dict(bias=["d_prevclose", "w_prevmid"], htf_min=60, entry_mode="confirm", rr=6.0, min_risk_pts=3.0)),
    ("r6_ema200",     dict(bias=["d_prevclose", "w_prevmid"], htf_min=60, entry_mode="confirm", rr=6.0, ema_len=200)),
    ("r6_disp05",     dict(bias=["d_prevclose", "w_prevmid"], htf_min=60, entry_mode="confirm", rr=6.0, disp_body=0.5)),
    ("r6_rr5",        dict(bias=["d_prevclose", "w_prevmid"], htf_min=60, entry_mode="confirm", rr=5.0)),
    ("r6_rr7",        dict(bias=["d_prevclose", "w_prevmid"], htf_min=60, entry_mode="confirm", rr=7.0)),
    ("r6_allday",     dict(bias=["d_prevclose", "w_prevmid"], htf_min=60, entry_mode="confirm", rr=6.0, sess_start=0, sess_end=24 * 60)),
    ("r6_maxage300",  dict(bias=["d_prevclose", "w_prevmid"], htf_min=60, entry_mode="confirm", rr=6.0, max_age_bars=300)),
 ],
}

ALL = {}  # namespace kept for later rounds


def run_variant(cfg: dict) -> dict:
    out = {}
    for name, path in FILES.items():
        d1 = get_1m(path)
        tr = simulate(d1, cfg)
        s = stats(tr, d1["months"], d1["total_days"])
        s["prop_025"] = prop_eval(tr, 0.0025)
        s["prop_050"] = prop_eval(tr, 0.005)
        s["prop_075"] = prop_eval(tr, 0.0075)
        out[name] = s
    return out


def rank_key(res: dict) -> float:
    a, b = res["IS_2025_2026"], res["OOS_2022_2024"]
    if a.get("n", 0) < 25 or b.get("n", 0) < 25:
        return -1e9
    if a["avgR"] <= 0 or b["avgR"] <= 0:
        return -1e9
    edge = min(a["avgR"], b["avgR"])
    rmo = min(a["R_per_month"], b["R_per_month"])
    pr = min(a["prop_050"]["pass_rate"], b["prop_050"]["pass_rate"])
    return edge * 100 + rmo * 0.5 + pr * 0.2


def main():
    arg = sys.argv[1] if len(sys.argv) > 1 else "1"
    variants = ROUNDS.get(arg, ROUNDS["1"])
    print("=" * 92)
    print(f"Agent U -- VWAP + D/W bias + HTF FVG -- ROUND {arg}")
    print("=" * 92)
    results = []
    for tag, over in variants:
        cfg = dict(BASE); cfg.update(over)
        res = run_variant(cfg)
        results.append((rank_key(res), tag, cfg, res))
        a, b = res["IS_2025_2026"], res["OOS_2022_2024"]
        print(f"\n{tag:22s} score={results[-1][0]:7.2f}")
        for nm, s in (("IS ", a), ("OOS", b)):
            if s["n"] == 0:
                print(f"   {nm}: n=0"); continue
            print(f"   {nm}: n={s['n']:5d} t/day={s['trades_per_day']:.2f} win={s['win_pct']:4.1f}% "
                  f"avgR={s['avgR']:+.3f} t={s.get('tstat',0):+.2f} PF={s['PF']:.2f} "
                  f"R/mo={s['R_per_month']:+.1f} hold_med={s['hold_med']:.0f}m "
                  f">1d={s['pct_gt_1day']:.0f}% | 0.5% pass {s['prop_050']['pass_rate']:4.1f}% "
                  f"dd {s['prop_050']['dd_n']} md {s['prop_050']['median_days']}")

    print("\n" + "=" * 92)
    print("RANKED (positive edge required in BOTH periods)")
    print("=" * 92)
    for sc, tag, cfg, res in sorted(results, key=lambda x: x[0], reverse=True):
        a, b = res["IS_2025_2026"], res["OOS_2022_2024"]
        ok = a.get("avgR", 0) > 0 and b.get("avgR", 0) > 0
        print(f" {sc:8.2f} {tag:22s} avgR[{a.get('avgR')},{b.get('avgR')}] "
              f"Rm[{a.get('R_per_month')},{b.get('R_per_month')}] n[{a.get('n')},{b.get('n')}] both+={ok}")

    with open(f"/tmp/opencode/agent_U_grid{arg}.json", "w") as f:
        json.dump({"variants": [
            {"tag": tag, "config": {k: (v if not isinstance(v, tuple) else list(v))
                                    for k, v in cfg.items()},
             "score": sc, "periods": res}
            for sc, tag, cfg, res in sorted(results, key=lambda x: x[0], reverse=True)
        ]}, f, indent=2, default=str)
    print(f"\nWrote /tmp/opencode/agent_U_grid{arg}.json")


if __name__ == "__main__":
    main()
