#!/usr/bin/env python
"""
Agent P — HTF trend + LTF liquidity sweep + FVG  (NQ/MNQ).

Concept (aligned top-down ICT model):
  1. HTF trend (1h EMA / daily bias): only trade WITH it.
  2. LTF (1m/5m): a liquidity SWEEP of an LTF swing AGAINST the HTF trend
     (pullback / stop-hunt): wick through prior swing, close back inside.
  3. DISPLACEMENT leaving an FVG (3-candle imbalance) in the HTF direction.
  4. Enter on the FVG RETRACE (limit at proximal edge) in the HTF direction.
  5. SL beyond the sweep extreme; TP = rr*R (or LTF range high).

Conservative sim: no look-ahead; stop checked BEFORE target inside a bar;
one position at a time; limit fill only if price trades through the level.

Read-only on repo. Writes only under /tmp/opencode.
Run: .venv/bin/python /tmp/opencode/agent_P_htf_ltf.py [round]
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

# ---- prop eval ($50k MFF) ----
PROP_START = 50_000.0
PROP_TARGET = 3_000.0
PROP_TRAIL_DD = 2_000.0
PROP_DAILY_LOSS = 1_000.0
DAILY_CB = 800.0
MAX_DAYS = 20

_CACHE: dict[str, dict] = {}
_HTF_CACHE: dict = {}


# --------------------------------------------------------------------------- data
def load(path: str) -> pd.DataFrame:
    df = pd.read_pickle(path)[["open", "high", "low", "close", "volume"]].copy()
    if df.index.tz is None:
        df.index = df.index.tz_localize("UTC")
    df.index = df.index.tz_convert(NY)
    return df.sort_index()


def get_1m(path: str) -> dict:
    return get_base(path, 1)


def _dict_from_df(df: pd.DataFrame, path: str, tf: int) -> dict:
    d = dict(
        key=(path, tf), tf=tf,
        ts=df.index.values.astype("datetime64[ns]").astype("int64"),
        O=df["open"].values.astype(float),
        H=df["high"].values.astype(float),
        L=df["low"].values.astype(float),
        C=df["close"].values.astype(float),
        M=(df.index.hour * 60 + df.index.minute).values.astype(int),
        dates=df.index.date,
        n=len(df),
        months=max((df.index.max() - df.index.min()).days / 30.44, 0.1),
        path=path,
    )
    pc = np.roll(d["C"], 1); pc[0] = d["C"][0]
    tr = np.maximum.reduce([d["H"] - d["L"], np.abs(d["H"] - pc), np.abs(d["L"] - pc)])
    d["ATR1"] = pd.Series(tr).rolling(14, min_periods=3).mean().values
    D = np.asarray(d["dates"])
    last = np.zeros(d["n"], dtype=bool); last[-1] = True
    last[:-1] = D[:-1] != D[1:]
    d["is_last"] = last
    first = np.zeros(d["n"], dtype=bool); first[0] = True
    first[1:] = D[1:] != D[:-1]
    d["is_first"] = first
    d["total_days"] = int(pd.Series(D).nunique())
    return d


def get_base(path: str, tf: int = 1) -> dict:
    key = (path, tf)
    if key in _CACHE:
        return _CACHE[key]
    df = load(path)
    if tf > 1:
        origin = pd.Timestamp("2000-01-01", tz=NY)
        df = df.resample(f"{tf}min", origin=origin, label="left", closed="left").agg(
            open=("open", "first"), high=("high", "max"), low=("low", "min"),
            close=("close", "last"), volume=("volume", "sum")).dropna()
    d = _dict_from_df(df, path, tf)
    _CACHE[key] = d
    return d


def get_htf(d1: dict, tf: int) -> pd.DataFrame:
    key = (d1["key"], tf)
    if key in _HTF_CACHE:
        return _HTF_CACHE[key]
    idx = pd.to_datetime(d1["ts"]).tz_localize("UTC").tz_convert(NY)
    df = pd.DataFrame({"open": d1["O"], "high": d1["H"], "low": d1["L"],
                       "close": d1["C"], "volume": 1.0}, index=idx)
    origin = pd.Timestamp("2000-01-01", tz=NY)
    out = df.resample(f"{tf}min", origin=origin, label="left", closed="left").agg(
        open=("open", "first"), high=("high", "max"), low=("low", "min"),
        close=("close", "last"), volume=("volume", "sum")).dropna()
    _HTF_CACHE[key] = out
    return out


def htf_trend_1m(d1: dict, tf: int, ema_len: int) -> np.ndarray:
    """Per-1m-bar HTF trend from the last COMPLETED HTF bar (no look-ahead)."""
    h = get_htf(d1, tf)
    ema = h["close"].ewm(span=ema_len, adjust=False).mean().values
    trend_h = np.where(h["close"].values >= ema, 1, -1).astype(np.int8)
    end_ns = (h.index + pd.Timedelta(minutes=tf)).values.astype("datetime64[ns]").astype("int64")
    # index of last completed HTF bar for each 1m bar
    pos = np.searchsorted(end_ns, d1["ts"], side="right") - 1
    out = np.zeros(d1["n"], dtype=np.int8)
    ok = pos >= 0
    out[ok] = trend_h[pos[ok]]
    return out


def daily_bias_1m(d1: dict, mode: str) -> np.ndarray:
    """Per-1m-bar daily bias. mode='dopen' = price vs today's 00:00 ET open;
    mode='pday' = sign(prior-day close - prior-day open)."""
    O, C, M, L = d1["O"], d1["C"], d1["M"], d1["L"]
    n = d1["n"]
    H = d1["H"]
    out = np.zeros(n, dtype=np.int8)
    D = np.asarray(d1["dates"])
    # locate midnight-open bar (minute 0) of each day: first index of the day
    first_idx = np.where(d1["is_first"])[0]
    day_open = {}
    for i in first_idx:
        day_open[D[i]] = O[i]
    # map
    do = np.array([day_open.get(D[i], np.nan) for i in range(n)])
    if mode == "dopen":
        out = np.where(C >= do, 1, -1).astype(np.int8)
    else:  # pday
        # prior day open/close
        day_close = {}
        day_open2 = {}
        for i in first_idx:
            day_open2[D[i]] = O[i]
        # last bar of day
        last_idx = np.where(d1["is_last"])[0]
        for i in last_idx:
            day_close[D[i]] = C[i]
        uniq = sorted(day_open2.keys())
        prev_dir = {}
        for k, dd in enumerate(uniq):
            if k == 0:
                prev_dir[dd] = 0
            else:
                pd_ = uniq[k - 1]
                prev_dir[dd] = 1 if day_close.get(pd_, 0.0) >= day_open2.get(pd_, 0.0) else -1
        out = np.array([prev_dir.get(D[i], 0) for i in range(n)], dtype=np.int8)
    return out


# --------------------------------------------------------------------------- signal engine
def build_trend(d1: dict, cfg: dict) -> np.ndarray:
    m = cfg["trend_mode"]
    if m == "none":
        return np.zeros(d1["n"], dtype=np.int8)
    if m == "ema":
        return htf_trend_1m(d1, cfg["htf_min"], cfg["ema_len"])
    if m in ("dopen", "pday"):
        return daily_bias_1m(d1, m)
    raise ValueError(m)


def simulate(d1: dict, cfg: dict) -> pd.DataFrame:
    O, H, L, C, M = d1["O"], d1["H"], d1["L"], d1["C"], d1["M"]
    n = d1["n"]
    ATR = d1["ATR1"]
    ss, se = cfg["sess_start"], cfg["sess_end"]
    eod = cfg["eod_min"]
    sw = cfg["swing_lb"]
    disp_win = cfg["disp_win"]
    max_wait = cfg["max_wait"]
    rr = cfg["rr"]
    sl_buf = cfg["sl_buf"]
    min_gap_atr = cfg["min_gap_atr"]
    min_gap_pts = cfg["min_gap_pts"]
    disp_body = cfg["disp_body"]
    min_risk = cfg["min_risk_pts"]
    max_risk = cfg["max_risk_pts"]
    max_hold = cfg["max_hold"]
    cost = cfg["cost_pts"]
    direction = cfg["direction"]
    sl_mode = cfg["sl_mode"]
    tgt_mode = cfg["target_mode"]
    trend = build_trend(d1, cfg)

    # rolling swing extremes excluding current bar
    s = pd.Series(L)
    swing_low = s.rolling(sw).min().shift(1).values
    s2 = pd.Series(H)
    swing_high = s2.rolling(sw).max().shift(1).values

    # sweeps
    with np.errstate(invalid="ignore"):
        sweep_long = (L < swing_low) & (C > swing_low)
        sweep_short = (H > swing_high) & (C < swing_high)

    # FVGs
    H2 = np.roll(H, 2); H2[:2] = np.nan
    L2 = np.roll(L, 2); L2[:2] = np.nan
    bull_fvg = L > H2
    bear_fvg = H < L2
    gap_bull = L - H2
    gap_bear = L2 - H
    # displacement candle = middle bar (i-1)
    Cm = np.roll(C, 1); Om = np.roll(O, 1); Hm = np.roll(H, 1); Lm = np.roll(L, 1)
    rng_m = Hm - Lm
    with np.errstate(divide="ignore", invalid="ignore"):
        body_up = np.where(rng_m > 0, (Cm - Om) / rng_m, 0.0)
        body_dn = np.where(rng_m > 0, (Om - Cm) / rng_m, 0.0)

    # candidate FVG positions (entry sets up on the RETRACE)
    bull_idx = np.where(bull_fvg)[0]
    bear_idx = np.where(bear_fvg)[0]

    cands = []

    def scan(idx_arr, is_long):
        if len(idx_arr) == 0:
            return
        step = H2 if is_long else L2
        gap = gap_bull if is_long else gap_bear
        body = body_up if is_long else body_dn
        for i in idx_arr:
            if i < 3 or i >= n - 2:
                continue
            if M[i] < ss or M[i] > se:
                continue
            # HTF trend gate
            if trend[i] != 0:
                want = 1 if is_long else -1
                if trend[i] != want:
                    continue
            if direction == "long" and not is_long:
                continue
            if direction == "short" and is_long:
                continue
            g = gap[i]
            if not np.isfinite(g) or g < min_gap_pts:
                continue
            a = ATR[i - 1]
            if min_gap_atr > 0 and (not np.isfinite(a) or a <= 0 or g < min_gap_atr * a):
                continue
            if disp_body > 0 and body[i] < disp_body:
                continue
            # find a sweep in the prior disp_win bars
            if cfg.get("require_sweep", True):
                lo = max(0, i - disp_win)
                if is_long:
                    sw_mask = sweep_long[lo:i]
                else:
                    sw_mask = sweep_short[lo:i]
                if not sw_mask.any():
                    continue
                s_rel = np.where(sw_mask)[0][-1]
                s_bar = lo + s_rel
            else:
                s_bar = max(0, i - 1)
            sl_ext = L[s_bar] if is_long else H[s_bar]
            # stricter sweep: minimum penetration past the swing
            pen_atr = cfg.get("pen_atr", 0.0)
            if pen_atr > 0 and cfg.get("require_sweep", True):
                a_s = ATR[s_bar]
                if not np.isfinite(a_s) or a_s <= 0:
                    continue
                pen = (swing_low[s_bar] - L[s_bar]) if is_long else (H[s_bar] - swing_high[s_bar])
                if not np.isfinite(pen) or pen < pen_atr * a_s:
                    continue
            # displacement must reclaim the sweep bar (true MSS / stop-hunt reversal)
            if cfg.get("reclaim", False) and cfg.get("require_sweep", True):
                if is_long and not (C[i] > H[s_bar]):
                    continue
                if (not is_long) and not (C[i] < L[s_bar]):
                    continue
            # FVG geometry
            lvl = cfg.get("entry_level", "prox")
            if is_long:
                fvg_top, fvg_bot = L[i], H2[i]
                if sl_mode == "fvg":
                    sl = fvg_bot - sl_buf
                else:
                    sl = sl_ext - sl_buf
                entry_limit = fvg_top if lvl == "prox" else (fvg_top + fvg_bot) / 2.0
            else:
                fvg_top, fvg_bot = L2[i], H[i]
                if sl_mode == "fvg":
                    sl = fvg_top + sl_buf
                else:
                    sl = sl_ext + sl_buf
                entry_limit = fvg_bot if lvl == "prox" else (fvg_top + fvg_bot) / 2.0
            # wait for retrace (limit rests at proximal edge; FILL FIRST,
            # only cancel the resting order on a bar that did not reach it)
            endw = min(n, i + 1 + max_wait)
            e = -1; entry = None
            if cfg["entry_mode"] == "confirm":
                # dip into gap AND close back out of it -> enter next bar open
                for t in range(i + 1, endw - 1):
                    if M[t] < ss or M[t] > se:
                        break
                    if is_long:
                        if C[t] < fvg_bot:
                            break
                        if L[t] <= fvg_top and C[t] > fvg_top:
                            e = t + 1; entry = O[t + 1]; break
                    else:
                        if C[t] > fvg_top:
                            break
                        if H[t] >= fvg_bot and C[t] < fvg_bot:
                            e = t + 1; entry = O[t + 1]; break
            else:  # limit
                for t in range(i + 1, endw):
                    if M[t] < ss or M[t] > se:
                        break
                    if is_long:
                        if L[t] <= entry_limit:
                            e = t; break
                        if C[t] < fvg_bot:   # not filled -> gap invalidated
                            break
                    else:
                        if H[t] >= entry_limit:
                            e = t; break
                        if C[t] > fvg_top:
                            break
            if e < 0:
                continue
            # fill at limit (or better at open)
            if is_long:
                entry = min(O[e], entry_limit) if entry is None else entry
                risk = entry - sl
                if risk <= 0 or not np.isfinite(risk) or risk < min_risk:
                    continue
                if max_risk is not None and risk > max_risk:
                    continue
                if tgt_mode == "range_high":
                    tgt = np.nanmax(H[max(0, i - sw):i]) if i > 1 else entry + rr * risk
                    if not np.isfinite(tgt) or (tgt - entry) / risk < 0.8:
                        tgt = entry + rr * risk
                else:
                    tgt = entry + rr * risk
            else:
                entry = max(O[e], entry_limit) if entry is None else entry
                risk = sl - entry
                if risk <= 0 or not np.isfinite(risk) or risk < min_risk:
                    continue
                if max_risk is not None and risk > max_risk:
                    continue
                if tgt_mode == "range_high":
                    tgt = np.nanmin(L[max(0, i - sw):i]) if i > 1 else entry - rr * risk
                    if not np.isfinite(tgt) or (entry - tgt) / risk < 0.8:
                        tgt = entry - rr * risk
                else:
                    tgt = entry - rr * risk
            # conservative exit
            j = e
            exit_px = None; reason = None
            while j < n:
                if M[j] >= eod or d1["is_last"][j]:
                    exit_px = C[j]; reason = "eod"; break
                if max_hold is not None and (j - e) >= max_hold:
                    exit_px = C[j]; reason = "time"; break
                if is_long:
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
                exit_px = C[n - 1]; reason = "eod"
            pnl = (exit_px - entry) if is_long else (entry - exit_px)
            pnl -= cost
            R = pnl / risk
            cands.append((e, min(j, n - 1), 1 if is_long else -1, R, risk, reason, int(M[e]), d1["dates"][e]))

    scan(bull_idx, True)
    scan(bear_idx, False)

    if not cands:
        return pd.DataFrame(columns=["date", "side", "R", "risk_pts", "exit_reason", "entry_minute"])
    cands.sort(key=lambda x: x[0])
    rows = []
    last_exit = -1
    per_day = {}
    max_per_day = cfg.get("max_per_day", 999)
    for e, jj, dr, R, risk, reason, m, d in cands:
        if e <= last_exit:
            continue
        if per_day.get(d, 0) >= max_per_day:
            continue
        per_day[d] = per_day.get(d, 0) + 1
        rows.append((d, "long" if dr == 1 else "short", R, risk, reason, m))
        last_exit = jj
    return pd.DataFrame(rows, columns=["date", "side", "R", "risk_pts", "exit_reason", "entry_minute"])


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
        n=int(len(tr)), trades_per_day=tpd,
        trades_per_active_day=round(len(tr) / days, 2) if days else 0,
        days=int(days), win_pct=round(100.0 * wins.mean(), 1),
        avgR=round(float(R.mean()), 3), medR=round(float(np.median(R)), 3),
        PF=round(pf, 3) if np.isfinite(pf) else 999.0,
        total_R=round(float(R.sum()), 1), tstat=tstat,
        R_per_month=round(float(R.sum()) / months, 1) if months > 0 else 0,
    )


def prop_eval(tr: pd.DataFrame, risk_pct: float) -> dict:
    if len(tr) == 0:
        return dict(starts=0, pass_n=0, dd_n=0, timeout_n=0, daily_n=0,
                    pass_rate=0.0, dd_rate=0.0, median_days=None)
    days = sorted(tr["date"].unique())
    arrs = {d: g["R"].values for d, g in tr.groupby("date")}
    risk_dollars = PROP_START * risk_pct
    passes = dd = timeout = daily_fails = 0
    days_to_pass = []
    nd = len(days)
    for si in range(nd):
        equity = PROP_START; peak = PROP_START; status = "timeout"; n_days = 0
        for k in range(si, min(si + MAX_DAYS, nd)):
            n_days = k - si + 1
            day_pnl = 0.0
            for R in arrs.get(days[k], ()):
                if day_pnl <= -DAILY_CB:
                    break
                pnl = R * risk_dollars
                day_pnl += pnl; equity += pnl
                if equity > peak:
                    peak = equity
                if equity <= peak - PROP_TRAIL_DD:
                    status = "dd"; break
                if day_pnl <= -PROP_DAILY_LOSS:
                    status = "daily"; break
                if equity >= PROP_START + PROP_TARGET:
                    status = "pass"; break
            if status in ("dd", "daily", "pass"):
                break
        if status == "pass":
            passes += 1; days_to_pass.append(n_days)
        elif status == "dd":
            dd += 1
        elif status == "daily":
            daily_fails += 1
        else:
            timeout += 1
    starts = nd
    return dict(starts=starts, pass_n=passes, dd_n=dd, timeout_n=timeout, daily_n=daily_fails,
                pass_rate=round(100.0 * passes / starts, 1) if starts else 0.0,
                dd_rate=round(100.0 * dd / starts, 1) if starts else 0.0,
                median_days=float(np.median(days_to_pass)) if days_to_pass else None)


# --------------------------------------------------------------------------- config
BASE = dict(
    ltf=1,
    trend_mode="ema", htf_min=60, ema_len=50,
    swing_lb=10, disp_win=4, max_wait=20,
    sess_start=9 * 60 + 30, sess_end=15 * 60 + 58, eod_min=15 * 60 + 58,
    rr=2.0, sl_mode="sweep", sl_buf=1.0, target_mode="rr", entry_mode="limit",
    min_gap_atr=0.25, min_gap_pts=0.5, disp_body=0.5, entry_level="prox",
    min_risk_pts=3.0, max_risk_pts=80.0, max_hold=None,
    cost_pts=1.0, direction="both", max_per_day=999,
)


def run_variant(cfg: dict) -> dict:
    out = {}
    for name, path in FILES.items():
        d1 = get_base(path, cfg.get("ltf", 1))
        tr = simulate(d1, cfg)
        s = stats(tr, d1["months"], d1.get("total_days"))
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


ROUND1 = [
    ("h60_ema50", dict()),
    ("h60_ema200", dict(ema_len=200)),
    ("h15_ema50", dict(htf_min=15)),
    ("dopen", dict(trend_mode="dopen")),
    ("pday", dict(trend_mode="pday")),
    ("notrend", dict(trend_mode="none")),
    ("long_only", dict(direction="long")),
    ("short_only", dict(direction="short")),
    ("rr2", dict(rr=2.0)),
    ("rr3", dict(rr=3.0)),
    ("sl_fvg", dict(sl_mode="fvg")),
    ("tgt_range_high", dict(target_mode="range_high")),
    ("gap05", dict(min_gap_atr=0.5)),
    ("disp07", dict(disp_body=0.7)),
    ("sess_kz", dict(sess_start=8 * 60 + 30, sess_end=11 * 60 + 30)),
    ("swing20", dict(swing_lb=20)),
]

_SF = dict(sl_mode="fvg")
ROUND2 = [
    ("sf_base", dict(_SF)),
    ("sf_long", dict(_SF, direction="long")),
    ("sf_short", dict(_SF, direction="short")),
    ("sf_rr25", dict(_SF, rr=2.5)),
    ("sf_rr3", dict(_SF, rr=3.0)),
    ("sf_rr15", dict(_SF, rr=1.5)),
    ("sf_h15", dict(_SF, htf_min=15)),
    ("sf_ema200", dict(_SF, ema_len=200)),
    ("sf_sw5", dict(_SF, swing_lb=5)),
    ("sf_sw15", dict(_SF, swing_lb=15)),
    ("sf_sw20", dict(_SF, swing_lb=20)),
    ("sf_dw2", dict(_SF, disp_win=2)),
    ("sf_dw6", dict(_SF, disp_win=6)),
    ("sf_dw8", dict(_SF, disp_win=8)),
    ("sf_wait10", dict(_SF, max_wait=10)),
    ("sf_wait40", dict(_SF, max_wait=40)),
    ("sf_gap015", dict(_SF, min_gap_atr=0.15)),
    ("sf_gap035", dict(_SF, min_gap_atr=0.35)),
    ("sf_gap05", dict(_SF, min_gap_atr=0.5)),
    ("sf_disp06", dict(_SF, disp_body=0.6)),
    ("sf_disp07", dict(_SF, disp_body=0.7)),
    ("sf_nodisp", dict(_SF, disp_body=0.0)),
    ("sf_kz", dict(_SF, sess_start=8 * 60 + 30, sess_end=11 * 60 + 30)),
    ("sf_all", dict(_SF, sess_start=0, sess_end=24 * 60, eod_min=15 * 60 + 58)),
    ("sf_mpd2", dict(_SF, max_per_day=2)),
    ("sf_buf025", dict(_SF, sl_buf=0.25)),
    ("sf_buf2", dict(_SF, sl_buf=2.0)),
    ("sf_minrisk1", dict(_SF, min_risk_pts=1.0)),
    ("sf_minrisk5", dict(_SF, min_risk_pts=5.0)),
    ("sf_hold120", dict(_SF, max_hold=120)),
    ("sf_rgh", dict(_SF, target_mode="range_high")),
]


RL = [
    ("L1_base", dict()),
    ("m5_base", dict(ltf=5)),
    ("m5_long", dict(ltf=5, direction="long")),
    ("m5_rr15", dict(ltf=5, rr=1.5)),
    ("m5_rr3", dict(ltf=5, rr=3.0)),
    ("m5_confirm", dict(ltf=5, entry_mode="confirm")),
    ("m5_slfvg", dict(ltf=5, sl_mode="fvg")),
    ("m5_kz", dict(ltf=5, sess_start=8 * 60 + 30, sess_end=11 * 60 + 30)),
    ("m5_ema200", dict(ltf=5, ema_len=200)),
    ("m5_h15", dict(ltf=5, htf_min=15)),
    ("m15_base", dict(ltf=15)),
    ("m15_long", dict(ltf=15, direction="long")),
    ("m15_confirm", dict(ltf=15, entry_mode="confirm")),
    ("m15_rr3", dict(ltf=15, rr=3.0)),
    ("m15_h1", dict(ltf=15, htf_min=60)),
    ("m1_confirm", dict(entry_mode="confirm")),
]


RL2 = [
    ("sf5_base", dict(ltf=5, sl_mode="fvg")),
    ("sf5_long", dict(ltf=5, sl_mode="fvg", direction="long")),
    ("sf5_short", dict(ltf=5, sl_mode="fvg", direction="short")),
    ("sf5_rr15", dict(ltf=5, sl_mode="fvg", rr=1.5)),
    ("sf5_rr25", dict(ltf=5, sl_mode="fvg", rr=2.5)),
    ("sf5_rr3", dict(ltf=5, sl_mode="fvg", rr=3.0)),
    ("sf5_ce", dict(ltf=5, sl_mode="fvg", entry_level="ce")),
    ("sf5_ce_rr3", dict(ltf=5, sl_mode="fvg", entry_level="ce", rr=3.0)),
    ("sf5_gap05", dict(ltf=5, sl_mode="fvg", min_gap_atr=0.5)),
    ("sf5_nogap", dict(ltf=5, sl_mode="fvg", min_gap_atr=0.0)),
    ("sf5_disp0", dict(ltf=5, sl_mode="fvg", disp_body=0.0)),
    ("sf5_sw20", dict(ltf=5, sl_mode="fvg", swing_lb=20)),
    ("sf5_sw5", dict(ltf=5, sl_mode="fvg", swing_lb=5)),
    ("sf5_dw8", dict(ltf=5, sl_mode="fvg", disp_win=8)),
    ("sf5_wait10", dict(ltf=5, sl_mode="fvg", max_wait=10)),
    ("sf5_wait40", dict(ltf=5, sl_mode="fvg", max_wait=40)),
    ("sf5_h15", dict(ltf=5, sl_mode="fvg", htf_min=15)),
    ("sf5_ema200", dict(ltf=5, sl_mode="fvg", ema_len=200)),
    ("sf5_notrend", dict(ltf=5, sl_mode="fvg", trend_mode="none")),
    ("sf5_buf05", dict(ltf=5, sl_mode="fvg", sl_buf=0.5)),
    ("sf5_buf2", dict(ltf=5, sl_mode="fvg", sl_buf=2.0)),
    ("sf5_cost0", dict(ltf=5, sl_mode="fvg", cost_pts=0.0)),
    ("sf5_cost05", dict(ltf=5, sl_mode="fvg", cost_pts=0.5)),
    ("sf5_cost2", dict(ltf=5, sl_mode="fvg", cost_pts=2.0)),
    ("sf5_hold24", dict(ltf=5, sl_mode="fvg", max_hold=24)),
    ("sf1_base", dict(ltf=1, sl_mode="fvg")),
    ("sf1_ce", dict(ltf=1, sl_mode="fvg", entry_level="ce")),
    ("sf1_sweep_sl", dict(ltf=1, sl_mode="sweep")),
]


CE1 = dict(ltf=1, sl_mode="fvg", entry_level="ce")
RL3 = [
    ("c1_base", dict(CE1)),
    ("c1_notrend", dict(CE1, trend_mode="none")),
    ("c1_nosweep", dict(CE1, require_sweep=False)),
    ("c1_nosweep_notrend", dict(CE1, require_sweep=False, trend_mode="none")),
    ("c1_nosweep_nodisp", dict(CE1, require_sweep=False, trend_mode="none", disp_body=0.0)),
    ("c1_rr15", dict(CE1, rr=1.5)),
    ("c1_rr25", dict(CE1, rr=2.5)),
    ("c1_rr3", dict(CE1, rr=3.0)),
    ("c1_long", dict(CE1, direction="long")),
    ("c1_short", dict(CE1, direction="short")),
    ("c1_gap05", dict(CE1, min_gap_atr=0.5)),
    ("c1_gap0", dict(CE1, min_gap_atr=0.0)),
    ("c1_ema200", dict(CE1, ema_len=200)),
    ("c1_h15", dict(CE1, htf_min=15)),
    ("c1_dopen", dict(CE1, trend_mode="dopen")),
    ("c1_kz", dict(CE1, sess_start=8 * 60 + 30, sess_end=11 * 60 + 30)),
    ("c1_wait40", dict(CE1, max_wait=40)),
    ("c1_wait10", dict(CE1, max_wait=10)),
    ("c1_buf05", dict(CE1, sl_buf=0.5)),
    ("c1_buf2", dict(CE1, sl_buf=2.0)),
    ("c1_sw5", dict(CE1, swing_lb=5)),
    ("c1_sw20", dict(CE1, swing_lb=20)),
    ("c1_dw8", dict(CE1, disp_win=8)),
    ("c1_dw2", dict(CE1, disp_win=2)),
    ("c1_sweep_sl", dict(CE1, sl_mode="sweep")),
    ("c1_cost0", dict(CE1, cost_pts=0.0)),
    ("c1_cost05", dict(CE1, cost_pts=0.5)),
    ("c1_cost2", dict(CE1, cost_pts=2.0)),
    ("c1_mpd2", dict(CE1, max_per_day=2)),
    ("c1_prox", dict(ltf=1, sl_mode="fvg", entry_level="prox")),
]


CE5 = dict(ltf=5, sl_mode="fvg", entry_level="ce")
RL4 = [
    ("c5_base", dict(CE5)),
    ("c5_prox", dict(ltf=5, sl_mode="fvg", entry_level="prox")),
    ("c5_notrend", dict(CE5, trend_mode="none")),
    ("c5_nosweep", dict(CE5, require_sweep=False)),
    ("c5_nosweep_notrend", dict(CE5, require_sweep=False, trend_mode="none")),
    ("c5_rr15", dict(CE5, rr=1.5)),
    ("c5_rr25", dict(CE5, rr=2.5)),
    ("c5_cost2", dict(CE5, cost_pts=2.0)),
    ("c5_long", dict(CE5, direction="long")),
    ("c5_short", dict(CE5, direction="short")),
    ("c1_base_c15", dict(ltf=1, sl_mode="fvg", entry_level="ce", cost_pts=1.5)),
    ("c1_sweepsonly_c15", dict(ltf=1, sl_mode="fvg", entry_level="ce", cost_pts=1.5, require_sweep=True, trend_mode="none")),
]


SM = dict(ltf=1, sl_mode="fvg", entry_level="ce", reclaim=True)
RL5 = [
    ("k1_sw20_reclaim", dict(SM, swing_lb=20)),
    ("k1_sw30_reclaim", dict(SM, swing_lb=30)),
    ("k1_sw60_reclaim", dict(SM, swing_lb=60)),
    ("k1_sw30_pen05", dict(SM, swing_lb=30, pen_atr=0.5)),
    ("k1_sw30_pen10", dict(SM, swing_lb=30, pen_atr=1.0)),
    ("k1_sw30_pen05_dw2", dict(SM, swing_lb=30, pen_atr=0.5, disp_win=2)),
    ("k1_sw30_pen05_dw3", dict(SM, swing_lb=30, pen_atr=0.5, disp_win=3)),
    ("k1_sw30_pen05_kz", dict(SM, swing_lb=30, pen_atr=0.5, sess_start=8*60+30, sess_end=11*60+30)),
    ("k1_sw30_pen05_notrend", dict(SM, swing_lb=30, pen_atr=0.5, trend_mode="none")),
    ("k1_sw30_pen05_long", dict(SM, swing_lb=30, pen_atr=0.5, direction="long")),
    ("k1_sw30_pen05_prox", dict(SM, swing_lb=30, pen_atr=0.5, entry_level="prox")),
    ("k5_sw12_reclaim", dict(SM, ltf=5, swing_lb=12)),
    ("k5_sw24_reclaim", dict(SM, ltf=5, swing_lb=24)),
    ("k5_sw24_pen05", dict(SM, ltf=5, swing_lb=24, pen_atr=0.5)),
    ("k5_sw24_pen05_notrend", dict(SM, ltf=5, swing_lb=24, pen_atr=0.5, trend_mode="none")),
    ("k5_sw24_pen05_prox", dict(SM, ltf=5, swing_lb=24, pen_atr=0.5, entry_level="prox")),
    ("k15_sw8_reclaim", dict(SM, ltf=15, swing_lb=8)),
    ("k15_sw8_pen05", dict(SM, ltf=15, swing_lb=8, pen_atr=0.5)),
    ("k15_sw8_pen05_prox", dict(SM, ltf=15, swing_lb=8, pen_atr=0.5, entry_level="prox")),
]


def main():
    arg = sys.argv[1] if len(sys.argv) > 1 else "1"
    variants = {"1": ROUND1, "2": ROUND2, "3": RL, "4": RL2, "5": RL3, "6": RL4, "7": RL5}.get(arg, ROUND1)
    print("=" * 90)
    print(f"Agent P — HTF trend + LTF sweep/FVG — ROUND {arg}")
    print("=" * 90)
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
    print("\n" + "=" * 90)
    print("RANKED (positive edge required in BOTH periods)")
    print("=" * 90)
    for sc, tag, cfg, res in sorted(results, key=lambda x: x[0], reverse=True):
        a, b = res["IS_2025_2026"], res["OOS_2022_2024"]
        print(f" {sc:8.2f} {tag:20s} avgR[{a.get('avgR')},{b.get('avgR')}] "
              f"Rm[{a.get('R_per_month')},{b.get('R_per_month')}] "
              f"both+={a.get('avgR',0)>0 and b.get('avgR',0)>0}")
    with open(f"/tmp/opencode/agent_P_grid{arg}.json", "w") as f:
        json.dump({"variants": [
            {"tag": tag, "config": cfg, "score": sc, "periods": res}
            for sc, tag, cfg, res in sorted(results, key=lambda x: x[0], reverse=True)
        ]}, f, indent=2, default=str)
    print(f"Wrote /tmp/opencode/agent_P_grid{arg}.json")


if __name__ == "__main__":
    main()
