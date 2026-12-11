#!/usr/bin/env python
"""
Agent AB — SMT Divergence (Smart Money Technique) between NQ and ES.

Thesis
------
At a swing point the two highly-correlated indices disagree ("crack in
correlation"): NQ prints a HIGHER high while ES prints a LOWER high (bearish),
or NQ a LOWER low while ES a HIGHER low (bullish).  Require the divergence to
happen at a liquidity sweep (NQ takes a prior swing / PDH-PDL while ES does
not).  Look to reverse NQ.

This module is the shared engine.  `agent_AB_smt.py <round>` runs a variant
grid; `agent_AB_finalize.py` runs the chosen config + sensitivity + verdict.

Read-only on the repo.  Writes only under /tmp/opencode.
"""
from __future__ import annotations

import json
import sys

import numpy as np
import pandas as pd

NY = "America/New_York"

NQ_IS = "/tmp/opencode/duka_nq_1m.pkl"
ES_IS = "/tmp/opencode/duka_ES_1m.pkl"
NQ_OOS = "/tmp/opencode/duka_nq_2022_2024.pkl"
ES_OOS = "/tmp/opencode/duka_ES_2022_2024.pkl"

FILES = {
    "IS_2025_2026": (NQ_IS, ES_IS),
    "OOS_2022_2024": (NQ_OOS, ES_OOS),
}

# ---- prop ($50k MFF Builder) ----
PROP_START = 50_000.0
PROP_TARGET = 3_000.0
PROP_TRAIL_DD = 2_000.0
PROP_DAILY_LOSS = 1_000.0
DAILY_CB = 800.0
MAX_DAYS = 30

_CACHE: dict = {}


# --------------------------------------------------------------------- load
def load(path: str) -> pd.DataFrame:
    df = pd.read_pickle(path)[["open", "high", "low", "close", "volume"]].astype(float)
    if df.index.tz is None:
        df.index = df.index.tz_localize("UTC")
    df.index = df.index.tz_convert(NY)
    df = df.sort_index()
    df = df[~df.index.duplicated(keep="first")]
    return df


def enrich(df: pd.DataFrame) -> pd.DataFrame:
    idx = df.index
    # session: 18:00 ET anchor (one futures trading day)
    sess = (idx - pd.Timedelta(hours=18)).normalize()
    df["sess"] = sess
    d = df.groupby("sess").agg(dh=("high", "max"), dl=("low", "min"))
    d["pdh"] = d["dh"].shift(1)
    d["pdl"] = d["dl"].shift(1)
    df["pdh"] = d["pdh"].reindex(df["sess"]).values
    df["pdl"] = d["pdl"].reindex(df["sess"]).values
    # RTH minutes since 09:30
    hm = idx.hour * 60 + idx.minute
    df["rth"] = (hm >= 9 * 60 + 30) & (hm < 16 * 60)
    return df


def months_in(df: pd.DataFrame) -> float:
    return max((df.index.max() - df.index.min()).days / 30.44, 0.1)


def _confirmed(sh: np.ndarray, vals: np.ndarray, k: int, n: int) -> np.ndarray:
    """Most-recent confirmed swing value as of each bar (swing at s known at s+k)."""
    arr = np.full(n, np.nan)
    s_idx = np.where(sh)[0]
    c_idx = s_idx + k
    ok = c_idx < n
    arr[c_idx[ok]] = vals[s_idx[ok]]
    return pd.Series(arr).ffill().values


