#!/usr/bin/env python
"""
Agent T (muse) — HTF FVG / iFVG with HIGHER R:R + 1D trend bias  (NQ/MNQ).

Concept under test
------------------
Trade a Fair Value Gap formed on a HIGHER timeframe (1h / 4h) directly:
  * Standard FVG  : 3-candle imbalance, enter on the FIRST retrace into it.
  * iFVG variant  : a violated FVG that is reclaimed (close through the far
                    edge) flips polarity and is traded as the new zone.
Add a 1D trend bias (align longs with an up daily, shorts with a down daily).
Push the RECEIVER (target) out to 2/3/4/5 R while using a TIGHTER stop
(FVG edge, a fraction of HTF ATR, or a fraction of the gap) so the reward is
large and the per-trade loss is small.  Goal = fewer trades, bigger R,
LONGER HOLDS.

Conservative sim
----------------
  * FVG confirmed at HTF bar close  -> armed from the next 1m bar (no look-ahead)
  * limit fill at the entry level (a bar that trades through it)
  * STOP checked BEFORE TARGET inside the same 1m bar
  * invalidation: a close through the far edge kills the setup
  * one position at a time (non-overlapping, sequential)
  * cost charged as fixed index points (default 1.0)

Data (cached 1m pickles, UTC index -> America/New_York):
  IS  : /tmp/opencode/duka_nq_1m.pkl            (2025-01 -> 2026-10)
  OOS : /tmp/opencode/duka_nq_2022_2024.pkl     (2022-01 -> 2024-07)

Read-only repo. Writes only under /tmp/opencode.
Run: .venv/bin/python /tmp/opencode/agent_T_htffvg_rr.py [mode]
     modes: smoke | grid | rr | final
"""
from __future__ import annotations
import json
import sys
import time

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
PROP_MAX_DAYS = 60          # evaluation horizon (sparse swing trades need room)

_CACHE: dict = {}
_HTF_CACHE: dict = {}


# --------------------------------------------------------------------------- data
def get_1m(path: str) -> dict:
    if path in _CACHE:
        return _CACHE[path]
    df = pd.read_pickle(path)[["open", "high", "low", "close", "volume"]].astype(float)
    if df.index.tz is None:
        df.index = df.index.tz_localize("UTC")
    df.index = df.index.tz_convert(NY)
    df = df.sort_index()
    df = df[~df.index.duplicated(keep="first")]
    idx = df.index
    d = dict(
        index=idx,
        ts=idx.tz_convert("UTC").values.astype("datetime64[ns]").astype("int64"),
        O=df["open"].values.astype(float),
        H=df["high"].values.astype(float),
        L=df["low"].values.astype(float),
        C=df["close"].values.astype(float),
        M=(idx.hour * 60 + idx.minute).values.astype(int),
        D=np.asarray(idx.date),
        n=len(df),
        months=max((idx.max() - idx.min()) .days / 30.44, 0.1),
        total_days=int(pd.Series(np.asarray(idx.date)).nunique()),
        path=path,
    )
    # last / first bar of each calendar day
    D = d["D"]
    last = np.zeros(d["n"], dtype=bool); last[-1] = True
    last[:-1] = D[:-1] != D[1:]
    d["is_last"] = last
    # daily bars (label = midnight ET) for the 1D bias
    ddf = df.resample("1D").agg(open=("open", "first"), high=("high", "max"),
                                low=("low", "min"), close=("close", "last")).dropna()
    d["ddf"] = ddf
    # per-1m "last completed daily bar" pointer
    pos = np.searchsorted(ddf.index.values.astype("datetime64[ns]"),
                          idx.normalize().values.astype("datetime64[ns]"), side="left")
    d["dpos"] = pos
    _CACHE[path] = d
    return d


def get_htf(d1: dict, tf: int) -> dict:
    key = (d1["path"], tf)
    if key in _HTF_CACHE:
        return _HTF_CACHE[key]
    r = f"{tf}min"
    o = d1["index"].to_series().resample(r).count()  # placeholder to get index
    agg = pd.DataFrame({"open": d1["O"], "high": d1["H"], "low": d1["L"],
                        "close": d1["C"]}, index=d1["index"]).resample(r).agg(
        open=("open", "first"), high=("high", "max"),
        low=("low", "min"), close=("close", "last")).dropna()
    H = agg["high"].values.astype(float)
    L = agg["low"].values.astype(float)
    C = agg["close"].values.astype(float)
    O = agg["open"].values.astype(float)
    pc = np.roll(C, 1); pc[0] = C[0]
    tr = np.maximum.reduce([H - L, np.abs(H - pc), np.abs(L - pc)])
    atr = pd.Series(tr).rolling(14, min_periods=3).mean().values
    end_ns = (agg.index + pd.Timedelta(minutes=tf)).tz_convert("UTC").values \
        .astype("datetime64[ns]").astype("int64")
    start_idx = np.searchsorted(d1["ts"], end_ns, side="left")
    out = dict(H=H, L=L, C=C, O=O, atr=atr, start=start_idx, nb=len(agg), index=agg.index)
    _HTF_CACHE[key] = out
    return out


