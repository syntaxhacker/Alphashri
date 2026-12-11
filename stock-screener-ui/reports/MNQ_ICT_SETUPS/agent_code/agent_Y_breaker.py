#!/usr/bin/env python
"""
Agent Y -- BREAKER BLOCK & MITIGATION BLOCK (failed-order-block polarity flip) on NQ.

Concept
-------
An order block (OB) is the last candle of one colour before a displacement leg
that takes out a swing (ICT).  When that OB FAILS (price trades through it),
the zone flips polarity and can act as support/resistance from the other side.

  * BULLISH BREAKER (long):
      - b = an UP candle (bearish / supply OB) -> zone [low, high]
      - price trades BELOW zone low (takes the sell-side liquidity behind it)
      - price then CLOSES above zone high  (the OB FAILS / polarity flip)
      - a prior confirmed swing high is taken out  => MSS  (breaker only)
      - price RETRACES back down into the zone  -> enter LONG
      - stop below the zone / failure extreme, target swing high / kR

  * MITIGATION (long): same break, but NO MSS required; price must CONTINUE
      beyond the zone (extension) before the retrace.  Same entry mechanics.

  Mirror for shorts (b = DOWN candle = bullish/demand OB).

Three questions this agent must answer honestly:
  (1) is the polarity-flip ZONE load-bearing, or is it just a displacement-bar /
      FVG continuation in disguise?
  (2) does it beat a same-frequency random-entry placebo?
  (3) does it beat the generic FVG-continuation baseline?

Engine rules (STRICT)
---------------------
  1. No look-ahead. Signals only use bars <= signal bar. Entry fill happens on
     bars AFTER the signal bar. A limit order that is gapped through fills at
     the bar OPEN (realistic price improvement), never at a better-than-limit
     fantasy price.
  2. Inside any bar STOP is checked BEFORE TARGET.
  3. One position at a time; cost in NQ points (default 1.0; report 0.5 / 2.0).
  4. Report n, trades/day, win%, NET avgR, PF, R/mo, t-stat.
  5. BOTH-REGIME GATE: positive NET avgR in IS AND OOS required, else FAILED.
  6. ATTRIBUTION by toggling components.
  7. MFF $50k Builder prop eval.
  8. Robustness: halves / years / +-params.

Data
----
  IS  : /tmp/opencode/duka_nq_1m.pkl          2025-01 .. 2026-10 (RTH ~460 d)
  OOS : /tmp/opencode/duka_nq_2022_2024.pkl   2022-01 .. 2024-07 (RTH ~642 d)
"""
import json
import sys
import time
import bisect
from dataclasses import dataclass, asdict

import numpy as np
import pandas as pd

import warnings
warnings.filterwarnings("ignore")

TZ = "America/New_York"
FILES = {
    "IS":  "/tmp/opencode/duka_nq_1m.pkl",
    "OOS": "/tmp/opencode/duka_nq_2022_2024.pkl",
}

RTH_LO, RTH_HI = 9 * 60 + 30, 16 * 60
NY_LO, NY_HI = 8 * 60 + 30, 11 * 60

PROP_TARGET = 3000.0
PROP_DD = 2000.0
PROP_DAILY = 1000.0
PROP_ACCOUNT = 50000.0
PROP_MAX_DAYS = 60
RISK_LEVELS = [0.0025, 0.005, 0.0075]


# --------------------------------------------------------------------------- #
# Data
# --------------------------------------------------------------------------- #
_CACHE = {}


def load_1m(path):
    if path in _CACHE:
        return _CACHE[path]
    df = pd.read_pickle(path)
    if not isinstance(df.index, pd.DatetimeIndex):
        df.index = pd.to_datetime(df.index)
    if df.index.tz is None:
        df = df.tz_localize("UTC")
    df = df.tz_convert(TZ)
    df = df[["open", "high", "low", "close", "volume"]].astype(float)
    df = df[~df.index.duplicated(keep="first")].sort_index()
    _CACHE[path] = df
    return df


def resample_tf(df, tf):
    if tf == 1:
        out = df.copy()
        out["last_pos"] = np.arange(len(out))
        return out
    d = df.copy()
    d["pos"] = np.arange(len(d))
    agg = d.resample(f"{tf}min").agg(
        {"open": "first", "high": "max", "low": "min", "close": "last",
         "volume": "sum", "pos": "last"})
    agg = agg.dropna(subset=["close", "pos"])
    agg["last_pos"] = agg["pos"].astype(int)
    return agg.drop(columns=["pos"])


def _atr(o, h, l, c, n=14):
    pc = np.empty_like(c); pc[0] = c[0]; pc[1:] = c[:-1]
    tr = np.maximum(h - l, np.maximum(np.abs(h - pc), np.abs(l - pc)))
    a = pd.Series(tr).rolling(n, min_periods=3).mean().shift(1).bfill().to_numpy().copy()
    a[~np.isfinite(a)] = np.nan
    return a


def _swings(h, l, w):
    """confirmed swing highs/lows; confirmation index = s + w."""
    n = len(h)
    sh = np.zeros(n, bool)
    sl = np.zeros(n, bool)
    for s in range(w, n - w):
        if h[s] == h[s - w:s + w + 1].max():
            sh[s] = True
        if l[s] == l[s - w:s + w + 1].min():
            sl[s] = True
    return np.where(sh)[0], np.where(sl)[0]


# --------------------------------------------------------------------------- #
# Dataset bundle
# --------------------------------------------------------------------------- #
class DS:
    def __init__(self, key, path):
        self.key = key
        self.df = load_1m(path)
        idx = self.df.index
        self.o = self.df["open"].values
        self.h = self.df["high"].values
        self.l = self.df["low"].values
        self.c = self.df["close"].values
        self.n = len(self.df)
        self.mins = (idx.hour * 60 + idx.minute).values
        self.dow = idx.dayofweek.values
        self.sday = np.array((idx + pd.Timedelta(hours=7)).date)
        self.tf = {}
        self.cands = {}
        self.swings = {}
        self._dir = np.array([d.toordinal() for d in self.sday])
        # unique day list for prop
        self.days = list(dict.fromkeys(self.sday))

    def get_tf(self, tf):
        if tf not in self.tf:
            self.tf[tf] = resample_tf(self.df, tf)
        return self.tf[tf]

    def get_swings(self, w):
        if w not in self.swings:
            t = self.get_tf(1)
            # swings are computed on the tf used; store per (tf,w)
            self.swings[w] = {}
        return self.swings[w]

    def swing_arr(self, tf, w):
        key = (tf, w)
        if key not in self.swings:
            t = self.get_tf(tf)
            self.swings[key] = _swings(t["high"].values, t["low"].values, w)
        return self.swings[key]

    def get_cands(self, tf):
        if tf not in self.cands:
            self.cands[tf] = _build_cands(self, tf)
        return self.cands[tf]


# --------------------------------------------------------------------------- #
# Candidate (order-block failure) table -- built once per TF
# --------------------------------------------------------------------------- #
def _first_ge(arr, lo, thr):
    """first index >= lo with arr[idx] > thr, within len(arr); -1 if none."""
    if lo >= len(arr):
        return -1
    i = np.argmax(arr[lo:] > thr)
    if arr[lo + i] > thr:
        return lo + i
    return -1


