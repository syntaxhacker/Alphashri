#!/usr/bin/env python
"""
Agent B — 5-minute Opening Range Breakout (ORB) prototype for NQ/MNQ.
Goal: pass a $50k prop eval FAST (many trades, ~1:2 RR).

Data: cached 1m pickles (UTC index) -> convert to America/New_York, RTH 09:30-16:00 ET.
Resample 1m -> 5m. Opening range = first `or_bars` 5m bars from 09:30.
LONG on 5m close > OR high (+ buffer); SHORT on 5m close < OR low (- buffer).
Stop = configurable basis; TARGET = 2R fixed. Conservative: stop checked before target.

Metrics: n, trades/day, win%, avgR, PF, R/month.
Prop eval: $50k, target +$3000, trailing DD $2000, daily breaker -$800,
           risk 0.25/0.5/1.0%. Rolling starts -> PASS / FAIL_DD / median days.

Run:   python agent_B_orb5m.py
Outputs: agent_B_result.json (best config summary)
"""

import json
import sys
from dataclasses import dataclass, asdict, field
from typing import Optional

import numpy as np
import pandas as pd

import warnings
warnings.filterwarnings("ignore")

TZ = "America/New_York"
RTH_START = (9, 30)
RTH_END = (16, 0)

FILES = {
    "in_sample_2025_2026": "/tmp/opencode/duka_nq_1m.pkl",
    "oos_2022_2024": "/tmp/opencode/duka_nq_2022_2024.pkl",
}

PROP_TARGET = 3000.0
PROP_DD = 2000.0
PROP_DAILY_BREAKER = -800.0
PROP_ACCOUNT = 50000.0
PROP_MAX_DAYS = 60          # trading days to pass before timeout
RISK_LEVELS = [0.0025, 0.005, 0.01]


# --------------------------------------------------------------------------- #
# Config
# --------------------------------------------------------------------------- #
@dataclass(frozen=True)
class Config:
    name: str
    or_bars: int = 6                 # 3..6 five-min bars (09:30-09:45 .. 09:30-10:00)
    buf_frac: float = 0.0            # buffer beyond OR level as fraction of OR range
    stop_basis: str = "opposite"     # opposite | mid | pct
    stop_pct: float = 0.0025         # used when stop_basis == "pct"
    max_trades: int = 2              # per day
    cooldown_bars: int = 0           # 5m bars to wait after a trade closes
    entry_cutoff: tuple = (15, 30)   # no new signals after this ET time
    force_exit: tuple = (15, 55)     # flat any open trade at/after this ET time
    tp_R: float = 2.0
    # ---- filters ----
    align_bar: bool = False          # signal bar must close in breakout direction
    trend_ref: str = "none"          # none | prev_close | or_body
    min_or_pct: float = 0.0          # min OR range as % of or_low
    max_or_pct: float = 0.0          # 0 = disabled


# --------------------------------------------------------------------------- #
# Data loading
# --------------------------------------------------------------------------- #
def load_rth_1m(path: str) -> pd.DataFrame:
    df = pd.read_pickle(path)
    if not isinstance(df.index, pd.DatetimeIndex):
        df.index = pd.to_datetime(df.index)
    df = df.tz_convert(TZ) if df.index.tz is not None else df.tz_localize("UTC").tz_convert(TZ)
    df = df[["open", "high", "low", "close", "volume"]].copy()
    t = df.index
    mins = t.hour * 60 + t.minute
    lo = RTH_START[0] * 60 + RTH_START[1]
    hi = RTH_END[0] * 60 + RTH_END[1]
    df = df[(mins >= lo) & (mins < hi)]
    df = df[~df.index.duplicated(keep="first")].sort_index()
    return df


def resample_5m(day_1m: pd.DataFrame) -> pd.DataFrame:
    b = day_1m.resample("5min", label="left", closed="left").agg(
        open=("open", "first"),
        high=("high", "max"),
        low=("low", "min"),
        close=("close", "last"),
        volume=("volume", "sum"),
    ).dropna()
    return b


def hm_to_min(hm: tuple) -> int:
    return hm[0] * 60 + hm[1]


