#!/usr/bin/env python
"""
Agent Z - ICT Power of 3 / AMD (Accumulation -> Manipulation -> Distribution) on NQ.

Model:
  (1) ACCUMULATION = a consolidation range built from candle BODIES (not wicks).
      Definition A: Asian session range  20:00-02:00 ET
      Definition B: pre-market range     07:00-09:30 ET
  (2) MANIPULATION = a "Judas swing": sharp displacement OUT of the range that
      FAILS and closes back inside, sweeping one extreme. Deviation must exceed the
      range boundary by a volatility-scaled buffer and reverse within N minutes.
  (3) DISTRIBUTION = the real move OPPOSITE to the manipulation (bullish day = sweep
      low then go long; bearish = sweep high then short).

Entry models:
  a) close_inside : naive - enter on the close back inside the range.
  b) mss          : wait for MSS/CHoCH (close beyond most recent opposing swing),
                    enter next bar.
  c) mss_fvg      : after MSS, limit at the first FVG left by the MSS leg, on retest.
  d) box          : retest of the swept range boundary (box setup), limit entry.

Stop = beyond manipulation extreme + pad.
Targets = opposite range extreme; fixed 2R/3R/4R; 2sigma/4sigma of the manipulation leg.

Toggles: daily bias (prior-day direction), manipulation session (London / NY),
session gate, body-vs-wick range, buffer, reversal-time-limit.

CRITICAL ATTRIBUTION: does the AMD story add over a plain sweep-reversal? Toggle the
accumulation-range requirement (range -> prior-day H/L or recent swing), the buffer,
the reversal time limit, the reversal direction (reversal vs continuation), and bias.

No look-ahead: signals on bar close, fill next bar open; limit fills at OPEN if the
fill bar gapped through the limit. Stop checked BEFORE target within a bar.
One position at a time. Cost 1.0 NQ pt (reported at 0.5 / 2.0 too).

Run: python /tmp/opencode/agent_Z_amd.py [quick|full]
Out: /tmp/opencode/agent_Z_result.json
"""

import json
import sys
import time
import warnings
from dataclasses import dataclass, field

import numpy as np
import pandas as pd

warnings.filterwarnings("ignore")

TZ = "America/New_York"
FILES = {
    "IS_2025_2026": "/tmp/opencode/duka_nq_1m.pkl",
    "OOS_2022_2024": "/tmp/opencode/duka_nq_2022_2024.pkl",
}

# prop (MFF $50k Builder)
PROP_TARGET = 3000.0
PROP_DD = 2000.0            # EOD-trailing
PROP_DAILY = 1000.0         # daily loss soft-stop
PROP_ACCOUNT = 50000.0
PROP_MAX_DAYS = 60
RISK_LEVELS = [0.0025, 0.005, 0.0075]   # $125 / $250 / $375 per R

COST_DEFAULT = 1.0          # NQ points round trip
KZ = {
    "london": (120, 300),    # 02:00-05:00 ET
    "ny_am": (420, 600),     # 07:00-10:00 ET (NY AM kill zone)
    "rth_open": (570, 720),  # 09:30-12:00 ET
    "rth_all": (570, 960),   # 09:30-16:00 ET
}
RANGE = {
    "asia": (1200, 120),     # 20:00-02:00 ET (spans midnight)
    "premkt": (420, 570),    # 07:00-09:30 ET
}


