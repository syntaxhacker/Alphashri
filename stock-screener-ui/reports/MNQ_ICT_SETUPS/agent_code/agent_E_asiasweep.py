#!/usr/bin/env python
"""
Agent E — ASIA RANGE SWEEP, traded in London / NY kill zone, for NQ/MNQ.

Concept:
  Define the Asian session range (ASH / ASL). In a later kill zone (London or NY),
  price SWEEPS one side of the Asia range (takes it out), then REVERSES.
  Enter on the reversal trigger; stop beyond the sweep extreme;
  target = fixed 2R OR the opposite side of the Asia range.

Data: cached 1m pickles (UTC index) -> America/New_York.
Conservative sim: signal on bar close, enter next 1m open; stop checked BEFORE target
within a bar; one position at a time; no look-ahead.

Metrics: n, trades/day, win%, avgR (net of cost), PF, R/month.
Prop eval ($50k): target +$3000, trailing DD $2000, daily soft-pause -$1000,
risk 0.25/0.5/0.75%. Rolling daily starts -> PASS / FAIL_DD / median days.

Run: python /tmp/opencode/agent_E_asiasweep.py
Out: /tmp/opencode/agent_E_result.json
"""

import json
import sys
from dataclasses import dataclass, asdict
from typing import Optional

import numpy as np
import pandas as pd

import warnings
warnings.filterwarnings("ignore")

TZ = "America/New_York"
FILES = {
    "in_sample_2025_2026": "/tmp/opencode/duka_nq_1m.pkl",
    "oos_2022_2024": "/tmp/opencode/duka_nq_2022_2024.pkl",
}

# prop parameters
PROP_TARGET = 3000.0
PROP_DD = 2000.0
PROP_DAILY_BREAKER = -1000.0
PROP_ACCOUNT = 50000.0
PROP_MAX_DAYS = 60
RISK_LEVELS = [0.0025, 0.005, 0.0075]

# cost per round trip expressed in R (commission+slippage). NQ ~ 0.25pt tick.
# rdist typically ~ 10-40 pts; cost ~ $5-10 round trip on MNQ ($2/pt => 2.5-5pt).
# We apply a conservative fixed fraction of R.
COST_R = 0.03


# --------------------------------------------------------------------------- #
# Config
# --------------------------------------------------------------------------- #
@dataclass(frozen=True)
class Config:
    name: str
    asia_start: tuple = (20, 0)      # ET minute-of-day start of Asia range
    asia_end: tuple = (2, 0)         # ET end (may cross midnight)
    killzone: str = "london"         # london | ny | both
    london: tuple = (2, 0, 5, 0)     # (sh, sm, eh, em)
    ny: tuple = (8, 30, 11, 0)
    sweep_buf_pts: float = 1.0       # how far beyond ASH/ASL counts as a sweep
    trigger: str = "close_inside"    # close_inside | mss | fvg
    sl_mode: str = "sweep_ext"       # sweep_ext | pct
    sl_pct: float = 0.0025           # if sl_mode == pct
    sl_pad_pts: float = 2.0          # pad beyond sweep extreme
    tp_mode: str = "2R"              # 2R | opposite
    tp_R: float = 2.0
    max_trades: int = 2
    cooldown_min: int = 0
    min_range_pts: float = 0.0       # skip dead/quiet Asia ranges
    max_range_pts: float = 0.0       # 0 = disabled
    require_sweep_after_kz_start: bool = True   # sweep must occur within kill zone
    rev_inside_pts: float = 0.0        # reversal close must be this far inside the range
    only_first: bool = False           # only take the first sweep of the session


def hm(hm_tuple) -> int:
    return hm_tuple[0] * 60 + hm_tuple[1]


# --------------------------------------------------------------------------- #
# Data loading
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


def session_day(ts_index: pd.DatetimeIndex) -> np.ndarray:
    """A session runs ~18:00 prev -> 17:00 today. Shift +7h so evening belongs to next day."""
    return (ts_index + pd.Timedelta(hours=7)).date