def _build_cands(ds, tf):
    t = ds.get_tf(tf)
    o, h, l, c = (t["open"].values, t["high"].values, t["low"].values,
                  t["close"].values)
    n = len(t)
    up = c > o
    dn = c < o
    out = {"long": [], "short": []}
    W = 30    # bars to find the liquidity run through the OB
    W2 = 90   # bars to find the failure/break

    # --- LONG setups: up-candle (bearish OB), dip below low, then break above high
    for b in np.where(up)[0]:
        zlo, zhi = l[b], h[b]
        k_dip = -1
        lo, hi = b + 1, min(n, b + 1 + W)
        if lo < hi:
            idx = np.nonzero(l[lo:hi] < zlo)[0]
            if len(idx):
                k_dip = lo + int(idx[0])
        kc_f = kw_f = -1
        if k_dip > 0:
            lo2, hi2 = k_dip + 1, min(n, k_dip + 1 + W2)
            if lo2 < hi2:
                ic = np.nonzero(c[lo2:hi2] > zhi)[0]
                iw = np.nonzero(h[lo2:hi2] > zhi)[0]
                kc_f = lo2 + int(ic[0]) if len(ic) else -1
                kw_f = lo2 + int(iw[0]) if len(iw) else -1
        # plain break (no liquidity dip required)
        kc_p = kw_p = -1
        lo3, hi3 = b + 1, min(n, b + 1 + W + W2)
        if lo3 < hi3:
            ic3 = np.nonzero(c[lo3:hi3] > zhi)[0]
            iw3 = np.nonzero(h[lo3:hi3] > zhi)[0]
            kc_p = lo3 + int(ic3[0]) if len(ic3) else -1
            kw_p = lo3 + int(iw3[0]) if len(iw3) else -1
        if kc_f < 0 and kw_f < 0 and kc_p < 0 and kw_p < 0:
            continue
        out["long"].append((int(b), float(zlo), float(zhi), int(k_dip),
                            int(kc_f), int(kw_f), int(kc_p), int(kw_p)))

    # --- SHORT setups: down-candle (bullish OB), spike above high, break below low
    for b in np.where(dn)[0]:
        zlo, zhi = l[b], h[b]
        k_dip = -1
        lo, hi = b + 1, min(n, b + 1 + W)
        if lo < hi:
            idx = np.nonzero(h[lo:hi] > zhi)[0]
            if len(idx):
                k_dip = lo + int(idx[0])
        kc_f = kw_f = -1
        if k_dip > 0:
            lo2, hi2 = k_dip + 1, min(n, k_dip + 1 + W2)
            if lo2 < hi2:
                ic = np.nonzero(c[lo2:hi2] < zlo)[0]
                iw = np.nonzero(l[lo2:hi2] < zlo)[0]
                kc_f = lo2 + int(ic[0]) if len(ic) else -1
                kw_f = lo2 + int(iw[0]) if len(iw) else -1
        kc_p = kw_p = -1
        lo3, hi3 = b + 1, min(n, b + 1 + W + W2)
        if lo3 < hi3:
            ic3 = np.nonzero(c[lo3:hi3] < zlo)[0]
            iw3 = np.nonzero(l[lo3:hi3] < zlo)[0]
            kc_p = lo3 + int(ic3[0]) if len(ic3) else -1
            kw_p = lo3 + int(iw3[0]) if len(iw3) else -1
        if kc_f < 0 and kw_f < 0 and kc_p < 0 and kw_p < 0:
            continue
        out["short"].append((int(b), float(zlo), float(zhi), int(k_dip),
                             int(kc_f), int(kw_f), int(kc_p), int(kw_p)))
    return out


# --------------------------------------------------------------------------- #
# Config
# --------------------------------------------------------------------------- #
@dataclass(frozen=True)
class Config:
    name: str
    arm: str = "breaker"          # breaker | mitigation
    tf: int = 5
    ob_zone: str = "range"        # range | body
    fail_def: str = "close"       # close | wick
    require_mss: bool = True
    require_fail: bool = True      # require the liquidity dip through the OB first
    mss_w: int = 2
    break_disp: float = 0.0       # break bar body >= break_disp * ATR
    use_zone: bool = True         # False -> ignore the OB zone (displacement retrace)
    zone_shift: float = 0.0       # entry = CE + zone_shift * zone_width (relative)
    continue_atr: float = 0.0     # mitigation: required extension beyond zone (ATR)
    extend_atr: float = 0.0       # generic: extension required before retrace
    entry_lvl: str = "prox"       # prox | ce | distal
    entry_mode: str = "limit"     # limit | confirm
    fill_mode: str = "improve"    # improve (gap-through -> open) | limit (always at L)
    retrace_wait: int = 120       # 1m bars to wait for the retrace
    inval_buf: float = 3.0        # pts beyond distal that kills the setup
    stop_mode: str = "zone"       # zone | extreme | breakext
    sl_buf: float = 1.0           # pts beyond structural stop
    min_risk_pts: float = 2.0
    tp_mode: str = "rr"           # rr | struct
    tp_R: float = 2.0
    struct_minR: float = 2.0
    struct_look: int = 60
    tp_maxR: float = 6.0
    session: str = "rth"          # rth | ny | all
    trend_filter: str = "none"    # none | ema50
    ema_span: int = 50
    max_hold: int = 240
    max_trades_day: int = 3
    cooldown_min: int = 5
    flat_hour: int = 16
    cost_pts: float = 1.0
    direction: str = "both"
    slip_pts: float = 0.0         # adverse slippage applied to STOP fills
    entrybar_target: bool = True  # allow target on the fill bar (else only stop)


# --------------------------------------------------------------------------- #
# Candidate -> trade list for a config
# --------------------------------------------------------------------------- #
def _session_ok(cfg, ds, pos):
    m = ds.mins[pos]
    if cfg.session == "rth":
        return (RTH_LO <= m < RTH_HI) and ds.dow[pos] < 5
    if cfg.session == "ny":
        return (NY_LO <= m < NY_HI) and ds.dow[pos] < 5
    return True


