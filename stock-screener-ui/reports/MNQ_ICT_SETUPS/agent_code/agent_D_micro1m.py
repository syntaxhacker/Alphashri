#!/usr/bin/env python
"""
Agent D — 1-minute N-bar MICRO RANGE BREAKOUT (high frequency) on NQ/MNQ.

Idea: compute high/low of last N 1m bars. LONG on 1m close above N-bar high (+buf),
SHORT below N-bar low (-buf). Optional momentum filter (bar range >= k*ATR).
Stop = 1R (basis selectable), TARGET = 2R fixed. Conservative sim (stop checked before
target within a bar). One position at a time, optional cooldown + max/day.

Evaluates a $50k prop eval (target +$3000, trailing DD $2000, daily loss $1000,
-$800 daily breaker) with rolling start dates at 0.25 / 0.5 / 1% risk.

NO git. Writes only under /tmp/opencode.
"""
import json
import sys
import numpy as np
import pandas as pd

RISK_FREE_START = 50_000.0
TARGET = 3_000.0
TRAIL_DD = 2_000.0
DAILY_LOSS = 1_000.0
DAILY_BREAKER = 800.0
HORIZON_DAYS = 60


def load(path):
    df = pd.read_pickle(path)
    df = df.tz_convert("America/New_York")
    rth = df.between_time("09:30", "15:59").copy()
    rth["date"] = rth.index.date
    rth = rth[~rth.index.duplicated(keep="first")]
    return rth


def prep_day(g, N, atr_n, ema_len=0):
    h = g["high"].to_numpy(float)
    l = g["low"].to_numpy(float)
    c = g["close"].to_numpy(float)
    o = g["open"].to_numpy(float)
    rng = h - l
    atr = pd.Series(rng).rolling(atr_n).mean().shift(1).to_numpy()
    prior_hi = pd.Series(h).rolling(N).max().shift(1).to_numpy()
    prior_lo = pd.Series(l).rolling(N).min().shift(1).to_numpy()
    if ema_len:
        ema = pd.Series(c).ewm(span=ema_len, adjust=False).mean().shift(1).to_numpy()
    else:
        ema = np.full(len(c), np.nan)
    return o, h, l, c, rng, atr, prior_hi, prior_lo, ema