# --------------------------------------------------------------------------- #
# Backtest
# --------------------------------------------------------------------------- #
def backtest(df: pd.DataFrame, cfg: Config) -> pd.DataFrame:
    idx = df.index
    mins = (idx.hour * 60 + idx.minute).values
    opens = df["open"].values
    highs = df["high"].values
    lows = df["low"].values
    closes = df["close"].values
    sday = np.array(session_day(idx))

    as_min = hm(cfg.asia_start)
    as_max = hm(cfg.asia_end)
    spanning = as_min > as_max

    kz_windows = []
    if cfg.killzone in ("london", "both"):
        kz_windows.append((hm((cfg.london[0], cfg.london[1])), hm((cfg.london[2], cfg.london[3]))))
    if cfg.killzone in ("ny", "both"):
        kz_windows.append((hm((cfg.ny[0], cfg.ny[1])), hm((cfg.ny[2], cfg.ny[3]))))

    # session -> asia range + list of (pos) killzone bars
    uniq = sorted(set(sday.tolist()))
    rows = []
    for d in uniq:
        day_mask = sday == d
        day_pos = np.where(day_mask)[0]
        if len(day_pos) < 30:
            continue
        dmin = mins[day_pos]
        if spanning:
            as_mask = (dmin >= as_min) | (dmin < as_max)
        else:
            as_mask = (dmin >= as_min) & (dmin < as_max)
        as_pos = day_pos[as_mask]
        if len(as_pos) < 10:
            continue
        ash = float(highs[as_pos].max())
        asl = float(lows[as_pos].min())
        as_range = ash - asl
        if as_range <= 0:
            continue
        if cfg.min_range_pts > 0 and as_range < cfg.min_range_pts:
            continue
        if cfg.max_range_pts > 0 and as_range > cfg.max_range_pts:
            continue

        # kill zone bars for this session
        kz_pos = []
        for lo, hi in kz_windows:
            m = (dmin >= lo) & (dmin < hi)
            kz_pos.extend(day_pos[m].tolist())
        kz_pos = sorted(set(kz_pos))
        if len(kz_pos) < 3:
            continue

        trades_today = 0
        last_exit_pos = -10 ** 9
        # state
        swept_high = False
        swept_low = False
        sweep_hi_ext = -np.inf
        sweep_lo_ext = np.inf
        sweep_hi_pos = -1
        sweep_lo_pos = -1
        # for mss: swing levels after sweep
        after_hi_low = np.inf   # lowest low since high-sweep (for short MSS)
        after_lo_high = -np.inf  # highest high since low-sweep (for long MSS)
        kz_start_pos = kz_pos[0]

        for pi, p in enumerate(kz_pos):
            if trades_today >= cfg.max_trades:
                break
            m = mins[p]
            o, h, l, c = opens[p], highs[p], lows[p], closes[p]

            # --- entry trigger: reversal ---
            side = None
            sweep_ext = None
            # prefer the most recent surviving sweep when both are active
            hi_recent = swept_high and (not swept_low or sweep_hi_pos >= sweep_lo_pos)
            lo_recent = swept_low and (not swept_high or sweep_lo_pos > sweep_hi_pos)

            # levels formed BEFORE this bar (needed for MSS, avoid same-bar look-ahead)
            prev_after_hi_low = after_hi_low
            prev_after_lo_high = after_lo_high

            # this bar is a fresh sweep of the range?
            this_hi_sweep = h >= ash + cfg.sweep_buf_pts
            this_lo_sweep = l <= asl - cfg.sweep_buf_pts

            # ---- REJECT: same bar takes the level out but closes back inside ----
            if cfg.trigger == "reject":
                if this_hi_sweep and c < ash - cfg.rev_inside_pts:
                    side = "short"; sweep_ext = h
                elif this_lo_sweep and c > asl + cfg.rev_inside_pts:
                    side = "long"; sweep_ext = l

            # ---- CONTINUATION (diagnostic): after a sweep, close beyond level ----
            if cfg.trigger == "continuation":
                if swept_high and c > ash:
                    side = "long"; sweep_ext = sweep_lo_ext if np.isfinite(sweep_lo_ext) else l
                elif swept_low and c < asl:
                    side = "short"; sweep_ext = sweep_hi_ext if np.isfinite(sweep_hi_ext) else h

            # ---- SHORT reversal off a swept high ----
            if side is None and swept_high and hi_recent:
                if cfg.trigger == "close_inside":
                    if c < ash - cfg.rev_inside_pts:
                        side = "short"; sweep_ext = sweep_hi_ext
                elif cfg.trigger == "mss":
                    if c < prev_after_hi_low:
                        side = "short"; sweep_ext = sweep_hi_ext
                elif cfg.trigger == "fvg":
                    if pi >= 2:
                        pp = kz_pos[pi - 2]
                        if lows[pp] > highs[p] and pp >= sweep_hi_pos:
                            side = "short"; sweep_ext = sweep_hi_ext
            # ---- LONG reversal off a swept low ----
            if side is None and swept_low and lo_recent:
                if cfg.trigger == "close_inside":
                    if c > asl:
                        side = "long"; sweep_ext = sweep_lo_ext
                elif cfg.trigger == "mss":
                    if c > prev_after_lo_high:
                        side = "long"; sweep_ext = sweep_lo_ext
                elif cfg.trigger == "fvg":
                    if pi >= 2:
                        pp = kz_pos[pi - 2]
                        if highs[pp] < lows[p] and pp >= sweep_lo_pos:
                            side = "long"; sweep_ext = sweep_lo_ext

            # --- update sweep state with this bar (after trigger check) ---
            if this_hi_sweep:
                if not swept_high:
                    swept_high = True
                    sweep_hi_pos = p
                if h >= sweep_hi_ext:
                    sweep_hi_ext = h
                    after_hi_low = l
                else:
                    after_hi_low = min(after_hi_low, l)
            elif swept_high:
                after_hi_low = min(after_hi_low, l)

            if this_lo_sweep:
                if not swept_low:
                    swept_low = True
                    sweep_lo_pos = p
                if l <= sweep_lo_ext:
                    sweep_lo_ext = l
                    after_lo_high = h
                else:
                    after_lo_high = max(after_lo_high, h)
            elif swept_low:
                after_lo_high = max(after_lo_high, h)

            if side is None:
                continue

            # entry = next 1m bar open (no look-ahead)
            e_pos = p + 1
            if e_pos >= len(idx):
                continue
            if e_pos - last_exit_pos < cfg.cooldown_min:
                continue
            # entry must still be before end of last killzone window
            em = mins[e_pos]
            in_kz = any(lo <= em < hi for lo, hi in kz_windows)
            if not in_kz:
                continue

            entry = float(opens[e_pos])
            pad = cfg.sl_pad_pts
            if side == "short":
                if cfg.sl_mode == "sweep_ext":
                    stop = sweep_ext + pad
                else:
                    stop = entry * (1 + cfg.sl_pct)
                rdist = stop - entry
                if rdist <= 0:
                    continue
                if cfg.tp_mode == "2R":
                    target = entry - cfg.tp_R * rdist
                else:  # opposite side of asia range
                    target = asl
                    if target >= entry:  # not favorable
                        target = entry - cfg.tp_R * rdist
            else:
                if cfg.sl_mode == "sweep_ext":
                    stop = sweep_ext - pad
                else:
                    stop = entry * (1 - cfg.sl_pct)
                rdist = entry - stop
                if rdist <= 0:
                    continue
                if cfg.tp_mode == "2R":
                    target = entry + cfg.tp_R * rdist
                else:
                    target = ash
                    if target <= entry:
                        target = entry + cfg.tp_R * rdist

            # walk forward 1m conservative (stop before target)
            exit_price = None
            exit_time = None
            reason = None
            for j in range(e_pos, len(idx)):
                if side == "short":
                    if highs[j] >= stop:
                        exit_price = stop; exit_time = idx[j]; reason = "stop"; break
                    if lows[j] <= target:
                        exit_price = target; exit_time = idx[j]; reason = "target"; break
                else:
                    if lows[j] <= stop:
                        exit_price = stop; exit_time = idx[j]; reason = "stop"; break
                    if highs[j] >= target:
                        exit_price = target; exit_time = idx[j]; reason = "target"; break
                # session cut: exit at session end (next session day changes)
                if sday[j] != d:
                    exit_price = float(closes[j]); exit_time = idx[j]; reason = "session_end"; break
            if exit_price is None:
                exit_price = float(closes[-1]); exit_time = idx[-1]; reason = "data_end"

            rawR = ((entry - exit_price) if side == "short" else (exit_price - entry)) / rdist
            R = rawR - COST_R

            rows.append(dict(
                day=d, side=side, entry_time=idx[e_pos], exit_time=exit_time,
                entry=entry, stop=stop, target=target, exit=exit_price,
                rdist=rdist, as_range=as_range, ash=ash, asl=asl,
                R=float(R), rawR=float(rawR), reason=reason, trigger=f"{cfg.trigger}",
                kz=cfg.killzone,
            ))
            trades_today += 1
            last_exit_pos = int(np.searchsorted(idx.values, np.datetime64(exit_time)))
            if cfg.only_first:
                break

    return pd.DataFrame(rows)