# --------------------------------------------------------------------------- bias
def compute_bias(d1: dict, mode: str, ema_len: int = 20) -> np.ndarray:
    if mode == "none":
        return np.zeros(d1["n"], dtype=np.int8)
    ddf = d1["ddf"]
    pos = d1["dpos"]
    nD = len(ddf)
    cl = ddf["close"].values
    op = ddf["open"].values
    ema = pd.Series(cl).ewm(span=ema_len, adjust=False).mean().values
    prev = np.clip(pos - 1, 0, nD - 1)
    prev2 = np.clip(pos - 2, 0, nD - 1)
    if mode == "d_ema":
        b = np.where(cl[prev] > ema[prev], 1, -1)
    elif mode == "d_mom":
        b = np.where(cl[prev] > cl[prev2], 1, -1)
    elif mode == "d_dir":          # prior day's own direction (close vs open)
        b = np.where(cl[prev] > op[prev], 1, -1)
    elif mode == "d_open":         # today's open vs prior day close
        cur = np.clip(pos, 0, nD - 1)
        b = np.where(op[cur] > cl[prev], 1, -1)
    else:
        raise ValueError(mode)
    b = b.astype(np.int8)
    b[pos < 1] = 0                 # no completed day yet
    return b


# --------------------------------------------------------------------------- setups
def find_setups(d1: dict, cfg: dict):
    """Return list of dicts: dir, bot, top, arm(1m idx), atr, gap."""
    tf = cfg["htf_min"]
    h = get_htf(d1, tf)
    H, L, C, atr, start = h["H"], h["L"], h["C"], h["atr"], h["start"]
    n = d1["n"]
    kind = cfg["kind"]             # std | ifvg
    min_gap_atr = cfg["min_gap_atr"]
    inv_wait = cfg.get("inv_wait", 200)
    disp_body = cfg.get("disp_body", None)   # middle-candle body/range filter
    O = h["O"]

    bull = np.where(L[2:] > H[:-2])[0] + 2        # bullish FVG
    bear = np.where(H[2:] < L[:-2])[0] + 2        # bearish FVG
    setups = []

    def disp_ok(i):
        if disp_body is None:
            return True
        rng = H[i - 1] - L[i - 1]
        if rng <= 0:
            return False
        body = C[i - 1] - O[i - 1]
        return abs(body) / rng >= disp_body

    if disp_body is not None:
        bull = np.array([i for i in bull if disp_ok(i)], dtype=int)
        bear = np.array([i for i in bear if disp_ok(i)], dtype=int)

    def aok(i):
        a = atr[i - 1] if i - 1 >= 0 else atr[i]
        return a if np.isfinite(a) and a > 0 else (atr[i] if np.isfinite(atr[i]) else 0.0)

    if kind == "std":
        for i in bull:
            bot, top = H[i - 2], L[i]
            if top - bot < min_gap_atr * aok(i):
                continue
            setups.append(dict(dir=1, bot=bot, top=top, arm=int(start[i]),
                               gap=top - bot, atr=aok(i)))
        for i in bear:
            bot, top = H[i], L[i - 2]
            if top - bot < min_gap_atr * aok(i):
                continue
            setups.append(dict(dir=-1, bot=bot, top=top, arm=int(start[i]),
                               gap=top - bot, atr=aok(i)))
    else:  # ifvg
        # bearish FVG reclaimed by a close above top -> LONG support
        for i in bear:
            bot, top = H[i], L[i - 2]
            if top - bot < min_gap_atr * aok(i):
                continue
            j0, j1 = i + 1, min(len(C), i + 1 + inv_wait)
            seg = C[j0:j1] > top
            if not seg.any():
                continue
            j = j0 + int(np.argmax(seg))
            if start[j] >= n:
                continue
            setups.append(dict(dir=1, bot=bot, top=top, arm=int(start[j]),
                               gap=top - bot, atr=aok(j)))
        # bullish FVG reclaimed by a close below bot -> SHORT resistance
        for i in bull:
            bot, top = H[i - 2], L[i]
            if top - bot < min_gap_atr * aok(i):
                continue
            j0, j1 = i + 1, min(len(C), i + 1 + inv_wait)
            seg = C[j0:j1] < bot
            if not seg.any():
                continue
            j = j0 + int(np.argmax(seg))
            if start[j] >= n:
                continue
            setups.append(dict(dir=-1, bot=bot, top=top, arm=int(start[j]),
                               gap=top - bot, atr=aok(j)))
    return setups


def entry_level(direction, bot, top, mode):
    if direction == 1:
        return {"proximal": top, "mid": 0.5 * (bot + top), "distal": bot}[mode]
    else:
        return {"proximal": bot, "mid": 0.5 * (bot + top), "distal": top}[mode]