def gen_trades(ds, cfg):
    t = ds.get_tf(cfg.tf)
    to, th, tl, tc = (t["open"].values, t["high"].values, t["low"].values,
                      t["close"].values)
    last_pos = t["last_pos"].values
    ntf = len(t)
    atr = _atr(to, th, tl, tc, 14)
    ema = pd.Series(tc).ewm(span=cfg.ema_span, adjust=False).mean().values
    sh_idx, sl_idx = ds.swing_arr(cfg.tf, cfg.mss_w)

    o, h, l, c = ds.o, ds.h, ds.l, ds.c
    n = ds.n
    cands = ds.get_cands(cfg.tf)
    rows = []

    for side in ("long", "short"):
        if cfg.direction != "both" and cfg.direction != side:
            continue
        for (b, zlo_r, zhi_r, k_dip, kc_f, kw_f, kc_p, kw_p) in cands[side]:
            # choose the break bar
            if cfg.require_fail:
                if k_dip < 0:
                    continue
                k = kc_f if cfg.fail_def == "close" else kw_f
            else:
                k = kc_p if cfg.fail_def == "close" else kw_p
            if k < 0:
                continue
            k_liq = k_dip if (0 < k_dip <= k) else b
            # zone
            if cfg.ob_zone == "body":
                zlo = float(min(to[b], tc[b]))
                zhi = float(max(to[b], tc[b]))
            else:
                zlo, zhi = zlo_r, zhi_r
            if not (zhi > zlo):
                continue
            if not np.isfinite(atr[k]):
                continue
            # ---- displacement quality of the break bar ----
            if cfg.break_disp > 0:
                body = abs(tc[k] - to[k])
                if body < cfg.break_disp * atr[k]:
                    continue
            # ---- MSS (breaker) ----
            if cfg.require_mss:
                if side == "long":
                    j = bisect.bisect_right(sh_idx, k - cfg.mss_w) - 1
                    if j < 0 or sh_idx[j] <= b:
                        continue
                    sw = sh_idx[j]
                    if not (tc[k] > th[sw] and th[sw] > zhi):
                        continue
                else:
                    j = bisect.bisect_right(sl_idx, k - cfg.mss_w) - 1
                    if j < 0 or sl_idx[j] <= b:
                        continue
                    sw = sl_idx[j]
                    if not (tc[k] < tl[sw] and tl[sw] < zlo):
                        continue
            # ---- extension beyond zone required before retrace ----
            ext = 0.0
            if side == "long":
                ext = float(th[k_liq:k + 1].max()) - zhi
            else:
                ext = zlo - float(tl[k_liq:k + 1].min())
            need = 0.0
            if cfg.arm == "mitigation":
                need = cfg.continue_atr * atr[k]
            need = max(need, cfg.extend_atr * atr[k])
            if ext < need:
                continue
            # ---- trend filter (info known at break close) ----
            if cfg.trend_filter == "ema50":
                if side == "long" and not (tc[k] > ema[k]):
                    continue
                if side == "short" and not (tc[k] < ema[k]):
                    continue

            # ---- entry level ----
            zw = zhi - zlo
            if not cfg.use_zone:
                L = float(tc[k])
            else:
                if cfg.entry_lvl == "prox":
                    base = zhi if side == "long" else zlo
                elif cfg.entry_lvl == "ce":
                    base = 0.5 * (zlo + zhi)
                else:
                    base = zlo if side == "long" else zhi
                L = base + (cfg.zone_shift * zw if side == "long"
                            else -cfg.zone_shift * zw)
            start = int(last_pos[k]) + 1
            if start >= n:
                continue
            end = min(start + cfg.retrace_wait, n)
            ent_pos = -1
            ent_px = None
            for p in range(start, end):
                if cfg.entry_mode == "confirm":
                    if side == "long" and l[p] < (zlo - cfg.inval_buf):
                        break
                    if side == "short" and h[p] > (zhi + cfg.inval_buf):
                        break
                if side == "long" and l[p] <= L:
                    if cfg.entry_mode == "limit":
                        ent_pos = p
                        ent_px = float(L) if (cfg.fill_mode == "limit" or o[p] > L) else float(o[p])
                    else:
                        if c[p] >= L:
                            if p + 1 < end:
                                ent_pos = p + 1
                                ent_px = float(o[p + 1])
                    if ent_pos >= 0:
                        break
                if side == "short" and h[p] >= L:
                    if cfg.entry_mode == "limit":
                        ent_pos = p
                        ent_px = float(L) if (cfg.fill_mode == "limit" or o[p] < L) else float(o[p])
                    else:
                        if c[p] <= L:
                            if p + 1 < end:
                                ent_pos = p + 1
                                ent_px = float(o[p + 1])
                    if ent_pos >= 0:
                        break
            if ent_pos < 0 or ent_px is None:
                continue
            if not _session_ok(cfg, ds, ent_pos):
                continue
            # ---- stop ----
            if not cfg.use_zone:
                struct = float(tl[k]) if side == "long" else float(th[k])
            elif cfg.stop_mode == "zone":
                struct = zlo if side == "long" else zhi
            elif cfg.stop_mode == "extreme":
                if side == "long":
                    struct = min(zlo, float(tl[b:k + 1].min()))
                else:
                    struct = max(zhi, float(th[b:k + 1].max()))
            else:  # breakext
                if side == "long":
                    struct = float(tl[k_liq:k + 1].min())
                else:
                    struct = float(th[k_liq:k + 1].max())
            if side == "long":
                stop = struct - cfg.sl_buf
                if stop >= ent_px:
                    continue
                risk = ent_px - stop
            else:
                stop = struct + cfg.sl_buf
                if stop <= ent_px:
                    continue
                risk = stop - ent_px
            if risk < cfg.min_risk_pts:
                continue
            # ---- target ----
            if cfg.tp_mode == "rr":
                tgt = ent_px + cfg.tp_R * risk if side == "long" else ent_px - cfg.tp_R * risk
            else:
                # only swings CONFIRMED by the signal bar k are usable (s + mss_w <= k)
                kend = min(ntf - 1, k - cfg.mss_w)
                if side == "long":
                    lo_ = bisect.bisect_left(sh_idx, max(k_liq, k - cfg.struct_look))
                    hi_ = bisect.bisect_right(sh_idx, kend)
                    sub = sh_idx[lo_:hi_]
                    if len(sub):
                        pr = th[sub]
                        pr = pr[pr >= ent_px + cfg.struct_minR * risk]
                        tgt = float(pr.min()) if len(pr) else ent_px + cfg.struct_minR * risk
                    else:
                        tgt = ent_px + cfg.struct_minR * risk
                    tgt = min(tgt, ent_px + cfg.tp_maxR * risk)
                else:
                    lo_ = bisect.bisect_left(sl_idx, max(k_liq, k - cfg.struct_look))
                    hi_ = bisect.bisect_right(sl_idx, kend)
                    sub = sl_idx[lo_:hi_]
                    if len(sub):
                        pr = tl[sub]
                        pr = pr[pr <= ent_px - cfg.struct_minR * risk]
                        tgt = float(pr.max()) if len(pr) else ent_px - cfg.struct_minR * risk
                    else:
                        tgt = ent_px - cfg.struct_minR * risk
                    tgt = max(tgt, ent_px - cfg.tp_maxR * risk)
            if side == "long" and tgt <= ent_px:
                continue
            if side == "short" and tgt >= ent_px:
                continue
            rows.append(dict(
                side=side, b=int(b), brk=int(k), k_liq=int(k_liq),
                ent_pos=int(ent_pos), ent=float(ent_px), stop=float(stop),
                target=float(tgt), risk=float(risk), zlo=zlo, zhi=zhi,
                signal_pop=int(last_pos[k]),
            ))
    rows.sort(key=lambda r: r["ent_pos"])
    return rows


# --------------------------------------------------------------------------- #
# Sequential execution
# --------------------------------------------------------------------------- #
def run(ds, cfg, rows):
    if not rows:
        return pd.DataFrame()
    o, h, l, c = ds.o, ds.h, ds.l, ds.c
    n = ds.n
    mins = ds.mins
    sday = ds.sday
    trades = []
    last_exit = -10 ** 9
    day_count = {}
    for t in rows:
        ep = t["ent_pos"]
        if ep <= last_exit + cfg.cooldown_min:
            continue
        if ep >= n:
            continue
        d = sday[ep]
        if day_count.get(d, 0) >= cfg.max_trades_day:
            continue
        side = t["side"]
        entry = t["ent"]
        stop = t["stop"]
        target = t["target"]
        risk = t["risk"]
        flat_m = cfg.flat_hour * 60
        exit_px = None
        exit_pos = None
        reason = None
        hi = min(ep + cfg.max_hold, n)
        for j in range(ep, hi):
            if side == "long":
                if l[j] <= stop:
                    exit_px, exit_pos, reason = stop - cfg.slip_pts, j, "stop"; break
                if h[j] >= target and (j > ep or cfg.entrybar_target):
                    exit_px, exit_pos, reason = target, j, "target"; break
            else:
                if h[j] >= stop:
                    exit_px, exit_pos, reason = stop + cfg.slip_pts, j, "stop"; break
                if l[j] <= target and (j > ep or cfg.entrybar_target):
                    exit_px, exit_pos, reason = target, j, "target"; break
            if j > ep and (mins[j] >= flat_m or sday[j] != d):
                exit_px, exit_pos, reason = float(c[j]), j, "session_end"; break
        if exit_px is None:
            exit_pos = hi - 1
            exit_px = float(c[exit_pos])
            reason = "time_exit"
        gross = (exit_px - entry) if side == "long" else (entry - exit_px)
        R = (gross - cfg.cost_pts) / risk
        trades.append(dict(
            day=d, side=side, entry_time=ds.df.index[ep],
            exit_time=ds.df.index[exit_pos], entry=entry, stop=stop,
            target=target, exit=exit_px, risk=risk, R=float(R),
            gross=float(gross), reason=reason, b=t["b"], brk=t["brk"],
            ent_pos=int(ep), exit_pos=int(exit_pos),
        ))
        last_exit = exit_pos
        day_count[d] = day_count.get(d, 0) + 1
    return pd.DataFrame(trades)