# --------------------------------------------------------------------------- #
# Metrics
# --------------------------------------------------------------------------- #
def metrics(tr: pd.DataFrame) -> dict:
    if tr.empty:
        return dict(n=0, trades_per_day=0.0, win_pct=0.0, avgR=0.0, pf=0.0, R_per_month=0.0,
                    days=0, totalR=0.0, stop_rate=0.0, target_rate=0.0, other_rate=0.0)
    n = len(tr)
    ndays = tr["day"].nunique()
    wins = tr["R"] > 0
    gw = tr.loc[tr["R"] > 0, "R"].sum()
    gl = -tr.loc[tr["R"] < 0, "R"].sum()
    pf = gw / gl if gl > 0 else float("inf")
    tr2 = tr.copy()
    tr2["month"] = pd.to_datetime(tr2["day"]).dt.to_period("M")
    rpm = tr2.groupby("month")["R"].sum().mean()
    return dict(
        n=n, trades_per_day=round(n / ndays, 3), win_pct=round(100.0 * wins.mean(), 2),
        avgR=round(tr["R"].mean(), 4), pf=round(pf, 3) if np.isfinite(pf) else 999.0,
        R_per_month=round(float(rpm), 2), days=ndays, totalR=round(tr["R"].sum(), 1),
        stop_rate=round(100.0 * (tr["reason"] == "stop").mean(), 1),
        target_rate=round(100.0 * (tr["reason"] == "target").mean(), 1),
        other_rate=round(100.0 * (~tr["reason"].isin(["stop", "target"])).mean(), 1),
    )


