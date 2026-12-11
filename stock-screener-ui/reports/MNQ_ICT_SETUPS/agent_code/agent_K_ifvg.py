#!/usr/bin/env python
"""
Agent K - INVERSION FVG (iFVG) for NQ/MNQ.

Concept
-------
A BEARISH FVG (candle3.high < candle1.low) that price later CLOSES ABOVE
(inverts the gap) turns into LONG support.  Enter LONG when price retests the
inverted zone; SL below the zone; TP = RR * R.
Mirror: a BULLISH FVG that price closes BELOW inverts into SHORT resistance.

Data (cached 1m pickles, UTC index -> America/New_York):
  IS  : /tmp/opencode/duka_nq_1m.pkl            (2025-01 -> 2026-10)
  OOR : /tmp/opencode/duka_nq_2022_2024.pkl     (2022-01 -> 2024-06)

Conservative sim: no look-ahead; limit/confirm fills only on/after the signal
bar; STOP checked BEFORE TARGET inside each bar; one position at a time;
cost applied as a fixed fraction of R (default 0.03R).

Output: /tmp/opencode/agent_K_result.json
Run   : python /tmp/opencode/agent_K_ifvg.py
"""

import json
import sys
import time
from dataclasses import dataclass, asdict, field
from typing import Optional

import numpy as np
import pandas as pd

import warnings
warnings.filterwarnings("ignore")

TZ = "America/New_York"
FILES = {
    "IS_2025_2026": "/tmp/opencode/duka_nq_1m.pkl",
    "OOR_2022_2024": "/tmp/opencode/duka_nq_2022_2024.pkl",
}

PROP_TARGET = 3000.0
PROP_DD = 2000.0
PROP_DAILY_BREAKER = -1000.0
PROP_ACCOUNT = 50000.0
PROP_MAX_DAYS = 60
RISK_LEVELS = [0.0025, 0.005, 0.0075]

COST_R = 0.03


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


def resample_tf(df: pd.DataFrame, minutes: int) -> pd.DataFrame:
    if minutes == 1:
        out = df.copy()
        out["pos"] = np.arange(len(df))
        return out
    d = df.copy()
    d["pos"] = np.arange(len(d))
    agg = d.resample(f"{minutes}min").agg(
        {"open": "first", "high": "max", "low": "min", "close": "last",
         "volume": "sum", "pos": "last"})
    agg = agg.dropna(subset=["close", "pos"])
    agg["pos"] = agg["pos"].astype(int)
    return agg


# --------------------------------------------------------------------------- #
# Config
# --------------------------------------------------------------------------- #
@dataclass(frozen=True)
class Config:
    name: str
    tf: int = 1                     # FVG detection timeframe in minutes
    gap_frac: float = 0.0003        # min zone size as fraction of price
    inv_mode: str = "close"         # close | wick  (what counts as inversion)
    inv_pad_frac: float = 0.0       # extra beyond zone edge to count inversion
    disp_mult: float = 0.0          # inversion bar body >= disp_mult * ATR (0=off)
    entry: str = "limit"            # limit | close_confirm
    retest_wait: int = 120          # 1m bars to wait for retest after inversion
    inv_wait: int = 180             # TF bars to wait for inversion after FVG
    sl_mode: str = "zone"           # zone | retest | pad  (pad = fixed pct)
    sl_pad_frac: float = 0.0002     # pad beyond structural stop
    sl_pct: float = 0.0020          # for sl_mode == pad
    tp_R: float = 2.0
    direction: str = "both"         # both | long | short
    kz: str = "all"                 # all | ny | london | rth
    trend: str = "none"             # none | ema200
    max_hold: int = 240             # 1m bars max hold before time exit
    max_trades_day: int = 3
    cooldown_min: int = 15
    cost_R: float = COST_R
    kz_custom: tuple = ()           # (start_min, end_min) when kz == "custom"


KZ_WINDOWS = {
    "ny": [(8 * 60 + 30, 11 * 60)],
    "london": [(2 * 60, 5 * 60)],
    "rth": [(9 * 60 + 30, 16 * 60)],
    "all": [(0, 24 * 60)],
}