# --------------------------------------------------------------------------- #
# Metrics / prop
# --------------------------------------------------------------------------- #
def metrics(tr):
    if tr.empty:
        return dict(n=0, trades_per_day=0.0, win_pct=0.0, avgR=0.0, pf=0.0,
                    R_per_month=0.0, days=0, t_stat=0.0, gross_avgR=0.0,
                    stop_rate=0.0, target_rate=0.0, other_rate=0.0,
                    med_hold_min=0.0)
    n = len(tr)
    nd = tr["day"].nunique()
    wins = tr["R"] > 0
    gw = tr.loc[tr["R"] > 0, "R"].sum()
    gl = -tr.loc[tr["R"] < 0, "R"].sum()
    pf = gw / gl if gl > 0 else 999.0
    t2 = tr.copy()
    t2["month"] = pd.to_datetime(t2["day"]).dt.to_period("M")
    rpm = t2.groupby("month")["R"].sum().mean()
    hold = (pd.to_datetime(tr["exit_time"]) - pd.to_datetime(tr["entry_time"])
            ).dt.total_seconds() / 60.0
    sd = tr["R"].std(ddof=1)
    return dict(
        n=int(n), trades_per_day=round(float(n / nd), 3),
        win_pct=round(float(100.0 * wins.mean()), 2),
        avgR=round(float(tr["R"].mean()), 4),
        gross_avgR=round(float(tr["gross"].div(tr["risk"]).mean()), 4),
        pf=round(float(pf), 3),
        R_per_month=round(float(rpm), 2), days=int(nd),
        t_stat=round(float(tr["R"].mean() / (sd / np.sqrt(n))), 2)
        if n > 2 and sd > 0 else 0.0,
        stop_rate=round(float(100.0 * (tr["reason"] == "stop").mean()), 1),
        target_rate=round(float(100.0 * (tr["reason"] == "target").mean()), 1),
        other_rate=round(float(100.0 * (~tr["reason"].isin(["stop", "target"])).mean()), 1),
        med_hold_min=round(float(hold.median()), 1),
    )


def prop_eval(tr, risk_pct):
    if tr.empty:
        return dict(pass_rate=0.0, fail_dd_rate=0.0, timeout_rate=0.0,
                    median_days=None, n_starts=0, n_pass=0)
    tr = tr.sort_values("entry_time").reset_index(drop=True)
    tr["_d"] = tr["entry_time"].dt.normalize()
    groups = list(tr.groupby("_d"))
    risk_dollars = risk_pct * PROP_ACCOUNT
    pass_days = []
    outcomes = []
    for s in range(len(groups)):
        equity = 0.0
        peak_eod = 0.0
        outcome = "TIMEOUT"
        dcount = 0
        for di in range(s, min(len(groups), s + PROP_MAX_DAYS)):
            dcount += 1
            day_pnl = 0.0
            day_broke = False
            for _, row in groups[di][1].iterrows():
                if day_broke:
                    break
                pnl = row["R"] * risk_dollars
                equity += pnl
                day_pnl += pnl
                if equity <= peak_eod - PROP_DD:
                    outcome = "FAIL_DD"; break
                if equity >= PROP_TARGET:
                    outcome = "PASS"; break
                if day_pnl <= -PROP_DAILY:
                    day_broke = True
            if outcome != "TIMEOUT":
                break
            if equity > peak_eod:
                peak_eod = equity
        outcomes.append(outcome)
        if outcome == "PASS":
            pass_days.append(dcount)
    nst = len(outcomes)
    return dict(
        pass_rate=round(100.0 * outcomes.count("PASS") / nst, 1),
        fail_dd_rate=round(100.0 * outcomes.count("FAIL_DD") / nst, 1),
        timeout_rate=round(100.0 * outcomes.count("TIMEOUT") / nst, 1),
        median_days=int(np.median(pass_days)) if pass_days else None,
        n_starts=nst, n_pass=len(pass_days),
    )


# --------------------------------------------------------------------------- #
# Random placebo
# --------------------------------------------------------------------------- #
def placebo(ds, cfg, rows, n_seeds=100, seed0=0):
    """Same number of trades, same days, random RTH entry bar + random side,
    risk drawn from the real risk distribution, TP = same RR, same costs."""
    if not rows:
        return dict(avgR=0.0, lo=0.0, hi=0.0, n=0)
    real_risks = np.array([r["risk"] for r in rows])
    ntr = len(rows)
    o, h, l, c = ds.o, ds.h, ds.l, ds.c
    n = ds.n
    rth_pos = np.where((ds.mins >= RTH_LO) & (ds.mins < RTH_HI) & (ds.dow < 5))[0]
    avgs = []
    for sd_ in range(n_seeds):
        rng = np.random.default_rng(seed0 + sd_)
        picks = rng.choice(rth_pos, size=min(ntr, len(rth_pos)), replace=False)
        picks = np.sort(picks)
        sim_rows = []
        for j, p in enumerate(picks):
            side = "long" if rng.random() < 0.5 else "short"
            risk = float(rng.choice(real_risks))
            entry = float(o[p])
            if side == "long":
                stop = entry - risk
                tgt = entry + cfg.tp_R * risk
            else:
                stop = entry + risk
                tgt = entry - cfg.tp_R * risk
            sim_rows.append(dict(side=side, ent_pos=int(p), ent=entry,
                                 stop=stop, target=tgt, risk=risk, b=0, brk=0))
        tr = run(ds, cfg, sim_rows)
        if not tr.empty:
            avgs.append(tr["R"].mean())
    avgs = np.array(avgs)
    return dict(avgR=round(float(avgs.mean()), 4),
                lo=round(float(np.percentile(avgs, 5)), 4),
                hi=round(float(np.percentile(avgs, 95)), 4),
                n=len(avgs))