def run_variant(df, N=20, buf=0.25, stop_basis="mid", atr_mult=0.0, atr_n=14,
                rr=2.0, sess=("09:35", "15:45"), cooldown=0, maxday=25,
                cost_pts=1.0, mode="breakout", ema_len=0, max_bars=0,
                be_after_R=0.0, or_min=0, fill="conservative"):
    """Returns list of (date, R_net) plus per-day trade counts."""
    trades = []
    day_counts = {}
    # session window (minutes since midnight)
    start = int(sess[0][:2]) * 60 + int(sess[0][3:])
    end = int(sess[1][:2]) * 60 + int(sess[1][3:])

    for date, g in df.groupby("date", sort=True):
        o, h, l, c, rng, atr, phi, plo, ema = prep_day(g, N, atr_n, ema_len)
        idx = g.index
        lm = (idx.hour * 60 + idx.minute >= start) & (idx.hour * 60 + idx.minute <= end)
        lm = np.asarray(lm)
        n = len(c)
        i = N + 1
        if or_min > 0:
            m = min(or_min, n)
            or_hi = h[:m].max()
            or_lo = l[:m].min()
            phi = np.full(n, or_hi)
            plo = np.full(n, or_lo)
            i = m
        last_exit = -10**9
        count = 0
        while i < n:
            if not lm[i] or count >= maxday:
                i += 1
                continue
            if i - last_exit < cooldown + 1:
                i += 1
                continue
            if np.isnan(phi[i]) or np.isnan(atr[i]):
                i += 1
                continue
            up = c[i] > phi[i] + buf
            dn = c[i] < plo[i] - buf
            if ema_len:
                if up and not (c[i] > ema[i]):
                    up = False
                if dn and not (c[i] < ema[i]):
                    dn = False
            if not (up or dn):
                i += 1
                continue
            if atr_mult > 0 and rng[i] < atr_mult * atr[i]:
                i += 1
                continue
            entry = c[i]
            if mode == "fade":
                side = -1 if up else 1
                sb = stop_basis if stop_basis in ("extreme", "atr") else "atr"
                if side == -1:
                    stop = (h[i] + buf) if sb == "extreme" else entry + 0.5 * atr[i]
                    R = stop - entry
                else:
                    stop = (l[i] - buf) if sb == "extreme" else entry - 0.5 * atr[i]
                    R = entry - stop
            else:
                if up:
                    side = 1
                    if stop_basis == "extreme":
                        stop = l[i] - buf
                    elif stop_basis == "mid":
                        stop = (phi[i] + plo[i]) / 2.0
                    else:  # atr
                        stop = entry - 0.5 * atr[i]
                    R = entry - stop
                else:
                    side = -1
                    if stop_basis == "extreme":
                        stop = h[i] + buf
                    elif stop_basis == "mid":
                        stop = (phi[i] + plo[i]) / 2.0
                    else:
                        stop = entry + 0.5 * atr[i]
                    R = stop - entry
            if R <= 1.0:  # no degenerate tiny risk
                i += 1
                continue
            target = entry + side * rr * R
            be_level = entry + side * be_after_R * R
            # manage from i+1
            exit_price = None
            j = i + 1
            moved = False
            while j < n:
                cur_stop = entry if moved else stop
                if fill == "optimistic":
                    if side == 1:
                        if h[j] >= target:
                            exit_price = target; break
                        if o[j] <= cur_stop:
                            exit_price = o[j]; break
                        if l[j] <= cur_stop:
                            exit_price = cur_stop; break
                    else:
                        if l[j] <= target:
                            exit_price = target; break
                        if o[j] >= cur_stop:
                            exit_price = o[j]; break
                        if h[j] >= cur_stop:
                            exit_price = cur_stop; break
                    if be_after_R > 0 and not moved:
                        if side == 1 and h[j] >= be_level:
                            moved = True
                        if side == -1 and l[j] <= be_level:
                            moved = True
                elif side == 1:
                    if o[j] <= cur_stop:
                        exit_price = o[j]; break
                    if l[j] <= cur_stop:
                        exit_price = cur_stop; break
                    if h[j] >= target:
                        exit_price = target; break
                    if be_after_R > 0 and not moved and h[j] >= be_level:
                        moved = True
                else:
                    if o[j] >= cur_stop:
                        exit_price = o[j]; break
                    if h[j] >= cur_stop:
                        exit_price = cur_stop; break
                    if l[j] <= target:
                        exit_price = target; break
                    if be_after_R > 0 and not moved and l[j] <= be_level:
                        moved = True
                if max_bars > 0 and (j - i) >= max_bars:
                    exit_price = c[j]; break
                j += 1
            if exit_price is None:
                # EOD flat at last in-session bar, else last bar
                j = n - 1
                # walk back to last in-session bar
                while j > i and not lm[j]:
                    j -= 1
                exit_price = c[j]
            gross_R = side * (exit_price - entry) / R
            net_R = gross_R - cost_pts / R
            trades.append((date, net_R))
            count += 1
            day_counts[date] = count
            last_exit = j
            i = j + 1
    return trades, day_counts


def metrics(trades, months):
    if not trades:
        return dict(n=0, trades_per_day=0, win=0, avgR=0, pf=0, Rmonth=0, days=0)
    Rs = np.array([t[1] for t in trades])
    days = len(set(t[0] for t in trades))
    wins = Rs[Rs > 0]; losses = Rs[Rs <= 0]
    gp = wins.sum(); gl = -losses.sum()
    pf = gp / gl if gl > 0 else float("inf")
    return dict(
        n=len(Rs),
        trades_per_day=round(len(Rs) / max(days, 1), 2),
        win=round(100.0 * len(wins) / len(Rs), 1),
        avgR=round(Rs.mean(), 4),
        pf=round(pf, 3),
        Rmonth=round(Rs.sum() / max(months, 1), 1),
        days=days,
    )