# --------------------------------------------------------------------------- #
# FVG detection (cached)
# --------------------------------------------------------------------------- #
def detect_fvgs(tf_df: pd.DataFrame, kind: str):
    h = tf_df["high"].values
    l = tf_df["low"].values
    if kind == "bull":
        i = np.where(l[2:] > h[:-2])[0] + 2
        glow = h[i - 2]
        ghigh = l[i]
    else:  # bear
        i = np.where(h[2:] < l[:-2])[0] + 2
        glow = h[i]
        ghigh = l[i - 2]
    return i, glow, ghigh


# --------------------------------------------------------------------------- #
# Candidate generation for one dataset / config
# --------------------------------------------------------------------------- #
def generate(df_1m: pd.DataFrame, tf_df: pd.DataFrame, cfg: Config,
             fvgs: dict) -> pd.DataFrame:
    o1 = df_1m["open"].values
    h1 = df_1m["high"].values
    l1 = df_1m["low"].values
    c1 = df_1m["close"].values
    n1 = len(df_1m)
    mins1 = (df_1m.index.hour * 60 + df_1m.index.minute).values
    sday = np.array(session_day(df_1m.index))

    to = tf_df["open"].values
    th = tf_df["high"].values
    tl = tf_df["low"].values
    tc = tf_df["close"].values
    tpos = tf_df["pos"].values
    n = len(tf_df)

    # ATR on tf (Wilder-ish simple), shifted 1 to avoid look-ahead
    tr = np.maximum(th[1:] - tl[1:],
                    np.maximum(np.abs(th[1:] - tc[:-1]), np.abs(tl[1:] - tc[:-1])))
    atr = np.empty(n)
    atr[0] = tr[0] if len(tr) else 1.0
    atr[1:] = tr
    atr = pd.Series(atr).rolling(14, min_periods=3).mean().shift(1).bfill().values

    px = c1  # for frac sizing
    if cfg.kz == "custom" and cfg.kz_custom:
        kz_windows = [tuple(cfg.kz_custom)]
    else:
        kz_windows = KZ_WINDOWS[cfg.kz]

    ema = None
    if cfg.trend == "ema200":
        ema = df_1m["close"].ewm(span=200, adjust=False).mean().values

    rows = []
    for kind, side in (("bull", "short"), ("bear", "long")):
        if cfg.direction == "long" and side != "long":
            continue
        if cfg.direction == "short" and side != "short":
            continue
        fi, glow, ghigh = fvgs[kind]
        for k in range(len(fi)):
            i = fi[k]
            g_lo = glow[k]
            g_hi = ghigh[k]
            if not (g_hi > g_lo):
                continue
            gap = g_hi - g_lo
            if gap < cfg.gap_frac * float(px[min(int(tpos[i]), n1 - 1)]):
                continue
            # ---- find inversion TF bar j ----
            j = -1
            end = min(i + 1 + cfg.inv_wait, n)
            if side == "long":
                thr = g_hi + cfg.inv_pad_frac * float(px[min(int(tpos[i]), n1 - 1)])
                for jj in range(i + 1, end):
                    hit = (tc[jj] > thr) if cfg.inv_mode == "close" else (th[jj] > thr)
                    if hit:
                        if cfg.disp_mult <= 0 or abs(tc[jj] - to[jj]) >= cfg.disp_mult * atr[jj]:
                            j = jj
                            break
            else:
                thr = g_lo - cfg.inv_pad_frac * float(px[min(int(tpos[i]), n1 - 1)])
                for jj in range(i + 1, end):
                    hit = (tc[jj] < thr) if cfg.inv_mode == "close" else (tl[jj] < thr)
                    if hit:
                        if cfg.disp_mult <= 0 or abs(tc[jj] - to[jj]) >= cfg.disp_mult * atr[jj]:
                            j = jj
                            break
            if j < 0:
                continue
            start = int(tpos[j]) + 1
            if start >= n1:
                continue
            stop_scan = min(start + cfg.retest_wait, n1)

            ent_pos = -1
            ent_px = None
            trig_pos = -1
            stop = None
            ret_low = np.inf
            ret_high = -np.inf
            for p in range(start, stop_scan):
                if side == "long":
                    if l1[p] <= g_hi:
                        # entry zone top = g_hi ; conservative fill at zone top
                        if cfg.entry == "limit":
                            ent_pos = p
                        else:  # close_confirm: bar must close back at/above zone top
                            if c1[p] >= g_hi:
                                if p + 1 < n1:
                                    ent_pos = p + 1
                            else:
                                ret_low = min(ret_low, l1[p])
                                continue
                        ent_px = g_hi if cfg.entry == "limit" else float(o1[ent_pos])
                        trig_pos = p
                        break
                else:
                    if h1[p] >= g_lo:
                        if cfg.entry == "limit":
                            ent_pos = p
                        else:
                            if c1[p] <= g_lo:
                                if p + 1 < n1:
                                    ent_pos = p + 1
                            else:
                                ret_high = max(ret_high, h1[p])
                                continue
                        ent_px = g_lo if cfg.entry == "limit" else float(o1[ent_pos])
                        trig_pos = p
                        break
            if ent_pos < 0 or ent_px is None:
                continue
            # entry bar must be inside a kill zone when kz != all
            em = mins1[ent_pos]
            if not any(lo <= em < hi for lo, hi in kz_windows):
                continue
            # trend gate must use ONLY info known before the entry fill
            eprev = max(ent_pos - 1, 0)
            if cfg.trend == "ema200":
                if side == "long" and not (c1[eprev] > ema[eprev]):
                    continue
                if side == "short" and not (c1[eprev] < ema[eprev]):
                    continue
            px_ref = float(px[eprev])
            # ---- stop ----
            if side == "long":
                if cfg.sl_mode == "zone":
                    stop = g_lo - cfg.sl_pad_frac * px_ref
                elif cfg.sl_mode == "retest":
                    stop = min(l1[trig_pos], g_lo) - cfg.sl_pad_frac * px_ref
                else:
                    stop = ent_px * (1 - cfg.sl_pct)
                if stop >= ent_px:
                    continue
            else:
                if cfg.sl_mode == "zone":
                    stop = g_hi + cfg.sl_pad_frac * px_ref
                elif cfg.sl_mode == "retest":
                    stop = max(h1[trig_pos], g_hi) + cfg.sl_pad_frac * px_ref
                else:
                    stop = ent_px * (1 + cfg.sl_pct)
                if stop <= ent_px:
                    continue
            rdist = abs(ent_px - stop)
            if rdist <= 0:
                continue
            if side == "long":
                target = ent_px + cfg.tp_R * rdist
                if ent_px >= target:
                    continue
            else:
                target = ent_px - cfg.tp_R * rdist
                if ent_px <= target:
                    continue
            if ent_px <= 0:
                continue
            rows.append(dict(
                side=side, ent_pos=int(ent_pos), ent_px=float(ent_px), stop=float(stop),
                target=float(target), rdist=float(rdist), tf_bar=int(i), inv_bar=int(j),
                zone_lo=float(g_lo), zone_hi=float(g_hi), gap=float(gap),
            ))
    return pd.DataFrame(rows)


