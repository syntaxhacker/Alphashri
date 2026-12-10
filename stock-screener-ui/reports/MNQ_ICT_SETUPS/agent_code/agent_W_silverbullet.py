#!/usr/bin/env python
"""
Agent W -- ICT Silver Bullet AM (10:00-11:00 ET) + London / NY-PM arms.

Literal published model (AM):
  1. At 10:00 ET mark the high & low of the 09:00-10:00 ET hourly candle (reference range).
  2. Between 10:00-11:00 ET wait for a 1m SWEEP of one side of that range.
  3. Require aggressive DISPLACEMENT back into the range.
  4. Enter on the FVG left by the displacement (or OB / Breaker), direction = reversal.
  5. SL beyond the swept extreme; TP = opposite side of the 09:00 range (also test fixed 2R/3R).
  6. One trade per window/day.

Other published arms: London 03:00-04:00 (ref 02:00-03:00), NY-PM 14:00-15:00 (ref 13:00-14:00).

Engine: no look-ahead; limit fill only on bars AFTER the signal bar; if the fill bar
OPENED beyond the limit -> fill at the OPEN; stop checked BEFORE target (conservative);
one position at a time; cost = 1.0 NQ pt round-turn (0.5 / 2.0 sensitivity).

Run: .venv/bin/python /tmp/opencode/agent_W_silverbullet.py [stage]
Writes only under /tmp/opencode.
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
ES_FILE = "/tmp/opencode/duka_ES_1m.pkl"

# ---- prop eval ($50k MFF Builder) ----
PROP_START = 50_000.0
PROP_TARGET = 3_000.0
PROP_TRAIL_DD = 2_000.0
PROP_DAILY_LOSS = 1_000.0
DAILY_CB = 800.0
MAX_DAYS = 60

# windows: (ref_start_min, ref_end_min, win_start_min, win_end_min) in ET minutes
WINDOWS = {
    "am":     (9 * 60, 10 * 60, 10 * 60, 11 * 60),        # 09-10 ref, 10-11 window
    "london": (2 * 60, 3 * 60, 3 * 60, 4 * 60),           # 02-03 ref, 03-04 window
    "pm":     (13 * 60, 14 * 60, 14 * 60, 15 * 60),       # 13-14 ref, 14-15 window
}

BASE = dict(
    window="am",
    sweep=True, sweep_buffer=0.0, sweep_close_back=False, first_sweep_only=True,
    disp=True, disp_body=0.5, disp_inside=True, max_wait=30,
    entry="fvg", entry_level="prox",
    bias="none",
    target="range", rr=2.0, min_rr=0.0,
    sl_mode="leg", sl_buf=1.0,
    min_risk=2.0, max_risk=120.0,
    cost_pts=1.0,
    exit_mode="window", max_hold=180,
    direction="both",
)

_CACHE: dict = {}


# --------------------------------------------------------------------------- data
def prep(path: str) -> dict:
    if path in _CACHE:
        return _CACHE[path]
    df = pd.read_pickle(path)[["open", "high", "low", "close", "volume"]].copy()
    if df.index.tz is None:
        df.index = df.index.tz_localize("UTC")
    df = df.sort_index()
    df.index = df.index.tz_convert(NY)

    O = df["open"].to_numpy(float)
    H = df["high"].to_numpy(float)
    L = df["low"].to_numpy(float)
    C = df["close"].to_numpy(float)
    M = (df.index.hour * 60 + df.index.minute).to_numpy(int)
    ts = df.index.values.astype("datetime64[ns]").astype("int64")

    pc = np.roll(C, 1); pc[0] = C[0]
    tr = np.maximum.reduce([H - L, np.abs(H - pc), np.abs(L - pc)])
    ATR = pd.Series(tr).rolling(14, min_periods=3).mean().to_numpy()

    dates = df.index.date
    codes, uniq = pd.factorize(dates)
    n = len(df)
    change = np.nonzero(np.diff(codes))[0] + 1
    bounds = np.concatenate([[0], change, [n]])
    blocks = [(uniq[i], int(bounds[i]), int(bounds[i + 1]))
              for i in range(len(bounds) - 1) if bounds[i + 1] > bounds[i]]

    # daily bias (causal: uses the PRIOR completed ET calendar day)
    day_open = {}; day_close = {}
    for (d, b0, b1) in blocks:
        day_open[d] = O[b0]; day_close[d] = C[b1 - 1]
    order = [d for (d, _, _) in blocks]
    mkt_dir = {}; mkt_close = {}
    for k in range(len(order)):
        if k == 0:
            mkt_dir[order[k]] = 0; mkt_close[order[k]] = 0
        else:
            pd_ = order[k - 1]
            mkt_dir[order[k]] = int(np.sign(day_close[pd_] - day_open[pd_]))
            mkt_close[order[k]] = day_close[pd_]

    # 1h EMA trend per 1m bar (last COMPLETED 1h block)
    h1 = df["close"].resample("60min", origin=pd.Timestamp("2000-01-01", tz=NY),
                              label="left", closed="left").last().dropna()
    h1_high = df["high"].resample("60min", origin=pd.Timestamp("2000-01-01", tz=NY), label="left", closed="left").max()
    h1_low = df["low"].resample("60min", origin=pd.Timestamp("2000-01-01", tz=NY), label="left", closed="left").min()
    ema = h1.ewm(span=50, adjust=False).mean()
    h1_trend = np.where(h1.to_numpy() >= ema.to_numpy(), 1, -1).astype(np.int8)
    h1_end = (h1.index + pd.Timedelta(minutes=60)).values.astype("datetime64[ns]").astype("int64")
    pos = np.searchsorted(h1_end, ts, side="right") - 1   # last completed 1h bar
    trend1h = np.zeros(n, dtype=np.int8)
    valid = pos >= 0
    trend1h[valid] = h1_trend[pos[valid]]

    # daily EMA(5) trend of daily closes
    dcl = np.array([day_close[d] for d in order], float)
    dema = pd.Series(dcl).ewm(span=5, adjust=False).mean().to_numpy()
    dtrend = {}
    for k in range(len(order)):
        if k == 0:
            dtrend[order[k]] = 0
        else:                                   # causal: as of the PRIOR completed day
            dtrend[order[k]] = int(np.sign(dcl[k - 1] - dema[k - 1]))

    out = dict(
        path=path, n=n,
        O=O.tolist(), H=H.tolist(), L=L.tolist(), C=C.tolist(),
        M=M.tolist(), ATR=ATR.tolist(), ts=ts,
        blocks=blocks, order=order,
        mkt_dir=mkt_dir, mkt_close=mkt_close, trend1h=trend1h.tolist(), dtrend=dtrend,
        total_days=len(blocks),
        months=max((df.index.max() - df.index.min()).days / 30.44, 0.1),
        first_ts=int(ts[0]), last_ts=int(ts[-1]),
    )
    _CACHE[path] = out
    return out


# --------------------------------------------------------------------- simulation
def day_trade(ds, cfg, b0, b1, date):
    """Return a trade dict or None for one session (one window)."""
    rs, re_, ws, we = WINDOWS[cfg["window"]]
    M = ds["M"]; O = ds["O"]; H = ds["H"]; L = ds["L"]; C = ds["C"]; ATR = ds["ATR"]

    # ---- reference range ----
    ridx = [i for i in range(b0, b1) if rs <= M[i] < re_]
    if len(ridx) < 5:
        return None
    RH = max(H[i] for i in ridx); RL = min(L[i] for i in ridx)
    if RH - RL <= 0:
        return None
    widx = [i for i in range(b0, b1) if ws <= M[i] < we]
    if len(widx) < 4:
        return None

    # ---- HTF bias ----
    bias = 0
    if cfg["bias"] == "pday_dir":
        bias = ds["mkt_dir"].get(date, 0)
    elif cfg["bias"] == "pday_close":
        pc = ds["mkt_close"].get(date, 0)
        bias = int(np.sign(C[widx[0]] - pc)) if pc else 0
    elif cfg["bias"] == "h1_ema":
        bias = ds["trend1h"][widx[0]]
    elif cfg["bias"] == "d_ema":
        bias = ds["dtrend"].get(date, 0)

    allow_long = cfg["direction"] in ("both", "long")
    allow_short = cfg["direction"] in ("both", "short")
    sbuf = cfg["sweep_buffer"]
    wait = cfg["max_wait"]
    sl_buf = cfg["sl_buf"]

    filled = None

    def try_entry(side, sweep_i, disp_i, ext):
        """side: +1 long, -1 short.  Returns trade dict or None."""
        if side > 0 and not allow_long:
            return None
        if side < 0 and not allow_short:
            return None
        if cfg["bias"] != "none" and bias != 0 and bias != side:
            return None
        # ---- zone ----
        d = disp_i
        if cfg["entry"] == "market":
            zone_lo = zone_hi = C[d]
        elif cfg["entry"] == "fvg":
            if d - 2 < b0:
                return None
            if side > 0:
                if L[d] <= H[d - 2]:
                    return None
                zone_lo, zone_hi = H[d - 2], L[d]
            else:
                if H[d] >= L[d - 2]:
                    return None
                zone_lo, zone_hi = H[d], L[d - 2]
        elif cfg["entry"] in ("ob", "breaker"):
            j = None
            for k in range(d, sweep_i - 1, -1):
                if side > 0 and C[k] < O[k]:
                    j = k; break
                if side < 0 and C[k] > O[k]:
                    j = k; break
            if j is None:
                return None
            if cfg["entry"] == "ob":
                zone_lo, zone_hi = L[j], H[j]
            else:  # breaker = body of the failed candle
                zone_lo, zone_hi = min(O[j], C[j]), max(O[j], C[j])
                if side > 0 and C[d] <= zone_hi:
                    return None
                if side < 0 and C[d] >= zone_lo:
                    return None
        else:
            return None

        if cfg["entry"] == "market":
            entry_level = C[d]
        else:
            if cfg["entry_level"] == "prox":       # FIRST touch of the zone
                entry_level = zone_hi if side > 0 else zone_lo
            elif cfg["entry_level"] == "ce":       # consequent encroachment (50%)
                entry_level = 0.5 * (zone_lo + zone_hi)
            else:                                   # distal (deep) edge
                entry_level = zone_lo if side > 0 else zone_hi

        stop = (ext + sl_buf) if side < 0 else (ext - sl_buf)
        risk = abs(entry_level - stop)
        if risk < cfg["min_risk"] or risk > cfg["max_risk"]:
            return None
        # target
        if cfg["target"] == "range":
            target = RL if side < 0 else RH
            if side < 0 and target >= entry_level:
                return None
            if side > 0 and target <= entry_level:
                return None
            rr_impl = abs(target - entry_level) / risk
            if rr_impl < cfg["min_rr"]:
                return None
        else:
            target = entry_level - cfg["rr"] * risk if side < 0 else entry_level + cfg["rr"] * risk
            rr_impl = cfg["rr"]

        # ---- fill ----
        if cfg["entry"] == "market":
            entry_price = entry_level; fill_i = d; mgmt0 = d + 1
            # enter at close of signal bar; manage from next bar
            if mgmt0 > widx[-1]:
                return None
            exit_i = widx[-1]
        else:
            fill_i = None
            for j in widx:
                if j <= d:
                    continue
                op = O[j]
                if side > 0:
                    if op <= stop or op >= target:        # gapped past stop/target -> skip
                        break
                    if L[j] <= entry_level:
                        entry_price = min(entry_level, op)
                        fill_i = j; break
                else:
                    if op >= stop or op <= target:
                        break
                    if H[j] >= entry_level:
                        entry_price = max(entry_level, op)
                        fill_i = j; break
            if fill_i is None:
                return None
            mgmt0 = fill_i
            exit_i = widx[-1]

        # ---- manage ----
        risk = abs(entry_price - stop)
        if risk <= 0:
            return None
        exit_price = None; reason = None
        last = widx[-1]
        if cfg["exit_mode"] == "hold":
            cap = min(last + cfg["max_hold"], b1 - 1)
        else:
            cap = last
        for b in range(mgmt0, cap + 1):
            if side > 0:
                if L[b] <= stop:
                    exit_price = stop; reason = "stop"; break
                if H[b] >= target:
                    exit_price = target; reason = "target"; break
            else:
                if H[b] >= stop:
                    exit_price = stop; reason = "stop"; break
                if L[b] <= target:
                    exit_price = target; reason = "target"; break
        if exit_price is None:
            exit_price = C[cap]; reason = "time"
        pnl = (exit_price - entry_price) * side
        R = (pnl - cfg["cost_pts"]) / risk

        return dict(date=date, side=side, entry_i=fill_i, entry=entry_price, stop=stop,
                    target=target, exit=exit_price, risk=risk, pnl_pts=pnl, R=R,
                    reason=reason, rr_impl=rr_impl, bias_aligned=int(bias == side),
                    sweep_i=sweep_i, disp_i=disp_i, window=cfg["window"],
                    disp_body_atr=(abs(C[disp_i] - O[disp_i]) / ATR[disp_i]
                                   if ATR[disp_i] and ATR[disp_i] > 0 else 0.0))

    # ------------------------------------------------------------------ state scan
    def find(sweep_enabled):
        swept = 0; sweep_k = None; ext = None
        for k in range(len(widx)):
            i = widx[k]
            if swept == 0:
                if sweep_enabled:
                    if H[i] > RH + sbuf:
                        if cfg["sweep_close_back"] and C[i] > RH:
                            continue
                        swept = 1; sweep_k = k; ext = H[i]
                    elif L[i] < RL - sbuf:
                        if cfg["sweep_close_back"] and C[i] < RL:
                            continue
                        swept = -1; sweep_k = k; ext = L[i]
                else:
                    # no-sweep control: displacement in either direction defines the side
                    atr = ATR[i]
                    if atr and atr > 0:
                        body = C[i] - O[i]
                        if abs(body) >= cfg["disp_body"] * atr:
                            side = 1 if body > 0 else -1
                            ext = min(L[j] for j in widx[:k + 1]) if side > 0 else max(H[j] for j in widx[:k + 1])
                            tr = try_entry(side, widx[0], i, ext)
                            if tr is not None:
                                return tr
                continue
            # update extreme through this bar
            if swept > 0:
                ext = max(ext, H[i])
                side = -1
            else:
                ext = min(ext, L[i])
                side = 1
            waited = k - sweep_k
            if cfg["disp"]:
                atr = ATR[i]
                if not atr or atr <= 0:
                    continue
                body = abs(C[i] - O[i])
                dir_ok = (C[i] - O[i] > 0) if side > 0 else (C[i] - O[i] < 0)
                inside = (C[i] > RL) if side > 0 else (C[i] < RH)
                if dir_ok and body >= cfg["disp_body"] * atr and (inside or not cfg["disp_inside"]):
                    tr = try_entry(side, widx[sweep_k], i, ext)
                    if tr is not None:
                        return tr
            else:
                # no displacement requirement: enter at sweep bar close (market) in reversal dir
                tr = try_entry(side, widx[sweep_k], i, ext)
                if tr is not None:
                    return tr
            if waited > wait:
                return None
        return None

    tr = find(True)
    if tr is not None:
        return tr
    if not cfg["first_sweep_only"]:
        # reset and allow the second side to trigger: re-run scan starting after the first sweep
        return None
    return None


def simulate(ds, cfg):
    out = []
    for (date, b0, b1) in ds["blocks"]:
        t = day_trade(ds, cfg, b0, b1, date)
        if t is not None:
            out.append(t)
    return pd.DataFrame(out)


def stats(tr, total_days, months):
    if len(tr) == 0:
        return dict(n=0, trades_per_day=0.0, win_pct=0.0, avgR=0.0, medR=0.0,
                    PF=0.0, R_per_month=0.0, tstat=0.0, long_avgR=0.0, short_avgR=0.0,
                    stop_rate=0.0, target_rate=0.0, time_rate=0.0, months=months,
                    halves={}, by_year={})
    R = tr["R"].to_numpy(float)
    n = len(R)
    wins = R[R > 0]; losses = R[R <= 0]
    pf = wins.sum() / abs(losses.sum()) if len(losses) and losses.sum() != 0 else float("inf")
    sd = R.std(ddof=1) if n > 1 else 0.0
    t = R.mean() / (sd / np.sqrt(n)) if sd > 0 else 0.0
    out = dict(
        n=n, trades_per_day=round(n / total_days, 3), win_pct=round(100 * (R > 0).mean(), 1),
        avgR=round(float(R.mean()), 4), medR=round(float(np.median(R)), 3),
        PF=round(float(pf), 3) if np.isfinite(pf) else None,
        R_per_month=round(float(R.sum()) / months, 3), tstat=round(float(t), 2),
        stop_rate=round(100 * (tr["reason"] == "stop").mean(), 1),
        target_rate=round(100 * (tr["reason"] == "target").mean(), 1),
        time_rate=round(100 * (tr["reason"] == "time").mean(), 1),
        months=round(months, 1),
    )
    long_R = tr.loc[tr["side"] > 0, "R"].to_numpy(float)
    short_R = tr.loc[tr["side"] < 0, "R"].to_numpy(float)
    out["long_avgR"] = round(float(long_R.mean()), 3) if len(long_R) else 0.0
    out["short_avgR"] = round(float(short_R.mean()), 3) if len(short_R) else 0.0
    out["long_n"] = int(len(long_R)); out["short_n"] = int(len(short_R))
    # halves + years
    dates = pd.to_datetime(tr["date"].astype(str))
    lo, hi = dates.min(), dates.max()
    mid = lo + (hi - lo) / 2
    h1 = tr[dates <= mid]["R"].to_numpy(float)
    h2 = tr[dates > mid]["R"].to_numpy(float)
    out["halves"] = dict(
        h1=round(float(h1.mean()), 4) if len(h1) else 0.0,
        h2=round(float(h2.mean()), 4) if len(h2) else 0.0,
        h1_n=int(len(h1)), h2_n=int(len(h2)))
    yr = {}
    for y, g in tr.groupby(dates.dt.year):
        yr[int(y)] = dict(n=int(len(g)), avgR=round(float(g["R"].mean()), 4))
    out["by_year"] = yr
    return out


def prop_eval(tr, risk_pct):
    if len(tr) == 0:
        return dict(starts=0, pass_rate=0.0, dd_rate=0.0, daily_rate=0.0,
                    timeout_rate=0.0, median_days=None)
    days = sorted(tr["date"].unique())
    arrs = {d: g["R"].to_numpy(float) for d, g in tr.groupby("date")}
    rd = PROP_START * risk_pct
    passes = dd = daily = timeout = 0
    d2p = []
    nd = len(days)
    for si in range(nd):
        equity = PROP_START
        peak_eod = PROP_START          # trails the day's ENDING equity high
        threshold = peak_eod - PROP_TRAIL_DD
        status = "timeout"; n_days = 0
        for k in range(si, min(si + MAX_DAYS, nd)):
            n_days = k - si + 1
            day_pnl = 0.0
            for R in arrs.get(days[k], ()):
                if day_pnl <= -DAILY_CB:
                    break
                pnl = R * rd
                day_pnl += pnl; equity += pnl
                if equity <= threshold:
                    status = "dd"; break
                if day_pnl <= -PROP_DAILY_LOSS:
                    status = "daily"; break
                if equity >= PROP_START + PROP_TARGET:
                    status = "pass"; break
            if status in ("dd", "daily", "pass"):
                break
            if equity > peak_eod:
                peak_eod = equity
                threshold = peak_eod - PROP_TRAIL_DD
        if status == "pass":
            passes += 1; d2p.append(n_days)
        elif status == "dd":
            dd += 1
        elif status == "daily":
            daily += 1
        else:
            timeout += 1
    return dict(starts=nd, pass_n=passes, dd_n=dd, timeout_n=timeout, daily_n=daily,
                pass_rate=round(100.0 * passes / nd, 1),
                dd_rate=round(100.0 * dd / nd, 1),
                daily_rate=round(100.0 * daily / nd, 1),
                timeout_rate=round(100.0 * timeout / nd, 1),
                median_days=float(np.median(d2p)) if d2p else None)


# ------------------------------------------------------------------------ runner
def run(cfg, datasets=("IS_2025_2026", "OOS_2022_2024"), prop=True):
    out = {}
    for nm in datasets:
        path = ES_FILE if nm == "ES_IS" else FILES[nm]
        ds = prep(path)
        tr = simulate(ds, cfg)
        s = stats(tr, ds["total_days"], ds["months"])
        if prop:
            s["prop_025"] = prop_eval(tr, 0.0025)
            s["prop_050"] = prop_eval(tr, 0.005)
            s["prop_075"] = prop_eval(tr, 0.0075)
        out[nm] = s
    return out


def line(nm, s):
    print(f"  {nm:15s} n={s['n']:4d} {s['trades_per_day']:.2f}/d win={s['win_pct']:4.1f}% "
          f"avgR={s['avgR']:+.3f} medR={s['medR']:+.2f} PF={(s['PF'] if s['PF'] is not None else 0):.2f} "
          f"R/mo={s['R_per_month']:+.2f} t={s['tstat']:+.2f} "
          f"[stop{s['stop_rate']:.0f} tgt{s['target_rate']:.0f} time{s['time_rate']:.0f}] "
          f"L{s['long_avgR']:+.2f}/S{s['short_avgR']:+.2f}")
    print(f"                  halves={s['halves']}  yrs={ {y: v['avgR'] for y, v in s['by_year'].items()} }")


# ---------------------------------------------------------------------------- main
def main():
    stage = sys.argv[1] if len(sys.argv) > 1 else "quick"

    if stage == "quick":
        print("=" * 100)
        print("STAGE quick -- literal Silver Bullet per window, both regimes")
        print("=" * 100)
        for w in ("am", "london", "pm"):
            cfg = dict(BASE); cfg["window"] = w
            print(f"\n--- window={w}  (sweep+disp+fvg, target=range, exit=window) ---")
            r = run(cfg)
            line("IS", r["IS_2025_2026"]); line("OOS", r["OOS_2022_2024"])
        # unfiltered reference: market entry at sweep, no disp
        print("\n--- UNFILTERED reference (market at sweep, no displacement), per window ---")
        for w in ("am", "london", "pm"):
            cfg = dict(BASE); cfg.update(window=w, disp=False, entry="market", target="rr", rr=2.0)
            r = run(cfg)
            print(f"  window={w}")
            line("IS", r["IS_2025_2026"]); line("OOS", r["OOS_2022_2024"])

    elif stage == "attrib":
        print("=" * 100)
        print("STAGE attrib -- causal ablation ladder + toggles (window=am unless noted)")
        print("=" * 100)
        rows = []
        def add(tag, cfg, extra=None):
            r = run(cfg)
            a = r["IS_2025_2026"]; b = r["OOS_2022_2024"]
            rec = dict(tag=tag, IS_avgR=a["avgR"], OOS_avgR=b["avgR"], IS_Rm=a["R_per_month"],
                       OOS_Rm=b["R_per_month"], IS_n=a["n"], OOS_n=b["n"],
                       IS_PF=a["PF"], OOS_PF=b["PF"], IS_t=a["tstat"], OOS_t=b["tstat"])
            rows.append(rec)
            print(f"  {tag:34s} IS {a['avgR']:+.3f} (n{a['n']:4d} PF{a['PF'] if a['PF'] else 0:.2f} t{a['tstat']:+.1f}) "
                  f"| OOS {b['avgR']:+.3f} (n{b['n']:4d} PF{b['PF'] if b['PF'] else 0:.2f} t{b['tstat']:+.1f})")
            return rec

        print("\n-- ladder (each rung adds one component) --")
        add("L0 window+cont (no sweep)", dict(BASE, sweep=False, disp=True, entry="market", target="rr", rr=2.0))
        add("L1 +sweep (market, no disp)", dict(BASE, disp=False, entry="market", target="rr", rr=2.0))
        add("L2 +displacement (market)", dict(BASE, disp=True, entry="market", target="rr", rr=2.0))
        add("L3 +FVG limit (full literal)", dict(BASE, entry="fvg", target="range"))
        add("L4 +HTF bias (pday_dir)", dict(BASE, entry="fvg", target="range", bias="pday_dir"))

        print("\n-- toggle: entry mechanism --")
        for e in ("fvg", "ob", "breaker", "market"):
            add(f"entry={e}", dict(BASE, entry=e, target="rr", rr=2.0))

        print("\n-- toggle: target --")
        for tg, kw in (("range", {}), ("rr1", dict(target="rr", rr=1.0)),
                       ("rr2", dict(target="rr", rr=2.0)), ("rr3", dict(target="rr", rr=3.0))):
            add(f"target={tg}", dict(BASE, entry="fvg", target=kw.get("target", tg), rr=kw.get("rr", 2.0)))

        print("\n-- toggle: bias --")
        for bs in ("none", "pday_dir", "pday_close", "h1_ema", "d_ema"):
            add(f"bias={bs}", dict(BASE, entry="fvg", target="range", bias=bs))

        print("\n-- toggle: displacement quality --")
        for db in (0.0, 0.3, 0.5, 0.8, 1.2):
            add(f"disp_body={db}", dict(BASE, entry="fvg", target="range", disp_body=db))
        add("disp_inside=False", dict(BASE, entry="fvg", target="range", disp_inside=False))

        print("\n-- toggle: window --")
        for w in ("am", "london", "pm"):
            add(f"window={w}", dict(BASE, window=w, entry="fvg", target="range"))

        print("\n-- toggle: sweep cadence --")
        add("sweep_buffer=2", dict(BASE, entry="fvg", target="range", sweep_buffer=2.0))
        add("sweep_close_back", dict(BASE, entry="fvg", target="range", sweep_close_back=True))

        with open("/tmp/opencode/agent_W_attrib.json", "w") as f:
            json.dump(rows, f, indent=2, default=str)
        print("\nwrote /tmp/opencode/agent_W_attrib.json")

    elif stage == "grid":
        print("=" * 100)
        print("STAGE grid -- search for any both-regime-positive variant")
        print("=" * 100)
        rows = []
        tests = []
        for w in ("am", "london", "pm"):
            for e in ("fvg", "ob", "breaker", "market"):
                for tg, kw in (("range", {}), ("rr1.5", dict(target="rr", rr=1.5)),
                               ("rr2", dict(target="rr", rr=2.0)), ("rr3", dict(target="rr", rr=3.0))):
                    for bs in ("none", "pday_dir", "h1_ema"):
                        tests.append((dict(BASE, window=w, entry=e, bias=bs,
                                           target=kw.get("target", "range"), rr=kw.get("rr", 2.0)),
                                      f"{w}|{e}|{tg}|{bs}"))
        for cfg, tag in tests:
            r = run(cfg, prop=False)
            a = r["IS_2025_2026"]; b = r["OOS_2022_2024"]
            both = a["avgR"] > 0 and b["avgR"] > 0
            rows.append(dict(tag=tag, window=cfg["window"], entry=cfg["entry"], bias=cfg["bias"],
                             target=tag.split("|")[2], IS_avgR=a["avgR"], OOS_avgR=b["avgR"],
                             IS_n=a["n"], OOS_n=b["n"], IS_Rm=a["R_per_month"], OOS_Rm=b["R_per_month"],
                             IS_t=a["tstat"], OOS_t=b["tstat"], IS_PF=a["PF"], OOS_PF=b["PF"], both=both))
        rows.sort(key=lambda r: -(min(r["IS_avgR"], r["OOS_avgR"])))
        print(f"{len(rows)} variants; both-regime-positive: {sum(r['both'] for r in rows)}")
        for r in rows[:20]:
            print(f"  {r['tag']:30s} IS {r['IS_avgR']:+.3f}(n{r['IS_n']}) OOS {r['OOS_avgR']:+.3f}(n{r['OOS_n']}) both={r['both']}")
        n_both = sum(r["both"] for r in rows)
        print(f"\nTOP by min(avgR):")
        with open("/tmp/opencode/agent_W_grid.json", "w") as f:
            json.dump(rows, f, indent=2, default=str)
        print(f"({n_both}/{len(rows)} both-positive) wrote /tmp/opencode/agent_W_grid.json")

    elif stage == "grid2":
        print("=" * 100)
        print("STAGE grid2 -- wide structural sweep (entry_level, exit_mode, direction)")
        print("=" * 100)
        rows = []
        tests = []
        for w in ("am", "london", "pm"):
            for e in ("fvg", "ob", "breaker", "market"):
                for tg, kw in (("range", {}), ("rr1.5", dict(target="rr", rr=1.5)),
                               ("rr2", dict(target="rr", rr=2.0)), ("rr3", dict(target="rr", rr=3.0))):
                    for bs in ("none", "pday_dir", "h1_ema"):
                        for lvl in ("prox", "ce", "distal"):
                            for ex in ("window", "hold"):
                                tests.append((dict(BASE, window=w, entry=e, bias=bs,
                                                   target=kw.get("target", "range"), rr=kw.get("rr", 2.0),
                                                   entry_level=lvl, exit_mode=ex),
                                              f"{w}|{e}|{tg}|{bs}|{lvl}|{ex}"))
        for cfg, tag in tests:
            r = run(cfg, prop=False)
            a = r["IS_2025_2026"]; b = r["OOS_2022_2024"]
            both = a["avgR"] > 0 and b["avgR"] > 0
            rows.append(dict(tag=tag, window=cfg["window"], entry=cfg["entry"], bias=cfg["bias"],
                             target=tag.split("|")[2], level=cfg["entry_level"], exit=cfg["exit_mode"],
                             IS_avgR=a["avgR"], OOS_avgR=b["avgR"], IS_n=a["n"], OOS_n=b["n"],
                             IS_Rm=a["R_per_month"], OOS_Rm=b["R_per_month"],
                             IS_t=a["tstat"], OOS_t=b["tstat"], IS_PF=a["PF"], OOS_PF=b["PF"],
                             IS_halves=a["halves"], OOS_halves=b["halves"],
                             IS_yrs={y: v["avgR"] for y, v in a["by_year"].items()},
                             OOS_yrs={y: v["avgR"] for y, v in b["by_year"].items()}, both=both))
        rows.sort(key=lambda r: -(min(r["IS_avgR"], r["OOS_avgR"])))
        n_both = sum(r["both"] for r in rows)
        print(f"{len(rows)} variants; both-regime-positive: {n_both}")
        for r in rows[:30]:
            print(f"  {r['tag']:38s} IS {r['IS_avgR']:+.3f}(n{r['IS_n']:4d} t{r['IS_t']:+.1f}) "
                  f"OOS {r['OOS_avgR']:+.3f}(n{r['OOS_n']:4d} t{r['OOS_t']:+.1f})")
        with open("/tmp/opencode/agent_W_grid2.json", "w") as f:
            json.dump(rows, f, indent=2, default=str)
        print(f"wrote /tmp/opencode/agent_W_grid2.json ({n_both}/{len(rows)} both-positive)")

    elif stage == "grid3":
        print("=" * 100)
        print("STAGE grid3 -- sweep_buffer / disp_body around leaders")
        print("=" * 100)
        rows = []
        fams = {
            "am_breaker_range_h1": dict(BASE, window="am", entry="breaker", target="range", bias="h1_ema"),
            "am_ob_range_pday": dict(BASE, window="am", entry="ob", target="range", bias="pday_dir"),
            "am_breaker_rr3": dict(BASE, window="am", entry="breaker", target="rr", rr=3.0, bias="none"),
            "am_ob_rr3": dict(BASE, window="am", entry="ob", target="rr", rr=3.0, bias="none"),
            "am_ob_range": dict(BASE, window="am", entry="ob", target="range", bias="none"),
        }
        for fname, fcfg in fams.items():
            for lvl in ("prox", "ce"):
                for sb in (0.0, 2.0, 5.0):
                    for db in (0.0, 0.3, 0.5, 0.8):
                        c = dict(fcfg, entry_level=lvl, sweep_buffer=sb, disp_body=db)
                        r = run(c, prop=False)
                        a = r["IS_2025_2026"]; b = r["OOS_2022_2024"]
                        both = a["avgR"] > 0 and b["avgR"] > 0
                        rows.append(dict(fam=fname, level=lvl, sweep_buffer=sb, disp_body=db,
                                         IS_avgR=a["avgR"], OOS_avgR=b["avgR"], IS_n=a["n"], OOS_n=b["n"],
                                         IS_t=a["tstat"], OOS_t=b["tstat"], both=both))
        rows.sort(key=lambda r: -(min(r["IS_avgR"], r["OOS_avgR"])))
        print(f"{len(rows)} variants; both-positive: {sum(r['both'] for r in rows)}")
        for r in rows[:25]:
            print(f"  {r['fam']:24s} lvl={r['level']:5s} sbuf={r['sweep_buffer']:.0f} db={r['disp_body']:.1f} "
                  f"IS {r['IS_avgR']:+.3f}(n{r['IS_n']}) OOS {r['OOS_avgR']:+.3f}(n{r['OOS_n']}) both={r['both']}")
        with open("/tmp/opencode/agent_W_grid3.json", "w") as f:
            json.dump(rows, f, indent=2, default=str)

    else:
        print("unknown stage", stage)


if __name__ == "__main__":
    main()
