#!/usr/bin/env python
"""
Agent F — LONDON RANGE sweep, traded in the NY kill zone (NQ/MNQ).

Concept
-------
1. Define the LONDON session range (default 02:00-05:00 ET) -> LOH / LOL.
2. In the NY kill zone (08:30-11:30 ET) price SWEEPS the LOH or LOL (takes it
   out by a small buffer) and then REVERSES.
3. Enter on the reversal (close back inside / MSS), SL beyond the sweep extreme,
   TP = 1:2R or the opposite side of the London range.

Conservative sim: no look-ahead (signal at bar i close -> entry at bar i+1 open),
stop checked before target within a bar, one position at a time.

Read-only on repo. Writes only under /tmp/opencode.
Run: .venv/bin/python /tmp/opencode/agent_F_londonsweep.py
"""
from __future__ import annotations
import json
import numpy as np
import pandas as pd

NY = "America/New_York"
FILES = {
    "IS_2025_2026": "/tmp/opencode/duka_nq_1m.pkl",
    "OOS_2022_2024": "/tmp/opencode/duka_nq_2022_2024.pkl",
}

# ---- prop eval params ($50k MFF) ----
PROP_START = 50_000.0
PROP_TARGET = 3_000.0
PROP_TRAIL_DD = 2_000.0
PROP_DAILY_LOSS = 1_000.0
DAILY_CB = 800.0
MAX_DAYS = 20


# ----------------------------------------------------------------------------- data
def load(path: str) -> pd.DataFrame:
    df = pd.read_pickle(path)[["open", "high", "low", "close", "volume"]].copy()
    if df.index.tz is None:
        df.index = df.index.tz_localize("UTC")
    df.index = df.index.tz_convert(NY)
    df = df.sort_index()
    df["date"] = df.index.date
    df["minute"] = df.index.hour * 60 + df.index.minute
    return df


def _atr(g: pd.DataFrame, n: int = 14) -> pd.Series:
    h, l, c = g["high"], g["low"], g["close"]
    pc = c.shift(1)
    tr = pd.concat([(h - l).abs(), (h - pc).abs(), (l - pc).abs()], axis=1).max(axis=1)
    return tr.rolling(n, min_periods=3).mean()


def months_in(raw: pd.DataFrame) -> float:
    return max((raw.index.max() - raw.index.min()).days / 30.44, 0.1)