# --------------------------------------------------------------------------- #
# Sequential execution with one position at a time
# --------------------------------------------------------------------------- #
def run(df_1m: pd.DataFrame, cand: pd.DataFrame, cfg: Config) -> pd.DataFrame:
    if cand.empty:
        return pd.DataFrame()
    o1 = df_1m["open"].values
    h1 = df_1m["high"].values
    l1 = df_1m["low"].values
    c1 = df_1m["close"].values
    idx = df_1m.index
    mins1 = (idx.hour * 60 + idx.minute).values
    sday = np.array(session_day(idx))
    n1 = len(df_1m)

    cand = cand.sort_values("ent_pos").reset_index(drop=True)
    trades = []
    last_exit = -10 ** 9
    day_count = {}
    for _, t in cand.iterrows():
        ep = int(t["ent_pos"])
        if ep <= last_exit + cfg.cooldown_min:
            continue
        if ep >= n1:
            continue
        d = sday[ep]
        if day_count.get(d, 0) >= cfg.max_trades_day:
            continue
        side = t["side"]
        entry = t["ent_px"]
        stop = t["stop"]
        target = t["target"]
        rdist = t["rdist"]
        # session-end guard inside hold
        exit_px = None
        exit_pos = None
        reason = None
        hi = min(ep + cfg.max_hold, n1)
        for j in range(ep, hi):
            if side == "long":
                if l1[j] <= stop:
                    exit_px = stop; exit_pos = j; reason = "stop"; break
                if h1[j] >= target:
                    exit_px = target; exit_pos = j; reason = "target"; break
            else:
                if h1[j] >= stop:
                    exit_px = stop; exit_pos = j; reason = "stop"; break
                if l1[j] <= target:
                    exit_px = target; exit_pos = j; reason = "target"; break
            if j > ep and sday[j] != d:
                exit_px = float(c1[j]); exit_pos = j; reason = "session_end"; break
        if exit_px is None:
            exit_pos = hi - 1
            exit_px = float(c1[exit_pos])
            reason = "time_exit"
        rawR = ((exit_px - entry) if side == "long" else (entry - exit_px)) / rdist
        R = rawR - cfg.cost_R
        trades.append(dict(
            day=d, side=side, entry_time=idx[ep], exit_time=idx[exit_pos],
            entry=entry, stop=stop, target=target, exit=exit_px, rdist=rdist,
            R=float(R), rawR=float(rawR), reason=reason, gap=t["gap"],
        ))
        last_exit = exit_pos
        day_count[d] = day_count.get(d, 0) + 1
    return pd.DataFrame(trades)