# --------------------------------------------------------------------------- #
# Backtest
# --------------------------------------------------------------------------- #
def backtest(df_1m: pd.DataFrame, cfg: Config, prev_close_map: Optional[dict] = None) -> pd.DataFrame:
    days = df_1m.groupby(df_1m.index.date)
    rows = []
    cutoff = hm_to_min(cfg.entry_cutoff)
    fexit = hm_to_min(cfg.force_exit)

    for day, d1 in days:
        if len(d1) < 30:
            continue
        bars = resample_5m(d1)
        if len(bars) < cfg.or_bars + 2:
            continue
        or_bars = bars.iloc[: cfg.or_bars]
        or_high = float(or_bars["high"].max())
        or_low = float(or_bars["low"].min())
        or_range = or_high - or_low
        if or_range <= 0:
            continue
        if cfg.min_or_pct > 0 and (or_range / or_low) < cfg.min_or_pct:
            continue
        if cfg.max_or_pct > 0 and (or_range / or_low) > cfg.max_or_pct:
            continue
        # trend bias filter
        allow_long = True
        allow_short = True
        if cfg.trend_ref == "or_body":
            body_up = float(or_bars["close"].iloc[-1]) > float(or_bars["open"].iloc[0])
            allow_long, allow_short = body_up, (not body_up)
        elif cfg.trend_ref == "prev_close" and prev_close_map is not None:
            pc = prev_close_map.get(day)
            if pc is not None:
                day_open = float(d1["open"].iloc[0])
                allow_long = day_open > pc
                allow_short = day_open < pc
        buf = cfg.buf_frac * or_range
        up_thr = or_high + buf
        dn_thr = or_low - buf

        d1_times = d1.index
        d1_min = (d1_times.hour * 60 + d1_times.minute).values
        d1_open = d1["open"].values
        d1_high = d1["high"].values
        d1_low = d1["low"].values
        d1_close = d1["close"].values

        trades_today = 0
        last_exit_pos = -10 ** 9  # position (in 1m) of last exit

        for i in range(cfg.or_bars, len(bars) - 1):
            if trades_today >= cfg.max_trades:
                break
            sb = bars.iloc[i]
            sbar_time = bars.index[i]
            smin = sbar_time.hour * 60 + sbar_time.minute
            if smin > cutoff:
                break
            side = None
            if sb["close"] > up_thr and allow_long:
                side = "long"
            elif sb["close"] < dn_thr and allow_short:
                side = "short"
            if side is None:
                continue
            if cfg.align_bar:
                if side == "long" and not (sb["close"] > sb["open"]):
                    continue
                if side == "short" and not (sb["close"] < sb["open"]):
                    continue

            entry_time = bars.index[i + 1]
            # locate entry in 1m array
            try:
                e_pos = int(np.searchsorted(d1_times.values, np.datetime64(entry_time)))
            except Exception:
                continue
            if e_pos >= len(d1_min):
                continue
            if e_pos - last_exit_pos < cfg.cooldown_bars * 5:
                continue

            entry = float(d1_open[e_pos])
            if side == "long":
                if cfg.stop_basis == "opposite":
                    stop = or_low
                elif cfg.stop_basis == "mid":
                    stop = (or_high + or_low) / 2.0
                elif cfg.stop_basis == "pct":
                    stop = entry * (1 - cfg.stop_pct)
                else:
                    stop = entry * (1 - cfg.stop_pct)
                rdist = entry - stop
                if rdist <= 0:
                    continue
                target = entry + cfg.tp_R * rdist
            else:
                if cfg.stop_basis == "opposite":
                    stop = or_high
                elif cfg.stop_basis == "mid":
                    stop = (or_high + or_low) / 2.0
                elif cfg.stop_basis == "pct":
                    stop = entry * (1 + cfg.stop_pct)
                else:
                    stop = entry * (1 + cfg.stop_pct)
                rdist = stop - entry
                if rdist <= 0:
                    continue
                target = entry - cfg.tp_R * rdist

            # walk forward 1m, conservative (stop before target)
            exit_price = None
            exit_time = None
            reason = None
            for j in range(e_pos, len(d1_min)):
                if d1_min[j] >= fexit:
                    exit_price = float(d1_close[j])
                    exit_time = d1_times[j]
                    reason = "eod"
                    break
                if side == "long":
                    if d1_low[j] <= stop:
                        exit_price = stop
                        exit_time = d1_times[j]
                        reason = "stop"
                        break
                    if d1_high[j] >= target:
                        exit_price = target
                        exit_time = d1_times[j]
                        reason = "target"
                        break
                else:
                    if d1_high[j] >= stop:
                        exit_price = stop
                        exit_time = d1_times[j]
                        reason = "stop"
                        break
                    if d1_low[j] <= target:
                        exit_price = target
                        exit_time = d1_times[j]
                        reason = "target"
                        break
            if exit_price is None:
                exit_price = float(d1_close[-1])
                exit_time = d1_times[-1]
                reason = "eod"

            if side == "long":
                R = (exit_price - entry) / rdist
            else:
                R = (entry - exit_price) / rdist

            rows.append(
                dict(
                    day=day,
                    side=side,
                    signal_time=sbar_time,
                    entry_time=entry_time,
                    exit_time=exit_time,
                    entry=entry,
                    stop=stop,
                    target=target,
                    exit=exit_price,
                    rdist=rdist,
                    or_range=or_range,
                    R=float(R),
                    reason=reason,
                )
            )
            trades_today += 1
            last_exit_pos = int(np.searchsorted(d1_times.values, np.datetime64(exit_time)))

    return pd.DataFrame(rows)


