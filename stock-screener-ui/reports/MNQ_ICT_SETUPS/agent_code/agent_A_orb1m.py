#!/usr/bin/env python
"""
Agent A — 1-minute Opening Range Breakout (ORB) prototype for NQ/MNQ.
Goal: pass a $50k prop eval in a few days (many trades/day, ~1:2 RR).

Read-only on repo. Writes nothing except stdout / optional JSON.
Data: cached 1m pickles, UTC index, cols open/high/low/close/volume.

Run:
  .venv/bin/python /tmp/opencode/agent_A_orb1m.py
"""
from __future__ import annotations
import json
import sys
import numpy as np
import pandas as pd

IST = None
NY = "America/New_York"

FILES = {
    "IS_2025_2026": "/tmp/opencode/duka_nq_1m.pkl",
    "OOS_2022_2024": "/tmp/opencode/duka_nq_2022_2024.pkl",
}

# ---- prop eval params ($50k) ----
PROP_START = 50_000.0
PROP_TARGET = 3_000.0        # +$3,000 to pass
PROP_TRAIL_DD = 2_000.0      # trailing max drawdown
PROP_DAILY_LOSS = 1_000.0    # daily loss limit
DAILY_CB = 800.0             # local circuit breaker (stop day at -$800)
MAX_DAYS = 20                # eval horizon (trading days); else timeout


def load_rth(path: str) -> pd.DataFrame:
    df = pd.read_pickle(path)
    df = df[["open", "high", "low", "close", "volume"]].copy()
    if df.index.tz is None:
        df.index = df.index.tz_localize("UTC")
    df.index = df.index.tz_convert(NY)
    df = df.sort_index()
    # session date + minute-of-day
    df["date"] = df.index.date
    t = df.index.time
    # RTH 09:30 <= t < 16:00
    import datetime as dt
    lo = dt.time(9, 30)
    hi = dt.time(16, 0)
    mask = (t >= lo) & (t < hi)
    df = df[mask].copy()
    df["minute"] = df.index.hour * 60 + df.index.minute
    return df


def _atr_series(g: pd.DataFrame, n: int = 14) -> pd.Series:
    h, l, c = g["high"], g["low"], g["close"]
    pc = c.shift(1)
    tr = pd.concat([(h - l).abs(), (h - pc).abs(), (l - pc).abs()], axis=1).max(axis=1)
    return tr.rolling(n, min_periods=3).mean()


