#!/usr/bin/env python
"""
Agent S — META-ANALYSIS: WHY do winners win and losers lose?

Outcome attribution across 3 re-generated strategies (v3 hourly breakout,
5m ORB, G PDH/PDL sweep) on IN (2025-01..2026-10) and OOS (2022-01..2024-07).

For every trade we compute CONTEXT FEATURES at entry, then:
  - winners vs losers means + Welch t + Mann-Whitney (continuous)
  - chi-square + EV-per-bucket (categorical)
  - rank features by how consistently they separate WIN/LOSS in BOTH periods
  - EV-by-context table; best/worst buckets
  - concrete align / avoid rules

NO git. Writes only under /tmp/opencode.
"""
import json
import importlib.util
import warnings
from itertools import product

import numpy as np
import pandas as pd
from scipy import stats

warnings.filterwarnings("ignore")

TZ = "America/New_York"
RTH_START_MIN = 9 * 60 + 30
RTH_END_MIN = 16 * 60

FILES = {
    "IN":  "/tmp/opencode/duka_nq_1m.pkl",
    "OOS": "/tmp/opencode/duka_nq_2022_2024.pkl",
}

# ---------------------------------------------------------------- module load
def load_mod(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    m = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(m)
    return m

G = load_mod("ag", "/tmp/opencode/agent_G_pdsweep.py")
B = load_mod("ab", "/tmp/opencode/agent_B_orb5m.py")

# ================================================================ DATA
def load_rth(path):
    df = pd.read_pickle(path)
    if df.index.tz is None:
        df.index = df.index.tz_localize("UTC")
    df.index = df.index.tz_convert(TZ)
    df = df[~df.index.duplicated(keep="first")].sort_index()
    df = df[["open", "high", "low", "close", "volume"]].astype(float)
    m = df.index.hour * 60 + df.index.minute
    rth = df[(m >= RTH_START_MIN) & (m < RTH_END_MIN) & (df.index.dayofweek < 5)]
    return df, rth


def resample(df, rule, origin_min=RTH_START_MIN):
    o = df.index[0].normalize() + pd.Timedelta(minutes=origin_min)
    r = df.resample(rule, origin=o, label="left", closed="left").agg(
        open=("open", "first"), high=("high", "max"),
        low=("low", "min"), close=("close", "last"), volume=("volume", "sum"))
    return r.dropna()


# ================================================================ TRADE GEN
def gen_v3(rth, no_overlap=True):
    """1h breakout, K=40, entry at close, SL bar +-0.2*ATR, trail 2R, maxhold 20."""
    HT = resample(rth, "60min")
    hh, hl, hc, ho = (HT["high"].values, HT["low"].values,
                      HT["close"].values, HT["open"].values)
    idx = HT.index
    K, TRAIL, MH = 40, 2.0, 20
    atr = (HT["high"] - HT["low"]).rolling(14).mean().values
    day = idx.normalize()
    N = len(idx)
    sigs = []
    for h in range(K, N - 1):
        if day[h] != day[h - 1]:
            continue
        hiK = hh[h - K:h].max(); loK = hl[h - K:h].min()
        a = atr[h]
        if not np.isfinite(a) or a <= 0:
            continue
        for d in (1, -1):
            if d == 1 and not (hc[h] > hiK):
                continue
            if d == -1 and not (hc[h] < loK):
                continue
            entry = hc[h]
            sl = (hl[h] - 0.2 * a) if d == 1 else (hh[h] + 0.2 * a)
            risk = abs(entry - sl)
            if risk <= 0:
                continue
            sigs.append((h, d, entry, sl, risk, a))
    # sim + optional no-overlap
    out = []
    busy = -1
    for (h, d, entry, sl, risk, a) in sigs:
        if no_overlap and h <= busy:
            continue
        end = min(N - 1, h + MH)
        stop = sl; peak = entry; R = None; xb = end
        for t in range(h + 1, end + 1):
            if (d == 1 and hl[t] <= stop) or (d == -1 and hh[t] >= stop):
                R = ((stop - entry) if d == 1 else (entry - stop)) / risk
                xb = t; break
            if d == 1:
                peak = max(peak, hh[t])
            else:
                peak = min(peak, hl[t])
            pf = (peak - entry) if d == 1 else (entry - peak)
            if pf > TRAIL * risk:
                stop = (peak - TRAIL * risk) if d == 1 else (peak + TRAIL * risk)
        if R is None:
            R = ((hc[end] - entry) if d == 1 else (entry - hc[end])) / risk
            xb = end
        # entry timestamp = last 1m of the signal bar
        t_end = idx[xb]
        e_ts = (idx[h] + pd.Timedelta(minutes=59)) if (h + 1 < N and day[h + 1] == day[h]) \
            else (day[h] + pd.Timedelta(minutes=959))
        out.append(dict(strategy="v3", side="long" if d == 1 else "short",
                        entry_time=e_ts,
                        entry=entry, risk=risk, R=float(R), reason="trail" if R is not None else "eod"))
        busy = xb
    return out


def gen_orb(path):
    df1 = B.load_rth_1m(path)
    cfg = B.Config(name="BEST_OR3_align_pct35", or_bars=3, buf_frac=0.05,
                   stop_basis="pct", stop_pct=0.0035, max_trades=3,
                   cooldown_bars=0, entry_cutoff=(14, 30), force_exit=(15, 55),
                   tp_R=2.0, align_bar=True, trend_ref="none",
                   min_or_pct=0.0, max_or_pct=0.0)
    tr = B.backtest(df1, cfg)
    out = []
    for _, r in tr.iterrows():
        out.append(dict(strategy="orb", side=r["side"], entry_time=r["entry_time"],
                        entry=float(r["entry"]), risk=float(r["rdist"]),
                        R=float(r["R"]), reason=r["reason"]))
    return out


def gen_g(path):
    cfg = dict(G.DEFAULT)
    cfg.update(dict(direction="both", sweep_buffer=2.5, sl_buffer=1.0,
                    entry_mode="close_inside", trend_filter="with_pd",
                    kz_end=10 * 60 + 30, tpR=3.0, cost_points=1.0))
    dt, slices, n_days, sessions = G.prepare(path)
    out = []
    for date, day in dt.iterrows():
        for t in G.simulate(slices.get(date), day, cfg):
            ts = pd.Timestamp(date, tz=TZ) + pd.Timedelta(minutes=t["hm"])
            out.append(dict(strategy="g", side=t["side"], entry_time=ts,
                            entry=t["entry"], risk=t["risk"], R=t["R"],
                            reason=t["reason"]))
    return out


# ================================================================ CONTEXT
class Ctx:
    """Per-period pre-computed context series + day tables."""

    def __init__(self, path):
        self.full, self.rth = load_rth(path)
        r = self.rth
        self.days = sorted(set(r.index.date))
        self.day_index = pd.Index(self.days)

        # ---- daily table (RTH) ----
        g = r.groupby(r.index.date)
        d = pd.DataFrame({
            "open": g["open"].first(), "high": g["high"].max(),
            "low": g["low"].min(), "close": g["close"].last(), "n": g["close"].size(),
        })
        d = d[d["n"] >= 60]
        d["po"] = d["open"].shift(1); d["ph"] = d["high"].shift(1)
        d["pl"] = d["low"].shift(1); d["pc"] = d["close"].shift(1)
        d["pd_bull"] = (d["pc"] > d["po"]).astype(float)
        d["pd_range"] = d["ph"] - d["pl"]
        d["daily_tr"] = np.maximum(d["high"] - d["low"],
                                   np.maximum((d["high"] - d["pc"]).abs(),
                                              (d["low"] - d["pc"]).abs()))
        d["atr_daily"] = d["daily_tr"].rolling(14).mean()
        d["ema20"] = d["close"].ewm(span=20, adjust=False).mean()
        d["d_slope"] = (d["ema20"] - d["ema20"].shift(5)) / d["atr_daily"]
        # vol regime: atr_daily percentile over trailing 60d
        d["vol_pct"] = d["atr_daily"].rolling(60).apply(
            lambda x: (x[-1] >= x).mean(), raw=True)
        d["day_type"] = (d["close"] - d["open"]).abs() / (d["high"] - d["low"]).replace(0, np.nan)
        d["trend_day"] = (d["day_type"] > 0.5).astype(float)
        d["day_dir"] = np.sign(d["close"] - d["open"])
        self.dt = d

        # ---- 1h ATR + HTF slope (forward-filled to 1m) ----
        ht = resample(r, "60min")
        h_atr = (ht["high"] - ht["low"]).rolling(14).mean()
        ema50 = ht["close"].ewm(span=50, adjust=False).mean()
        h_slope = (ema50 - ema50.shift(5)) / h_atr
        self.atr1h = h_atr.reindex(r.index, method="ffill")
        self.h1_slope = h_slope.reindex(r.index, method="ffill")
        self.h1_above = (ht["close"] > ema50).astype(float).reindex(r.index, method="ffill")

        # ---- per-day frames ----
        self.slices = {dat: gg for dat, gg in r.groupby(r.index.date)}
        self.dtmap = d.to_dict("index")

    # -- helper: nearest opposing / supportive liquidity
    def feats(self, t):
        et = t["entry_time"]
        if et.tz is None:
            et = et.tz_localize(TZ)
        day = et.date()
        s = self.slices.get(day)
        if s is None or len(s) < 5:
            return None
        pos = s.index.get_indexer([et], method="ffill")[0]
        if pos < 0:
            return None
        if pos < 3:
            return None
        d = self.dtmap.get(day)
        if d is None or not np.isfinite(d.get("ph", np.nan)):
            return None
        o = s["open"].values; h = s["high"].values
        l = s["low"].values; c = s["close"].values
        v = s["volume"].values
        n = len(s)

        # session vwap (known at entry)
        typ = (h + l + c) / 3.0
        cv = np.cumsum(v * typ); vv = np.cumsum(v)
        vwap = (cv / np.where(vv == 0, np.nan, vv))
        day_open = o[0]
        # developing day range up to & incl entry bar
        run_hi = np.maximum.accumulate(h)[pos]
        run_lo = np.minimum.accumulate(l)[pos]
        atr = float(self.atr1h.iloc[pos])
        if not np.isfinite(atr) or atr <= 0:
            atr = float(d["atr_daily"]) if np.isfinite(d.get("atr_daily", np.nan)) else np.nan
        if not np.isfinite(atr) or atr <= 0:
            return None

        entry = t["entry"]; side = 1 if t["side"] == "long" else -1
        # ---- sweep (recent stop-hunt) ----
        LB = 20; REC = 4
        prior_lo = l[max(0, pos - LB - REC):max(1, pos - REC + 1)].min() if pos - REC >= 0 else l[:pos].min()
        prior_hi = h[max(0, pos - LB - REC):max(1, pos - REC + 1)].max() if pos - REC >= 0 else h[:pos].max()
        win_lo = l[max(0, pos - REC):pos + 1].min()
        win_hi = h[max(0, pos - REC):pos + 1].max()
        swept_low = bool(win_lo < prior_lo) and bool(c[pos] > prior_lo)
        swept_high = bool(win_hi > prior_hi) and bool(c[pos] < prior_hi)
        pdh, pdl = d["ph"], d["pl"]
        swept_pdl = bool(l[max(0, pos - REC):pos + 1].min() < pdl) and bool(c[pos] > pdl)
        swept_pdh = bool(h[max(0, pos - REC):pos + 1].max() > pdh) and bool(c[pos] < pdh)
        sweep_dir = 1 if (swept_low or swept_pdl) and not (swept_high or swept_pdh) else \
                    (-1 if (swept_high or swept_pdh) and not (swept_low or swept_pdl) else 0)
        sweep_align = sweep_dir * side       # +1 = sweep aligned with trade

        # ---- displacement into entry ----
        D = 10
        disp = (c[pos] - c[max(0, pos - D)]) / atr

        # ---- FVG (5m) inside price at entry ----
        s5 = self.slices5.get(day)
        fvg_size = np.nan; in_bull_fvg = False; in_bear_fvg = False
        if s5 is not None and len(s5) >= 4:
            h5 = s5["high"].values; l5 = s5["low"].values; c5 = s5["close"].values
            p5 = s5.index.get_indexer([et], method="ffill")[0]
            if p5 >= 2:
                for k in range(2, p5 + 1):
                    # bullish fvg between k-2 and k
                    if l5[k] > h5[k - 2]:
                        lo, hi = h5[k - 2], l5[k]
                        if lo <= c[pos] <= hi:
                            in_bull_fvg = True
                            fvg_size = max(fvg_size, hi - lo) if np.isfinite(fvg_size) else (hi - lo)
                    if h5[k] < l5[k - 2]:
                        lo, hi = h5[k], l5[k - 2]
                        if lo <= c[pos] <= hi:
                            in_bear_fvg = True
                            fvg_size = max(fvg_size, hi - lo) if np.isfinite(fvg_size) else (hi - lo)
        fvg_align = int((in_bull_fvg and side == 1) or (in_bear_fvg and side == -1))
        fvg_size_atr = fvg_size / atr if np.isfinite(fvg_size) else np.nan

        # ---- opposing liquidity ahead of the trade ----
        # long: nearest overhead (pdh, prior 60-bar swing high); short: nearest below
        look = min(pos, 60)
        if side == 1:
            cands = [x for x in [pdh, h[max(0, pos - look):pos].max() if pos > 0 else np.nan]
                     if np.isfinite(x) and x > entry]
            dist_opp = (min(cands) - entry) / atr if cands else np.nan
            sup = pdl if np.isfinite(pdl) else np.nan
            dist_behind = (entry - sup) / atr if np.isfinite(sup) and entry > sup else np.nan
        else:
            cands = [x for x in [pdl, l[max(0, pos - look):pos].min() if pos > 0 else np.nan]
                     if np.isfinite(x) and x < entry]
            dist_opp = (entry - max(cands)) / atr if cands else np.nan
            sup = pdh if np.isfinite(pdh) else np.nan
            dist_behind = (sup - entry) / atr if np.isfinite(sup) and sup > entry else np.nan

        hm = et.hour * 60 + et.minute
        pd_range = d["pd_range"]
        open_loc = (day_open - pdl) / pd_range if pd_range and pd_range > 0 else np.nan

        h1s = float(self.h1_slope.iloc[pos])
        dv = float(d["d_slope"]) if np.isfinite(d.get("d_slope", np.nan)) else np.nan
        ht = float(self.h1_above.iloc[pos])
        day_dir = float(d["day_dir"]) if np.isfinite(d.get("day_dir", np.nan)) else np.nan
        pd_bull = float(d["pd_bull"])

        feats = {
            "strategy": t["strategy"], "side": t["side"], "R": t["R"],
            "date": str(day), "entry_time": str(et), "minute": hm,
            # continuous
            "atr_pts": atr,
            "vol_pct": float(d["vol_pct"]) if np.isfinite(d.get("vol_pct", np.nan)) else np.nan,
            "risk_atr": t["risk"] / atr,
            "dist_open_atr": (entry - day_open) / atr * side,     # signed toward trade
            "dist_vwap_atr": (entry - vwap[pos]) / atr * side,
            "htf_slope": h1s, "htf_slope_align": h1s * side,
            "d_slope_align": dv * side,
            "disp_align": disp * side,
            "fvg_size_atr": fvg_size_atr,
            "dist_opp_atr": dist_opp,
            "dist_behind_atr": dist_behind,
            "open_loc_pd": open_loc,
            "entry_loc_dev": (entry - run_lo) / (run_hi - run_lo) if run_hi > run_lo else np.nan,
            "dev_range_atr": (run_hi - run_lo) / atr,
            "day_range_atr": (d["high"] - d["low"]) / d["atr_daily"] if np.isfinite(d.get("atr_daily", np.nan)) else np.nan,
            "gap_atr": (day_open - d["pc"]) / atr if np.isfinite(d.get("pc", np.nan)) else np.nan,
            # categorical
            "dow": et.dayofweek,
            "sess": ("open" if hm < 630 else "am" if hm < 720 else
                     "mid" if hm < 840 else "pm"),
            "sweep_dir": sweep_dir, "sweep_align": sweep_align,
            "in_fvg": int(in_bull_fvg or in_bear_fvg), "fvg_align": fvg_align,
            "above_vwap": int((entry > vwap[pos])),
            "vwap_align": int((entry > vwap[pos])) * side if (entry > vwap[pos]) or side == 1 else -1,
            "htf_align": int((ht == 1 and side == 1) or (ht == 0 and side == -1)),
            "pd_bias_align": int((pd_bull == 1 and side == 1) or (pd_bull == 0 and side == -1)),
            "trend_day": float(d["trend_day"]),
            # diagnostic narrative (full-day, LOOK-AHEAD)
            "day_type": float(d["day_type"]) if np.isfinite(d.get("day_type", np.nan)) else np.nan,
            "narrative_align": day_dir * side,
        }
        # fix vwap_align cleanly
        feats["vwap_align"] = int((entry > vwap[pos]) == (side == 1))
        return feats

    def build_slices5(self):
        self.slices5 = {dat: resample(gg, "5min") for dat, gg in self.slices.items()}


# ================================================================ STATS
CONT = ["vol_pct", "risk_atr", "dist_open_atr", "dist_vwap_atr", "htf_slope",
        "htf_slope_align", "d_slope_align", "disp_align", "fvg_size_atr",
        "dist_opp_atr", "dist_behind_atr", "open_loc_pd", "entry_loc_dev",
        "dev_range_atr", "day_range_atr", "gap_atr", "minute", "day_type"]


def sep_stats(df, feat):
    x = df[[feat, "R"]].dropna()
    w = x.loc[x["R"] > 0, feat].values
    l = x.loc[x["R"] <= 0, feat].values
    if len(w) < 8 or len(l) < 8:
        return None
    t, p = stats.ttest_ind(w, l, equal_var=False)
    try:
        u, pu = stats.mannwhitneyu(w, l, alternative="two-sided")
    except Exception:
        pu = np.nan
    sd = np.sqrt((w.std(ddof=1) ** 2 / len(w)) + (l.std(ddof=1) ** 2 / len(l)))
    d = (w.mean() - l.mean()) / sd if sd > 0 else 0.0
    return dict(n=len(w) + len(l), n_win=len(w), n_loss=len(l),
                mean_win=float(w.mean()), mean_loss=float(l.mean()),
                mean_all=float(x[feat].mean()),
                d=float(d), t=float(t), p=float(p), p_mw=float(pu))


def cat_stats(df, feat):
    x = df[[feat, "R"]].dropna()
    x = x.copy()
    x["win"] = (x["R"] > 0).astype(int)
    grp = x.groupby(feat).agg(n=("R", "size"), win=("win", "mean"), avgR=("R", "mean"))
    try:
        tab = pd.crosstab(x[feat], x["win"])
        if tab.shape[0] > 1 and tab.shape[1] > 1:
            chi2, p, dof, _ = stats.chi2_contingency(tab)
        else:
            chi2, p = np.nan, np.nan
    except Exception:
        chi2, p = np.nan, np.nan
    return dict(chi2=float(chi2) if np.isfinite(chi2) else np.nan,
                p=float(p) if np.isfinite(p) else np.nan,
                buckets=grp.to_dict("index"))


CATS = ["side", "dow", "sess", "sweep_align", "in_fvg", "fvg_align", "vwap_align",
        "htf_align", "pd_bias_align", "trend_day", "narrative_align"]


# ================================================================ MAIN
def run_period(label, path):
    ctx = Ctx(path)
    ctx.build_slices5()
    trades = []
    trades += gen_v3(ctx.rth, no_overlap=True)
    trades += gen_orb(path)
    trades += gen_g(path)
    rows = []
    for t in trades:
        f = ctx.feats(t)
        if f is not None:
            rows.append(f)
    df = pd.DataFrame(rows)
    return df, ctx


def ev_table(df, feat, min_n=15):
    rows = []
    for cat, sub in df.groupby(feat):
        if len(sub) < min_n:
            continue
        rows.append(dict(bucket=str(cat), n=len(sub), win=round(100 * (sub["R"] > 0).mean(), 1),
                         avgR=round(float(sub["R"].mean()), 3),
                         pf=round(float(sub.loc[sub["R"] > 0, "R"].sum() /
                                         max(1e-9, -sub.loc[sub["R"] <= 0, "R"].sum())), 2)))
    return rows


def main():
    res = {}
    frames = {}
    for label, path in FILES.items():
        df, ctx = run_period(label, path)
        frames[label] = df
        res[label] = dict(n=len(df), overall=dict(
            n=len(df), win=round(100 * (df["R"] > 0).mean(), 2),
            avgR=round(float(df["R"].mean()), 4),
            pf=round(float(df.loc[df["R"] > 0, "R"].sum() /
                            max(1e-9, -df.loc[df["R"] <= 0, "R"].sum())), 3)))
        # per-strategy
        res[label]["per_strategy"] = {}
        for st, sub in df.groupby("strategy"):
            res[label]["per_strategy"][st] = dict(
                n=len(sub), win=round(100 * (sub["R"] > 0).mean(), 1),
                avgR=round(float(sub["R"].mean()), 4),
                pf=round(float(sub.loc[sub["R"] > 0, "R"].sum() /
                                max(1e-9, -sub.loc[sub["R"] <= 0, "R"].sum())), 3))
        print(f"\n[{label}] n={len(df)} win={res[label]['overall']['win']}% "
              f"avgR={res[label]['overall']['avgR']:+.3f} PF={res[label]['overall']['pf']}")
        for st, m in res[label]["per_strategy"].items():
            print(f"    {st:5s} n={m['n']:4d} win={m['win']:5.1f}% avgR={m['avgR']:+.3f} PF={m['pf']}")

    # ---- continuous separation ranking ----
    rank = []
    for feat in CONT:
        si = sep_stats(frames["IN"], feat)
        so = sep_stats(frames["OOS"], feat)
        if si is None or so is None:
            continue
        sign_ok = np.sign(si["mean_win"] - si["mean_loss"]) == np.sign(so["mean_win"] - so["mean_loss"])
        score = min(abs(si["t"]), abs(so["t"])) if sign_ok else 0.0
        rank.append(dict(feat=feat, sign_consistent=bool(sign_ok), score=round(float(score), 2),
                         IN=si, OOS=so))
    rank.sort(key=lambda r: -r["score"])
    res["continuous_rank"] = rank

    # ---- categorical ----
    crank = []
    for feat in CATS:
        ci = cat_stats(frames["IN"], feat)
        co = cat_stats(frames["OOS"], feat)
        crank.append(dict(feat=feat,
                          IN_p=ci["p"], OOS_p=co["p"],
                          IN_chi2=ci["chi2"], OOS_chi2=co["chi2"],
                          IN=ci["buckets"], OOS=co["buckets"]))
    res["categorical"] = crank

    # ---- per-strategy separation for top features (mechanics vs context) ----
    pres = {}
    for st in sorted(set(frames["IN"]["strategy"]) | set(frames["OOS"]["strategy"])):
        pres[st] = {"IN": {}, "OOS": {}}
        for lab in ("IN", "OOS"):
            sub = frames[lab][frames[lab]["strategy"] == st]
            for feat in ["disp_align", "htf_slope_align", "risk_atr", "dist_open_atr",
                         "entry_loc_dev", "dev_range_atr", "dist_opp_atr", "vol_pct",
                         "d_slope_align"]:
                si = sep_stats(sub, feat)
                if si is not None:
                    pres[st][lab][feat] = dict(t=round(si["t"], 2), d=round(si["d"], 2))
            for feat in ["sweep_align", "pd_bias_align", "vwap_align", "htf_align"]:
                if feat in sub:
                    cs = cat_stats(sub, feat)
                    pres[st][lab][feat] = dict(
                        chi2=round(cs["chi2"], 2) if np.isfinite(cs["chi2"]) else None,
                        p=round(cs["p"], 3) if np.isfinite(cs["p"]) else None)
    res["per_strategy_separation"] = pres

    # ---- long vs short ----
    res["by_side"] = {lab: ev_table(frames[lab], "side") for lab in FILES}
    res["by_side_strategy"] = {
        lab: {st: ev_table(sub, "side") for st, sub in frames[lab].groupby("strategy")}
        for lab in FILES}

    # ---- tradeable composite score (entry-time flags only) ----
    for lab in FILES:
        fr = frames[lab]
        score = ((fr["htf_align"] == 1).astype(int)
                 + (fr["sweep_align"] == 1).astype(int)
                 + (fr["pd_bias_align"] == 1).astype(int)
                 + (fr["vwap_align"] == 1).astype(int)
                 + (fr["d_slope_align"] > 0).astype(int))
        fr["ctx_score"] = score
        # core = only features robust in BOTH periods
        fr["core_score"] = (((fr["d_slope_align"] > 0) & (fr["htf_align"] == 1)).astype(int)
                            + (fr["entry_loc_dev"] > 0.5).astype(int)
                            + (fr["sweep_align"] >= 0).astype(int)
                            + (fr["sess"].isin(["am", "mid"])).astype(int))
    res["composite_score_ev"] = {lab: ev_table(frames[lab], "ctx_score", min_n=20) for lab in FILES}
    res["core_score_ev"] = {lab: ev_table(frames[lab], "core_score", min_n=20) for lab in FILES}
    # EV of strict core filter
    res["core_filter_ev"] = {}
    for lab in FILES:
        fr = frames[lab]
        for thr in (0, 1, 2, 3, 4):
            sub = fr[fr["core_score"] >= thr]
            res["core_filter_ev"].setdefault(str(thr), {})[lab] = dict(
                n=len(sub), avgR=round(float(sub["R"].mean()), 4) if len(sub) else None,
                win=round(100 * (sub["R"] > 0).mean(), 1) if len(sub) else None,
                pf=round(float(sub.loc[sub["R"] > 0, "R"].sum() /
                                max(1e-9, -sub.loc[sub["R"] <= 0, "R"].sum())), 3) if len(sub) else None)

    # ---- could an entry-time proxy forecast trend-day? ----
    for lab in FILES:
        frames[lab]["narr_proxy"] = ((frames[lab]["d_slope_align"] > 0).astype(int)
                                     + (frames[lab]["htf_slope_align"] > 0).astype(int)
                                     + (frames[lab]["entry_loc_dev"] > 0.5).astype(int))
    res["narrative_forecastability"] = {}
    for lab in FILES:
        fr = frames[lab]
        td = fr[fr["trend_day"] == 1]["narr_proxy"].mean()
        rd = fr[fr["trend_day"] == 0]["narr_proxy"].mean()
        res["narrative_forecastability"][lab] = dict(
            proxy_trend_day=round(float(td), 3), proxy_range_day=round(float(rd), 3),
            corr_ctx_vs_realized_narr=round(float(fr["ctx_score"].corr(
                (fr["narrative_align"] == 1).astype(int))), 3))

    # ---- does entry-time context add EV within day-type? (narrative vs context) ----
    res["context_within_daytype"] = {}
    for lab in FILES:
        fr = frames[lab]
        grp = (fr.assign(core=pd.cut(fr["core_score"], [-1, 1, 4],
                                     labels=["low(<=1)", "high(>=3)"]))
                 .groupby(["trend_day", "core"])["R"]
                 .agg(["size", "mean"]).round(3))
        res["context_within_daytype"][lab] = grp.reset_index().to_dict("records")

    # ---- does entry-time context add EV within strategy? ----
    res["context_within_strategy"] = {}
    for lab in FILES:
        fr = frames[lab]
        grp = (fr.assign(core=pd.cut(fr["core_score"], [-1, 1, 4],
                                     labels=["low", "high"]))
                 .groupby(["strategy", "core"])["R"].agg(["size", "mean"]).round(3))
        res["context_within_strategy"][lab] = grp.reset_index().to_dict("records")

    # ---- EV-by-context (best/worst buckets consistent across both) ----
    BUCKETABLE = ["entry_loc_dev", "vol_pct", "risk_atr", "dist_opp_atr", "disp_align",
                  "htf_slope_align", "dist_open_atr", "dist_vwap_atr", "day_range_atr",
                  "gap_atr", "open_loc_pd", "fvg_size_atr", "dist_behind_atr", "day_type",
                  "dev_range_atr"]
    pooled = pd.concat([frames["IN"], frames["OOS"]], ignore_index=True)
    for base in BUCKETABLE:
        if base not in pooled:
            continue
        edges = pooled[base].dropna().quantile([0, .25, .5, .75, 1.0]).values
        edges = np.unique(edges)
        if len(edges) < 3:
            continue
        labels = [f"Q{i+1}" for i in range(len(edges) - 1)]
        for lab in ("IN", "OOS"):
            frames[lab][base + "_bucket"] = pd.cut(frames[lab][base], bins=edges,
                                                   labels=labels, include_lowest=True)

    ev = []
    bfeats = [f for f in CATS] + [b + "_bucket" for b in BUCKETABLE]
    for feat in bfeats:
        if feat not in frames["IN"]:
            continue
        tin = ev_table(frames["IN"], feat)
        toos = ev_table(frames["OOS"], feat)
        ti = {r["bucket"]: r for r in tin}
        to = {r["bucket"]: r for r in toos}
        for b in set(ti) & set(to):
            r = dict(feature=feat, bucket=str(b),
                     n_in=ti[b]["n"], avgR_in=ti[b]["avgR"], pf_in=ti[b]["pf"], win_in=ti[b]["win"],
                     n_oos=to[b]["n"], avgR_oos=to[b]["avgR"], pf_oos=to[b]["pf"], win_oos=to[b]["win"])
            r["min_ev"] = round(min(r["avgR_in"], r["avgR_oos"]), 4)
            r["both_pos"] = bool(r["avgR_in"] > 0 and r["avgR_oos"] > 0)
            r["both_neg"] = bool(r["avgR_in"] < 0 and r["avgR_oos"] < 0)
            ev.append(r)
    ev.sort(key=lambda r: -r["min_ev"])
    res["ev_by_context"] = ev
    res["ev_best"] = [r for r in ev if r["both_pos"]][:20]
    res["ev_worst"] = [r for r in ev if r["both_neg"]][-20:][::-1]

    # narrative vs liquidity vs stop-hunt vs mechanics
    res["driver_analysis"] = {
        "narrative_lookahead": {
            "narrative_align_avgR": {lab: ev_table(frames[lab], "narrative_align") for lab in FILES},
            "trend_day_avgR": {lab: ev_table(frames[lab], "trend_day") for lab in FILES},
        },
        "liquidity": {feat: {lab: ev_table(frames[lab], feat)
                             for lab in FILES}
                      for feat in ["fvg_align", "htf_align", "vwap_align", "pd_bias_align"]},
        "stop_hunt": {lab: ev_table(frames[lab], "sweep_align") for lab in FILES},
        "mechanics": {lab: res[lab]["per_strategy"] for lab in FILES},
    }

    with open("/tmp/opencode/agent_S_result.json", "w") as f:
        json.dump(res, f, indent=2, default=str)

    # ---- console summary ----
    print("\n================ CONTINUOUS RANK (both-period consistent) ================")
    print(f"{'feature':18s} {'t_IN':>7} {'t_OOS':>7} {'d_IN':>6} {'d_OOS':>6} "
          f"{'win-IN':>8} {'los-IN':>8} {'win-OOS':>8} {'los-OOS':>8} sign")
    for r in rank:
        i, o = r["IN"], r["OOS"]
        print(f"{r['feat']:18s} {i['t']:>7.2f} {o['t']:>7.2f} {i['d']:>6.2f} {o['d']:>6.2f} "
              f"{i['mean_win']:>8.3f} {i['mean_loss']:>8.3f} {o['mean_win']:>8.3f} {o['mean_loss']:>8.3f} "
              f"{'Y' if r['sign_consistent'] else 'n'}")

    print("\n================ EV BY CONTEXT (top/bottom consistent) ================")
    print(f"{'feature':16s} {'bucket':>10} {'nIN':>4} {'avgR_IN':>8} {'nOOS':>5} {'avgR_OOS':>9}")
    for r in res["ev_best"][:15]:
        print(f"{r['feature']:16s} {r['bucket']:>10} {r['n_in']:>4} {r['avgR_in']:>8.3f} "
              f"{r['n_oos']:>5} {r['avgR_oos']:>9.3f}")
    print("  --- worst ---")
    for r in res["ev_worst"][:15]:
        print(f"{r['feature']:16s} {r['bucket']:>10} {r['n_in']:>4} {r['avgR_in']:>8.3f} "
              f"{r['n_oos']:>5} {r['avgR_oos']:>9.3f}")

    print("\n================ CATEGORICAL (chi2 p) ================")
    for c in crank:
        print(f"{c['feat']:16s} IN p={c['IN_p']:.3f} chi2={c['IN_chi2']:.1f} | "
              f"OOS p={c['OOS_p']:.3f} chi2={c['OOS_chi2']:.1f}")

    print("\n================ PER-STRATEGY SEPARATION (sign-consistent) ================")
    for st in res["per_strategy_separation"]:
        d = res["per_strategy_separation"][st]
        print(f"[{st}]")
        for feat in d["IN"]:
            a = d["IN"].get(feat, {}); b = d["OOS"].get(feat, {})
            print(f"    {feat:16s} IN={a}  OOS={b}")

    print("\n================ BY SIDE / COMPOSITE SCORE ================")
    for lab in FILES:
        print(f"[{lab}] side:", res["by_side"][lab])
        print(f"[{lab}] ctx_score:", res["composite_score_ev"][lab])
        print(f"[{lab}] core_score:", res["core_score_ev"][lab])
        print(f"[{lab}] sess:", ev_table(frames[lab], "sess"))
        print(f"[{lab}] dow:", ev_table(frames[lab], "dow"))
        print(f"[{lab}] narr_forecast:", res["narrative_forecastability"][lab])

    return res


if __name__ == "__main__":
    main()