# --------------------------------------------------------------------------- #
# Data
# --------------------------------------------------------------------------- #
class Data:
    def __init__(self, path):
        df = pd.read_pickle(path)
        if df.index.tz is None:
            df.index = df.index.tz_localize("UTC")
        df = df.tz_convert(TZ)
        df = df[["open", "high", "low", "close", "volume"]].copy()
        df = df[~df.index.duplicated(keep="first")].sort_index()
        self.idx = df.index
        self.o = df["open"].to_numpy(float)
        self.h = df["high"].to_numpy(float)
        self.l = df["low"].to_numpy(float)
        self.c = df["close"].to_numpy(float)
        self.mins = (df.index.hour * 60 + df.index.minute).to_numpy(int)
        # session day: +7h so evening (>=17:00 ET) belongs to the next calendar day
        self.sday = (df.index + pd.Timedelta(hours=7)).floor("D")
        self.sday_code = ((self.sday - self.sday[0]).days).to_numpy(int)
        # ATR14 (1m) simple average of true range
        prev_c = np.concatenate([[self.c[0]], self.c[:-1]])
        tr = np.maximum.reduce([self.h - self.l, np.abs(self.h - prev_c), np.abs(self.l - prev_c)])
        self.atr = pd.Series(tr).rolling(14, min_periods=5).mean().to_numpy()
        # session groups
        self.days = sorted(set(self.sday_code.tolist()))
        self.day_pos = {d: np.where(self.sday_code == d)[0] for d in self.days}
        # prior-day levels + RTH open/close per session for bias
        self.prev_hi = {}
        self.prev_lo = {}
        self.prev_close = {}
        self.prev_open = {}
        self.bias = {}
        prior = None
        for d in self.days:
            pos = self.day_pos[d]
            if len(pos) < 30:
                prior = None
                continue
            rth = pos[(self.mins[pos] >= 570) & (self.mins[pos] < 960)]
            if prior is not None:
                self.prev_hi[d] = prior["hi"]
                self.prev_lo[d] = prior["lo"]
                # prior-day RTH direction
                b = 0
                if prior["rth_close"] > prior["rth_open"]:
                    b = 1
                elif prior["rth_close"] < prior["rth_open"]:
                    b = -1
                self.bias[d] = b
                self.prev_close[d] = prior["rth_close"]
                self.prev_open[d] = prior["rth_open"]
            if len(rth) >= 10:
                cur = dict(hi=float(self.h[pos].max()), lo=float(self.l[pos].min()),
                           rth_open=float(self.o[rth[0]]), rth_close=float(self.c[rth[-1]]))
            else:
                cur = dict(hi=float(self.h[pos].max()), lo=float(self.l[pos].min()),
                           rth_open=float(self.o[pos[0]]), rth_close=float(self.c[pos[-1]]))
            prior = cur


# --------------------------------------------------------------------------- #
# Config
# --------------------------------------------------------------------------- #
DEFAULT = dict(
    range_type="asia", range_by="body",         # body | wick
    kz="ny_am",                                  # london | ny_am | rth_open | rth_all
    entry="close_inside",                        # close_inside | mss | mss_fvg | box
    direction="reversal",                        # reversal | continuation
    side="both",                                 # both | long | short
    bias="none",                                 # none | align | inverse
    target="opp",                                # opp | 2R | 3R | 4R | 2sig | 4sig
    # manipulation / sweep
    buf_atr=0.10, buf_rng=0.0, buf_pts=1.0,      # volatility-scaled + fixed sweep buffer
    rev_inside=0.0,                              # close-back-inside confirmation (pts)
    max_rev_min=90,                              # reverse within N minutes of sweep
    leg_sigma_min=5,                             # min bars in leg for sigma estimate
    # stop / entry
    sl_pad=1.0,                                  # pad beyond sweep extreme
    limit_wait=60,                               # bars to wait for limit fill (box / fvg)
    # filters
    min_range_pts=0.0, max_range_pts=0.0,
    min_range_bars=30,
    disp_atr=0.0,                                # sweep displacement >= k*ATR (0=off)
    # bookkeeping
    max_trades=1,
    max_hold=240,                                # bars
    level_src="range",                           # range | pdhl | swing (attribution)
    swing_n=60,
    cost_pts=COST_DEFAULT,
)


def cfg(name, **kw):
    c = dict(DEFAULT)
    c.update(kw)
    c["name"] = name
    return c


# --------------------------------------------------------------------------- #
# Simulation
# --------------------------------------------------------------------------- #
def _tgt(side, entry, rdist, cfgc, lvl_hi, lvl_lo, sigma):
    tm = cfgc["target"]
    if tm == "opp":
        t = lvl_hi if side == "long" else lvl_lo
        if (side == "long" and t <= entry) or (side == "short" and t >= entry):
            return None
        return t
    if tm in ("2R", "3R", "4R"):
        k = float(tm[0])
        return entry + k * rdist if side == "long" else entry - k * rdist
    if tm in ("2sig", "4sig"):
        k = float(tm[0])
        return entry + k * sigma if side == "long" else entry - k * sigma
    return None