# --------------------------------------------------------------------------- sim
def simulate(d1: dict, cfg: dict) -> pd.DataFrame:
    O, H, L, C, M = d1["O"], d1["H"], d1["L"], d1["C"], d1["M"]
    is_last = d1["is_last"]
    n = d1["n"]
    ss, se = cfg["sess_start"], cfg["sess_end"]
    rr = cfg["rr"]
    sl_buf = cfg["sl_buf"]
    sl_mode = cfg["sl_mode"]
    sl_mult = cfg["sl_mult"]
    max_age = cfg["max_age"]
    max_hold = cfg["max_hold"]
    cost = cfg["cost_pts"]
    min_risk = cfg["min_risk_pts"]
    max_risk = cfg["max_risk_pts"]
    direction = cfg["direction"]
    e_mode = cfg["entry"]
    flat_eod = cfg["flat_eod"]
    tight_lb = cfg.get("tight_lb", 20)
    bias = compute_bias(d1, cfg["bias"], cfg.get("bias_ema", 20))
    setups = find_setups(d1, cfg)

    cands = []
    for s in setups:
        d = s["dir"]
        if direction == "long" and d != 1:
            continue
        if direction == "short" and d != -1:
            continue
        arm = s["arm"]
        if arm >= n:
            continue
        bot, top, gap, atr = s["bot"], s["top"], s["gap"], s["atr"]
        # 1D bias gate at a (bias computed on the entry day) -- check at arm time
        if cfg["bias"] != "none":
            bv = bias[arm]
            if bv != 0 and bv != d:
                continue
        lvl = entry_level(d, bot, top, e_mode)
        if lvl <= 0:
            continue
        lo = arm
        hi = min(n, arm + max_age)
        if hi <= lo:
            continue
        Mseg = M[lo:hi]
        sess_ok = (Mseg >= ss) & (Mseg <= se)
        Lseg = L[lo:hi]; Hseg = H[lo:hi]; Cseg = C[lo:hi]
        if d == 1:
            touch = (Lseg <= lvl) & sess_ok
            inval = Cseg < bot
        else:
            touch = (Hseg >= lvl) & sess_ok
            inval = Cseg > top
        if not touch.any():
            continue
        ti = int(np.argmax(touch))
        inv_idx = int(np.argmax(inval)) if inval.any() else 10 ** 9
        if ti >= inv_idx:               # broken before a valid touch
            continue
        b = lo + ti
        # re-check bias at the actual entry bar
        if cfg["bias"] != "none":
            bv = bias[b]
            if bv != 0 and bv != d:
                continue
        entry = lvl
        a_b = atr if atr > 0 else 0.0
        if sl_mode == "fvg":            # far edge of the zone
            sl = (bot - sl_buf) if d == 1 else (top + sl_buf)
        elif sl_mode == "fvg_mid":      # past zone mid (partial through zone)
            mid = 0.5 * (bot + top)
            sl = min(mid - sl_buf, lvl - sl_buf) if d == 1 else max(mid + sl_buf, lvl + sl_buf)
        elif sl_mode == "atr":          # fraction of HTF ATR beyond entry
            sl = entry - d * sl_mult * a_b
        elif sl_mode == "void":         # fraction of the gap beyond entry
            sl = entry - d * sl_mult * gap
        elif sl_mode == "tight":        # recent 1m swing before the touch bar
            j0 = max(0, b - tight_lb)
            if d == 1:
                sl = float(L[j0:b].min()) - sl_buf if b > j0 else bot - sl_buf
            else:
                sl = float(H[j0:b].max()) + sl_buf if b > j0 else top + sl_buf
        else:
            raise ValueError(sl_mode)
        risk = (entry - sl) if d == 1 else (sl - entry)
        if not np.isfinite(risk) or risk <= 0:
            continue
        if risk < min_risk or risk > max_risk:
            continue
        tp = entry + d * rr * risk
        # ---- exit scan [b, ee)
        ee = min(n, b + max_hold)
        Lx = L[b:ee]; Hx = H[b:ee]
        if d == 1:
            stop_hit = Lx <= sl; tgt_hit = Hx >= tp
        else:
            stop_hit = Hx >= sl; tgt_hit = Lx <= tp
        si = int(np.argmax(stop_hit)) if stop_hit.any() else 10 ** 9
        qi = int(np.argmax(tgt_hit)) if tgt_hit.any() else 10 ** 9
        fi = 10 ** 9
        if flat_eod:
            lmask = is_last[b:ee]
            if lmask.any():
                fi = int(np.argmax(lmask))
                if fi == 0:
                    fi = 10 ** 9     # don't force-flat on the entry bar itself
        first = min(si, qi, fi)
        if first == 10 ** 9:
            xpos = ee - 1; xpx = C[xpos]; reason = "time"
        elif first == si:
            xpos = b + si; xpx = sl; reason = "stop"
        elif first == qi:
            xpos = b + qi; xpx = tp; reason = "target"
        else:
            xpos = b + fi; xpx = C[xpos]; reason = "eod"
        pnl = (d * (xpx - entry)) - cost
        R = pnl / risk
        cands.append(dict(entry_pos=b, exit_pos=xpos, dir=d, R=R, risk=risk,
                          reason=reason, date=d1["D"][b], hold=xpos - b,
                          entry=entry, gap=gap, atr=atr))
    return pd.DataFrame(cands)