# --------------------------------------------------------------------------- #
# Generic FVG-continuation baseline (comparable)
# --------------------------------------------------------------------------- #
def fvg_baseline(cfg_tf=15, gap_atr=0.35, tp_R=2.0, cost=1.0, sl_buf=1.0,
                 trend=True, ema_span=50, sl_mode="swing", swing_look=20,
                 entry_lvl="ce", disp=0.0, max_wait=120, max_trades_day=3,
                 cooldown_min=5):
    """Generic ICT FVG-continuation: 3-bar FVG + displacement, with-trend,
    LIMIT into the gap on first retrace, SL beyond gap/swing, TP = kR, RTH,
    flat at close, cost in points.  Comparable to the agent J leader."""
    def one(ds):
        t = ds.get_tf(cfg_tf)
        o, h, l, c = (t["open"].values, t["high"].values, t["low"].values,
                      t["close"].values)
        last_pos = t["last_pos"].values
        ntf = len(t)
        atr = _atr(o, h, l, c, 14)
        ema = pd.Series(c).ewm(span=ema_span, adjust=False).mean().values
        rows = []
        used_gap = set()
        for i in range(2, ntf - 1):
            if not np.isfinite(atr[i]):
                continue
            for side, is_gap in (("long", l[i] > h[i - 2]),
                                 ("short", h[i] < l[i - 2])):
                if not is_gap:
                    continue
                if side == "long":
                    zlo, zhi = h[i - 2], l[i]
                else:
                    zlo, zhi = h[i], l[i - 2]
                gap = zhi - zlo
                if gap < gap_atr * atr[i]:
                    continue
                if disp > 0 and abs(c[i] - o[i]) < disp * atr[i]:
                    continue
                if trend:
                    if side == "long" and not (c[i] > ema[i]):
                        continue
                    if side == "short" and not (c[i] < ema[i]):
                        continue
                if entry_lvl == "ce":
                    L = 0.5 * (zlo + zhi)
                elif entry_lvl == "prox":
                    L = zhi if side == "long" else zlo
                else:
                    L = zlo if side == "long" else zhi
                if side == "long":
                    sw = float(l[max(0, i - swing_look + 1):i + 1].min())
                    if sl_mode == "edge":
                        stop = zlo - sl_buf
                    elif sl_mode == "swing":
                        stop = sw - sl_buf
                    else:
                        stop = min(zlo, sw) - sl_buf
                else:
                    sw = float(h[max(0, i - swing_look + 1):i + 1].max())
                    if sl_mode == "edge":
                        stop = zhi + sl_buf
                    elif sl_mode == "swing":
                        stop = sw + sl_buf
                    else:
                        stop = max(zhi, sw) + sl_buf
                start = last_pos[i] + 1
                end = min(start + max_wait, ds.n)
                for p in range(start, end):
                    hit = (ds.l[p] <= L) if side == "long" else (ds.h[p] >= L)
                    if not hit:
                        continue
                    entry = float(L)
                    if side == "long":
                        if stop >= entry:
                            break
                        risk = entry - stop
                        tgt = entry + tp_R * risk
                    else:
                        if stop <= entry:
                            break
                        risk = stop - entry
                        tgt = entry - tp_R * risk
                    rows.append(dict(side=side, ent_pos=p, ent=entry, stop=stop,
                                     target=tgt, risk=risk, b=i, brk=i))
                    break
        rows.sort(key=lambda r: r["ent_pos"])
        c2 = Config(name="fvg", session="rth", flat_hour=16, cost_pts=cost,
                    max_trades_day=max_trades_day, cooldown_min=cooldown_min)
        return run(ds, c2, rows)
    return one


# --------------------------------------------------------------------------- #
# Year / half breakdown
# --------------------------------------------------------------------------- #
def slice_breakdown(tr, key, ds):
    if tr.empty:
        return {}
    t = tr.copy()
    t["year"] = pd.to_datetime(t["day"]).dt.year
    out = {}
    for y, g in t.groupby("year"):
        wins = g["R"] > 0
        gw = g.loc[g["R"] > 0, "R"].sum()
        gl = -g.loc[g["R"] < 0, "R"].sum()
        out[str(int(y))] = dict(n=int(len(g)),
                                win=round(float(100 * wins.mean()), 1),
                                avgR=round(float(g["R"].mean()), 4),
                                PF=round(float(gw / gl), 2) if gl > 0 else 999.0)
    return out


# --------------------------------------------------------------------------- #
# Evaluate one config across both datasets
# --------------------------------------------------------------------------- #
DATA = {}


def eval_cfg(cfg, verbose=False, with_placebo=False, placebo_seeds=60):
    out = {"name": cfg.name, "config": asdict(cfg), "periods": {}}
    for key in FILES:
        ds = DATA[key]
        rows = gen_trades(ds, cfg)
        tr = run(ds, cfg, rows)
        m = metrics(tr)
        out["periods"][key] = m
        if with_placebo:
            out["periods"][key]["placebo"] = placebo(ds, cfg, rows,
                                                     n_seeds=placebo_seeds)
        if verbose:
            print(f"[{cfg.name:36s}] {key:4s} n={m['n']:5d} {m['trades_per_day']:.2f}/d "
                  f"win={m['win_pct']:5.1f}% avgR={m['avgR']:+.4f} PF={m['pf']:.3f} "
                  f"Rm={m['R_per_month']:+.2f} t={m['t_stat']:+.2f} hold={m['med_hold_min']:.0f}m")
    i, o = out["periods"]["IS"], out["periods"]["OOS"]
    out["both_positive"] = bool(i["avgR"] > 0 and o["avgR"] > 0
                                and i["n"] >= 30 and o["n"] >= 30)
    out["min_avgR"] = round(min(i["avgR"], o["avgR"]), 4)
    out["mean_avgR"] = round((i["avgR"] + o["avgR"]) / 2, 4)
    return out


# --------------------------------------------------------------------------- #
# Variant builder
# --------------------------------------------------------------------------- #
def base(**kw):
    d = dict(name="x", arm="breaker", tf=5, ob_zone="range", fail_def="close",
             require_mss=True, require_fail=True, mss_w=2, entry_lvl="prox",
             entry_mode="limit", fill_mode="improve", retrace_wait=120,
             stop_mode="zone", sl_buf=1.0, min_risk_pts=2.0,
             tp_mode="rr", tp_R=2.0, session="rth", max_hold=240,
             max_trades_day=3, cooldown_min=5, flat_hour=16, cost_pts=1.0,
             break_disp=0.0, use_zone=True, zone_shift=0.0, continue_atr=0.0,
             extend_atr=0.0)
    d.update(kw)
    return d


def variants():
    V = []

    def add(name, **kw):
        d = base(**kw)
        d["name"] = name
        V.append(Config(**d))

    # ---- Round 1: clean concept scan, both arms, both directions, TFs
    for tf in (1, 5, 15):
        for el in ("prox", "ce"):
            add(f"R1_mss_tf{tf}_{el}", tf=tf, require_mss=True, entry_lvl=el)
            add(f"R1_mit_tf{tf}_{el}", tf=tf, require_mss=False, entry_lvl=el)
    add("R1_long_ce", tf=5, require_mss=True, entry_lvl="ce", direction="long")
    add("R1_short_ce", tf=5, require_mss=True, entry_lvl="ce", direction="short")

    # ---- Round 2: DEFINITION levers (5m, CE entry = the leader)
    B2 = dict(tf=5, require_mss=True, entry_lvl="ce")
    for fd in ("wick", "close"):
        add(f"R2_fail_{fd}", fail_def=fd, **B2)
    for sm in ("zone", "extreme", "breakext"):
        add(f"R2_stop_{sm}", stop_mode=sm, **B2)
    for tp in (1.5, 2.5, 3.0, 4.0):
        add(f"R2_tp{tp}", tp_R=tp, **B2)
    add("R2_struct", tp_mode="struct", **B2)
    add("R2_confirm", entry_mode="confirm", **B2)
    for ses in ("rth", "ny", "all"):
        add(f"R2_sess_{ses}", session=ses, **B2)
    add("R2_ema", trend_filter="ema50", **B2)
    add("R2_body", ob_zone="body", **B2)
    for w in (1, 3):
        add(f"R2_mssw{w}", mss_w=w, **B2)
    for ex in (0.2, 0.4):
        add(f"R2_ext{ex}", extend_atr=ex, **B2)
    for bd in (0.3, 0.5, 0.8):
        add(f"R2_bdisp{bd}", break_disp=bd, **B2)
    for mt in (1, 2, 5):
        add(f"R2_mt{mt}", max_trades_day=mt, **B2)
    # TF / level sweep with MSS off (mitigation)
    for tf in (1, 5, 15):
        for el in ("prox", "ce", "distal"):
            add(f"R2_mit_tf{tf}_{el}", tf=tf, require_mss=False, entry_lvl=el)

    # ---- Round 3: the three honesty controls --------------------------------
    B3 = dict(tf=5, require_mss=True, entry_lvl="ce")
    add("R3_nofail", require_fail=False, **B3)              # plain OB-break retrace
    add("R3_nozone", use_zone=False, **B3)                  # displacement retrace
    for zs in (-0.5, -0.25, 0.25, 0.5):
        add(f"R3_shift{zs}", zone_shift=zs, **B3)
    add("R3_nofail_nozone", require_fail=False, use_zone=False, **B3)
    for tf in (1, 15):
        add(f"R3_nofail_tf{tf}", tf=tf, require_fail=False, require_mss=True, entry_lvl="ce")
        add(f"R3_nozone_tf{tf}", tf=tf, use_zone=False, require_mss=True, entry_lvl="ce")

    # ---- Round 4: combos / pyramid
    combos = [
        ("R4_c1", dict(tf=5, entry_lvl="ce", tp_R=2.0)),
        ("R4_c2", dict(tf=5, entry_lvl="ce", tp_R=2.0, break_disp=0.3)),
        ("R4_c3", dict(tf=5, entry_lvl="ce", tp_R=2.0, session="ny")),
        ("R4_c4", dict(tf=5, entry_lvl="ce", tp_R=2.0, stop_mode="extreme")),
        ("R4_c5", dict(tf=5, entry_lvl="ce", tp_R=2.0, trend_filter="ema50")),
        ("R4_c6", dict(tf=5, entry_lvl="ce", tp_R=2.0, max_trades_day=5, cooldown_min=0)),
        ("R4_c7", dict(tf=5, entry_lvl="ce", tp_R=2.0, session="ny", break_disp=0.3)),
        ("R4_c8", dict(tf=15, entry_lvl="ce", tp_R=2.0)),
        ("R4_c9", dict(tf=15, entry_lvl="ce", tp_R=2.0, break_disp=0.3, trend_filter="ema50")),
        ("R4_c10", dict(tf=1, entry_lvl="ce", tp_R=2.0, break_disp=0.3)),
    ]
    for nm, kw in combos:
        add(nm, require_mss=True, **kw)
    return V