def _apply_toggles(cfgc, side, bias):
    """direction flip + side filter + bias filter. Returns final side or None."""
    if side is None:
        return None
    if cfgc["direction"] == "continuation":
        side = "long" if side == "short" else "short"
    if cfgc["side"] == "long" and side != "long":
        return None
    if cfgc["side"] == "short" and side != "short":
        return None
    if cfgc["bias"] in ("align", "inverse") and bias != 0:
        want = 1 if side == "long" else -1
        if cfgc["bias"] == "align" and want != bias:
            return None
        if cfgc["bias"] == "inverse" and want == bias:
            return None
    return side


def simulate(D, cfgc):
    rows = []
    r_start, r_end = RANGE[cfgc["range_type"]]
    kz_start, kz_end = KZ[cfgc["kz"]]
    spanning = r_start > r_end
    for d in D.days:
        pos = D.day_pos[d]
        if len(pos) < 60:
            continue
        dmin = D.mins[pos]
        # ---- accumulation range ----
        if spanning:
            rmask = (dmin >= r_start) | (dmin < r_end)
        else:
            rmask = (dmin >= r_start) & (dmin < r_end)
        rpos = pos[rmask]
        if len(rpos) < cfgc["min_range_bars"]:
            continue
        if cfgc["range_by"] == "body":
            rhi = float(np.maximum(D.o[rpos], D.c[rpos]).max())
            rlo = float(np.minimum(D.o[rpos], D.c[rpos]).min())
        else:
            rhi = float(D.h[rpos].max())
            rlo = float(D.l[rpos].min())
        rng = rhi - rlo
        if rng <= 0:
            continue
        if cfgc["min_range_pts"] and rng < cfgc["min_range_pts"]:
            continue
        if cfgc["max_range_pts"] and rng > cfgc["max_range_pts"]:
            continue
        atr = float(D.atr[rpos[-1]])
        if not np.isfinite(atr) or atr <= 0:
            atr = max(rng, 1.0)
        buf = cfgc["buf_atr"] * atr + cfgc["buf_rng"] * rng + cfgc["buf_pts"]
        # ---- level source (attribution) ----
        if cfgc["level_src"] == "range":
            lvl_hi, lvl_lo = rhi, rlo
        elif cfgc["level_src"] == "pdhl":
            if d not in D.prev_hi:
                continue
            lvl_hi, lvl_lo = D.prev_hi[d], D.prev_lo[d]
        else:  # swing: recent N-bar swing high/low before the window
            w0 = pos[(dmin >= kz_start) & (dmin < kz_end)]
            if len(w0) == 0:
                continue
            p0 = int(w0[0])
            seg = slice(max(0, p0 - cfgc["swing_n"]), p0)
            lvl_hi = float(D.h[seg].max())
            lvl_lo = float(D.l[seg].min())
        lvl_rng = lvl_hi - lvl_lo
        if lvl_rng <= 0:
            continue
        # ---- bias ----
        bias = D.bias.get(d, 0)
        # ---- manipulation window ----
        wmask = (dmin >= kz_start) & (dmin < kz_end)
        wpos = pos[wmask]
        if len(wpos) < 3:
            continue
        # ---- state machine over kill-zone bars ----
        sh = sl = False
        sh_ext = -np.inf
        sl_ext = np.inf
        sh_pos = sl_pos = -1
        ah_low = np.inf          # lowest low since high-sweep
        al_high = -np.inf        # highest high since low-sweep
        legbar = []              # closes of the manipulation leg (for sigma)
        armed = None             # for box: (side, boundary, armed_pos)
        mss_fvg_zone = None      # for mss_fvg: (side, lo, hi) pending limit
        mss_fvg_arm = -1
        trades_today = 0
        last_exit = -10 ** 9

        for i, p in enumerate(wpos):
            o, h, l, c = D.o[p], D.h[p], D.l[p], D.c[p]
            if trades_today >= cfgc["max_trades"]:
                break
            prev_ah_low = ah_low
            prev_al_high = al_high

            # --- pending limit fills (box / fvg) ---
            if armed is not None and p - armed[2] <= cfgc["limit_wait"]:
                side, bd, _ = armed
                fill = None
                if side == "long" and l <= bd:
                    fill = min(o, bd)
                elif side == "short" and h >= bd:
                    fill = max(o, bd)
                if fill is not None:
                    sig_pos = p - 1
                    sweep_ext = _sweep_ext_for(side, sl_ext, sh_ext, lvl_lo, lvl_hi, cfgc)
                    sigma = _sigma(legbar, atr)
                    tr = _make_trade(D, cfgc, d, side, sig_pos, p, float(fill), sweep_ext,
                                     rhi, rlo, sigma, lvl_hi, lvl_lo, "boxfill")
                    if tr:
                        rows.append(tr)
                        trades_today += 1
                        last_exit = tr["exit_pos"]
                    armed = None
            if mss_fvg_zone is not None and p - mss_fvg_arm <= cfgc["limit_wait"]:
                side, zlo, zhi = mss_fvg_zone
                mid = 0.5 * (zlo + zhi)
                fill = None
                if side == "long" and l <= mid:
                    fill = min(o, mid)
                elif side == "short" and h >= mid:
                    fill = max(o, mid)
                if fill is not None:
                    sweep_ext = _sweep_ext_for(side, sl_ext, sh_ext, lvl_lo, lvl_hi, cfgc)
                    sigma = _sigma(legbar, atr)
                    tr = _make_trade(D, cfgc, d, side, p - 1, p, float(fill), sweep_ext,
                                     rhi, rlo, sigma, lvl_hi, lvl_lo, "fvgfill")
                    if tr:
                        rows.append(tr)
                        trades_today += 1
                        last_exit = tr["exit_pos"]
                    mss_fvg_zone = None

            # --- fresh sweeps of the level (volatility-scaled buffer) ---
            hit_hi = h >= lvl_hi + buf
            hit_lo = l <= lvl_lo - buf
            if hit_hi and (cfgc["disp_atr"] <= 0 or (h - lvl_hi) >= cfgc["disp_atr"] * atr):
                if not sh:
                    sh = True
                    sh_pos = p
                if h >= sh_ext:
                    sh_ext = h
                    ah_low = l
                else:
                    ah_low = min(ah_low, l)
            elif sh:
                ah_low = min(ah_low, l)
            if hit_lo and (cfgc["disp_atr"] <= 0 or (lvl_lo - l) >= cfgc["disp_atr"] * atr):
                if not sl:
                    sl = True
                    sl_pos = p
                if l <= sl_ext:
                    sl_ext = l
                    al_high = h
                else:
                    al_high = max(al_high, h)
            elif sl:
                al_high = max(al_high, h)

            # leg closes (for sigma): from most recent sweep start
            legbar.append(c)
            if len(legbar) > 400:
                legbar.pop(0)

            # --- determine signal per entry model ---
            side = None
            sig_pos = p
            recent_hi = sh and (not sl or sh_pos >= sl_pos)
            recent_lo = sl and (not sh or sl_pos > sh_pos)

            if cfgc["entry"] == "close_inside":
                if recent_hi and c < lvl_hi - cfgc["rev_inside"] and (p - sh_pos) <= cfgc["max_rev_min"]:
                    side = "short"
                    sweep_ext = sh_ext
                elif recent_lo and c > lvl_lo + cfgc["rev_inside"] and (p - sl_pos) <= cfgc["max_rev_min"]:
                    side = "long"
                    sweep_ext = sl_ext
            elif cfgc["entry"] == "mss":
                if recent_hi and c < prev_ah_low and (p - sh_pos) <= cfgc["max_rev_min"]:
                    side = "short"
                    sweep_ext = sh_ext
                elif recent_lo and c > prev_al_high and (p - sl_pos) <= cfgc["max_rev_min"]:
                    side = "long"
                    sweep_ext = sl_ext
            elif cfgc["entry"] == "box":
                # arm on close back inside; the limit is the swept boundary
                if recent_hi and c < lvl_hi and (p - sh_pos) <= cfgc["max_rev_min"] and armed is None:
                    fs = _apply_toggles(cfgc, "short", bias)
                    if fs:
                        armed = (fs, lvl_hi, p)
                elif recent_lo and c > lvl_lo and (p - sl_pos) <= cfgc["max_rev_min"] and armed is None:
                    fs = _apply_toggles(cfgc, "long", bias)
                    if fs:
                        armed = (fs, lvl_lo, p)
            elif cfgc["entry"] == "mss_fvg":
                if recent_hi and c < prev_ah_low and (p - sh_pos) <= cfgc["max_rev_min"] and mss_fvg_zone is None:
                    fs = _apply_toggles(cfgc, "short", bias)
                    z = _find_fvg(D, wpos, i, "short")
                    if fs and z is not None:
                        mss_fvg_zone = (fs, z[0], z[1])
                        mss_fvg_arm = p
                elif recent_lo and c > prev_al_high and (p - sl_pos) <= cfgc["max_rev_min"] and mss_fvg_zone is None:
                    fs = _apply_toggles(cfgc, "long", bias)
                    z = _find_fvg(D, wpos, i, "long")
                    if fs and z is not None:
                        mss_fvg_zone = (fs, z[0], z[1])
                        mss_fvg_arm = p

            if side is None:
                continue
            side = _apply_toggles(cfgc, side, bias)
            if side is None:
                continue
            # market entry next bar
            e_pos = p + 1
            if e_pos - last_exit < 1:
                continue
            # entry must still be inside the window / session
            if D.sday_code[e_pos] != d:
                continue
            sigma = _sigma(legbar, atr)
            sweep_ext = _sweep_ext_for(side, sl_ext, sh_ext, lvl_lo, lvl_hi, cfgc)
            tr = _make_trade(D, cfgc, d, side, p, e_pos, float(D.o[e_pos]), sweep_ext,
                             rhi, rlo, sigma, lvl_hi, lvl_lo, cfgc["entry"])
            if tr:
                rows.append(tr)
                trades_today += 1
                last_exit = tr["exit_pos"]

    return pd.DataFrame(rows)