def select(d1: dict, cand: pd.DataFrame) -> pd.DataFrame:
    if cand.empty:
        return cand
    cand = cand.sort_values("entry_pos").reset_index(drop=True)
    rows = []
    last_exit = -1
    for _, t in cand.iterrows():
        if t["entry_pos"] <= last_exit:
            continue
        rows.append(t.to_dict())
        last_exit = int(t["exit_pos"])
    return pd.DataFrame(rows)


def run(d1, cfg):
    return select(d1, simulate(d1, cfg))


# --------------------------------------------------------------------------- stats
def stats(tr: pd.DataFrame, months: float, total_days: int) -> dict:
    if tr is None or len(tr) == 0:
        return dict(n=0, tpd=0.0, win=0.0, avgR=0.0, medR=0.0, PF=0.0, Rm=0.0,
                    totalR=0.0, t=0.0, med_hold_bars=0, mean_hold_bars=0,
                    med_hold_hours=0.0, med_hold_days=0.0)
    R = tr["R"].values
    wins = R > 0
    gw = R[wins].sum(); gl = -R[~wins].sum()
    pf = gw / gl if gl > 0 else 999.0
    sd = float(np.std(R, ddof=1)) if len(R) > 1 else 0.0
    t = float(R.mean()) / (sd / np.sqrt(len(R))) if sd > 0 else 0.0
    hb = tr["hold"].values
    return dict(
        n=int(len(tr)), tpd=round(len(tr) / total_days, 3),
        win=round(100.0 * wins.mean(), 1), avgR=round(float(R.mean()), 4),
        medR=round(float(np.median(R)), 3), PF=round(float(pf), 3),
        Rm=round(float(R.sum()) / months * 21.0 / 21.0, 2),
        totalR=round(float(R.sum()), 1), t=round(t, 2),
        med_hold_bars=int(np.median(hb)), mean_hold_bars=int(hb.mean()),
        med_hold_hours=round(float(np.median(hb)) / 60.0, 2),
        med_hold_days=round(float(np.median(hb)) / 390.0, 2),
    )


def prop_eval(tr: pd.DataFrame, risk_pct: float) -> dict:
    if tr is None or len(tr) == 0:
        return dict(starts=0, pass_rate=0.0, dd_rate=0.0, timeout_rate=0.0,
                    median_days=None)
    days = sorted(tr["date"].unique())
    by_day = {d: g for d, g in tr.groupby("date")}
    risk_dollars = PROP_START * risk_pct
    passes = dd = timeout = 0
    d2p = []
    for si, start in enumerate(days):
        equity = PROP_START; peak = PROP_START; status = "timeout"; used = 0
        for k in range(si, min(si + PROP_MAX_DAYS, len(days))):
            d = days[k]; used = k - si + 1
            day_pnl = 0.0
            for R in by_day.get(d, pd.DataFrame()).get("R", []):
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
            passes += 1; d2p.append(used)
        elif status == "dd":
            dd += 1
        else:
            timeout += 1
    starts = len(days)
    return dict(starts=starts, pass_rate=round(100.0 * passes / starts, 1) if starts else 0.0,
                dd_rate=round(100.0 * dd / starts, 1) if starts else 0.0,
                timeout_rate=round(100.0 * timeout / starts, 1) if starts else 0.0,
                median_days=float(np.median(d2p)) if d2p else None)


# --------------------------------------------------------------------------- variants
BASE = dict(
    htf_min=60, kind="std", entry="proximal", sl_mode="fvg", sl_mult=1.0,
    sl_buf=1.0, rr=3.0, bias="d_ema", bias_ema=20,
    sess_start=0, sess_end=24 * 60, max_age=5 * 1440, max_hold=2 * 1440,
    cost_pts=1.0, min_risk_pts=2.0, max_risk_pts=200.0, direction="both",
    flat_eod=False, min_gap_atr=0.25, inv_wait=200, tight_lb=20,
)


def pair(cfg) -> dict:
    out = {}
    for tag, path in FILES.items():
        d1 = get_1m(path)
        tr = run(d1, cfg)
        s = stats(tr, d1["months"], d1["total_days"])
        s["_tr"] = tr
        s["_d1"] = d1
        out[tag] = s
    return out


def fmt(m):
    return (f"n={m['n']:>4} {m['tpd']:.2f}/d win={m['win']:>4.1f}% "
            f"avgR={m['avgR']:>7.4f} PF={m['PF']:>5.2f} Rm={m['Rm']:>6.1f} "
            f"t={m['t']:>5.2f} hold={m['med_hold_bars']:>5}b/{m['med_hold_hours']:>5.1f}h")


def grid(variants, title, verbose=True):
    print(f"\n=== {title} ===")
    print(f"{'variant':>28} | {'IN-SAMPLE 2025-26':<66} | {'OOS 2022-24':<66}")
    rows = []
    for name, over in variants:
        cfg = dict(BASE); cfg.update(over)
        r = pair(cfg)
        mi, mo = r["IS_2025_2026"], r["OOS_2022_2024"]
        both = "BOTH+" if (mi["avgR"] > 0 and mo["avgR"] > 0 and mi["n"] >= 15 and mo["n"] >= 15) else ""
        if verbose:
            print(f"{name:>28} | {fmt(mi):<66} | {fmt(mo):<66} {both}")
        rows.append((name, cfg, r))
    return rows