# ----------------------------------------------------------------------------- sim
def simulate(df: pd.DataFrame, cfg: dict) -> pd.DataFrame:
    ls, le = cfg["lon_start"], cfg["lon_end"]
    ks, ke = cfg["kz_start"], cfg["kz_end"]
    sess_end = cfg.get("sess_end", 16 * 60)
    buf_pts = cfg.get("buf_pts", 1.0)
    buf_frac = cfg.get("buf_frac", 0.0)
    reclaim_frac = cfg.get("reclaim_frac", 0.0)
    reclaim_pts = cfg.get("reclaim_pts", 0.0)
    trigger = cfg.get("entry_trigger", "close_inside")  # close_inside | mss
    mss_look = cfg.get("mss_lookback", 20)
    disp_body_frac = cfg.get("disp_body_frac")  # confirmation bar body/range >= x
    reclaim_within = cfg.get("reclaim_within")   # reclaim must occur within N bars of sweep
    sl_buf_pts = cfg.get("sl_buf_pts", 1.0)
    sl_buf_frac = cfg.get("sl_buf_frac", 0.0)
    sl_mode = cfg.get("sl_mode", "sweep")        # sweep | range_frac | atr
    sl_frac = cfg.get("sl_frac", 0.5)
    atr_mult = cfg.get("atr_mult", 1.0)
    target_mode = cfg.get("target_mode", "rr")   # rr | range | range_frac
    tp_frac = cfg.get("tp_frac", 0.5)
    rr = cfg.get("rr", 2.0)
    max_trades = cfg.get("max_trades", 1)
    direction = cfg.get("direction", "both")
    min_range_atr = cfg.get("min_range_atr")
    max_risk_frac = cfg.get("max_risk_frac")
    min_risk_pts = cfg.get("min_risk_pts", 2.0)
    cost_pts = cfg.get("cost_pts", 0.5)
    max_hold = cfg.get("max_hold")
    atr_len = cfg.get("atr_len", 14)

    trades = []
    for d, g in df.groupby("date", sort=True):
        g = g.sort_values("minute")
        lon = g[(g["minute"] >= ls) & (g["minute"] < le)]
        if len(lon) < max(3, (le - ls) // (3 * cfg.get("tf", 1))):
            continue
        loh = float(lon["high"].max())
        lol = float(lon["low"].min())
        rng = loh - lol
        if rng <= 0:
            continue

        atr = _atr(g, atr_len)
        if min_range_atr is not None:
            a_at = atr.reindex(lon.index).iloc[-1]
            if not np.isfinite(a_at) or a_at <= 0 or rng < min_range_atr * a_at:
                continue

        post = g[(g["minute"] >= ks) & (g["minute"] < sess_end)]
        if len(post) < 10:
            continue
        O = post["open"].values
        H = post["high"].values
        L = post["low"].values
        C = post["close"].values
        M = post["minute"].values
        A = atr.reindex(post.index).values.astype(float)
        n = len(post)
        lon_close = float(lon["close"].iloc[-1])

        buf = buf_pts + buf_frac * rng
        up_trig = loh + buf
        dn_trig = lol - buf
        reclaim = reclaim_pts + reclaim_frac * rng
        sl_buf = sl_buf_pts + sl_buf_frac * rng

        trades_today = 0
        state = None
        i = 0
        while i < n:
            if M[i] >= ke - 1 or trades_today >= max_trades:
                break

            if state is None:
                prev_c = C[i - 1] if i > 0 else lon_close
                can_short = direction in ("both", "short") and H[i] > up_trig and prev_c <= up_trig
                can_long = direction in ("both", "long") and L[i] < dn_trig and prev_c >= dn_trig
                if can_short and not can_long:
                    state = {"side": "short", "ext": float(H[i]), "bar": i}
                elif can_long and not can_short:
                    state = {"side": "long", "ext": float(L[i]), "bar": i}
                elif can_short and can_long:
                    if (H[i] - loh) >= (lol - L[i]):
                        state = {"side": "short", "ext": float(H[i]), "bar": i}
                    else:
                        state = {"side": "long", "ext": float(L[i]), "bar": i}
                i += 1
                continue

            s = state["side"]
            if s == "short":
                state["ext"] = max(state["ext"], float(H[i]))
            else:
                state["ext"] = min(state["ext"], float(L[i]))

            conf = False
            if trigger == "close_inside":
                if s == "short" and C[i] < loh - reclaim:
                    conf = True
                if s == "long" and C[i] > lol + reclaim:
                    conf = True
            else:  # mss
                if s == "short":
                    prior = L[max(0, state["bar"] - mss_look):state["bar"]]
                    lvl = float(prior.min()) if len(prior) else float(C[i])
                    if C[i] < lvl - reclaim:
                        conf = True
                else:
                    prior = H[max(0, state["bar"] - mss_look):state["bar"]]
                    lvl = float(prior.max()) if len(prior) else float(C[i])
                    if C[i] > lvl + reclaim:
                        conf = True

            if conf and disp_body_frac is not None:
                rng_i = H[i] - L[i]
                body = (O[i] - C[i]) if s == "short" else (C[i] - O[i])
                if rng_i <= 0 or body / rng_i < disp_body_frac:
                    conf = False
            if conf and reclaim_within is not None and (i - state["bar"]) > reclaim_within:
                state = None
                i += 1
                continue

            if not conf:
                i += 1
                continue

            e = i + 1
            if e >= n:
                break
            entry = float(O[e])
            if s == "short":
                if sl_mode == "range_frac":
                    sl = entry + sl_frac * rng
                elif sl_mode == "atr" and np.isfinite(A[i]):
                    sl = entry + atr_mult * A[i]
                else:
                    sl = state["ext"] + sl_buf
                risk = sl - entry
            else:
                if sl_mode == "range_frac":
                    sl = entry - sl_frac * rng
                elif sl_mode == "atr" and np.isfinite(A[i]):
                    sl = entry - atr_mult * A[i]
                else:
                    sl = state["ext"] - sl_buf
                risk = entry - sl
            if risk <= 0 or not np.isfinite(risk) or risk < min_risk_pts:
                state = None
                i += 1
                continue
            if max_risk_frac is not None and risk > max_risk_frac * rng:
                state = None
                i += 1
                continue

            if target_mode == "rr":
                tgt = entry - rr * risk if s == "short" else entry + rr * risk
            elif target_mode == "range_frac":
                tgt = entry - tp_frac * rng if s == "short" else entry + tp_frac * rng
            else:  # opposite side of range
                tgt = lol if s == "short" else loh

            exit_px = None
            reason = None
            j = e  # check entry bar itself (conservative)
            while j < n:
                if M[j] >= sess_end:
                    break
                if max_hold is not None and (j - e) > max_hold:
                    exit_px = float(C[j]); reason = "time"; break
                if s == "short":
                    if H[j] >= sl:
                        exit_px = sl; reason = "stop"; break
                    if L[j] <= tgt:
                        exit_px = tgt; reason = "target"; break
                else:
                    if L[j] <= sl:
                        exit_px = sl; reason = "stop"; break
                    if H[j] >= tgt:
                        exit_px = tgt; reason = "target"; break
                j += 1
            if exit_px is None:
                k = min(j, n) - 1
                exit_px = float(C[k]); reason = "eod"

            pnl = (entry - exit_px) if s == "short" else (exit_px - entry)
            pnl -= cost_pts
            R = pnl / risk
            trades.append((d, s, pnl, risk, R, reason, int(M[e])))
            trades_today += 1
            state = None
            i = j if j > i else i + 1

    cols = ["date", "side", "pnl_pts", "risk_pts", "R", "exit_reason", "entry_minute"]
    return pd.DataFrame(trades, columns=cols)


# ----------------------------------------------------------------------------- stats
def stats(tr: pd.DataFrame, months: float) -> dict:
    if len(tr) == 0:
        return dict(n=0)
    R = tr["R"].values
    wins = R > 0
    gw = R[wins].sum()
    gl = -R[~wins].sum()
    pf = gw / gl if gl > 0 else float("inf")
    days = tr["date"].nunique()
    sd = float(np.std(R, ddof=1)) if len(R) > 1 else 0.0
    tstat = round(float(R.mean()) / (sd / np.sqrt(len(R))), 2) if sd > 0 else 0.0
    return dict(
        n=int(len(tr)),
        trades_per_day=round(len(tr) / days, 2) if days else 0,
        days=int(days),
        win_pct=round(100.0 * wins.mean(), 1),
        avgR=round(float(R.mean()), 3),
        medR=round(float(np.median(R)), 3),
        PF=round(pf, 3) if np.isfinite(pf) else 999.0,
        total_R=round(float(R.sum()), 1),
        tstat=tstat,
        R_per_month=round(float(R.sum()) / months, 1) if months > 0 else 0,
    )


def prop_eval(tr: pd.DataFrame, risk_pct: float, mode: str = "intraday") -> dict:
    """Rolling eval starting each trading day. mode eod|intraday trailing DD."""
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
                if day_pnl <= -DAILY_CB:
                    break
                pnl = R * risk_dollars
                day_pnl += pnl
                equity += pnl
                if mode == "intraday":
                    peak = max(peak, equity)
                if equity <= peak - PROP_TRAIL_DD:
                    status = "dd"; break
                if day_pnl <= -PROP_DAILY_LOSS:
                    status = "daily"; break
                if equity >= PROP_START + PROP_TARGET:
                    status = "pass"; break
            if status in ("dd", "daily", "pass"):
                break
            if mode == "eod":
                peak = max(peak, equity)
                if equity <= peak - PROP_TRAIL_DD:
                    status = "dd"; break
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


# ----------------------------------------------------------------------------- variants
BASE = dict(
    lon_start=2 * 60, lon_end=5 * 60,
    kz_start=8 * 60 + 30, kz_end=11 * 60 + 30,
    sess_end=16 * 60,
    buf_pts=1.0, buf_frac=0.0,
    reclaim_pts=0.0, reclaim_frac=0.0,
    entry_trigger="close_inside", mss_lookback=20,
    sl_buf_pts=1.0, sl_buf_frac=0.0,
    target_mode="rr", rr=2.0,
    max_trades=1, direction="both",
    min_risk_pts=2.0, cost_pts=0.5,
)

ROUND1 = [
    ("base_L0205_rr2", {}),
    ("L0208", dict(lon_end=8 * 60)),
    ("rr1.5", dict(rr=1.5)),
    ("rr2.5", dict(rr=2.5)),
    ("rr3.0", dict(rr=3.0)),
    ("target_range", dict(target_mode="range")),
    ("mss", dict(entry_trigger="mss")),
    ("kz0930_1130", dict(kz_start=9 * 60 + 30)),
    ("kz0800_1100", dict(kz_start=8 * 60, kz_end=11 * 60)),
    ("buf_frac05", dict(buf_pts=0.0, buf_frac=0.05)),
    ("reclaim_frac10", dict(reclaim_frac=0.10)),
    ("sl_buf_frac05", dict(sl_buf_frac=0.05)),
    ("max2", dict(max_trades=2)),
    ("minrange_atr0.8", dict(min_range_atr=0.8)),
    ("maxrisk_0.6", dict(max_risk_frac=0.6)),
]

# Round 2 — build on the best Round-1 idea (TP = opposite side of range) + filters
ROUND2 = [
    ("tr_kz0930_1130", dict(target_mode="range", kz_start=9 * 60 + 30)),
    ("tr_kz0930_1030", dict(target_mode="range", kz_start=9 * 60 + 30, kz_end=10 * 60 + 30)),
    ("tr_kz0830_1030", dict(target_mode="range", kz_end=10 * 60 + 30)),
    ("tr_disp04", dict(target_mode="range", disp_body_frac=0.4)),
    ("tr_disp05", dict(target_mode="range", disp_body_frac=0.5)),
    ("tr_reclaim3", dict(target_mode="range", reclaim_within=3)),
    ("tr_reclaim5", dict(target_mode="range", reclaim_within=5)),
    ("tr_minrange08", dict(target_mode="range", min_range_atr=0.8)),
    ("tr_maxrisk06", dict(target_mode="range", max_risk_frac=0.6)),
    ("tr_slrangefrac", dict(target_mode="range", sl_mode="range_frac", sl_frac=0.5)),
    ("tr_half", dict(target_mode="range_frac", tp_frac=0.5)),
    ("tr_lon0208", dict(target_mode="range", lon_end=8 * 60)),
    ("tr_buf05", dict(target_mode="range", buf_pts=0.0, buf_frac=0.05)),
    ("rr3_kz0930", dict(rr=3.0, kz_start=9 * 60 + 30)),
    ("tr_onlylong", dict(target_mode="range", direction="long")),
    ("tr_onlyshort", dict(target_mode="range", direction="short")),
    # 5-minute confirmation signals
    ("tr_5m", dict(target_mode="range", tf=5)),
    ("tr_5m_kz0930", dict(target_mode="range", tf=5, kz_start=9 * 60 + 30)),
    ("rr3_5m", dict(rr=3.0, tf=5)),
    ("tr_5m_disp04", dict(target_mode="range", tf=5, disp_body_frac=0.4)),
]

# Round 3 — combine the strongest Round-2 filters + fixed 5m signals
ROUND3 = [
    ("disp05", dict(target_mode="range", disp_body_frac=0.5)),
    ("disp04", dict(target_mode="range", disp_body_frac=0.4)),
    ("disp05_kz0830_1030", dict(target_mode="range", disp_body_frac=0.5, kz_end=10 * 60 + 30)),
    ("disp05_onlyshort", dict(target_mode="range", disp_body_frac=0.5, direction="short")),
    ("disp05_minrange08", dict(target_mode="range", disp_body_frac=0.5, min_range_atr=0.8)),
    ("disp04_kz0830_1030", dict(target_mode="range", disp_body_frac=0.4, kz_end=10 * 60 + 30)),
    ("disp04_onlyshort", dict(target_mode="range", disp_body_frac=0.4, direction="short")),
    ("disp04_reclaim3", dict(target_mode="range", disp_body_frac=0.4, reclaim_within=3)),
    ("disp04_minrange08", dict(target_mode="range", disp_body_frac=0.4, min_range_atr=0.8)),
    ("onlyshort_minrange08", dict(target_mode="range", direction="short", min_range_atr=0.8)),
    ("tr_5m", dict(target_mode="range", tf=5)),
    ("tr_5m_disp04", dict(target_mode="range", tf=5, disp_body_frac=0.4)),
    ("tr_5m_kz0830_1030", dict(target_mode="range", tf=5, kz_end=10 * 60 + 30)),
    ("rr3_5m", dict(rr=3.0, tf=5)),
    ("tr_5m_onlyshort", dict(target_mode="range", tf=5, direction="short")),
    ("tr_5m_onlylong", dict(target_mode="range", tf=5, direction="long")),
]

VARIANTS = ROUND1


def resample_df(df: pd.DataFrame, n: int) -> pd.DataFrame:
    if n <= 1:
        return df
    origin = pd.Timestamp("2000-01-01", tz=NY)
    out = df.resample(f"{n}min", origin=origin, label="left", closed="left").agg(
        open=("open", "first"), high=("high", "max"), low=("low", "min"),
        close=("close", "last"), volume=("volume", "sum")).dropna()
    out["date"] = out.index.date
    out["minute"] = out.index.hour * 60 + out.index.minute
    return out


def run_variant(cfg: dict) -> dict:
    out = {}
    for name, path in FILES.items():
        raw = pd.read_pickle(path)
        if raw.index.tz is None:
            raw.index = raw.index.tz_localize("UTC")
        raw = raw.tz_convert(NY)
        months = months_in(raw)
        df = resample_df(load(path), int(cfg.get("tf", 1)))
        tr = simulate(df, cfg)
        s = stats(tr, months)
        s["prop_025"] = prop_eval(tr, 0.0025, "intraday")
        s["prop_050"] = prop_eval(tr, 0.005, "intraday")
        s["prop_075"] = prop_eval(tr, 0.0075, "intraday")
        out[name] = s
    return out


def rank_key(res: dict) -> float:
    a, b = res["IS_2025_2026"], res["OOS_2022_2024"]
    if a.get("n", 0) < 30 or b.get("n", 0) < 30:
        return -1e9
    if a["avgR"] <= 0 or b["avgR"] <= 0:
        return -1e9
    edge = min(a["avgR"], b["avgR"])
    rmo = min(a["R_per_month"], b["R_per_month"])
    pr = min(a["prop_050"]["pass_rate"], b["prop_050"]["pass_rate"])
    return edge * 100 + rmo * 0.5 + pr * 0.2


def main():
    import sys
    arg = sys.argv[1] if len(sys.argv) > 1 else "1"
    variants = {"1": ROUND1, "2": ROUND2, "3": ROUND3}.get(arg, ROUND1)
    suffix = arg if arg in ("1", "2", "3") else "1"
    print("=" * 82)
    print(f"Agent F — London range sweep (NY kill zone) — ROUND {suffix}")
    print("=" * 82)
    results = []
    for tag, over in variants:
        cfg = dict(BASE)
        cfg.update(over)
        res = run_variant(cfg)
        results.append((rank_key(res), tag, cfg, res))
        a, b = res["IS_2025_2026"], res["OOS_2022_2024"]
        print(f"\n{tag:18s} score={results[-1][0]:7.2f}")
        for nm, s in (("IS ", a), ("OOS", b)):
            if s["n"] == 0:
                print(f"   {nm}: n=0")
                continue
            print(f"   {nm}: n={s['n']:4d} t/day={s['trades_per_day']:.2f} win={s['win_pct']:4.1f}% "
                  f"avgR={s['avgR']:+.3f} t={s.get('tstat',0):+.2f} PF={s['PF']:.2f} R/mo={s['R_per_month']:+.1f} "
                  f"| prop 0.5% pass {s['prop_050']['pass_rate']:.0f}% dd {s['prop_050']['dd_n']} "
                  f"md {s['prop_050']['median_days']}")

    print("\n" + "=" * 82)
    print("RANKED (positive edge required in BOTH periods)")
    print("=" * 82)
    for sc, tag, cfg, res in sorted(results, key=lambda x: x[0], reverse=True):
        a, b = res["IS_2025_2026"], res["OOS_2022_2024"]
        ok = a.get("avgR", 0) > 0 and b.get("avgR", 0) > 0
        print(f" {sc:8.2f} {tag:18s} avgR[{a.get('avgR')},{b.get('avgR')}] "
              f"Rm[{a.get('R_per_month')},{b.get('R_per_month')}] both+={ok}")

    best_sc, best_tag, best_cfg, best_res = max(results, key=lambda x: x[0])
    both_pos = (best_res["IS_2025_2026"].get("avgR", -1) > 0 and
                best_res["OOS_2022_2024"].get("avgR", -1) > 0)
    print(f"\nBEST: {best_tag} score={best_sc:.2f} both_positive={both_pos}")

    out = {
        "concept": "London range sweep",
        "best_variant": best_tag,
        "config": best_cfg,
        "both_periods_positive": bool(both_pos),
        "periods": {nm: best_res[nm] for nm in FILES},
    }
    with open(f"/tmp/opencode/agent_F_londonsweep_grid{suffix}.json", "w") as f:
        json.dump({"variants": [
            {"tag": tag, "config": cfg, "score": sc, "periods": res}
            for sc, tag, cfg, res in sorted(results, key=lambda x: x[0], reverse=True)
        ]}, f, indent=2, default=str)
    print(f"Wrote /tmp/opencode/agent_F_londonsweep_grid{suffix}.json")
    return out


if __name__ == "__main__":
    main()