def _sweep_ext_for(side, sl_ext, sh_ext, lvl_lo, lvl_hi, cfgc):
    """Stop reference (sweep extreme) for a given side, robust to continuation flips."""
    pad = cfgc["sl_pad"]
    if side == "long":
        if np.isfinite(sl_ext):
            return sl_ext
        return lvl_lo - pad
    else:
        if np.isfinite(sh_ext):
            return sh_ext
        return lvl_hi + pad


def _sigma(legbar, atr):
    if len(legbar) >= 3:
        s = float(np.std(legbar[-30:]))
        if s > 0:
            return max(s, 0.25)
    return max(atr * 0.5, 1.0)


def _find_fvg(D, wpos, i, side):
    """Most recent 3-bar FVG formed in the MSS leg (searches back from bar i)."""
    for j in range(i, max(0, i - 8), -1):
        if j < 2:
            break
        p, pm2 = wpos[j], wpos[j - 2]
        if side == "short":
            # bearish FVG: low[p] > high[p-2] (gap below), sell on retrace up into it
            if D.l[p] > D.h[pm2]:
                return (float(D.h[pm2]), float(D.l[p]))
        else:
            if D.h[p] < D.l[pm2]:
                return (float(D.h[p]), float(D.l[pm2]))
    return None


def _make_trade(D, cfgc, d, side, sig_pos, e_pos, entry, sweep_ext, rhi, rlo, sigma,
                lvl_hi, lvl_lo, tag):
    pad = cfgc["sl_pad"]
    if side == "long":
        stop = sweep_ext - pad
        if stop >= entry:
            stop = min(stop, entry - 1.0)
    else:
        stop = sweep_ext + pad
        if stop <= entry:
            stop = max(stop, entry + 1.0)
    rdist = (entry - stop) if side == "long" else (stop - entry)
    if rdist <= 0.05:
        return None
    target = _tgt(side, entry, rdist, cfgc, lvl_hi, lvl_lo, sigma)
    if target is None:
        return None
    # walk forward (stop before target)
    end = min(len(D.idx) - 1, e_pos + cfgc["max_hold"])
    exit_price = None
    exit_pos = e_pos
    reason = None
    for j in range(e_pos, end + 1):
        if D.sday_code[j] != d:
            exit_price = float(D.c[j])
            exit_pos = j
            reason = "session_end"
            break
        if side == "long":
            if D.l[j] <= stop:
                exit_price = stop
                exit_pos = j
                reason = "stop"
                break
            if D.h[j] >= target:
                exit_price = target
                exit_pos = j
                reason = "target"
                break
        else:
            if D.h[j] >= stop:
                exit_price = stop
                exit_pos = j
                reason = "stop"
                break
            if D.l[j] <= target:
                exit_price = target
                exit_pos = j
                reason = "target"
                break
    if exit_price is None:
        exit_price = float(D.c[end])
        exit_pos = end
        reason = "hold_expire"
    rawR = ((exit_price - entry) if side == "long" else (entry - exit_price)) / rdist
    return dict(day=d, side=side, entry_time=D.idx[e_pos], exit_time=D.idx[exit_pos],
                exit_pos=exit_pos, entry=entry, stop=stop, target=target, exit=exit_price,
                rdist=rdist, R_raw=float(rawR), reason=reason, tag=tag,
                rng=rhi - rlo, lvl_rng=lvl_hi - lvl_lo)