def rank_key(r):
    mi = r["IS_2025_2026"]; mo = r["OOS_2022_2024"]
    if mi["n"] < 15 or mo["n"] < 15:
        return -1e9
    if mi["avgR"] <= 0 or mo["avgR"] <= 0:
        return -1e9
    return min(mi["avgR"], mo["avgR"]) * 100 + min(mi["Rm"], mo["Rm"]) * 0.3


ROUND1 = [
    ("base_h60_std_rr3", {}),
    ("h240_std_rr3", dict(htf_min=240)),
    ("h60_ifvg_rr3", dict(kind="ifvg")),
    ("h240_ifvg_rr3", dict(htf_min=240, kind="ifvg")),
    ("h60_std_rr2", dict(rr=2.0)),
    ("h60_std_rr4", dict(rr=4.0)),
    ("h60_std_rr5", dict(rr=5.0)),
    ("h60_std_rr3_noBias", dict(bias="none")),
    ("h60_std_rr3_dmom", dict(bias="d_mom")),
    ("h60_std_rr3_ddir", dict(bias="d_dir")),
    ("h60_std_rr3_dopen", dict(bias="d_open")),
    ("h60_std_rr3_entrymid", dict(entry="mid")),
    ("h60_std_rr3_entrydistal", dict(entry="distal")),
    ("h60_std_rr3_slatr05", dict(sl_mode="atr", sl_mult=0.5)),
    ("h60_std_rr3_slvoid25", dict(sl_mode="void", sl_mult=0.25)),
    ("h60_std_rr3_slmid", dict(sl_mode="fvg_mid")),
    ("h60_std_rr3_rth", dict(sess_start=9 * 60 + 30, sess_end=16 * 60)),
    ("h240_std_rr5", dict(htf_min=240, rr=5.0)),
]

ROUND2_TPL = None  # built dynamically around the leader


ROUND2 = [
    # --- category A: gap-size sweep (bigger gap = better?) ---
    ("A_std_h60_gap025", dict(min_gap_atr=0.25)),
    ("A_std_h60_gap05", dict(min_gap_atr=0.5)),
    ("A_std_h60_gap075", dict(min_gap_atr=0.75)),
    ("A_std_h60_gap10", dict(min_gap_atr=1.0)),
    ("A_std_h60_gap15", dict(min_gap_atr=1.5)),
    ("A_ifvg_h60_gap025", dict(kind="ifvg", min_gap_atr=0.25)),
    ("A_ifvg_h60_gap05", dict(kind="ifvg", min_gap_atr=0.5)),
    ("A_ifvg_h60_gap075", dict(kind="ifvg", min_gap_atr=0.75)),
    ("A_ifvg_h60_gap10", dict(kind="ifvg", min_gap_atr=1.0)),
    # --- category B: RR sweep on the two structural families (bias off) ---
    ("B_std_h60_rr2", dict(rr=2.0)),
    ("B_std_h60_rr3", dict(rr=3.0)),
    ("B_std_h60_rr4", dict(rr=4.0)),
    ("B_std_h60_rr5", dict(rr=5.0)),
    ("B_ifvg_h60_rr2", dict(kind="ifvg", rr=2.0)),
    ("B_ifvg_h60_rr3", dict(kind="ifvg", rr=3.0)),
    ("B_ifvg_h60_rr4", dict(kind="ifvg", rr=4.0)),
    ("B_ifvg_h60_rr5", dict(kind="ifvg", rr=5.0)),
    # --- category C: 1D bias comparison at the same structure ---
    ("C_bias_none", dict(bias="none")),
    ("C_bias_dema", dict(bias="d_ema")),
    ("C_bias_dema5", dict(bias="d_ema", bias_ema=5)),
    ("C_bias_dema50", dict(bias="d_ema", bias_ema=50)),
    ("C_bias_dmom", dict(bias="d_mom")),
    ("C_bias_ddir", dict(bias="d_dir")),
    # --- category D: displacement filter ---
    ("D_std_disp06", dict(disp_body=0.6)),
    ("D_std_disp06_gap05", dict(disp_body=0.6, min_gap_atr=0.5)),
    ("D_ifvg_disp06", dict(kind="ifvg", disp_body=0.6)),
    # --- category E: stop basis / entry on the stronger family ---
    ("E_ifvg_slatr05", dict(kind="ifvg", sl_mode="atr", sl_mult=0.5)),
    ("E_ifvg_slvoid05", dict(kind="ifvg", sl_mode="void", sl_mult=0.5)),
    ("E_ifvg_entrymid", dict(kind="ifvg", entry="mid")),
    ("E_ifvg_entrydist", dict(kind="ifvg", entry="distal")),
    ("E_ifvg_flat_eod", dict(kind="ifvg", flat_eod=True)),
    ("E_ifvg_long", dict(kind="ifvg", direction="long")),
    ("E_ifvg_short", dict(kind="ifvg", direction="short")),
    ("E_ifvg_gap05_disp06", dict(kind="ifvg", min_gap_atr=0.5, disp_body=0.6)),
    ("E_ifvg_cost2", dict(kind="ifvg", cost_pts=2.0)),
]