def prepare(pair) -> dict:
    key = pair
    if key in _CACHE:
        return _CACHE[key]
    nq_path, es_path = FILES[pair]
    nq = enrich(load(nq_path))
    es = load(es_path)
    idx = nq.index.intersection(es.index)
    nq = nq.loc[idx]
    es = es.loc[idx]
    n = len(nq)
    O = nq["open"].values; H = nq["high"].values
    L = nq["low"].values; C = nq["close"].values
    EOH = es["high"].values; EOL = es["low"].values; EOC = es["close"].values
    # 1m ATR14
    pc = np.roll(C, 1); pc[0] = C[0]
    tr = np.maximum.reduce([np.abs(H - L), np.abs(H - pc), np.abs(L - pc)])
    atr = pd.Series(tr).rolling(14, min_periods=3).mean().values
    pce = np.roll(es["close"].values, 1); pce[0] = es["close"].values[0]
    tre = np.maximum.reduce([np.abs(es["high"].values - es["low"].values),
                             np.abs(es["high"].values - pce),
                             np.abs(es["low"].values - pce)])
    atr_es = pd.Series(tre).rolling(14, min_periods=3).mean().values
    sess = nq["sess"].values
    uniq = np.unique(sess)
    sess_code = np.searchsorted(uniq, sess)
    rth = nq["rth"].values
    # ET minute-of-day
    hm = (nq.index.hour * 60 + nq.index.minute).values
    d = dict(
        O=O, H=H, L=L, C=C, EOH=EOH, EOL=EOL, EOC=EOC, atr=atr, atr_es=atr_es,
        pdh=nq["pdh"].values.astype(float), pdl=nq["pdl"].values.astype(float),
        rth=rth, hm=hm, sess_code=sess_code, n=n, months=months_in(nq),
        total_days=int(len(uniq)), ts=nq.index, path=pair,
    )
    _CACHE[key] = d
    return d