# --------------------------------------------------------------------------- #
# Prop eval
# --------------------------------------------------------------------------- #
def prop_eval(tr: pd.DataFrame, risk: float) -> dict:
    if tr.empty:
        return dict(pass_rate=0.0, fail_dd_rate=0.0, timeout_rate=0.0, median_days=None, n_starts=0)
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
# Variants
# --------------------------------------------------------------------------- #
def variants() -> list:
    V = []
    # --- Asia window / kill zone / entry trigger grid ---
    V.append(Config("A_2002_london_closeinside_2R", sweep_buf_pts=1.0, trigger="close_inside",
                    killzone="london", tp_mode="2R"))
    V.append(Config("B_2002_ny_closeinside_2R", sweep_buf_pts=1.0, trigger="close_inside",
                    killzone="ny", tp_mode="2R"))
    V.append(Config("C_0006_ny_closeinside_2R", asia_start=(0, 0), asia_end=(6, 0),
                    sweep_buf_pts=1.0, trigger="close_inside", killzone="ny", tp_mode="2R"))
    V.append(Config("D_0006_both_closeinside_2R", asia_start=(0, 0), asia_end=(6, 0),
                    sweep_buf_pts=1.0, trigger="close_inside", killzone="both", tp_mode="2R"))
    V.append(Config("E_2002_both_closeinside_2R", sweep_buf_pts=1.0, trigger="close_inside",
                    killzone="both", tp_mode="2R"))
    # --- entry trigger variants ---
    V.append(Config("F_2002_london_mss_2R", sweep_buf_pts=1.0, trigger="mss", killzone="london", tp_mode="2R"))
    V.append(Config("G_2002_ny_mss_2R", sweep_buf_pts=1.0, trigger="mss", killzone="ny", tp_mode="2R"))
    V.append(Config("H_0006_ny_mss_2R", asia_start=(0, 0), asia_end=(6, 0),
                    sweep_buf_pts=1.0, trigger="mss", killzone="ny", tp_mode="2R"))
    V.append(Config("I_2002_ny_fvg_2R", sweep_buf_pts=1.0, trigger="fvg", killzone="ny", tp_mode="2R"))
    V.append(Config("J_0006_ny_fvg_2R", asia_start=(0, 0), asia_end=(6, 0),
                    sweep_buf_pts=1.0, trigger="fvg", killzone="ny", tp_mode="2R"))
    # --- sweeps of Asia window 20-02 with NY ---
    V.append(Config("K_2002_ny_closeinside_opp", sweep_buf_pts=1.0, trigger="close_inside",
                    killzone="ny", tp_mode="opposite"))
    V.append(Config("L_0006_ny_closeinside_opp", asia_start=(0, 0), asia_end=(6, 0),
                    sweep_buf_pts=1.0, trigger="close_inside", killzone="ny", tp_mode="opposite"))
    return V