# --------------------------------------------------------------------------- #
# Attribution
# --------------------------------------------------------------------------- #
def attribution(best_cfg):
    """Toggle each component of the chosen config."""
    B = asdict(best_cfg)
    B.pop("name")
    toggles = []

    def t(name, **kw):
        d = dict(B); d.update(kw); d["name"] = name
        toggles.append((name, Config(**d)))

    t("BASE")
    t("BASE_STRICT(no fill-bar target)", entrybar_target=False)
    t("BASE_STRICT+slip1", entrybar_target=False, slip_pts=1.0)
    t("strict+slip1+cost2", entrybar_target=False, slip_pts=1.0, cost_pts=2.0)
    t("no_MSS", require_mss=False)
    t("no_FAIL_dip", require_fail=False)          # -> plain OB-break retrace
    t("NO_ZONE(disp_retrace)", use_zone=False)
    t("nozone_STRICT", use_zone=False, entrybar_target=False)
    t("nofail_STRICT", require_fail=False, entrybar_target=False)
    t("fail_wick", fail_def="wick")
    t("entry_prox", entry_lvl="prox")
    t("entry_distal", entry_lvl="distal")
    t("shift_-0.25", zone_shift=-0.25)
    t("shift_+0.25", zone_shift=0.25)
    t("stop_extreme", stop_mode="extreme")
    t("stop_breakext", stop_mode="breakext")
    t("tp1.5", tp_R=1.5)
    t("tp3", tp_R=3.0)
    t("tp_struct", tp_mode="struct")
    t("tp3_STRICT", tp_R=3.0, entrybar_target=False)
    t("sess_all", session="all")
    t("sess_ny", session="ny")
    t("ema_filter", trend_filter="ema50")
    t("ob_body", ob_zone="body")
    t("break_disp0.3", break_disp=0.3)
    t("break_disp0.5", break_disp=0.5)
    t("extend0.4", extend_atr=0.4)
    t("confirm_entry", entry_mode="confirm")
    t("fill_strict_limit", fill_mode="limit")
    t("cost0.5", cost_pts=0.5)
    t("cost2.0", cost_pts=2.0)
    t("slip_1pt", slip_pts=1.0)
    t("slip_2pt", slip_pts=2.0)
    t("maxhold60", max_hold=60)
    t("trades1", max_trades_day=1)
    t("trades5", max_trades_day=5)
    t("mss_w1", mss_w=1)
    t("mss_w3", mss_w=3)
    out = {}
    for nm, cfg in toggles:
        r = eval_cfg(cfg)
        out[nm] = {"IS": r["periods"]["IS"], "OOS": r["periods"]["OOS"],
                   "both_positive": r["both_positive"], "min_avgR": r["min_avgR"]}
    return out


# --------------------------------------------------------------------------- #
# Extra diagnostics
# --------------------------------------------------------------------------- #
def halves(tr):
    if tr.empty or len(tr) < 10:
        return {}
    t = tr.sort_values("entry_time").reset_index(drop=True)
    m = len(t) // 2
    out = {}
    for nm, g in (("H1", t.iloc[:m]), ("H2", t.iloc[m:])):
        gw = g.loc[g["R"] > 0, "R"].sum()
        gl = -g.loc[g["R"] < 0, "R"].sum()
        out[nm] = dict(n=int(len(g)), avgR=round(float(g["R"].mean()), 4),
                       PF=round(float(gw / gl), 2) if gl > 0 else 999.0)
    return out


def breakdown(tr, by):
    if tr.empty:
        return {}
    t = tr.copy()
    if by == "side":
        key = t["side"]
    elif by == "hour":
        key = pd.to_datetime(t["entry_time"]).dt.hour
    elif by == "dow":
        key = pd.to_datetime(t["entry_time"]).dt.dayofweek
    else:
        key = t["reason"]
    out = {}
    for k, g in t.groupby(key):
        gw = g.loc[g["R"] > 0, "R"].sum()
        gl = -g.loc[g["R"] < 0, "R"].sum()
        out[str(k)] = dict(n=int(len(g)),
                           win=round(float(100 * (g["R"] > 0).mean()), 1),
                           avgR=round(float(g["R"].mean()), 4),
                           PF=round(float(gw / gl), 2) if gl > 0 else 999.0)
    return out


def robustness(best_cfg):
    """+-param perturbations; count how many stay positive in BOTH."""
    from dataclasses import replace as _r
    B = asdict(best_cfg); B.pop("name")
    perts = []

    def p(name, **kw):
        d = dict(B); d.update(kw); d["name"] = name
        perts.append((name, Config(**d)))

    p("base")
    for tf in (1, 5, 15, 30):
        p(f"tf{tf}", tf=tf)
    for lv in ("prox", "ce", "distal"):
        p(f"lvl_{lv}", entry_lvl=lv)
    for tp in (1.5, 2.5, 3.0):
        p(f"tp{tp}", tp_R=tp)
    for sm in ("zone", "extreme", "breakext"):
        p(f"stop_{sm}", stop_mode=sm)
    for sb in (0.5, 2.0, 3.0):
        p(f"slbuf{sb}", sl_buf=sb)
    for ses in ("rth", "ny", "all"):
        p(f"sess_{ses}", session=ses)
    for mw in (1, 3):
        p(f"mssw{mw}", mss_w=mw)
    for rw in (60, 240):
        p(f"wait{rw}", retrace_wait=rw)
    for bd in (0.3, 0.5):
        p(f"bdisp{bd}", break_disp=bd)
    p("mss_off", require_mss=False)
    p("nofail", require_fail=False)
    p("nozone", use_zone=False)
    p("ema", trend_filter="ema50")
    p("body", ob_zone="body")
    p("cost2", cost_pts=2.0)
    p("cost05", cost_pts=0.5)
    out = {}
    n_both = 0
    for nm, cfg in perts:
        r = eval_cfg(cfg)
        out[nm] = {"IS_avgR": r["periods"]["IS"]["avgR"],
                   "OOS_avgR": r["periods"]["OOS"]["avgR"],
                   "n": [r["periods"]["IS"]["n"], r["periods"]["OOS"]["n"]],
                   "both_positive": r["both_positive"]}
        n_both += int(r["both_positive"])
    return out, n_both, len(perts)