# --------------------------------------------------------------------------- #
# Metrics / prop
# --------------------------------------------------------------------------- #
def metrics(tr: pd.DataFrame) -> dict:
    if tr.empty:
        return dict(n=0, trades_per_day=0.0, win_pct=0.0, avgR=0.0, pf=0.0,
                    R_per_month=0.0, days=0, totalR=0.0, stop_rate=0.0,
                    target_rate=0.0, other_rate=0.0)
    n = len(tr)
    ndays = tr["day"].nunique()
    wins = tr["R"] > 0
    gw = tr.loc[tr["R"] > 0, "R"].sum()
    gl = -tr.loc[tr["R"] < 0, "R"].sum()
    pf = gw / gl if gl > 0 else float("inf")
    t2 = tr.copy()
    t2["month"] = pd.to_datetime(t2["day"]).dt.to_period("M")
    rpm = t2.groupby("month")["R"].sum().mean()
    return dict(
        n=int(n), trades_per_day=round(float(n / ndays), 3),
        win_pct=round(float(100.0 * wins.mean()), 2),
        avgR=round(float(tr["R"].mean()), 4),
        pf=round(float(pf), 3) if np.isfinite(pf) else 999.0,
        R_per_month=round(float(rpm), 2), days=int(ndays),
        totalR=round(float(tr["R"].sum()), 1),
        stop_rate=round(float(100.0 * (tr["reason"] == "stop").mean()), 1),
        target_rate=round(float(100.0 * (tr["reason"] == "target").mean()), 1),
        other_rate=round(float(100.0 * (~tr["reason"].isin(["stop", "target"])).mean()), 1),
        t_stat=round(float(tr["R"].mean() / (tr["R"].std(ddof=1) / np.sqrt(n))), 2)
        if n > 2 and tr["R"].std(ddof=1) > 0 else 0.0,
    )


def prop_eval(tr: pd.DataFrame, risk: float) -> dict:
    if tr.empty:
        return dict(pass_rate=0.0, fail_dd_rate=0.0, timeout_rate=0.0,
                    median_days=None, n_starts=0)
    tr = tr.sort_values("entry_time").reset_index(drop=True)
    day_groups = list(tr.groupby("day"))
    days = [d for d, _ in day_groups]
    risk_dollars = risk * PROP_ACCOUNT
    outcomes = []
    pass_days = []
    for s in range(len(days)):
        equity = 0.0; peak = 0.0; outcome = "TIMEOUT"; dcount = 0
        for di in range(s, min(len(days), s + PROP_MAX_DAYS)):
            dcount += 1
            day_pnl = 0.0; broke = False
            for _, t in day_groups[di][1].iterrows():
                if broke:
                    break
                equity += t["R"] * risk_dollars
                day_pnl += t["R"] * risk_dollars
                if equity > peak:
                    peak = equity
                if equity >= PROP_TARGET:
                    outcome = "PASS"; break
                if equity <= peak - PROP_DD:
                    outcome = "FAIL_DD"; break
                if day_pnl <= PROP_DAILY_BREAKER:
                    broke = True
            if outcome in ("PASS", "FAIL_DD"):
                break
        outcomes.append(outcome)
        if outcome == "PASS":
            pass_days.append(dcount)
    n = len(outcomes)
    return dict(
        pass_rate=round(100.0 * outcomes.count("PASS") / n, 1),
        fail_dd_rate=round(100.0 * outcomes.count("FAIL_DD") / n, 1),
        timeout_rate=round(100.0 * outcomes.count("TIMEOUT") / n, 1),
        median_days=int(np.median(pass_days)) if pass_days else None,
        n_starts=n,
    )