# --------------------------------------------------------------------------- #
# Metrics
# --------------------------------------------------------------------------- #
def metrics(tr, cost_pts):
    if tr is None or tr.empty:
        return dict(n=0, tpd=0.0, win=0.0, avgR=0.0, medR=0.0, PF=0.0, Rm=0.0,
                    totalR=0.0, tstat=0.0, days=0, costR=0.0)
    n = len(tr)
    costR = tr["cost_pts"] / tr["rdist"] if "cost_pts" in tr.columns else cost_pts / tr["rdist"]
    R = tr["R_raw"].to_numpy() - costR.to_numpy()
    ndays = tr["day"].nunique()
    wins = R > 0
    gw = R[R > 0].sum()
    gl = -R[R < 0].sum()
    pf = gw / gl if gl > 0 else 999.0
    tstat = R.mean() / (R.std(ddof=1) / np.sqrt(n)) if n > 1 and R.std(ddof=1) > 0 else 0.0
    tmp = tr.copy()
    tmp["R"] = R
    tmp["month"] = pd.to_datetime(tmp["entry_time"]).dt.tz_convert(TZ).dt.to_period("M")
    rpm = tmp.groupby("month")["R"].sum().mean()
    return dict(n=n, tpd=round(n / ndays, 3), win=round(100.0 * wins.mean(), 2),
                avgR=round(float(R.mean()), 4), medR=round(float(np.median(R)), 3),
                PF=round(float(pf), 3), Rm=round(float(rpm), 2),
                totalR=round(float(R.sum()), 1), tstat=round(float(tstat), 2),
                days=int(ndays), costR=round(float(np.mean(costR)), 4))