# --------------------------------------------------------------------------- #
# Metrics
# --------------------------------------------------------------------------- #
def metrics(tr: pd.DataFrame, cfg: Config) -> dict:
    if tr.empty:
        return dict(n=0, trades_per_day=0.0, win_pct=0.0, avgR=0.0, pf=0.0, R_per_month=0.0)
    n = len(tr)
    ndays = tr["day"].nunique()
    wins = tr["R"] > 0
    gross_win = tr.loc[tr["R"] > 0, "R"].sum()
    gross_loss = -tr.loc[tr["R"] < 0, "R"].sum()
    pf = gross_win / gross_loss if gross_loss > 0 else float("inf")
    tr2 = tr.copy()
    tr2["month"] = pd.to_datetime(tr2["day"]).dt.to_period("M")
    R_per_month = tr2.groupby("month")["R"].sum().mean()
    return dict(
        n=n,
        trades_per_day=round(n / ndays, 3),
        win_pct=round(100.0 * wins.mean(), 2),
        avgR=round(tr["R"].mean(), 4),
        pf=round(pf, 3) if np.isfinite(pf) else 999.0,
        R_per_month=round(float(R_per_month), 2),
        days=ndays,
        totalR=round(tr["R"].sum(), 1),
        stop_rate=round(100.0 * (tr["reason"] == "stop").mean(), 1),
        target_rate=round(100.0 * (tr["reason"] == "target").mean(), 1),
        eod_rate=round(100.0 * (tr["reason"] == "eod").mean(), 1),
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
        equity = 0.0
        peak = 0.0
        outcome = "TIMEOUT"
        dcount = 0
        for di in range(s, min(len(days), s + PROP_MAX_DAYS)):
            dcount += 1
            day_pnl = 0.0
            broke = False
            for _, t in day_groups[di][1].iterrows():
                if broke:
                    break
                equity += t["R"] * risk_dollars
                day_pnl += t["R"] * risk_dollars
                if equity > peak:
                    peak = equity
                if equity >= PROP_TARGET:
                    outcome = "PASS"
                    break
                if equity <= peak - PROP_DD:
                    outcome = "FAIL_DD"
                    break
                if day_pnl <= PROP_DAILY_BREAKER:
                    broke = True
            if outcome in ("PASS", "FAIL_DD"):
                break
        outcomes.append(outcome)
        if outcome == "PASS":
            pass_days.append(dcount)

    n = len(outcomes)
    npass = outcomes.count("PASS")
    nfaildd = outcomes.count("FAIL_DD")
    ntimeout = outcomes.count("TIMEOUT")
    return dict(
        pass_rate=round(100.0 * npass / n, 1),
        fail_dd_rate=round(100.0 * nfaildd / n, 1),
        timeout_rate=round(100.0 * ntimeout / n, 1),
        median_days=int(np.median(pass_days)) if pass_days else None,
        n_starts=n,
    )


# --------------------------------------------------------------------------- #
# Variants
# --------------------------------------------------------------------------- #
def variants() -> list:
    V = []
    V.append(Config("base_OR6_buf0_opp_m2", or_bars=6, buf_frac=0.0, stop_basis="opposite", max_trades=2))
    V.append(Config("OR3_buf0_opp_m2", or_bars=3, buf_frac=0.0, stop_basis="opposite", max_trades=2))
    V.append(Config("OR4_buf0_opp_m2", or_bars=4, buf_frac=0.0, stop_basis="opposite", max_trades=2))
    V.append(Config("OR5_buf0_opp_m2", or_bars=5, buf_frac=0.0, stop_basis="opposite", max_trades=2))
    V.append(Config("OR6_buf5_opp_m2", or_bars=6, buf_frac=0.05, stop_basis="opposite", max_trades=2))
    V.append(Config("OR6_buf10_opp_m2", or_bars=6, buf_frac=0.10, stop_basis="opposite", max_trades=2))
    V.append(Config("OR6_buf0_mid_m2", or_bars=6, buf_frac=0.0, stop_basis="mid", max_trades=2))
    V.append(Config("OR6_buf0_pct25_m2", or_bars=6, buf_frac=0.0, stop_basis="pct", stop_pct=0.0025, max_trades=2))
    V.append(Config("OR6_buf0_pct40_m2", or_bars=6, buf_frac=0.0, stop_basis="pct", stop_pct=0.0040, max_trades=2))
    V.append(Config("OR3_buf5_opp_m3", or_bars=3, buf_frac=0.05, stop_basis="opposite", max_trades=3))
    V.append(Config("OR3_buf5_pct25_m3", or_bars=3, buf_frac=0.05, stop_basis="pct", stop_pct=0.0025, max_trades=3))
    V.append(Config("OR3_buf5_pct25_m3_c15", or_bars=3, buf_frac=0.05, stop_basis="pct", stop_pct=0.0025,
                    max_trades=3, entry_cutoff=(14, 30)))
    V.append(Config("OR3_buf5_pct25_m2_cd6", or_bars=3, buf_frac=0.05, stop_basis="pct", stop_pct=0.0025,
                    max_trades=2, cooldown_bars=6))
    V.append(Config("OR6_buf0_opp_m1", or_bars=6, buf_frac=0.0, stop_basis="opposite", max_trades=1))
    V.append(Config("OR3_buf0_opp_m3", or_bars=3, buf_frac=0.0, stop_basis="opposite", max_trades=3))
    return V


def variants_filtered() -> list:
    """Filtered family: bar alignment, trend bias, time-of-day, OR-size gates."""
    V = []
    C = (14, 30)
    common = dict(buf_frac=0.05, stop_basis="pct", stop_pct=0.0025, max_trades=3, entry_cutoff=C)
    # trend filters on the 3-bar OR workhorse
    V.append(Config("F_OR3_align", or_bars=3, align_bar=True, **common))
    V.append(Config("F_OR3_orbody", or_bars=3, trend_ref="or_body", **common))
    V.append(Config("F_OR3_prevclose", or_bars=3, trend_ref="prev_close", **common))
    V.append(Config("F_OR3_align_orbody", or_bars=3, align_bar=True, trend_ref="or_body", **common))
    V.append(Config("F_OR3_align_prevclose", or_bars=3, align_bar=True, trend_ref="prev_close", **common))
    # time-of-day: morning only
    V.append(Config("F_OR3_align_am1130", or_bars=3, align_bar=True, buf_frac=0.05, stop_basis="pct",
                    stop_pct=0.0025, max_trades=3, entry_cutoff=(11, 30)))
    V.append(Config("F_OR3_align_am1030", or_bars=3, align_bar=True, buf_frac=0.05, stop_basis="pct",
                    stop_pct=0.0025, max_trades=3, entry_cutoff=(10, 30)))
    # OR size gates (skip dead ranges)
    V.append(Config("F_OR3_align_min30", or_bars=3, align_bar=True, min_or_pct=0.003, **common))
    V.append(Config("F_OR3_align_min40", or_bars=3, align_bar=True, min_or_pct=0.004, **common))
    V.append(Config("F_OR3_align_am1130_min30", or_bars=3, align_bar=True, entry_cutoff=(11, 30),
                    buf_frac=0.05, stop_basis="pct", stop_pct=0.0025, max_trades=3, min_or_pct=0.003))
    # higher-RR stop and wider OR
    V.append(Config("F_OR6_align", or_bars=6, align_bar=True, buf_frac=0.0, stop_basis="pct",
                    stop_pct=0.0025, max_trades=2, entry_cutoff=C))
    V.append(Config("F_OR4_align_am1130", or_bars=4, align_bar=True, buf_frac=0.05, stop_basis="pct",
                    stop_pct=0.0025, max_trades=3, entry_cutoff=(11, 30)))
    V.append(Config("F_OR3_align_opp", or_bars=3, align_bar=True, buf_frac=0.05,
                    stop_basis="opposite", max_trades=3, entry_cutoff=C))
    V.append(Config("F_OR3_align_pct35", or_bars=3, align_bar=True, buf_frac=0.05, stop_basis="pct",
                    stop_pct=0.0035, max_trades=3, entry_cutoff=C))
    return V


# --------------------------------------------------------------------------- #
# Main
# --------------------------------------------------------------------------- #
def build_prev_close_map(df_1m: pd.DataFrame) -> dict:
    last = df_1m.groupby(df_1m.index.date)["close"].last()
    prev = {}
    keys = list(last.index)
    for i in range(1, len(keys)):
        prev[keys[i]] = float(last.iloc[i - 1])
    return prev


def main():
    set_name = "base"
    if "--set" in sys.argv:
        set_name = sys.argv[sys.argv.index("--set") + 1]
    print(f"Loading data (variant set = {set_name}) ...", flush=True)
    data = {k: load_rth_1m(v) for k, v in FILES.items()}
    prev_maps = {k: build_prev_close_map(d) for k, d in data.items()}
    for k, d in data.items():
        nd = d.groupby(d.index.date).ngroups
        print(f"  {k}: {len(d):,} 1m RTH rows / {nd} days", flush=True)

    V = variants_filtered() if set_name == "filtered" else variants()
    results = {}
    summaries = []

    for cfg in V:
        per_file = {}
        for label, df in data.items():
            tr = backtest(df, cfg, prev_maps[label])
            m = metrics(tr, cfg)
            props = {f"{int(r*10000)/10000}": prop_eval(tr, r) for r in RISK_LEVELS}
            per_file[label] = dict(metrics=m, prop=props)
        results[cfg.name] = dict(config=asdict(cfg), per_file=per_file)
        m1 = per_file["in_sample_2025_2026"]["metrics"]
        m2 = per_file["oos_2022_2024"]["metrics"]
        summaries.append((cfg.name, m1, m2))

    # pretty print
    def line(name, m):
        return (f"{name:26s} n={m['n']:5d} tr/d={m['trades_per_day']:.2f} "
                f"win%={m['win_pct']:5.1f} avgR={m['avgR']:+.3f} PF={m['pf']:.2f} "
                f"R/mo={m['R_per_month']:+7.1f} stop%={m['stop_rate']:.0f} tgt%={m['target_rate']:.0f}")

    def pline(name, per_file, r="0.005"):
        p1 = per_file["in_sample_2025_2026"]["prop"][r]
        p2 = per_file["oos_2022_2024"]["prop"][r]
        return (f"{name:26s} @r={r}  PASS is={p1['pass_rate']:5.1f}% (med {p1['median_days']}) "
                f"| oos={p2['pass_rate']:5.1f}% (med {p2['median_days']})  "
                f"DD is={p1['fail_dd_rate']:.0f}%/oos={p2['fail_dd_rate']:.0f}%")

    print("\n" + "=" * 120)
    print("IN-SAMPLE 2025-01..2026-10")
    print("=" * 120)
    for name, m1, m2 in summaries:
        print(line(name, m1))
    print("\n" + "=" * 120)
    print("OUT-OF-REGIME 2022-01..2024-07")
    print("=" * 120)
    for name, m1, m2 in summaries:
        print(line(name, m2))
    print("\n" + "=" * 120)
    print("PROP PASS RATE @ 0.5% risk")
    print("=" * 120)
    for name, m1, m2 in summaries:
        print(pline(name, results[name]["per_file"]))

    # pick best: positive edge in BOTH, then highest robust prop pass rate @0.5%
    best_name = None
    best_score = -1e9
    for name, m1, m2 in summaries:
        if m1["n"] < 50 or m2["n"] < 50:
            continue
        if m1["avgR"] <= 0 or m2["avgR"] <= 0:
            continue
        if m1["pf"] <= 1.0 or m2["pf"] <= 1.0:
            continue
        p1 = results[name]["per_file"]["in_sample_2025_2026"]["prop"]["0.005"]["pass_rate"]
        p2 = results[name]["per_file"]["oos_2022_2024"]["prop"]["0.005"]["pass_rate"]
        score = min(p1, p2) + 0.05 * min(m1["avgR"], m2["avgR"])
        if score > best_score:
            best_score = score
            best_name = name

    print("\nBEST (positive edge in BOTH):", best_name)

    out = dict(
        best=best_name,
        risk_levels=RISK_LEVELS,
        prop_params=dict(target=PROP_TARGET, trailing_dd=PROP_DD,
                         daily_breaker=PROP_DAILY_BREAKER, account=PROP_ACCOUNT,
                         max_days=PROP_MAX_DAYS),
        results=results,
    )
    if best_name:
        bf = results[best_name]["per_file"]
        print("\n--- BEST config detail ---")
        for label in FILES:
            m = bf[label]["metrics"]
            print(f"\n[{label}]")
            print("  " + line(best_name, m))
            for r, p in bf[label]["prop"].items():
                print(f"  risk={r}: PASS {p['pass_rate']}%  FAIL_DD {p['fail_dd_rate']}%  "
                      f"TIMEOUT {p['timeout_rate']}%  median_days={p['median_days']}  (n_starts={p['n_starts']})")
    with open("/tmp/opencode/agent_B_result.json", "w") as f:
        json.dump(out, f, indent=2, default=str)
    print("\nSaved /tmp/opencode/agent_B_result.json")


if __name__ == "__main__":
    main()