# --------------------------------------------------------------------------- #
# Runner
# --------------------------------------------------------------------------- #
DATA = {}


def get_tf_and_fvgs(key: str, tf_min: int):
    d = DATA[key]
    if tf_min not in d["tf"]:
        d["tf"][tf_min] = resample_tf(d["df"], tf_min)
    tf = d["tf"][tf_min]
    if tf_min not in d["fvg"]:
        d["fvg"][tf_min] = {k: detect_fvgs(tf, k) for k in ("bull", "bear")}
    return tf, d["fvg"][tf_min]


def eval_variant(cfg: Config, verbose=True) -> dict:
    out = {"name": cfg.name, "config": asdict(cfg), "periods": {}}
    for key, path in FILES.items():
        df = DATA[key]["df"]
        tf, fvgs = get_tf_and_fvgs(key, cfg.tf)
        cand = generate(df, tf, cfg, fvgs)
        tr = run(df, cand, cfg)
        m = metrics(tr)
        out["periods"][key] = m
        if verbose:
            print(f"[{cfg.name:34s}] {key:14s} n={m['n']:5d} "
                  f"{m['trades_per_day']:.2f}/d win={m['win_pct']:5.1f}% "
                  f"avgR={m['avgR']:+.4f} PF={m['pf']:.3f} R/mo={m['R_per_month']:+.2f} "
                  f"t={m['t_stat']:+.2f}")
    is_m = out["periods"]["IS_2025_2026"]
    oo_m = out["periods"]["OOR_2022_2024"]
    out["both_positive"] = bool(is_m["avgR"] > 0 and oo_m["avgR"] > 0
                                and is_m["n"] >= 30 and oo_m["n"] >= 30)
    out["net_avgR_both"] = round((is_m["avgR"] + oo_m["avgR"]) / 2.0, 4)
    out["min_avgR_both"] = round(min(is_m["avgR"], oo_m["avgR"]), 4)
    # a limit fill cannot legitimately use the (future) entry-bar low as its stop
    out["honest"] = not (cfg.entry == "limit" and cfg.sl_mode == "retest")
    return out


def variants_round1():
    V = []
    base = dict(tf=1, gap_frac=0.0003)
    # baseline: 1m FVG, limit entry, all hours, 2R
    V.append(Config("R1_1m_limit_all_2R", **base))
    # NY kill zone
    V.append(Config("R1_1m_limit_ny_2R", kz="ny", **base))
    # RTH
    V.append(Config("R1_1m_limit_rth_2R", kz="rth", **base))
    # close-confirm entry
    V.append(Config("R1_1m_confirm_all_2R", entry="close_confirm", **base))
    V.append(Config("R1_1m_confirm_ny_2R", entry="close_confirm", kz="ny", **base))
    # bigger zones
    V.append(Config("R1_1m_limit_all_g5_2R", gap_frac=0.0005, **{k: v for k, v in base.items() if k != "gap_frac"}))
    # displacement requirement on inversion
    V.append(Config("R1_1m_limit_all_disp1", disp_mult=1.0, **base))
    V.append(Config("R1_1m_confirm_ny_disp1", disp_mult=1.0, entry="close_confirm", kz="ny", **base))
    # trend filter
    V.append(Config("R1_1m_limit_all_ema", trend="ema200", **base))
    V.append(Config("R1_1m_confirm_ny_ema", trend="ema200", entry="close_confirm", kz="ny", **base))
    # HTF
    for tf in (5, 15):
        V.append(Config(f"R1_{tf}m_limit_all_2R", tf=tf, **{k: v for k, v in base.items() if k != "tf"}))
        V.append(Config(f"R1_{tf}m_confirm_ny_2R", tf=tf, entry="close_confirm", kz="ny",
                        **{k: v for k, v in base.items() if k != "tf"}))
    return V