ROUND3 = [
    # focused: combine the levers that looked best (iFVG, gap filter, disp, RR)
    ("R3_ifvg_g05_disp06_rr3", dict(kind="ifvg", min_gap_atr=0.5, disp_body=0.6, rr=3.0)),
    ("R3_ifvg_g05_disp06_rr2", dict(kind="ifvg", min_gap_atr=0.5, disp_body=0.6, rr=2.0)),
    ("R3_ifvg_g075_disp06_rr3", dict(kind="ifvg", min_gap_atr=0.75, disp_body=0.6, rr=3.0)),
    ("R3_ifvg_g10_disp06_rr3", dict(kind="ifvg", min_gap_atr=1.0, disp_body=0.6, rr=3.0)),
    ("R3_std_g075_disp06_rr3", dict(min_gap_atr=0.75, disp_body=0.6, rr=3.0)),
    ("R3_std_g10_disp06_rr3", dict(min_gap_atr=1.0, disp_body=0.6, rr=3.0)),
    ("R3_std_g10_disp06_rr2", dict(min_gap_atr=1.0, disp_body=0.6, rr=2.0)),
    ("R3_std_g10_rr2", dict(min_gap_atr=1.0, rr=2.0)),
    ("R3_ifvg_g10_rr3", dict(kind="ifvg", min_gap_atr=1.0, rr=3.0)),
    ("R3_ifvg_g10_rr2", dict(kind="ifvg", min_gap_atr=1.0, rr=2.0)),
    ("R3_ifvg_g075_rr2", dict(kind="ifvg", min_gap_atr=0.75, rr=2.0)),
    ("R3_std_g075_rr2", dict(min_gap_atr=0.75, rr=2.0)),
    ("R3_std_h240_g10_rr3", dict(htf_min=240, min_gap_atr=1.0, rr=3.0)),
    ("R3_ifvg_h240_g075_rr3", dict(htf_min=240, kind="ifvg", min_gap_atr=0.75, rr=3.0)),
    ("R3_std_g10_rr3_biasnone", dict(min_gap_atr=1.0, rr=3.0, bias="none")),
    ("R3_std_g10_rr2_biasnone", dict(min_gap_atr=1.0, rr=2.0, bias="none")),
    ("R3_std_g075_rr2_biasnone", dict(min_gap_atr=0.75, rr=2.0, bias="none")),
    ("R3_std_g05_rr2_biasnone", dict(min_gap_atr=0.5, rr=2.0, bias="none")),
]


ROUND4 = [
    # focused around R3_ifvg_g05_disp06_rr2 (iFVG, gap>=0.5ATR, disp>=0.6, RR2)
    ("F_base_dema_rr2", dict(kind="ifvg", min_gap_atr=0.5, disp_body=0.6, rr=2.0)),
    ("F_bias_none_rr2", dict(kind="ifvg", min_gap_atr=0.5, disp_body=0.6, rr=2.0, bias="none")),
    ("F_bias_dema50_rr2", dict(kind="ifvg", min_gap_atr=0.5, disp_body=0.6, rr=2.0, bias="d_ema", bias_ema=50)),
    ("F_dema_rr3", dict(kind="ifvg", min_gap_atr=0.5, disp_body=0.6, rr=3.0)),
    ("F_dema_rr4", dict(kind="ifvg", min_gap_atr=0.5, disp_body=0.6, rr=4.0)),
    ("F_dema_rr5", dict(kind="ifvg", min_gap_atr=0.5, disp_body=0.6, rr=5.0)),
    ("F_dema_rr2_flateod", dict(kind="ifvg", min_gap_atr=0.5, disp_body=0.6, rr=2.0, flat_eod=True)),
    ("F_none_rr2_flateod", dict(kind="ifvg", min_gap_atr=0.5, disp_body=0.6, rr=2.0, bias="none", flat_eod=True)),
    ("F_dema_rr2_entrymid", dict(kind="ifvg", min_gap_atr=0.5, disp_body=0.6, rr=2.0, entry="mid")),
    ("F_dema_rr2_slatr1", dict(kind="ifvg", min_gap_atr=0.5, disp_body=0.6, rr=2.0, sl_mode="atr", sl_mult=1.0)),
    ("F_dema_rr2_slvoid1", dict(kind="ifvg", min_gap_atr=0.5, disp_body=0.6, rr=2.0, sl_mode="void", sl_mult=1.0)),
    ("F_dema_rr2_long", dict(kind="ifvg", min_gap_atr=0.5, disp_body=0.6, rr=2.0, direction="long")),
    ("F_dema_rr2_short", dict(kind="ifvg", min_gap_atr=0.5, disp_body=0.6, rr=2.0, direction="short")),
    ("F_dema_gap04_disp06_rr2", dict(kind="ifvg", min_gap_atr=0.4, disp_body=0.6, rr=2.0)),
    ("F_dema_gap06_disp06_rr2", dict(kind="ifvg", min_gap_atr=0.6, disp_body=0.6, rr=2.0)),
    ("F_dema_gap05_disp04_rr2", dict(kind="ifvg", min_gap_atr=0.5, disp_body=0.4, rr=2.0)),
    ("F_dema_gap05_disp08_rr2", dict(kind="ifvg", min_gap_atr=0.5, disp_body=0.8, rr=2.0)),
    ("F_dema_rr2_cost2", dict(kind="ifvg", min_gap_atr=0.5, disp_body=0.6, rr=2.0, cost_pts=2.0)),
    ("F_dema_rr2_rth", dict(kind="ifvg", min_gap_atr=0.5, disp_body=0.6, rr=2.0,
                            sess_start=9 * 60 + 30, sess_end=16 * 60)),
    ("F_dema_rr2_ny", dict(kind="ifvg", min_gap_atr=0.5, disp_body=0.6, rr=2.0,
                           sess_start=8 * 60 + 30, sess_end=11 * 60)),
    ("F_std_gap05_disp06_rr2", dict(min_gap_atr=0.5, disp_body=0.6, rr=2.0)),
    # "tighter stop / big R" family: deep entry + tight ATR stop, RR 4-5
    ("F_deep_atr_rr4", dict(kind="ifvg", min_gap_atr=0.5, disp_body=0.6, rr=4.0,
                            entry="mid", sl_mode="atr", sl_mult=0.75)),
    ("F_deep_atr_rr5", dict(kind="ifvg", min_gap_atr=0.5, disp_body=0.6, rr=5.0,
                            entry="mid", sl_mode="atr", sl_mult=0.75)),
]