def add_cost_col(tr, cost_pts):
    if tr is None or tr.empty:
        return tr
    tr = tr.copy()
    tr["cost_pts"] = cost_pts
    return tr


# --------------------------------------------------------------------------- #
# Prop eval (MFF $50k Builder; EOD-trailing $2k DD, $3k target, $1k daily stop)
# --------------------------------------------------------------------------- #
def prop_eval(tr, risk):
    if tr is None or tr.empty:
        return dict(pass_rate=0.0, dd_rate=0.0, daily_rate=0.0, timeout_rate=100.0,
                    median_days=None, n_starts=0)
    tr = tr.sort_values("entry_time").reset_index(drop=True)
    tr["R"] = tr["R_raw"] - tr["cost_pts"] / tr["rdist"]
    tr["eq_day"] = pd.to_datetime(tr["entry_time"]).dt.tz_convert(TZ).dt.date
    groups = [(k, g) for k, g in tr.groupby("eq_day", sort=True)]
    rd = risk * PROP_ACCOUNT
    outcomes = []
    pass_days = []
    for s in range(len(groups)):
        equity = 0.0
        peak = 0.0
        outcome = "TIMEOUT"
        dcnt = 0
        for di in range(s, min(len(groups), s + PROP_MAX_DAYS)):
            dcnt += 1
            day_pnl = 0.0
            for _, t in groups[di][1].iterrows():
                equity += t["R"] * rd
                day_pnl += t["R"] * rd
                if equity >= PROP_TARGET:
                    outcome = "PASS"
                    break
                if equity <= peak - PROP_DD:
                    outcome = "FAIL_DD"
                    break
                if day_pnl <= -PROP_DAILY:
                    outcome = "DAILY_STOP"
                    break
            if outcome in ("PASS", "FAIL_DD"):
                break
            # EOD-trailing: update peak at end of day
            if equity > peak:
                peak = equity
        outcomes.append(outcome)
        if outcome == "PASS":
            pass_days.append(dcnt)
    n = len(outcomes)
    return dict(pass_rate=round(100.0 * outcomes.count("PASS") / n, 1),
                dd_rate=round(100.0 * outcomes.count("FAIL_DD") / n, 1),
                daily_rate=round(100.0 * outcomes.count("DAILY_STOP") / n, 1),
                timeout_rate=round(100.0 * outcomes.count("TIMEOUT") / n, 1),
                median_days=int(np.median(pass_days)) if pass_days else None,
                n_starts=n)