def variants2() -> list:
    """Round 2: corrected triggers + valid window/killzone combos.

    NOTE: the 00:00-06:00 Asia window overlaps the London kill zone (02:00-05:00),
    so it may only be paired with NY. The 20:00-02:00 window ends before London -> any KZ ok.
    """
    V = []
    combos = [
        ("2002", (20, 0), (2, 0), ["london", "ny", "both"]),
        ("0006", (0, 0), (6, 0), ["ny"]),
    ]
    for nm, astart, aend, kzs in combos:
        for kz in kzs:
            V.append(Config(f"R2_{nm}_{kz}_reject_b1", asia_start=astart, asia_end=aend,
                            killzone=kz, trigger="reject", sweep_buf_pts=1.0, tp_mode="2R"))
            V.append(Config(f"R2_{nm}_{kz}_mss_b1", asia_start=astart, asia_end=aend,
                            killzone=kz, trigger="mss", sweep_buf_pts=1.0, tp_mode="2R"))
            V.append(Config(f"R2_{nm}_{kz}_reject_opp", asia_start=astart, asia_end=aend,
                            killzone=kz, trigger="reject", sweep_buf_pts=1.0, tp_mode="opposite"))
    # continuation diagnostics (does a sweep follow through instead of reversing?)
    for nm, astart, aend, kz in [("2002", (20, 0), (2, 0), "london"),
                                 ("2002", (20, 0), (2, 0), "ny"),
                                 ("0006", (0, 0), (6, 0), "ny")]:
        V.append(Config(f"R2_DIAG_{nm}_{kz}_cont", asia_start=astart, asia_end=aend,
                        killzone=kz, trigger="continuation", sl_mode="pct", sl_pct=0.0025))
    return V


def variants3() -> list:
    """Round 3: sharpen the reversal concept (deep sweeps, reversal strength,
    first-sweep-only, tighter windows) and refine the continuation edge."""
    V = []
    # --- reversal: only deep sweeps (bigger penetration) ---
    for buf in [3.0, 6.0, 10.0, 15.0]:
        V.append(Config(f"R3_2002_london_reject_buf{buf:.0f}", asia_start=(20, 0), asia_end=(2, 0),
                        killzone="london", trigger="reject", sweep_buf_pts=buf, tp_mode="2R"))
        V.append(Config(f"R3_2002_ny_closeinside_buf{buf:.0f}", asia_start=(20, 0), asia_end=(2, 0),
                        killzone="ny", trigger="close_inside", sweep_buf_pts=buf, tp_mode="2R"))
    # --- reversal: require a strong close back inside (5 / 10 pts) ---
    for rip in [5.0, 10.0]:
        V.append(Config(f"R3_2002_london_reject_in{rip:.0f}", asia_start=(20, 0), asia_end=(2, 0),
                        killzone="london", trigger="reject", sweep_buf_pts=2.0,
                        rev_inside_pts=rip, tp_mode="2R"))
        V.append(Config(f"R3_2002_ny_closeinside_in{rip:.0f}", asia_start=(20, 0), asia_end=(2, 0),
                        killzone="ny", trigger="close_inside", sweep_buf_pts=2.0,
                        rev_inside_pts=rip, tp_mode="2R"))
    # --- first sweep only ---
    V.append(Config("R3_2002_london_reject_first", asia_start=(20, 0), asia_end=(2, 0),
                    killzone="london", trigger="reject", sweep_buf_pts=1.0, only_first=True, tp_mode="2R"))
    V.append(Config("R3_2002_ny_closeinside_first", asia_start=(20, 0), asia_end=(2, 0),
                    killzone="ny", trigger="close_inside", sweep_buf_pts=1.0, only_first=True, tp_mode="2R"))
    V.append(Config("R3_0006_ny_mss_first", asia_start=(0, 0), asia_end=(6, 0),
                    killzone="ny", trigger="mss", sweep_buf_pts=1.0, only_first=True, tp_mode="2R"))
    # --- reversal to opposite side with strong close + deep sweep ---
    V.append(Config("R3_2002_london_rejectopp_deep", asia_start=(20, 0), asia_end=(2, 0),
                    killzone="london", trigger="reject", sweep_buf_pts=10.0, tp_mode="opposite"))
    V.append(Config("R3_2002_ny_rejectopp_deep", asia_start=(20, 0), asia_end=(2, 0),
                    killzone="ny", trigger="reject", sweep_buf_pts=10.0, tp_mode="opposite"))
    # --- continuation refinements (the only positive family so far) ---
    V.append(Config("R3_0006_ny_cont_first", asia_start=(0, 0), asia_end=(6, 0),
                    killzone="ny", trigger="continuation", sl_mode="pct", sl_pct=0.0025, only_first=True))
    V.append(Config("R3_0006_ny_cont_tp3", asia_start=(0, 0), asia_end=(6, 0),
                    killzone="ny", trigger="continuation", sl_mode="pct", sl_pct=0.0025, tp_R=3.0))
    V.append(Config("R3_0006_ny_cont_pct40", asia_start=(0, 0), asia_end=(6, 0),
                    killzone="ny", trigger="continuation", sl_mode="pct", sl_pct=0.0040))
    V.append(Config("R3_2002_ny_cont", asia_start=(20, 0), asia_end=(2, 0),
                    killzone="ny", trigger="continuation", sl_mode="pct", sl_pct=0.0025))
    V.append(Config("R3_0006_ny_cont_buf5", asia_start=(0, 0), asia_end=(6, 0),
                    killzone="ny", trigger="continuation", sl_mode="pct", sl_pct=0.0025,
                    sweep_buf_pts=5.0))
    return V