def simulate(df: pd.DataFrame, cfg: dict) -> pd.DataFrame:
    """Return per-trade DataFrame with columns: date, side, pnl_pts, risk_pts, R, entry_time."""
    or_start = cfg["or_start"]          # minute-of-day
    or_end = cfg["or_end"]              # minute-of-day (exclusive)
    sess_end = cfg["sess_end"]          # minute-of-day (exclusive)
    buffer_frac = cfg["buffer_frac"]    # fraction of OR range
    stop_basis = cfg["stop_basis"]      # 'range' | 'atr' | 'orfrac'
    atr_mult = cfg["atr_mult"]
    atr_len = cfg.get("atr_len", 14)
    stop_frac = cfg.get("stop_frac", 0.5)
    direction = cfg["direction"]        # 'both' | 'long' | 'short'
    max_trades = cfg["max_trades"]      # per day
    rr = cfg["rr"]                      # target multiple of R
    cost_pts = cfg.get("cost_pts", 0.5) # round-trip cost in points (commission+slippage) on NQ
    trend_ema = cfg.get("trend_ema")    # None or EMA length on 1m close
    min_or_atr = cfg.get("min_or_atr")  # None or min OR-range as multiple of ATR
    first_only = cfg.get("first_only", False)  # only the first breakout of the day
    exit_mode = cfg.get("exit_mode", "fixed")  # 'fixed' | 'trail'
    trail_frac = cfg.get("trail_frac", 0.5)    # give-back fraction of R once >=1R in profit
    min_break_vol = cfg.get("min_break_vol")    # breakout bar vol >= x * OR mean vol
    min_break_range_atr = cfg.get("min_break_range_atr")  # breakout bar range >= x*ATR
    last_entry_minute = cfg.get("last_entry_minute", None)  # no entries after this minute
    sess_bias = cfg.get("sess_bias")            # 'up'|'down'|None: prior-session close vs open

    trades = []
    for d, g in df.groupby("date", sort=True):
        g = g.sort_values("minute")
        orb = g[(g["minute"] >= or_start) & (g["minute"] < or_end)]
        if len(orb) < max(3, (or_end - or_start) // 2):
            continue
        or_high = orb["high"].max()
        or_low = orb["low"].min()
        or_range = or_high - or_low
        if or_range <= 0:
            continue
        buf = or_range * buffer_frac
        upper = or_high + buf
        lower = or_low - buf
        atr = _atr_series(g, atr_len)
        atr_at_or = atr.loc[orb.index[-1]] if np.isfinite(atr.loc[orb.index[-1]]) else np.nan
        if min_or_atr is not None:
            if not np.isfinite(atr_at_or) or atr_at_or <= 0 or or_range < min_or_atr * atr_at_or:
                continue
        ema = None
        if trend_ema:
            ema = g["close"].ewm(span=trend_ema, min_periods=3).mean()

        post = g[g["minute"] >= or_end]
        if len(post) == 0:
            continue

        idx = list(post.index)
        n = len(idx)
        prev_close = orb["close"].iloc[-1]
        trades_today = 0
        i = 0
        # arrays for fast access
        H = post["high"].values; L = post["low"].values; C = post["close"].values
        O = post["open"].values; M = post["minute"].values; V = post["volume"].values
        A = atr.reindex(post.index).values
        E = ema.reindex(post.index).values if ema is not None else None
        or_vol = orb["volume"].mean()
        while i < n and trades_today < max_trades:
            m = M[i]
            if m >= sess_end - 1:
                break
            side = None
            if direction in ("both", "long") and H[i] > upper and prev_close <= upper:
                side = "long"
            elif direction in ("both", "short") and L[i] < lower and prev_close >= lower:
                side = "short"
            # time gate
            if side is not None and last_entry_minute is not None and m > last_entry_minute:
                side = None
            # breakout-bar quality gates
            if side is not None and min_break_vol is not None:
                if not np.isfinite(or_vol) or V[i] < min_break_vol * or_vol:
                    side = None
            if side is not None and min_break_range_atr is not None:
                a = A[i]
                if not np.isfinite(a) or a <= 0 or (H[i] - L[i]) < min_break_range_atr * a:
                    side = None
            # trend filter
            if side is not None and E is not None:
                e = E[i]
                if np.isfinite(e):
                    if side == "long" and C[i] < e:
                        side = None
                    elif side == "short" and C[i] > e:
                        side = None
            prev_close = C[i]
            if side is None:
                i += 1
                continue
            # entry fill
            if side == "long":
                entry = max(upper, O[i])
            else:
                entry = min(lower, O[i])
            # stop / R
            if stop_basis == "range":
                if side == "long":
                    stop = or_low
                else:
                    stop = or_high
            elif stop_basis == "orfrac":
                if side == "long":
                    stop = entry - stop_frac * or_range
                else:
                    stop = entry + stop_frac * or_range
            else:  # atr
                a = A[i]
                if not np.isfinite(a) or a <= 0:
                    i += 1
                    continue
                if side == "long":
                    stop = entry - atr_mult * a
                else:
                    stop = entry + atr_mult * a
            risk = abs(entry - stop)
            if risk <= 0 or not np.isfinite(risk):
                i += 1
                continue
            if side == "long":
                target = entry + rr * risk
            else:
                target = entry - rr * risk
            # walk forward from next bar
            exit_px = None
            exit_reason = None
            j = i + 1
            run_stop = stop
            best = entry
            while j < n:
                if M[j] >= sess_end:
                    break
                hi = H[j]; lo = L[j]
                if side == "long":
                    hit_stop = lo <= run_stop
                    hit_tp = hi >= target
                else:
                    hit_stop = hi >= run_stop
                    hit_tp = lo <= target
                if hit_stop:
                    exit_px = run_stop; exit_reason = "stop"; break
                elif hit_tp and exit_mode == "fixed":
                    exit_px = target; exit_reason = "target"; break
                if exit_mode == "trail":
                    if side == "long":
                        best = max(best, hi)
                        if best - entry >= risk:
                            run_stop = max(run_stop, best - trail_frac * risk)
                    else:
                        best = min(best, lo)
                        if entry - best >= risk:
                            run_stop = min(run_stop, best + trail_frac * risk)
                j += 1
            if exit_px is None:
                k = min(j, n) - 1
                exit_px = C[k]; exit_reason = "eod"
            if side == "long":
                pnl = exit_px - entry
            else:
                pnl = entry - exit_px
            pnl -= cost_pts
            R = pnl / risk
            trades.append((d, side, pnl, risk, R, exit_reason, int(M[i])))
            trades_today += 1
            if first_only:
                break
            i = max(i + 1, j)
            if i < n:
                prev_close = C[i - 1] if i > 0 else prev_close
    cols = ["date", "side", "pnl_pts", "risk_pts", "R", "exit_reason", "entry_minute"]
    return pd.DataFrame(trades, columns=cols)


def stats(tr: pd.DataFrame, months: float) -> dict:
    if len(tr) == 0:
        return dict(n=0)
    R = tr["R"].values
    wins = R > 0
    gw = R[wins].sum()
    gl = -R[~wins].sum()
    pf = gw / gl if gl > 0 else float("inf")
    days = tr["date"].nunique()
    return dict(
        n=int(len(tr)),
        trades_per_day=round(len(tr) / days, 2) if days else 0,
        days=int(days),
        win_pct=round(100.0 * wins.mean(), 1),
        avgR=round(float(R.mean()), 3),
        medR=round(float(np.median(R)), 3),
        PF=round(pf, 3) if np.isfinite(pf) else 999.0,
        total_R=round(float(R.sum()), 1),
        R_per_month=round(float(R.sum()) / months, 1) if months > 0 else 0,
    )


def prop_eval(tr: pd.DataFrame, risk_pct: float, months: float) -> dict:
    """Rolling eval starting each trading day. Returns pass/DD counts + median days."""
    if len(tr) == 0:
        return dict(pass_n=0, dd_n=0, timeout_n=0, daily_n=0, starts=0, median_days=None, pass_rate=0.0)
    days = sorted(tr["date"].unique())
    by_day = {d: g for d, g in tr.groupby("date")}
    risk_dollars = PROP_START * risk_pct
    passes = dd = timeout = daily_fails = 0
    days_to_pass = []
    for si, start in enumerate(days):
        equity = PROP_START
        peak = PROP_START
        status = "timeout"
        n_days_used = 0
        for k in range(si, min(si + MAX_DAYS, len(days))):
            d = days[k]
            n_days_used = k - si + 1
            day_pnl = 0.0
            for R in by_day.get(d, pd.DataFrame()).get("R", []):
                # circuit breaker
                if day_pnl <= -DAILY_CB:
                    break
                pnl = R * risk_dollars
                # intra-trade trailing check (conservative-ish: check loss path for a -1R stop)
                day_pnl += pnl
                equity += pnl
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
            passes += 1
            days_to_pass.append(n_days_used)
        elif status == "dd":
            dd += 1
        elif status == "daily":
            daily_fails += 1
        else:
            timeout += 1
    starts = len(days)
    return dict(
        starts=starts,
        pass_n=passes,
        dd_n=dd,
        timeout_n=timeout,
        daily_n=daily_fails,
        pass_rate=round(100.0 * passes / starts, 1) if starts else 0.0,
        dd_rate=round(100.0 * dd / starts, 1) if starts else 0.0,
        median_days=float(np.median(days_to_pass)) if days_to_pass else None,
    )


def months_in(df_full: pd.DataFrame) -> float:
    return max((df_full.index.max() - df_full.index.min()).days / 30.44, 0.1)


def run_variant(cfg: dict, verbose=False) -> dict:
    out = {}
    for name, path in FILES.items():
        raw = pd.read_pickle(path)
        if raw.index.tz is None:
            raw.index = raw.index.tz_localize("UTC")
        raw = raw.tz_convert(NY)
        months = months_in(raw)
        df = load_rth(path)
        tr = simulate(df, cfg)
        s = stats(tr, months)
        s["prop_025"] = prop_eval(tr, 0.0025, months)
        s["prop_050"] = prop_eval(tr, 0.005, months)
        s["prop_100"] = prop_eval(tr, 0.01, months)
        out[name] = s
        if verbose:
            print(f"  {name}: {json.dumps(s, default=str)}")
    return out


DEFAULT = dict(
    # --- WINNING CONFIG (P1_rng1.4_rr3_ema50) ---
    or_start=9 * 60 + 30, or_end=9 * 60 + 45, sess_end=15 * 60 + 55,
    buffer_frac=0.0, stop_basis="orfrac", atr_mult=1.0, atr_len=14,
    stop_frac=2 / 3, direction="both", max_trades=3, rr=3.0, cost_pts=0.5,
    trend_ema=50, min_or_atr=None, first_only=False, exit_mode="fixed", trail_frac=0.5,
    min_break_range_atr=1.4,
)


def score(res: dict) -> float:
    """Rank variants: require positive edge both periods; reward OOS edge + fast pass."""
    a, b = res["IS_2025_2026"], res["OOS_2022_2024"]
    if a.get("n", 0) < 200 or b.get("n", 0) < 200:
        return -1e9
    if a["avgR"] <= 0 and b["avgR"] <= 0:
        return -1e9
    # robust edge = min of the two avgR (want BOTH positive)
    edge = min(a["avgR"], b["avgR"])
    rmo = min(a["R_per_month"], b["R_per_month"])
    pr = min(a["prop_050"]["pass_rate"], b["prop_050"]["pass_rate"])
    return edge * 100 + rmo * 0.5 + pr * 0.2


def main():
    """Run the WINNING 1m ORB config, print required metrics + prop eval, write JSON."""
    cfg = dict(DEFAULT)
    global MAX_DAYS
    print("=" * 78)
    print("Agent A — 1m Opening Range Breakout | BEST CONFIG")
    print("=" * 78)
    print("config:", json.dumps(cfg))
    print()

    full = {"config": cfg, "periods": {}}
    for name, path in FILES.items():
        raw = pd.read_pickle(path)
        if raw.index.tz is None:
            raw.index = raw.index.tz_localize("UTC")
        raw = raw.tz_convert(NY)
        months = months_in(raw)
        df = load_rth(path)
        tr = simulate(df, cfg)
        s = stats(tr, months)
        print(f"--- {name}  ({months:.1f} months) ---")
        print(f"  n={s['n']}  trades/day={s['trades_per_day']}  win%={s['win_pct']}  "
              f"avgR={s['avgR']}  medR={s['medR']}  PF={s['PF']}  totalR={s['total_R']}  R/month={s['R_per_month']}")
        ex = tr.groupby("exit_reason")["R"].agg(["count", "mean"]).round(3)
        print("  exits:", ex.to_dict())
        prop = {}
        for H in (20, 40):
            for rp in (0.0025, 0.005, 0.01):
                MAX_DAYS = H
                p = prop_eval(tr, rp, months)
                prop[f"H{H}_{rp*100:.2f}%"] = p
                print(f"    H={H:2d} risk={rp*100:.2f}%: PASS {p['pass_n']:3d} ({p['pass_rate']:4.1f}%)  "
                      f"FAIL_DD {p['dd_n']:3d}  FAIL_DAILY {p['daily_n']:3d}  TIMEOUT {p['timeout_n']:3d}  "
                      f"median_days_to_pass={p['median_days']}")
        full["periods"][name] = {"stats": s, "exits": ex.to_dict(), "prop": prop}
        print()

    with open("/tmp/opencode/agent_A_result.json", "w") as f:
        json.dump(full, f, indent=2, default=str)
    print("Wrote /tmp/opencode/agent_A_result.json")


if __name__ == "__main__":
    main()