# ------------------------------------------------------------- signal engine
def rolling_corr(d1: dict, win: int) -> np.ndarray:
    c = pd.Series(d1["C"]).diff()
    e = pd.Series(d1["EOC"]).diff()
    return c.rolling(win, min_periods=max(5, win // 3)).corr(e).values


def build_signals(d1: dict, cfg: dict) -> list:
    """Return list of dicts: {i, side, ref, ext, leg_from, atr}."""
    if cfg.get("smt_mode", "sweep") == "swing":
        return _build_swing_smt(d1, cfg)
    return _build_sweep_smt(d1, cfg)


def _fractal_bools(H, L, EOH, EOL, k):
    eps = 1e-9
    mx = pd.Series(H).rolling(2 * k + 1, center=True).max().values
    mn = pd.Series(L).rolling(2 * k + 1, center=True).min().values
    mxE = pd.Series(EOH).rolling(2 * k + 1, center=True).max().values
    mnE = pd.Series(EOL).rolling(2 * k + 1, center=True).min().values
    return (H >= mx - eps, L <= mn + eps, EOH >= mxE - eps, EOL <= mnE + eps)


def _es_arrays(d1, cfg):
    n = d1["n"]
    EOH = d1["EOH"].copy(); EOL = d1["EOL"].copy()
    m = cfg["es_mode"]
    if m in ("shuffle", "shift"):
        rng = np.random.default_rng(cfg.get("seed", 7))
        if m == "shuffle":
            p = rng.permutation(n)
            EOH = EOH[p]; EOL = EOL[p]
        else:
            sh = int(cfg.get("es_shift", 5000))
            EOH = np.roll(EOH, sh); EOL = np.roll(EOL, sh)
    return EOH, EOL


def _build_sweep_smt(d1: dict, cfg: dict) -> list:
    n = d1["n"]; H = d1["H"]; L = d1["L"]
    EOH, EOL = _es_arrays(d1, cfg)
    k = cfg["k"]
    sh_nq, sl_nq, sh_es, sl_es = _fractal_bools(H, L, EOH, EOL, k)

    refH = _confirmed(sh_nq, H, k, n)
    refL = _confirmed(sl_nq, L, k, n)
    refHE = _confirmed(sh_es, EOH, k, n)
    refLE = _confirmed(sl_es, EOL, k, n)
    refH_p = np.roll(refH, 1); refH_p[0] = np.nan
    refL_p = np.roll(refL, 1); refL_p[0] = np.nan
    refHE_p = np.roll(refHE, 1); refHE_p[0] = np.nan
    refLE_p = np.roll(refLE, 1); refLE_p[0] = np.nan

    buf = cfg["sweep_buf"]; pen = cfg["pen_atr"]
    atr = d1["atr"]
    lvlH = refH_p.copy(); lvlL = refL_p.copy()
    if cfg["liq_src"] in ("pd", "both"):
        lvlH = np.where(np.isfinite(d1["pdh"]) &
                        (cfg["liq_src"] == "pd" or d1["pdh"] > lvlH), d1["pdh"], lvlH)
        lvlL = np.where(np.isfinite(d1["pdl"]) &
                        (cfg["liq_src"] == "pd" or d1["pdl"] < lvlL), d1["pdl"], lvlL)

    need = buf + pen * np.where(np.isfinite(atr), atr, 0.0)
    above = np.isfinite(lvlH) & (H > lvlH + need)
    below = np.isfinite(lvlL) & (L < lvlL - need)
    above_prev = np.roll(above, 1); above_prev[0] = False
    below_prev = np.roll(below, 1); below_prev[0] = False
    new_hi = above & ~above_prev
    new_lo = below & ~below_prev

    es_hi_fail = np.isfinite(refHE_p) & (EOH < refHE_p)
    es_lo_fail = np.isfinite(refLE_p) & (EOL > refLE_p)
    if cfg.get("es_div_atr", 0.0) > 0:
        ae = d1["atr_es"]
        m = cfg["es_div_atr"] * np.where(np.isfinite(ae), ae, 0.0)
        es_hi_fail = np.isfinite(refHE_p) & (EOH < refHE_p - m)
        es_lo_fail = np.isfinite(refLE_p) & (EOL > refLE_p + m)
    if cfg["es_mode"] == "none":
        es_hi_fail = np.ones(n, bool); es_lo_fail = np.ones(n, bool)
    elif cfg["es_mode"] == "invert":      # require ES to CONFIRM (no divergence)
        es_hi_fail = np.isfinite(refHE_p) & (EOH >= refHE_p)
        es_lo_fail = np.isfinite(refLE_p) & (EOL <= refLE_p)

    gate = _session_gate(d1, cfg)
    out = []
    for i in np.where(new_hi & es_hi_fail & gate)[0]:
        out.append(dict(i=int(i), side=-1, ref=float(lvlH[i]), ext=float(H[i]),
                        leg_from=int(i), atr=float(atr[i]) if np.isfinite(atr[i]) else 0.0))
    for i in np.where(new_lo & es_lo_fail & gate)[0]:
        out.append(dict(i=int(i), side=1, ref=float(lvlL[i]), ext=float(L[i]),
                        leg_from=int(i), atr=float(atr[i]) if np.isfinite(atr[i]) else 0.0))
    out.sort(key=lambda x: x["i"])
    return out


def _build_swing_smt(d1: dict, cfg: dict) -> list:
    """Classic SMT: at a confirmed NQ swing high (higher than prior NQ swing high),
    the temporally-nearest ES swing high is LOWER than its prior ES swing high."""
    n = d1["n"]; H = d1["H"]; L = d1["L"]; atr = d1["atr"]
    EOH, EOL = _es_arrays(d1, cfg)
    k = cfg["k"]
    sh_nq, sl_nq, sh_es, sl_es = _fractal_bools(H, L, EOH, EOL, k)
    sh_i = np.where(sh_nq)[0]; sl_i = np.where(sl_nq)[0]
    esh_i = np.where(sh_es)[0]; esl_i = np.where(sl_es)[0]
    prox = cfg["swing_prox"]; sbuf = cfg["sweep_buf"]; dbuf = cfg["div_buf"]
    gate = _session_gate(d1, cfg)
    out = []

    def _near(es_idx, s):
        pos = np.searchsorted(es_idx, s)
        best = None
        for idx in (pos - 1, pos):
            if 0 <= idx < len(es_idx):
                e = es_idx[idx]
                if abs(e - s) <= prox and idx > 0:
                    if best is None or abs(e - s) < abs(best[1] - s):
                        best = (idx, e)
        return best

    for t in range(1, len(sh_i)):
        s = sh_i[t]; p = sh_i[t - 1]
        if H[s] <= H[p] + sbuf:
            continue
        b = _near(esh_i, s)
        if b is None:
            continue
        ei, e = b
        pe = esh_i[ei - 1]
        if cfg["es_mode"] == "none":
            pass
        elif EOH[e] >= EOH[pe] - dbuf:
            continue
        c = max(s, e) + k
        if c >= n or not gate[c]:
            continue
        out.append(dict(i=int(c), side=-1, ref=float(H[p]), ext=float(H[s]),
                        leg_from=int(s), atr=float(atr[c]) if np.isfinite(atr[c]) else 0.0))
    for t in range(1, len(sl_i)):
        s = sl_i[t]; p = sl_i[t - 1]
        if L[s] >= L[p] - sbuf:
            continue
        b = _near(esl_i, s)
        if b is None:
            continue
        ei, e = b
        pe = esl_i[ei - 1]
        if cfg["es_mode"] == "none":
            pass
        elif EOL[e] <= EOL[pe] + dbuf:
            continue
        c = max(s, e) + k
        if c >= n or not gate[c]:
            continue
        out.append(dict(i=int(c), side=1, ref=float(L[p]), ext=float(L[s]),
                        leg_from=int(s), atr=float(atr[c]) if np.isfinite(atr[c]) else 0.0))
    out.sort(key=lambda x: x["i"])
    return out


def _session_gate(d1, cfg) -> np.ndarray:
    n = d1["n"]
    sess = cfg["session"]
    if sess == "nyam":
        gate = (d1["hm"] >= 9 * 60 + 30) & (d1["hm"] < 12 * 60)
    elif sess == "rth":
        gate = d1["rth"]
    elif sess == "am2":
        gate = (d1["hm"] >= 8 * 60 + 30) & (d1["hm"] < 11 * 60 + 30)
    else:
        gate = np.ones(n, bool)
    if cfg["corr_min"] is not None:
        corr = rolling_corr(d1, cfg["corr_win"])
        gate = gate & (corr >= cfg["corr_min"])
    return gate


# ------------------------------------------------------------------ entries
def _bear_fvg(d1, j, cfg):
    """bearish FVG at bar j (candles a=j-2,b=j-1,c=j). returns (top,bot) or None."""
    a, b, c = j - 2, j - 1, j
    if a < 0:
        return None
    L = d1["L"]; H = d1["H"]; O = d1["O"]; C = d1["C"]; atr = d1["atr"]
    if L[a] > H[c] + 1e-9:
        top, bot = L[a], H[c]
        if cfg["require_displacement"]:
            body = O[b] - C[b]
            g = atr[b] if np.isfinite(atr[b]) else 0.0
            if g <= 0 or (body / g) < cfg["disp_atr"]:
                return None
        return top, bot
    return None


def _bull_fvg(d1, j, cfg):
    a, b, c = j - 2, j - 1, j
    if a < 0:
        return None
    L = d1["L"]; H = d1["H"]; O = d1["O"]; C = d1["C"]; atr = d1["atr"]
    if H[a] < L[c] - 1e-9:
        top, bot = L[c], H[a]
        if cfg["require_displacement"]:
            body = C[b] - O[b]
            g = atr[b] if np.isfinite(atr[b]) else 0.0
            if g <= 0 or (body / g) < cfg["disp_atr"]:
                return None
        return top, bot
    return None


def _confirm_bar(d1, i, side, cfg):
    """First bar after i that shows reversal confirmation. Returns index or None."""
    O = d1["O"]; C = d1["C"]; H = d1["H"]; L = d1["L"]; atr = d1["atr"]
    n = d1["n"]
    mode = cfg["confirm"]
    if mode == "none":
        return i
    for c in range(i + 1, min(i + 1 + cfg["conf_wait"], n)):
        if mode == "close_back":
            if side == -1:
                if C[c] < O[c] and C[c] < C[i]:
                    return c
            else:
                if C[c] > O[c] and C[c] > C[i]:
                    return c
        elif mode == "disp":
            g = atr[c] if np.isfinite(atr[c]) else 0.0
            if g <= 0:
                continue
            if side == -1 and C[c] < O[c] and (O[c] - C[c]) / g >= cfg["disp_atr"]:
                return c
            if side == 1 and C[c] > O[c] and (C[c] - O[c]) / g >= cfg["disp_atr"]:
                return c
        elif mode == "mss":
            lo = max(0, i - cfg["mss_look"])
            if side == -1 and C[c] < L[lo:c].min():
                return c
            if side == 1 and C[c] > H[lo:c].max():
                return c
    return None


def find_entry(d1, sig, cfg):
    """Return (eb, fill, sl, extreme) or None."""
    i = sig["i"]; side = sig["side"]; n = d1["n"]
    O = d1["O"]; H = d1["H"]; L = d1["L"]
    sl_buf = cfg["sl_buf"]
    lf = sig.get("leg_from", i)

    ci = _confirm_bar(d1, i, side, cfg)
    if ci is None:
        return None

    if side == -1:
        extreme = max(sig["ext"], H[lf:ci + 1].max())
    else:
        extreme = min(sig["ext"], L[lf:ci + 1].min())

    # ---- market: enter at open of the bar after confirmation
    if cfg["entry"] == "market":
        eb = ci + 1
        if eb >= n:
            return None
        fill = O[eb]
        if cfg["sl_mode"] == "atr" and sig["atr"] > 0:
            sl = fill + cfg["atr_mult"] * sig["atr"] if side == -1 else fill - cfg["atr_mult"] * sig["atr"]
        else:
            sl = extreme + sl_buf if side == -1 else extreme - sl_buf
        return eb, fill, sl, extreme

    # ---- limit modes (retrace into the reversal leg)
    mode = cfg["entry"]
    W = cfg["limit_wait"]
    base = ci + 1
    j_end = min(base + W, n - 1)
    found_j = None; limit = None
    leg_need = max(cfg["min_leg"], cfg["min_leg_atr"] * (sig["atr"] if sig["atr"] > 0 else 0.0))
    if side == -1:
        for j in range(base, j_end + 1):
            extreme = max(extreme, H[j])
            if mode == "fvg":
                fv = _bear_fvg(d1, j, cfg)
                if fv is not None:
                    top, bot = fv
                    limit = bot + cfg["fvg_depth"] * (top - bot)
                    found_j = j
                    break
            elif mode == "ce":
                lh = H[lf:j + 1].max(); ll = L[lf:j + 1].min()
                if lh - ll >= leg_need:
                    limit = (lh + ll) / 2.0
                    found_j = j
                    break
        if limit is None:
            return None
        sl = extreme + sl_buf
        if limit >= sl - cfg["min_risk"]:
            return None
        for k in range(found_j + 1, min(found_j + 1 + cfg["limit_hold"], n)):
            if H[k] > extreme + 1e-9:      # sweep extreme reclaimed -> setup dead
                return None
            if H[k] >= limit - 1e-9:
                fill = limit if O[k] <= limit else O[k]
                if fill < sl - cfg["min_risk"]:
                    return k, fill, sl, extreme
                return None
        return None
    else:
        for j in range(base, j_end + 1):
            extreme = min(extreme, L[j])
            if mode == "fvg":
                fv = _bull_fvg(d1, j, cfg)
                if fv is not None:
                    top, bot = fv
                    limit = top - cfg["fvg_depth"] * (top - bot)
                    found_j = j
                    break
            elif mode == "ce":
                lh = H[lf:j + 1].max(); ll = L[lf:j + 1].min()
                if lh - ll >= leg_need:
                    limit = (lh + ll) / 2.0
                    found_j = j
                    break
        if limit is None:
            return None
        sl = extreme - sl_buf
        if limit <= sl + cfg["min_risk"]:
            return None
        for k in range(found_j + 1, min(found_j + 1 + cfg["limit_hold"], n)):
            if L[k] < extreme - 1e-9:
                return None
            if L[k] <= limit + 1e-9:
                fill = limit if O[k] >= limit else O[k]
                if fill > sl + cfg["min_risk"]:
                    return k, fill, sl, extreme
                return None
        return None


# ---------------------------------------------------------------- simulate
def simulate(d1: dict, cfg: dict):
    n = d1["n"]
    H = d1["H"]; L = d1["L"]; C = d1["C"]; O = d1["O"]
    sc = d1["sess_code"]
    sigs = build_signals(d1, cfg)
    cost = cfg["cost_pts"]
    rr = cfg["rr"]; tmode = cfg["target"]
    max_hold = cfg["max_hold"]
    min_risk = cfg["min_risk"]; max_risk = cfg["max_risk"]
    one_per_day = cfg["one_per_day"]

    # most-recent confirmed swing levels (for pool targets)
    k = cfg["k"]
    lvlH = _confirmed(
        d1["H"] >= pd.Series(d1["H"]).rolling(2 * k + 1, center=True).max().values - 1e-9,
        d1["H"], k, n)
    lvlL = _confirmed(
        d1["L"] <= pd.Series(d1["L"]).rolling(2 * k + 1, center=True).min().values + 1e-9,
        d1["L"], k, n)

    trades = []
    next_free = 0
    last_day = None
    dircfg = cfg.get("direction", "both")
    for sg in sigs:
        i = sg["i"]
        if i < next_free:
            continue
        side = sg["side"]
        if dircfg == "long" and side != 1:
            continue
        if dircfg == "short" and side != -1:
            continue
        day = sc[i]
        if one_per_day and day == last_day:
            continue
        ent = find_entry(d1, sg, cfg)
        if ent is None:
            continue
        eb, fill, sl, extreme = ent
        risk = (sl - fill) if side == -1 else (fill - sl)
        if not np.isfinite(risk) or risk < min_risk or risk > max_risk:
            continue
        # target
        if tmode == "rr":
            tp = fill - rr * risk if side == -1 else fill + rr * risk
        else:  # pool: nearest opposing confirmed swing at entry
            if side == -1:
                pool = lvlL[eb - 1] if eb > 0 else np.nan
                if not np.isfinite(pool) or (fill - pool) / risk < cfg["min_rr"]:
                    tp = fill - rr * risk
                else:
                    tp = pool
                    if (fill - tp) / risk > cfg["max_rr"]:
                        tp = fill - cfg["max_rr"] * risk
            else:
                pool = lvlH[eb - 1] if eb > 0 else np.nan
                if not np.isfinite(pool) or (pool - fill) / risk < cfg["min_rr"]:
                    tp = fill + rr * risk
                else:
                    tp = pool
                    if (tp - fill) / risk > cfg["max_rr"]:
                        tp = fill + cfg["max_rr"] * risk
        # ---- walk
        start_sess = sc[eb]
        exit_px = None; reason = None; j = eb
        while j < n:
            if sc[j] != start_sess or (j - eb) >= max_hold:
                exit_px = C[j - 1] if j > eb else C[eb]
                reason = "eod" if sc[j] != start_sess else "time"
                break
            if side == -1:
                if H[j] >= sl:
                    exit_px = sl if j > eb else max(sl, O[j])
                    reason = "stop"; break
                if L[j] <= tp:
                    exit_px = tp; reason = "target"; break
            else:
                if L[j] <= sl:
                    exit_px = sl if j > eb else min(sl, O[j])
                    reason = "stop"; break
                if H[j] >= tp:
                    exit_px = tp; reason = "target"; break
            j += 1
        if exit_px is None:
            exit_px = C[n - 1]; reason = "eod"; j = n - 1
        pnl = (exit_px - fill) if side == 1 else (fill - exit_px)
        pnl -= cost
        R = pnl / risk
        et = d1["ts"][eb]; xt = d1["ts"][min(j, n - 1)]
        hold_m = (xt - et).total_seconds() / 60.0
        trades.append(dict(entry_time=str(et), exit_time=str(xt),
                           entry_ts=int(pd.Timestamp(et).value),
                           date=str(et.date()), close_date=str(xt.date()),
                           side=int(side), R=float(R), risk_pts=float(risk),
                           reason=reason, hold_h=hold_m / 60.0, hold_m=hold_m,
                           entry_min=int(et.hour * 60 + et.minute),
                           fill=float(fill), sl=float(sl), tp=float(tp),
                           extreme=float(extreme)))
        next_free = j + 1
        last_day = day
    return pd.DataFrame(trades)


# ------------------------------------------------------------------ stats
def stats(tr: pd.DataFrame, months: float, total_days: int) -> dict:
    if len(tr) == 0:
        return dict(n=0, trades_per_week=0, trades_per_day=0, win_pct=0, avgR=0, medR=0,
                    PF=0, total_R=0, tstat=0, R_per_month=0, median_hold_h=None,
                    stop_rate=0, target_rate=0, time_rate=0, long_avgR=0, short_avgR=0,
                    halves=dict(h1=dict(n=0, avgR=0), h2=dict(n=0, avgR=0)), by_year={})
    R = tr["R"].values
    wins = R > 0
    gw = R[wins].sum(); gl = -R[~wins].sum()
    pf = gw / gl if gl > 0 else 999.0
    sd = float(np.std(R, ddof=1)) if len(R) > 1 else 0.0
    tstat = round(float(R.mean()) / (sd / np.sqrt(len(R))), 2) if sd > 0 else 0.0
    hold = tr["hold_h"].values

    def _avg(side):
        s = tr[tr["side"] == side]["R"]
        return round(float(s.mean()), 3) if len(s) else 0
    return dict(
        n=int(len(tr)),
        trades_per_week=round(len(tr) / (months * 4.345), 2),
        trades_per_day=round(len(tr) / total_days, 3),
        win_pct=round(100.0 * wins.mean(), 1),
        avgR=round(float(R.mean()), 3),
        medR=round(float(np.median(R)), 3),
        PF=round(pf, 3) if np.isfinite(pf) else 999.0,
        total_R=round(float(R.sum()), 1),
        tstat=tstat,
        R_per_month=round(float(R.sum()) / months, 2),
        median_hold_h=round(float(np.median(hold)), 2),
        stop_rate=round(100.0 * (tr["reason"] == "stop").mean(), 1),
        target_rate=round(100.0 * (tr["reason"] == "target").mean(), 1),
        time_rate=round(100.0 * (tr["reason"] == "eod").mean(), 1),
        long_avgR=_avg(1), short_avgR=_avg(-1),
        halves=_halves(tr), by_year=_by_year(tr),
    )


def _halves(tr: pd.DataFrame) -> dict:
    t = tr.sort_values("entry_ts")
    h = len(t) // 2
    a, b = t.iloc[:h], t.iloc[h:]
    return dict(h1=dict(n=len(a), avgR=round(float(a["R"].mean()), 3) if len(a) else 0),
                h2=dict(n=len(b), avgR=round(float(b["R"].mean()), 3) if len(b) else 0))


def _by_year(tr: pd.DataFrame) -> dict:
    yr = pd.to_datetime(tr["entry_ts"], utc=True).dt.year
    g = tr.groupby(yr)["R"].agg(["count", "mean", "sum"])
    return {int(y): dict(n=int(r["count"]), avgR=round(float(r["mean"]), 3),
                         sumR=round(float(r["sum"]), 2)) for y, r in g.iterrows()}


def prop_eval(tr: pd.DataFrame, risk_pct: float) -> dict:
    if len(tr) == 0:
        return dict(starts=0, pass_rate=0.0, dd_rate=0.0, daily_rate=0.0,
                    timeout_rate=0.0, median_days=None)
    by_day = {d: g["R"].tolist() for d, g in tr.groupby("close_date")}
    days = sorted(by_day.keys())
    risk_dollars = PROP_START * risk_pct
    passes = dd = timeout = daily_fails = 0
    dpass = []
    for si, start in enumerate(days):
        equity = PROP_START; peak = PROP_START; status = "timeout"; nd = 0
        for kk in range(si, min(si + MAX_DAYS, len(days))):
            d = days[kk]; nd = kk - si + 1
            day_pnl = 0.0
            for R in by_day[d]:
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
            passes += 1; dpass.append(nd)
        elif status == "dd":
            dd += 1
        elif status == "daily":
            daily_fails += 1
        else:
            timeout += 1
    starts = len(days)
    return dict(starts=starts, pass_rate=round(100.0 * passes / starts, 1) if starts else 0.0,
                dd_rate=round(100.0 * dd / starts, 1) if starts else 0.0,
                daily_rate=round(100.0 * daily_fails / starts, 1) if starts else 0.0,
                timeout_rate=round(100.0 * timeout / starts, 1) if starts else 0.0,
                median_days=float(np.median(dpass)) if dpass else None)


# ------------------------------------------------------------------ config
BASE = dict(
    k=5,
    liq_src="swing",          # swing | pd | both
    sweep_buf=0.0,
    pen_atr=0.0,
    smt_mode="sweep",         # sweep | swing
    swing_prox=5,
    div_buf=0.0,
    require_displacement=False,
    disp_atr=0.4,
    session="nyam",           # nyam | rth | am2 | all
    corr_min=None,
    corr_win=30,
    es_mode="real",           # real | none | shuffle | shift
    es_shift=5000,
    seed=7,
    confirm="none",           # none | close_back | disp | mss
    conf_wait=15,
    mss_look=10,
    entry="market",           # market | fvg | ce
    fvg_depth=0.0,            # 0 proximal edge, 0.5 midpoint
    min_leg=2.0,
    min_leg_atr=0.0,          # require displacement leg >= this * ATR
    limit_wait=15,
    limit_hold=30,
    sl_mode="ext",            # ext | atr
    atr_mult=1.5,
    rr=2.0,
    target="rr",              # rr | pool
    min_rr=1.5,
    max_rr=6.0,
    sl_buf=1.0,
    min_risk=1.0,
    max_risk=120.0,
    direction="both",         # both | long | short
    one_per_day=True,
    max_hold=240,
    cost_pts=1.0,
)


def run_variant(cfg: dict) -> dict:
    out = {}
    for name in FILES:
        d1 = prepare(name)
        tr = simulate(d1, cfg)
        s = stats(tr, d1["months"], d1["total_days"])
        s["prop_025"] = prop_eval(tr, 0.0025)
        s["prop_050"] = prop_eval(tr, 0.005)
        s["prop_075"] = prop_eval(tr, 0.0075)
        out[name] = s
    return out


def rank_key(res: dict) -> float:
    a, b = res.get("IS_2025_2026"), res.get("OOS_2022_2024")
    if not a or not b or a.get("n", 0) < 15 or b.get("n", 0) < 15:
        return -1e9
    if a["avgR"] <= 0 or b["avgR"] <= 0:
        return -1e9
    return min(a["avgR"], b["avgR"]) * 100 + min(a["R_per_month"], b["R_per_month"]) * 0.5


if __name__ == "__main__":
    # round 1: sanity / signal counts
    base = dict(BASE)
    modes = [
        ("B_market", dict()),
        ("B_fvg", dict(entry="fvg")),
        ("B_ce", dict(entry="ce")),
        ("B_nqonly", dict(es_mode="none")),
    ]
    for tag, over in modes:
        cfg = dict(base); cfg.update(over)
        res = run_variant(cfg)
        a, b = res["IS_2025_2026"], res["OOS_2022_2024"]
        print(f"{tag}: IS n={a['n']} win={a['win_pct']} avgR={a['avgR']} PF={a['PF']} "
              f"Rm={a['R_per_month']} | OOS n={b['n']} win={b['win_pct']} avgR={b['avgR']} "
              f"PF={b['PF']} Rm={b['R_per_month']}")