def variants4() -> list:
    """Round 4: robustness stress-test of the lone reversal survivor
    (2002 London, same-bar reject, first sweep, 2R). If it collapses under
    small perturbations it is overfit noise, not an edge."""
    V = []
    base = dict(asia_start=(20, 0), asia_end=(2, 0), killzone="london",
                trigger="reject", only_first=True, tp_mode="2R")
    # vary London window
    for (sh, sm, eh, em) in [(1, 0, 4, 0), (2, 0, 5, 0), (3, 0, 6, 0), (2, 0, 8, 0), (0, 0, 6, 0)]:
        V.append(Config(f"R4_lon_{sh:02d}{sm:02d}-{eh:02d}{em:02d}_b1", london=(sh, sm, eh, em),
                        sweep_buf_pts=1.0, **base))
    # vary sweep buffer
    for buf in [0.0, 2.0, 3.0, 5.0]:
        V.append(Config(f"R4_buf{buf:.0f}", sweep_buf_pts=buf, **base))
    # vary Asia window edges
    core = dict(killzone="london", trigger="reject", only_first=True, tp_mode="2R",
                sweep_buf_pts=1.0)
    V.append(Config("R4_asia_1900-0200", asia_start=(19, 0), asia_end=(2, 0), **core))
    V.append(Config("R4_asia_2000-0100", asia_start=(20, 0), asia_end=(1, 0), **core))
    V.append(Config("R4_asia_2100-0200", asia_start=(21, 0), asia_end=(2, 0), **core))
    V.append(Config("R4_asia_2200-0300", asia_start=(22, 0), asia_end=(3, 0), **core))
    # TP variants
    V.append(Config("R4_tp_opp", sweep_buf_pts=1.0,
                    **{k: v for k, v in base.items() if k != "tp_mode"}, tp_mode="opposite"))
    V.append(Config("R4_tp15R", sweep_buf_pts=1.0, tp_R=1.5, **base))
    V.append(Config("R4_tp3R", sweep_buf_pts=1.0, tp_R=3.0, **base))
    # SL variants
    V.append(Config("R4_pctSL", sweep_buf_pts=1.0, sl_mode="pct", sl_pct=0.0025, **base))
    V.append(Config("R4_pad5", sweep_buf_pts=1.0, sl_pad_pts=5.0, **base))
    # max 2 trades (no first-only) for reference
    V.append(Config("R4_m2", sweep_buf_pts=1.0, only_first=False,
                    **{k: v for k, v in base.items() if k != "only_first"}))
    return V