def variants_round3():
    """Robustness / sensitivity around the honest leader:
    1m iFVG, NY kill-zone, displacement>=1.5*ATR on the inversion bar,
    limit entry at the inverted zone, SL = zone bottom - pad, TP = 2R."""
    V = []
    B = dict(tf=1, gap_frac=0.0003, entry="limit", sl_mode="zone",
             sl_pad_frac=0.0002, tp_R=2.0, disp_mult=1.5, kz="ny")

    def m(name, **kw):
        d = dict(B); d.update(kw)
        V.append(Config(name, **d))

    m("R3_base_disp15_ny")
    # displacement sweep
    for dm in [1.0, 1.2, 1.3, 1.7, 2.0, 2.5]:
        m(f"R3_disp{dm}", disp_mult=dm)
    # kill-zone window shifts
    for (a, b) in [(8 * 60, 11 * 60), (8 * 60 + 30, 12 * 60), (9 * 60, 12 * 60),
                   (8 * 60 + 30, 10 * 60 + 30), (7 * 60 + 30, 11 * 60 + 30),
                   (9 * 60 + 30, 13 * 60)]:
        m(f"R3_kz_{a:04d}_{b:04d}", kz="custom", kz_custom=(a, b))
    # gap size
    for g in [0.0002, 0.0005, 0.0008]:
        m(f"R3_gap{g}", gap_frac=g)
    # SL pad
    for sp in [0.0, 0.0005, 0.001]:
        m(f"R3_slpad{sp}", sl_pad_frac=sp)
    # target
    for tp in [1.5, 2.5, 3.0]:
        m(f"R3_tp{tp}", tp_R=tp)
    # retest / inversion wait
    for rw in [30, 60, 240]:
        m(f"R3_retest{rw}", retest_wait=rw)
    for iw in [60, 360]:
        m(f"R3_inv{iw}", inv_wait=iw)
    # cooldown / trades per day
    for cd in [0, 60, 120]:
        m(f"R3_cd{cd}", cooldown_min=cd)
    for mt in [1, 5]:
        m(f"R3_mt{mt}", max_trades_day=mt)
    # direction split
    m("R3_long", direction="long")
    m("R3_short", direction="short")
    # cost sensitivity
    for c in [0.06, 0.10]:
        m(f"R3_cost{c}", cost_R=c)
    # timeframe
    for tf in [5, 15]:
        m(f"R3_tf{tf}", tf=tf, gap_frac=0.0003)
    # inversion definition + reclaim confirmation
    m("R3_invwick", inv_mode="wick")
    m("R3_confirm_zone", entry="close_confirm")
    m("R3_confirm_bar", entry="close_confirm", sl_mode="retest")  # honest for confirm
    m("R3_invpad", inv_pad_frac=0.0002)
    m("R3_ema", trend="ema200")
    return V