def prop_eval(trades, risk_pct=0.5, horizon=HORIZON_DAYS):
    """Rolling-start prop eval. Returns dict with pass_rate, median_days, fail reasons."""
    if not trades:
        return dict(pass_rate=0.0, median_days=None, n_starts=0)
    byday = {}
    order = []
    for d, R in trades:
        if d not in byday:
            byday[d] = []
            order.append(d)
        byday[d].append(R)
    risk_amt = risk_pct / 100.0 * RISK_FREE_START
    passes = []
    fails_dd = 0
    fails_daily = 0
    n_starts = 0
    ends = []
    for s in range(len(order)):
        eq = RISK_FREE_START
        peak = eq
        passed = False
        failed = False
        dcount = 0
        for di in range(s, min(s + horizon, len(order))):
            d = order[di]
            day_pnl = 0.0
            if di > s:
                dcount += 1
            for R in byday[d]:
                pnl = R * risk_amt
                eq += pnl
                day_pnl += pnl
                if eq > peak:
                    peak = eq
                if eq >= RISK_FREE_START + TARGET:
                    passed = True
                    break
                if peak - eq >= TRAIL_DD:
                    failed = True
                    break
                if day_pnl <= -DAILY_LOSS:
                    failed = True
                    break
                if day_pnl <= -DAILY_BREAKER:
                    break
            if passed or failed:
                break
        n_starts += 1
        if passed:
            passes.append(dcount + 1)
        elif failed:
            fails_dd += 1
        else:
            ends.append(dcount + 1)
    pr = len(passes) / n_starts if n_starts else 0.0
    med = float(np.median(passes)) if passes else None
    return dict(pass_rate=round(pr, 3), median_days=med, n_starts=n_starts,
                fails_dd=fails_dd, timeouts=len(ends))


def run_and_eval(df, months, **kw):
    trades, _ = run_variant(df, **kw)
    m = metrics(trades, months)
    ev = {rp: prop_eval(trades, rp) for rp in (0.25, 0.5, 1.0)}
    return m, ev


def main():
    insample = load("/tmp/opencode/duka_nq_1m.pkl")
    oos = load("/tmp/opencode/duka_nq_2022_2024.pkl")
    m_in = len(set(insample["date"])) / 21.0
    m_oos = len(set(oos["date"])) / 21.0
    print(f"in-sample days={len(set(insample['date']))} months~{m_in:.1f}")
    print(f"oos days={len(set(oos['date']))} months~{m_oos:.1f}")

    variants = []
    # grid
    for N in (10, 20, 30):
        for buf in (0.25, 0.5):
            variants.append(dict(N=N, buf=buf, stop_basis="mid"))
    for sb in ("extreme", "atr"):
        variants.append(dict(N=20, buf=0.25, stop_basis=sb))
    for am in (1.0, 1.5):
        variants.append(dict(N=20, buf=0.25, stop_basis="mid", atr_mult=am))
    for cd in (5, 15):
        variants.append(dict(N=20, buf=0.25, stop_basis="mid", cooldown=cd))
    variants.append(dict(N=20, buf=0.25, stop_basis="mid", sess=("09:30", "11:30")))
    variants.append(dict(N=15, buf=0.5, stop_basis="extreme", atr_mult=1.0, cooldown=5))

    rows = []
    for v in variants:
        mi, ei = run_and_eval(insample, m_in, **v)
        mo, eo = run_and_eval(oos, m_oos, **v)
        rows.append(dict(v=v, in_=mi, oos=mo,
                         in_ev={k: (val["pass_rate"], val["median_days"]) for k, val in ei.items()},
                         oos_ev={k: (val["pass_rate"], val["median_days"]) for k, val in eo.items()}))
        print(f"\n{v}")
        print(f"  IN  n={mi['n']:>6} t/d={mi['trades_per_day']:>5} win={mi['win']:>4}% "
              f"avgR={mi['avgR']:>7} PF={mi['pf']:>5} R/mo={mi['Rmonth']}")
        print(f"  OOS n={mo['n']:>6} t/d={mo['trades_per_day']:>5} win={mo['win']:>4}% "
              f"avgR={mo['avgR']:>7} PF={mo['pf']:>5} R/mo={mo['Rmonth']}")
        print(f"  IN  prop: " + " ".join(f"{k}:{val['pass_rate']}/{val['median_days']}" for k, val in ei.items()))
        print(f"  OOS prop: " + " ".join(f"{k}:{val['pass_rate']}/{val['median_days']}" for k, val in eo.items()))

    with open("/tmp/opencode/agent_D_grid.json", "w") as f:
        json.dump(rows, f, indent=2, default=str)
    print("\nsaved /tmp/opencode/agent_D_grid.json")


if __name__ == "__main__":
    main()