# --------------------------------------------------------------------------- #
# Main
# --------------------------------------------------------------------------- #
def main(argv):
    t0 = time.time()
    from dataclasses import replace as _replace
    for key, path in FILES.items():
        DATA[key] = DS(key, path)
        print(f"loaded {key}: {DATA[key].n} bars  {DATA[key].df.index.min()} .. "
              f"{DATA[key].df.index.max()}", flush=True)

    cfgs = variants()
    results = {}
    cache_path = "/tmp/opencode/agent_Y_variants_cache.json"
    import os
    if os.path.exists(cache_path):
        try:
            with open(cache_path) as f:
                results = json.load(f)
            print(f"loaded {len(results)} cached variant results", flush=True)
        except Exception:
            results = {}
    if not results:
        for cfg in cfgs:
            results[cfg.name] = eval_cfg(cfg, verbose=True)
        with open(cache_path, "w") as f:
            json.dump(results, f, default=str)

    ranked = sorted(results.values(), key=lambda r: (-r["both_positive"], -r["min_avgR"]))
    print("\n----- ranked NAIVE (both_positive first, by worst-period avgR) -----", flush=True)
    for r in ranked[:18]:
        i, o = r["periods"]["IS"], r["periods"]["OOS"]
        print(f"{'PASS' if r['both_positive'] else 'fail'} {r['name']:34s} "
              f"IS avgR={i['avgR']:+.4f} PF={i['pf']:.2f} t={i['t_stat']:+.2f} n={i['n']:4d} | "
              f"OOS avgR={o['avgR']:+.4f} PF={o['pf']:.2f} t={o['t_stat']:+.2f} n={o['n']:4d}")
    n_pass = sum(1 for r in results.values() if r["both_positive"])
    print(f"\n{n_pass}/{len(results)} variants positive in BOTH regimes (naive)", flush=True)

    elig = [r for r in ranked if r["both_positive"] and r["periods"]["IS"]["n"] >= 200
            and r["periods"]["OOS"]["n"] >= 200]
    best = elig[0] if elig else ranked[0]
    best_cfg = Config(**{k: v for k, v in best["config"].items() if k != "name"},
                      name=best["name"])
    print(f"\nBEST (naive) = {best['name']}", flush=True)

    # ---- STRICT intrabar variant of best (no target on the fill bar) ----------
    strict_cfg = _replace(best_cfg, name=best_cfg.name + "_STRICT",
                          entrybar_target=False)
    slip_cfg = _replace(best_cfg, name=best_cfg.name + "_STRICT_slip1",
                        entrybar_target=False, slip_pts=1.0)

    def pair_eval(cfg):
        out = {}
        for key in FILES:
            ds = DATA[key]
            tr = run(ds, cfg, gen_trades(ds, cfg))
            out[key] = metrics(tr)
        return out

    strict_period = pair_eval(strict_cfg)
    slip_period = pair_eval(slip_cfg)
    print(f"STRICT  IS avgR={strict_period['IS']['avgR']:+.4f} "
          f"OOS avgR={strict_period['OOS']['avgR']:+.4f}", flush=True)
    print(f"STRICT+slip1  IS avgR={slip_period['IS']['avgR']:+.4f} "
          f"OOS avgR={slip_period['OOS']['avgR']:+.4f}", flush=True)

    # ---- deep dive on best (naive) -------------------------------------------
    period, prop, years, hl, bd, placebos, samebar = {}, {}, {}, {}, {}, {}, {}
    strict_prop = {}
    for key in FILES:
        ds = DATA[key]
        rows = gen_trades(ds, best_cfg)
        tr = run(ds, best_cfg, rows)
        period[key] = metrics(tr)
        prop[key] = {f"{r*100:.2f}%": prop_eval(tr, r) for r in RISK_LEVELS}
        years[key] = slice_breakdown(tr, key, ds)
        hl[key] = halves(tr)
        bd[key] = {"side": breakdown(tr, "side"), "hour": breakdown(tr, "hour"),
                   "dow": breakdown(tr, "dow"), "reason": breakdown(tr, "reason")}
        placebos[key] = placebo(ds, best_cfg, rows, n_seeds=150)
        samebar[key] = round(float((tr["exit_pos"] == tr["ent_pos"]).mean()), 3)
        # strict prop (honest)
        trs = run(ds, strict_cfg, gen_trades(ds, strict_cfg))
        strict_prop[key] = {f"{r*100:.2f}%": prop_eval(trs, r) for r in RISK_LEVELS}
        print(f"[{key}] n={period[key]['n']} avgR={period[key]['avgR']:+.4f} "
              f"same_bar_exit={samebar[key]} hold_med={period[key]['med_hold_min']}m "
              f"placebo={placebos[key]['avgR']:+.3f}", flush=True)
        print(f"      prop-naive " + " | ".join(
            f"{k} pass={v['pass_rate']}% dd={v['fail_dd_rate']}% med={v['median_days']}d"
            for k, v in prop[key].items()), flush=True)
        print(f"      prop-STRICT " + " | ".join(
            f"{k} pass={v['pass_rate']}% dd={v['fail_dd_rate']}% med={v['median_days']}d"
            for k, v in strict_prop[key].items()), flush=True)

    # ---- attribution
    print("\n===== ATTRIBUTION (naive) =====", flush=True)
    attr = attribution(best_cfg)
    for nm, v in attr.items():
        print(f"{nm:28s} IS={v['IS']['avgR']:+.4f} OOS={v['OOS']['avgR']:+.4f} "
              f"both={'Y' if v['both_positive'] else 'n'}", flush=True)

    # ---- robustness
    print("\n===== ROBUSTNESS (naive) =====", flush=True)
    rob, n_both, n_tot = robustness(best_cfg)
    print(f"{n_both}/{n_tot} perturbations positive in BOTH (naive)")
    for nm, v in rob.items():
        print(f"  {nm:16s} IS={v['IS_avgR']:+.4f} OOS={v['OOS_avgR']:+.4f} "
              f"{'PASS' if v['both_positive'] else 'fail'}", flush=True)

    # ---- FVG-continuation baseline
    print("\n===== FVG CONTINUATION BASELINE =====", flush=True)
    fvg_out = {}
    fvg_cfgs = [
        ("15m_edge_mt1", dict(cfg_tf=15, sl_mode="edge", entry_lvl="ce", max_wait=40, max_trades_day=1)),
        ("15m_swing_mt2", dict(cfg_tf=15, sl_mode="swing", entry_lvl="ce", max_wait=40, max_trades_day=2)),
        ("5m_edge_mt2", dict(cfg_tf=5, sl_mode="edge", entry_lvl="ce", max_wait=40, max_trades_day=2)),
        ("15m_edge_prox_mt2", dict(cfg_tf=15, sl_mode="edge", entry_lvl="prox", max_wait=40, max_trades_day=2)),
    ]
    for nm, g in fvg_cfgs:
        fn = fvg_baseline(**g)
        fvg_out[nm] = {}
        for key in FILES:
            m = metrics(fn(DATA[key]))
            fvg_out[nm][key] = {k: m[k] for k in ("n", "trades_per_day", "win_pct",
                                                  "avgR", "pf", "t_stat")}
        print(f"  {nm:20s} IS avgR={fvg_out[nm]['IS']['avgR']:+.4f} "
              f"OOS avgR={fvg_out[nm]['OOS']['avgR']:+.4f}", flush=True)

    # ---- verdict (STRICT intrabar gate) --------------------------------------
    naive_gate = (period["IS"]["avgR"] > 0 and period["OOS"]["avgR"] > 0)
    strict_gate = (strict_period["IS"]["avgR"] > 0 and strict_period["OOS"]["avgR"] > 0
                   and strict_period["IS"]["n"] >= 30 and strict_period["OOS"]["n"] >= 30)
    slip_gate = (slip_period["IS"]["avgR"] > 0 and slip_period["OOS"]["avgR"] > 0)
    zone_bearing = (period["IS"]["avgR"] - attr["NO_ZONE(disp_retrace)"]["IS"]["avgR"] > 0.05
                    and period["OOS"]["avgR"] - attr["NO_ZONE(disp_retrace)"]["OOS"]["avgR"] > 0.05)
    fail_bearing = (period["IS"]["avgR"] - attr["no_FAIL_dip"]["IS"]["avgR"] > 0.03
                    and period["OOS"]["avgR"] - attr["no_FAIL_dip"]["OOS"]["avgR"] > 0.03)
    if not strict_gate:
        verdict = "failed"
    elif naive_gate and zone_bearing and fail_bearing:
        verdict = "works"
    else:
        verdict = "works (thin)"
    print(f"\nVERDICT = {verdict}  naive_gate={naive_gate} strict_gate={strict_gate} "
          f"slip_gate={slip_gate} samebar={samebar} zone_bearing(naive)={zone_bearing} "
          f"fail_bearing(naive)={fail_bearing} robust={n_both}/{n_tot}")

    wins_where = {
        "naive_2R_scalp_looks_strong": {"IS": period["IS"]["avgR"], "OOS": period["OOS"]["avgR"]},
        "same_bar_exit_fraction": samebar,
        "zone_is_load_bearing_in_naive_regime": zone_bearing,
        "fail_dip_adds_in_naive_regime": fail_bearing,
        "beat_placebo": {k: placebos[k]["avgR"] for k in FILES},
        "MSS_toggle_inert": attr["no_MSS"]["IS"]["avgR"] == period["IS"]["avgR"],
        "survives_cost_2pt_naive": (attr["cost2.0"]["IS"]["avgR"] > 0
                                    and attr["cost2.0"]["OOS"]["avgR"] > 0),
    }
    loses_where = {
        "STRICT_no_fillbar_target": {"IS": strict_period["IS"]["avgR"],
                                     "OOS": strict_period["OOS"]["avgR"]},
        "STRICT_slip1": {"IS": slip_period["IS"]["avgR"], "OOS": slip_period["OOS"]["avgR"]},
        "nozone_naive": {"IS": attr["NO_ZONE(disp_retrace)"]["IS"]["avgR"],
                         "OOS": attr["NO_ZONE(disp_retrace)"]["OOS"]["avgR"]},
        "nozone_STRICT": {"IS": attr["nozone_STRICT"]["IS"]["avgR"],
                          "OOS": attr["nozone_STRICT"]["OOS"]["avgR"]},
        "nofail_STRICT": {"IS": attr["nofail_STRICT"]["IS"]["avgR"],
                          "OOS": attr["nofail_STRICT"]["OOS"]["avgR"]},
        "all_hours_naive": {"IS": attr["sess_all"]["IS"]["avgR"],
                            "OOS": attr["sess_all"]["OOS"]["avgR"]},
        "confirm_entry": {"IS": attr["confirm_entry"]["IS"]["avgR"],
                          "OOS": attr["confirm_entry"]["OOS"]["avgR"]},
        "generic_FVG_baseline": {k: fvg_out[k]["IS"]["avgR"] for k in fvg_out},
    }

    notes = (
        f"{len(results)} variants run (+{n_tot} perturbations). NAIVE (allowing the "
        f"target to be hit on the SAME 1m bar that fills the limit) looks strong: "
        f"IS {period['IS']['avgR']:+.3f} / OOS {period['OOS']['avgR']:+.3f} R, "
        f"PF {period['IS']['pf']:.2f}/{period['OOS']['pf']:.2f}, prop 0.5% pass "
        f"{prop['IS']['0.50%']['pass_rate']}%/{prop['OOS']['0.50%']['pass_rate']}%. "
        f"BUT {samebar['IS']*100:.0f}%/{samebar['OOS']*100:.0f}% of trades resolve on "
        f"the fill bar; the bar's high may precede the limit fill, so this is "
        f"intrabar-unverifiable. Requiring the target on a LATER bar (STRICT) collapses "
        f"it: IS {strict_period['IS']['avgR']:+.3f} / OOS {strict_period['OOS']['avgR']:+.3f}; "
        f"adding 1pt stop slippage: {slip_period['IS']['avgR']:+.3f}/{slip_period['OOS']['avgR']:+.3f}. "
        f"In the naive regime the failed-OB ZONE is load-bearing (nozone -> "
        f"{attr['NO_ZONE(disp_retrace)']['IS']['avgR']:+.3f}/{attr['NO_ZONE(disp_retrace)']['OOS']['avgR']:+.3f}) "
        f"and the liquidity-dip adds ~25% (nofail -> "
        f"{attr['no_FAIL_dip']['IS']['avgR']:+.3f}/{attr['no_FAIL_dip']['OOS']['avgR']:+.3f}), "
        f"but MSS is inert. Under STRICT intrabar everything is flat/negative "
        f"(zone {attr['nozone_STRICT']['IS']['avgR']:+.3f}, nofail "
        f"{attr['nofail_STRICT']['IS']['avgR']:+.3f}). Generic FVG-continuation "
        f"baseline is negative. Verdict: FAILED - the apparent polarity-flip edge is "
        f"an intrabar fill artifact, not a tradeable breaker/mitigation effect."
    )
    out = {
        "concept": "Breaker Block & Mitigation Block (failed-OB polarity flip)",
        "agent": "Y",
        "verdict": verdict,
        "best_config": asdict(best_cfg),
        "IS": period["IS"],
        "OOS": period["OOS"],
        "IS_strict": strict_period["IS"],
        "OOS_strict": strict_period["OOS"],
        "IS_strict_slip1": slip_period["IS"],
        "OOS_strict_slip1": slip_period["OOS"],
        "same_bar_exit_fraction": samebar,
        "IS_prop": prop["IS"],
        "OOS_prop": prop["OOS"],
        "IS_prop_strict": strict_prop["IS"],
        "OOS_prop_strict": strict_prop["OOS"],
        "IS_years": years["IS"],
        "OOS_years": years["OOS"],
        "IS_halves": hl["IS"],
        "OOS_halves": hl["OOS"],
        "IS_breakdown": bd["IS"],
        "OOS_breakdown": bd["OOS"],
        "attribution": attr,
        "prop": prop,
        "placebo": placebos,
        "fvg_baseline": fvg_out,
        "robustness": {"n_both": n_both, "n_total": n_tot, "items": rob},
        "wins_where": wins_where,
        "loses_where": loses_where,
        "n_variants": len(results),
        "n_both_positive": n_pass,
        "ranked": [(r["name"], r["both_positive"], r["min_avgR"]) for r in ranked],
        "all_results": {k: {"IS": v["periods"]["IS"], "OOS": v["periods"]["OOS"],
                            "both": v["both_positive"]} for k, v in results.items()},
        "notes": notes,
        "runtime_sec": round(time.time() - t0, 1),
    }
    with open("/tmp/opencode/agent_Y_result.json", "w") as f:
        json.dump(out, f, indent=2, default=str)
    print(f"\nwrote /tmp/opencode/agent_Y_result.json ({out['runtime_sec']}s)")


if __name__ == "__main__":
    main(sys.argv)