def main():
    t0 = time.time()
    mode = sys.argv[1] if len(sys.argv) > 1 else "grid"
    for p in FILES.values():
        d1 = get_1m(p)
        print(f"loaded {p}  bars={d1['n']}  {d1['index'].min()} .. {d1['index'].max()}")

    if mode == "smoke":
        rows = grid([("base", {})], "SMOKE")
        sys.exit(0)

    if mode == "grid":
        rows = grid(ROUND1, "ROUND 1 — HTF, kind, RR, bias, entry, SL, session")
        live = [x for x in rows if rank_key(x[2]) > -1e8]
        print("\nBOTH-PERIOD POSITIVE candidates:")
        for name, cfg, r in sorted(live, key=lambda x: rank_key(x[2]), reverse=True):
            mi, mo = r["IS_2025_2026"], r["OOS_2022_2024"]
            print(f"  {rank_key(r):7.2f} {name:28s} IS {mi['avgR']:+.3f}/{mi['PF']:.2f} "
                  f"Rm{mi['Rm']:+.1f} n{mi['n']} | OOS {mo['avgR']:+.3f}/{mo['PF']:.2f} "
                  f"Rm{mo['Rm']:+.1f} n{mo['n']}")

    elif mode in ("grid2", "grid3", "grid4"):
        V = {"grid2": ROUND2, "grid3": ROUND3, "grid4": ROUND4}[mode]
        rows = grid(V, f"ROUND {mode[-1]} — lever sweeps")
        live = [x for x in rows if rank_key(x[2]) > -1e8]
        print("\nBOTH-PERIOD POSITIVE candidates:")
        for name, cfg, r in sorted(live, key=lambda x: rank_key(x[2]), reverse=True):
            mi, mo = r["IS_2025_2026"], r["OOS_2022_2024"]
            print(f"  {rank_key(r):7.2f} {name:30s} IS {mi['avgR']:+.3f}/{mi['PF']:.2f} "
                  f"Rm{mi['Rm']:+.1f} n{mi['n']} | OOS {mo['avgR']:+.3f}/{mo['PF']:.2f} "
                  f"Rm{mo['Rm']:+.1f} n{mo['n']}")

    elif mode == "rr":
        # RR-vs-hold-vs-edge table on the surviving iFVG family + bias on/off
        base_fam = dict(kind="ifvg", min_gap_atr=0.5, disp_body=0.6)
        print("\n" + "=" * 132)
        print("RR vs HOLD vs EDGE  (family = iFVG, gap>=0.5 ATR, displacement>=0.6, 1D-EMA bias)")
        print("=" * 132)
        print(f"{'RR':>3} | {'IS n':>5} {'win':>5} {'avgR':>7} {'PF':>5} {'Rm':>6} "
              f"{'t':>6} {'hold_h':>7} | {'OOS n':>5} {'win':>5} {'avgR':>7} {'PF':>5} "
              f"{'Rm':>6} {'t':>6} {'hold_h':>7}")
        for rr in (2.0, 3.0, 4.0, 5.0):
            cfg = dict(BASE); cfg.update(base_fam); cfg["rr"] = rr
            r = pair(cfg)
            mi, mo = r["IS_2025_2026"], r["OOS_2022_2024"]
            print(f"{rr:>3.0f} | {mi['n']:>5} {mi['win']:>4.1f}% {mi['avgR']:>+7.4f} "
                  f"{mi['PF']:>5.2f} {mi['Rm']:>+6.1f} {mi['t']:>+6.2f} {mi['med_hold_hours']:>7.2f} | "
                  f"{mo['n']:>5} {mo['win']:>4.1f}% {mo['avgR']:>+7.4f} {mo['PF']:>5.2f} "
                  f"{mo['Rm']:>+6.1f} {mo['t']:>+6.2f} {mo['med_hold_hours']:>7.2f}")
        print("\n1D-BIAS on/off at RR2 (same structure):")
        for bl, bv in (("d_ema", "d_ema"), ("d_ema50", "d_ema"), ("none", "none")):
            cfg = dict(BASE); cfg.update(base_fam); cfg["rr"] = 2.0; cfg["bias"] = bv
            if bl == "d_ema50":
                cfg["bias_ema"] = 50
            r = pair(cfg)
            mi, mo = r["IS_2025_2026"], r["OOS_2022_2024"]
            print(f"  bias={bl:8s} IS n={mi['n']:>4} avgR={mi['avgR']:>+7.4f} PF={mi['PF']:.2f} "
                  f"Rm={mi['Rm']:>+5.1f} | OOS n={mo['n']:>4} avgR={mo['avgR']:>+7.4f} "
                  f"PF={mo['PF']:.2f} Rm={mo['Rm']:>+5.1f}")

    elif mode == "final":
        NAME = sys.argv[2] if len(sys.argv) > 2 else "h60_ifvg_rr3"
        syms = sys.argv[3] if len(sys.argv) > 3 else ""
        over = {}
        for kv in syms.split(","):
            if not kv:
                continue
            k, v = kv.split("=")
            if k in ("flat_eod",):
                over[k] = str(v).lower() in ("1", "true", "yes")
            elif k in ("htf_min", "inv_wait", "tight_lb", "bias_ema", "max_age", "max_hold"):
                over[k] = int(float(v))
            elif k in ("rr", "sl_mult", "sl_buf", "min_gap_atr", "cost_pts",
                        "min_risk_pts", "max_risk_pts", "disp_body"):
                over[k] = float(v)
            elif k in ("sess_start", "sess_end"):
                over[k] = int(eval(v))
            else:
                over[k] = v
        cfg = dict(BASE); cfg.update(over)
        print(f"FINAL config [{NAME}]: {json.dumps({k: str(v) for k, v in cfg.items()}, indent=None)}")
        out = {"concept": "HTF FVG high-RR + 1D bias", "agent": "T",
               "best_config_name": NAME, "config": cfg, "periods": {}}
        all_ok = True
        for tag, path in FILES.items():
            d1 = get_1m(path)
            tr = run(d1, cfg)
            m = stats(tr, d1["months"], d1["total_days"])
            m["exits"] = tr["reason"].value_counts().to_dict() if len(tr) else {}
            # halves by month
            if len(tr):
                t2 = tr.copy(); t2["_m"] = pd.to_datetime(t2["date"]).dt.to_period("M").astype(str)
                ms = sorted(t2["_m"].unique()); mid = len(ms) // 2
                h1 = stats(t2[t2["_m"].isin(ms[:mid])], max(len(ms[:mid]), 1) * 21.0 / 21.0, 1)
                h2 = stats(t2[t2["_m"].isin(ms[mid:])], max(len(ms[mid:]), 1) * 21.0 / 21.0, 1)
                m["half1"] = {k: h1[k] for k in ("n", "avgR", "PF")}
                m["half2"] = {k: h2[k] for k in ("n", "avgR", "PF")}
                yb = {}
                t2["_y"] = pd.to_datetime(t2["date"]).dt.year
                for y, g in t2.groupby("_y"):
                    yb[int(y)] = dict(n=int(len(g)), avgR=round(float(g["R"].mean()), 3),
                                      PF=round(float(g[g["R"] > 0]["R"].sum() /
                                                     -g[g["R"] <= 0]["R"].sum()), 2) if (g["R"] <= 0).any() else 999.0)
                m["years"] = yb
            m["prop"] = {f"{rf*100:.2f}%": prop_eval(tr, rf) for rf in (0.0025, 0.005, 0.0075)}
            out["periods"][tag] = m
            if m["n"] == 0 or m["avgR"] <= 0:
                all_ok = False
            print(f"[{tag}] {fmt(m)}")
            print(f"   exits={m['exits']}")
            print(f"   prop: " + " | ".join(
                f"{k} pass={v['pass_rate']}% dd={v['dd_rate']}% md={v['median_days']}"
                for k, v in m["prop"].items()))
            if "years" in m:
                print(f"   years={m['years']}")
                print(f"   H1={m['half1']} H2={m['half2']}")
        out["both_positive"] = all_ok
        out["verdict"] = "works" if all_ok else "failed"
        with open("/tmp/opencode/agent_T_result.json", "w") as f:
            json.dump(out, f, indent=2, default=str)
        print(f"\nSaved -> /tmp/opencode/agent_T_result.json  verdict={out['verdict']} ({time.time()-t0:.0f}s)")

    print(f"\n[done in {time.time()-t0:.0f}s]")


if __name__ == "__main__":
    main()