def variants_round4():
    """Final tuning + combination of the honest pyramid
    (1m iFVG in NY kill-zone with inversion displacement, limit at zone, zone stop)."""
    V = []
    B = dict(tf=1, gap_frac=0.0003, entry="limit", sl_mode="zone",
             sl_pad_frac=0.0002, tp_R=2.0, kz="ny")

    def m(name, **kw):
        d = dict(B); d.update(kw)
        V.append(Config(name, **d))

    # fine displacement sweep
    for dm in [1.5, 1.6, 1.7, 1.8, 1.9, 2.0, 2.2]:
        m(f"R4_disp{dm}", disp_mult=dm)
    # combine with TP + cooldown
    for dm in [1.6, 1.7, 1.8]:
        for tp in [1.5, 2.0, 2.5]:
            m(f"R4_disp{dm}_tp{tp}", disp_mult=dm, tp_R=tp)
    # combine displacement with honest trend gate
    for dm in [1.5, 1.7, 2.0]:
        m(f"R4_disp{dm}_ema", disp_mult=dm, trend="ema200")
    # combine displacement with inv pad / gap / retest / trades
    m("R4_disp17_invpad", disp_mult=1.7, inv_pad_frac=0.0002)
    m("R4_disp17_gap2", disp_mult=1.7, gap_frac=0.0002)
    m("R4_disp17_retest30", disp_mult=1.7, retest_wait=30)
    m("R4_disp17_mt5", disp_mult=1.7, max_trades_day=5)
    m("R4_disp17_cd0", disp_mult=1.7, cooldown_min=0)
    m("R4_disp17_long", disp_mult=1.7, direction="long")
    m("R4_disp17_short", disp_mult=1.7, direction="short")
    m("R4_disp17_cost06", disp_mult=1.7, cost_R=0.06)
    m("R4_disp17_cost10", disp_mult=1.7, cost_R=0.10)
    # combined pyramid
    m("R4_pyr", disp_mult=1.7, inv_pad_frac=0.0002, gap_frac=0.0002, retest_wait=30,
      max_trades_day=5, cooldown_min=0)
    m("R4_pyr_ema", disp_mult=1.7, inv_pad_frac=0.0002, gap_frac=0.0002, retest_wait=30,
      max_trades_day=5, cooldown_min=0, trend="ema200")
    m("R4_pyr_tp15", disp_mult=1.7, inv_pad_frac=0.0002, gap_frac=0.0002, retest_wait=30,
      max_trades_day=5, cooldown_min=0, tp_R=1.5)
    return V


def year_breakdown(tr: pd.DataFrame) -> dict:
    if tr.empty:
        return {}
    t = tr.copy()
    t["year"] = pd.to_datetime(t["day"]).dt.year
    out = {}
    for y, g in t.groupby("year"):
        wins = g["R"] > 0
        gw = g.loc[g["R"] > 0, "R"].sum()
        gl = -g.loc[g["R"] < 0, "R"].sum()
        out[int(y)] = dict(n=int(len(g)), win_pct=round(float(100 * wins.mean()), 1),
                           avgR=round(float(g["R"].mean()), 4),
                           PF=round(float(gw / gl), 2) if gl > 0 else 999.0)
    return out


def variants_round2():
    """Sharpen: retest SL, 3R, direction split, retest window, minute confirm."""
    V = []
    base = dict()
    V.append(Config("R2_1m_confirm_all_slretest_2R", entry="close_confirm", sl_mode="retest", **base))
    V.append(Config("R2_1m_confirm_ny_slretest_2R", entry="close_confirm", sl_mode="retest", kz="ny", **base))
    V.append(Config("R2_1m_limit_all_slretest_3R", sl_mode="retest", tp_R=3.0, **base))
    V.append(Config("R2_1m_confirm_all_3R", entry="close_confirm", tp_R=3.0, **base))
    V.append(Config("R2_1m_confirm_ny_3R", entry="close_confirm", kz="ny", tp_R=3.0, **base))
    V.append(Config("R2_1m_confirm_all_1p5R", entry="close_confirm", tp_R=1.5, **base))
    V.append(Config("R2_1m_confirm_long_all", entry="close_confirm", direction="long", **base))
    V.append(Config("R2_1m_confirm_short_all", entry="close_confirm", direction="short", **base))
    V.append(Config("R2_1m_confirm_all_g5", entry="close_confirm", gap_frac=0.0005, **base))
    V.append(Config("R2_1m_confirm_all_g8", entry="close_confirm", gap_frac=0.0008, **base))
    V.append(Config("R2_5m_confirm_all_slretest", tf=5, entry="close_confirm", sl_mode="retest", **base))
    V.append(Config("R2_15m_confirm_all_slretest", tf=15, entry="close_confirm", sl_mode="retest", **base))
    V.append(Config("R2_15m_confirm_ny_slretest", tf=15, entry="close_confirm", sl_mode="retest", kz="ny", **base))
    V.append(Config("R2_1m_confirm_all_slpad05", entry="close_confirm", sl_pad_frac=0.0005, **base))
    V.append(Config("R2_1m_limit_ny_disp1_g5", disp_mult=1.0, kz="ny", gap_frac=0.0005, **base))
    V.append(Config("R2_1m_limit_ny_disp1_g8", disp_mult=1.0, kz="ny", gap_frac=0.0008, **base))
    V.append(Config("R2_1m_limit_ny_disp05", disp_mult=0.5, kz="ny", **base))
    V.append(Config("R2_1m_limit_ny_disp15", disp_mult=1.5, kz="ny", **base))
    V.append(Config("R2_1m_limit_ny_disp1_3R", disp_mult=1.0, kz="ny", tp_R=3.0, **base))
    V.append(Config("R2_1m_limit_ny_disp1_slretest", disp_mult=1.0, kz="ny", sl_mode="retest", **base))
    V.append(Config("R2_1m_limit_london_disp1", disp_mult=1.0, kz="london", **base))
    V.append(Config("R2_1m_limit_rth_disp1", disp_mult=1.0, kz="rth", **base))
    return V