# --------------------------------------------------------------------------- #
# Main
# --------------------------------------------------------------------------- #
def main():
    set_name = "v1"
    if "--set" in sys.argv:
        set_name = sys.argv[sys.argv.index("--set") + 1]
    print(f"Loading data (set={set_name}) ...", flush=True)
    data = {k: load_1m(v) for k, v in FILES.items()}
    for k, d in data.items():
        nd = len(set(session_day(d.index).tolist()))
        print(f"  {k}: {len(d):,} 1m rows / {nd} sessions  "
              f"[{d.index.min()} .. {d.index.max()}]", flush=True)

    V = variants2() if set_name == "v2" else (variants3() if set_name == "v3" else (variants4() if set_name == "v4" else variants()))
    results = {}
    summaries = []
    for cfg in V:
        per_file = {}
        for label, df in data.items():
            tr = backtest(df, cfg)
            m = metrics(tr)
            props = {f"{r}": prop_eval(tr, r) for r in RISK_LEVELS}
            per_file[label] = dict(metrics=m, prop=props)
        results[cfg.name] = dict(config=asdict(cfg), per_file=per_file)
        m1 = per_file["in_sample_2025_2026"]["metrics"]
        m2 = per_file["oos_2022_2024"]["metrics"]
        summaries.append((cfg.name, m1, m2))

    def line(name, m):
        return (f"{name:32s} n={m['n']:5d} tr/d={m['trades_per_day']:.2f} "
                f"win%={m['win_pct']:5.1f} avgR={m['avgR']:+.3f} PF={m['pf']:.2f} "
                f"R/mo={m['R_per_month']:+7.1f} stop%={m['stop_rate']:.0f} tgt%={m['target_rate']:.0f}")

    print("\n" + "=" * 118)
    print("IN-SAMPLE 2025-01..2026-10")
    print("=" * 118)
    for name, m1, m2 in summaries:
        print(line(name, m1))
    print("\n" + "=" * 118)
    print("OUT-OF-REGIME 2022-01..2024-07")
    print("=" * 118)
    for name, m1, m2 in summaries:
        print(line(name, m2))
    print("\n" + "=" * 118)
    print("PROP @ 0.5% risk")
    print("=" * 118)
    for name, m1, m2 in summaries:
        p1 = results[name]["per_file"]["in_sample_2025_2026"]["prop"]["0.005"]
        p2 = results[name]["per_file"]["oos_2022_2024"]["prop"]["0.005"]
        print(f"{name:32s} PASS is={p1['pass_rate']:5.1f}% (med {p1['median_days']}) "
              f"DD {p1['fail_dd_rate']:.0f}% | oos PASS={p2['pass_rate']:5.1f}% "
              f"(med {p2['median_days']}) DD {p2['fail_dd_rate']:.0f}%")

    # best: positive in BOTH
    best_name = None; best_score = -1e9
    for name, m1, m2 in summaries:
        if m1["n"] < 50 or m2["n"] < 50:
            continue
        if m1["avgR"] <= 0 or m2["avgR"] <= 0:
            continue
        if m1["pf"] <= 1.0 or m2["pf"] <= 1.0:
            continue
        p1 = results[name]["per_file"]["in_sample_2025_2026"]["prop"]["0.005"]["pass_rate"]
        p2 = results[name]["per_file"]["oos_2022_2024"]["prop"]["0.005"]["pass_rate"]
        score = min(p1, p2) + 5.0 * min(m1["avgR"], m2["avgR"])
        if score > best_score:
            best_score = score; best_name = name

    print("\nBEST (positive edge in BOTH):", best_name)

    out = dict(
        agent="E", concept="Asia range sweep", set=set_name, best=best_name,
        risk_levels=RISK_LEVELS, cost_R=COST_R,
        prop_params=dict(target=PROP_TARGET, trailing_dd=PROP_DD, daily_breaker=PROP_DAILY_BREAKER,
                         account=PROP_ACCOUNT, max_days=PROP_MAX_DAYS),
        results=results,
    )
    if best_name:
        bf = results[best_name]["per_file"]
        print("\n--- BEST detail ---")
        for label in FILES:
            m = bf[label]["metrics"]
            print(f"[{label}] {line(best_name, m)}")
            for r, p in bf[label]["prop"].items():
                print(f"  risk={r}: PASS {p['pass_rate']}% DD {p['fail_dd_rate']}% "
                      f"TO {p['timeout_rate']}% med={p['median_days']} n={p['n_starts']}")
    out_name = "/tmp/opencode/agent_E_result.json" if set_name == "v1" else f"/tmp/opencode/agent_E_result_{set_name}.json"
    with open(out_name, "w") as f:
        json.dump(out, f, indent=2, default=str)
    print(f"\nSaved {out_name}")


if __name__ == "__main__":
    main()