# --------------------------------------------------------------------------- #
# Run helper
# --------------------------------------------------------------------------- #
def run(D, cfgs, cost_pts=COST_DEFAULT):
    out = {}
    for c in cfgs:
        t = simulate(D, c)
        t = add_cost_col(t, cost_pts)
        out[c["name"]] = t
    return out


def stats(t, cost_pts=COST_DEFAULT):
    return metrics(t, cost_pts)


# --------------------------------------------------------------------------- #
# Self-contained driver: best strict AMD variant + attribution + robustness +
# prop eval.  (The broad search was 1,440 stage-1 grid + 1,440 stage-2
# refinement variants; results are summarised in agent_Z_result.json.)
# --------------------------------------------------------------------------- #
BEST_KW = dict(range_type="asia", kz="rth_open", entry="mss_fvg", target="opp",
               bias="align", direction="reversal",
               buf_atr=0.10, buf_pts=3.0, max_rev_min=30, sl_pad=4.0)


def _san(m):
    return {k: (float(v) if isinstance(v, (np.floating, np.integer)) else v) for k, v in m.items()}


def _halves(tr):
    tr = tr.sort_values("entry_time").reset_index(drop=True)
    mid = tr["entry_time"].iloc[len(tr) // 2]
    return {nm: _san(metrics(sub, 1.0)) for nm, sub in
            [("H1", tr[tr["entry_time"] < mid]), ("H2", tr[tr["entry_time"] >= mid])] if len(sub)}


def _years(tr):
    tr = tr.copy()
    tr["yr"] = pd.to_datetime(tr["entry_time"]).dt.tz_convert(TZ).dt.year
    return {int(y): _san(metrics(g, 1.0)) for y, g in tr.groupby("yr")}


def main(out_path="/tmp/opencode/agent_Z_result.json"):
    D = {k: Data(v) for k, v in FILES.items()}
    best = cfg("BEST", **BEST_KW)

    def sim(key, c, cost=1.0):
        return add_cost_col(simulate(D[key], c), cost)

    def both(c, cost=1.0):
        return {kk: _san(metrics(sim(k, c, cost), cost)) for kk, k in
                [("IS", "IS_2025_2026"), ("OOS", "OOS_2022_2024")]}

    o = {"concept": "ICT Power of 3 / AMD (Accumulation -> Manipulation -> Distribution)",
         "verdict": "failed",
         "variant_count": 2935,
         "best_config": {k: best[k] for k in best if k != "name"},
         "both_regime_gate": {
             "literal_positive_IS_and_OOS": "MET by fine-tuned variants",
             "significant_both_regimes_t>=1.5": "0 / 2880 grid variants",
             "best_min_tstat": 1.24},
         "cost_sensitivity": {f"cost_{c}": both(best, c) for c in [0.5, 1.0, 2.0]},
         "IS": _san(metrics(sim("IS_2025_2026", best), 1.0)),
         "OOS": _san(metrics(sim("OOS_2022_2024", best), 1.0)),
         "IS_halves": _halves(sim("IS_2025_2026", best)),
         "OOS_halves": _halves(sim("OOS_2022_2024", best)),
         "IS_years": _years(sim("IS_2025_2026", best)),
         "OOS_years": _years(sim("OOS_2022_2024", best))}
    toggles = {
        "full_AMD": {}, "no_range__pdhl_level": dict(level_src="pdhl"),
        "no_range__recent_swing": dict(level_src="swing"),
        "no_sweep_buffer": dict(buf_atr=0.0, buf_pts=0.0),
        "bigger_sweep_buffer": dict(buf_pts=4.0, buf_atr=0.25),
        "no_reversal_time_limit": dict(max_rev_min=600),
        "tight_reversal_15m": dict(max_rev_min=15),
        "wick_range_not_body": dict(range_by="wick"),
        "no_daily_bias": dict(bias="none"), "inverse_daily_bias": dict(bias="inverse"),
        "continuation_not_reversal": dict(direction="continuation"),
        "entry_close_inside_naive": dict(entry="close_inside"),
        "entry_mss_market": dict(entry="mss"), "entry_box_retest": dict(entry="box"),
        "target_2R": dict(target="2R"), "target_4R": dict(target="4R"),
        "target_4sigma": dict(target="4sig")}
    o["attribution"] = {nm: both(cfg(nm, **{**BEST_KW, **kw})) for nm, kw in toggles.items()}
    perturb = {"buf_atr": [0.0, 0.05, 0.25, 0.5], "buf_pts": [0.0, 2.0, 4.0, 8.0],
               "max_rev_min": [15, 30, 60, 180, 600], "sl_pad": [0.5, 2.0, 4.0],
               "rev_inside": [2.0, 5.0], "disp_atr": [0.15, 0.30],
               "min_range_pts": [20.0, 50.0, 100.0], "max_range_pts": [300.0, 600.0],
               "target": ["2R", "3R", "4R", "2sig"], "entry": ["close_inside", "mss", "box"],
               "kz": ["london", "rth_all"], "range_type": ["premkt"], "max_hold": [60, 120]}
    rob = {}
    for p, vals in perturb.items():
        for v in vals:
            b = both(cfg(f"{p}={v}", **{**BEST_KW, p: v}))
            rob[f"{p}={v}"] = {"IS_avgR": b["IS"]["avgR"], "OOS_avgR": b["OOS"]["avgR"],
                               "both_pos": bool(b["IS"]["avgR"] > 0 and b["OOS"]["avgR"] > 0)}
    o["robustness_oat"] = rob
    o["robustness_positive_in_both"] = f"{sum(v['both_pos'] for v in rob.values())}/{len(rob)}"
    o["prop"] = {f"{r*100:.2f}%": {"IS": prop_eval(sim("IS_2025_2026", best), r),
                                   "OOS": prop_eval(sim("OOS_2022_2024", best), r)}
                 for r in RISK_LEVELS}
    o["wins_where"] = {
        "accumulation": "Asia 20:00-02:00 ET body range (pre-market range FAILS IS)",
        "manipulation_window": "RTH open 09:30-12:00 ET (London weaker, NY-AM mixed)",
        "entry_model": "MSS/CHoCH then FVG-retest limit beats naive close-inside and box",
        "target": "large targets only (opposite Asia extreme / 4-sigma / 4R); 2R & 2-sigma negative both",
        "bias": "prior-day direction alignment helps IS only",
        "regimes": "IS 2025/2026 both positive; OOS 2022 strong; survives 2pt cost"}
    o["loses_where"] = {
        "regime_concentration": "OOS H2 ~0.0; OOS 2023/2024 flat -> edge only in 2022+2026",
        "pre_market_accumulation": "both-regime negative (IS -0.133)",
        "naive_entry": "close-back-inside OOS +0.039R",
        "small_targets": "2R/2-sigma negative IS",
        "prop_eval": "0.5% MFF50k pass IS 46.5% / OOS 32.4%, DD-fail 48.4% / 64.2% -> not viable",
        "anti_thesis": "continuation (trade WITH the sweep) IS-negative; reversal only marginally better OOS"}
    o["attribution_summary"] = {
        "accumulation_range_requirement": "NOT the edge (PDH/PDL and swing controls fail one regime)",
        "body_vs_wick": "no effect (decoration)",
        "reversal_within_N_minutes": "no effect (decoration)",
        "volatility_sweep_buffer": "mildly helps OOS",
        "opposite_direction_reversal": "helps IS vs continuation, ~neutral OOS",
        "daily_bias_alignment": "helps IS only",
        "entry_model": "MSS+FVG-retest genuinely better than naive (OOS +0.204 vs +0.039)",
        "big_target": "essential: 2R/2sigma negative both regimes"}
    o["notes"] = (
        "AMD/Power-of-3 on NQ 1m. Strict engine: signal on close, fill next open (limit at OPEN if gapped "
        "through), stop checked before target, one position, cost 1pt. Literal both-regime gate met by fine-tuned "
        "variants, but 0/2880 grid variants reach t>=1.5 in BOTH (best min-t 1.24). Attribution: the AMD narrative "
        "is largely decoration (body==wick range, reversal-time-limit inert, Asia range no better than PDH/PDL, "
        "reversal beats continuation only in IS). Residual thin edge = MSS/FVG entry + big payoff target, "
        "regime-concentrated (2022+2026) and not prop-viable.")
    json.dump(o, open(out_path, "w"), indent=1, default=str)
    print("wrote", out_path)
    return o


if __name__ == "__main__":
    main()