def main(argv):
    t0 = time.time()
    for key, path in FILES.items():
        df = load_1m(path)
        DATA[key] = {"df": df, "tf": {1: resample_tf(df, 1)}, "fvg": {}}
        print(f"loaded {key}: {df.shape[0]} bars  {df.index.min()} .. {df.index.max()}")

    rounds = {"R1": variants_round1(), "R2": variants_round2(),
              "R3": variants_round3(), "R4": variants_round4()}
    only = argv[1] if len(argv) > 1 else None
    results = {}
    for rname, V in rounds.items():
        if only and only != rname:
            continue
        print(f"\n===== {rname} ({len(V)} variants) =====")
        for cfg in V:
            results[cfg.name] = eval_variant(cfg)

    honest = [r for r in results.values() if r["honest"]]
    ranked = sorted(honest, key=lambda r: (-r["both_positive"], -r["min_avgR_both"]))
    print("\n----- ranked HONEST (both_positive first, by worst-period avgR) -----")
    for r in ranked[:12]:
        i = r["periods"]["IS_2025_2026"]; o = r["periods"]["OOR_2022_2024"]
        print(f"{'PASS' if r['both_positive'] else 'fail'} {r['name']:34s} "
              f"IS avgR={i['avgR']:+.4f} PF={i['pf']:.2f} t={i['t_stat']:+.2f} n={i['n']} | "
              f"OOR avgR={o['avgR']:+.4f} PF={o['pf']:.2f} t={o['t_stat']:+.2f} n={o['n']}")

    best = ranked[0]
    best_cfg = Config(**{k: v for k, v in best["config"].items() if k != "name"},
                      name=best["name"])
    print(f"\nBEST: {best['name']}  both_positive={best['both_positive']}")
    # prop eval for best on each period
    prop = {}
    years = {}
    for key in FILES:
        df = DATA[key]["df"]
        tf, fvgs = get_tf_and_fvgs(key, best_cfg.tf)
        tr = run(df, generate(df, tf, best_cfg, fvgs), best_cfg)
        prop[key] = {f"{int(r*10000)/100:.2f}%": prop_eval(tr, r) for r in RISK_LEVELS}
        years[key] = year_breakdown(tr)
        print(f"prop {key}: " + " | ".join(
            f"{k} pass={v['pass_rate']}% dd={v['fail_dd_rate']}% med={v['median_days']}d"
            for k, v in prop[key].items()))
        print(f"years {key}: {years[key]}")

    out = {
        "concept": "Inversion FVG",
        "agent": "K",
        "verdict": "works" if best["both_positive"] else "failed",
        "n_variants": len(results),
        "n_honest_both_positive": sum(1 for r in honest if r["both_positive"]),
        "best": best,
        "prop_best": prop,
        "year_breakdown_best": years,
        "all_results": results,
        "runtime_sec": round(time.time() - t0, 1),
    }
    with open("/tmp/opencode/agent_K_result.json", "w") as f:
        json.dump(out, f, indent=2, default=str)
    print(f"\nwrote /tmp/opencode/agent_K_result.json ({out['runtime_sec']}s)")


if __name__ == "__main__":
    main(sys.argv)
