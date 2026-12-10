"""W7-01: day-shape descriptive hypotheses H1/H2/H7/H8/H10 (wave W7, quant analyst).

DESCRIPTIVE / STATISTICAL ONLY. No engine, no costs, no P&L, no trading.
Tests day-shape regularities suggested by the 9-session deep-dive (W605) on the
FULL sample (IS + OOS + OOS2 pooled) and per regime, each with effect size and a
permutation test (>=10,000 shuffles).

Session VWAP: cumulative mean of typical price (H+L+C)/3 from 09:15 (equal-weight
time proxy). Stated explicitly because index volume is 0 outside 2025-07+, so a
time-weighted proxy is the correct choice here.

Definitions (auditable):
- Bars: 5-min NSE 09:15->~15:25/15:30 IST. Days kept iff n_bars >= 60 and range > 0.
- diff[i] = close[i] - session_vwap[i]; cross counted when diff[i]*diff[i-1] < 0.
- H1: groups crosses>=8 ("many") vs <=3 ("few"). Outcome d = |C_last - VWAP_last| /
  day_range. Effect = mean(d|few) - mean(d|many) (positive => magnet holds).
- H2: conditioned days = all first-hour bars (ts <= 10:15, 13 bars) strictly on one
  side of session VWAP. Hit = last-bar close on same side. Claim: hit rate > 0.60.
  Permutation null = independence of FH side and close side (shuffle close-side
  labels among conditioned days, preserve marginals). Also exact binomial vs 0.6.
- H7: E = trading day on expiry weekday (Thu before 2025-09-01, Tue from;
  NSE FAOP/68747; causal, known pre-open). N = other trading days.
  Outcome pm_share = range(bars with ts >= 13:00) / day_range.
  Effect = mean(pm_share|E) - mean(pm_share|N).
- H8: vix_open = INDIA VIX 09:15-bar close for the date (causal: known just after
  the open). Hi = top decile, Lo = bottom decile of the POOLED vix_open
  distribution (single global cutoff pair). Two outcomes: (a) range_pct =
  100*range/open; (b) cross density = crosses / (range/100). Effects = mean
  differences Hi - Lo (range_pct) and Lo - Hi framing reported as Hi-minus-Lo.
- H10: groups fh_share = FH_range/day_range >= 0.6 vs < 0.6. Outcome near-extreme
  = min(loc,1-loc) <= 0.20 where loc = (C-low)/(high-low). Effect = P(near|high)
  - P(near|low).
- Permutation: two-sided label shuffle for mean/proportion differences
  (p = (1+#|d_perm|>=|d_obs|)/(1+B)); one-sided for H2 (p = (1+#match>=obs)/(1+B)).
  B = 10,000, seed 7. Multiple comparison: 6 tests (H8 has a+b) -> Bonferroni bar
  0.05/6 = 0.00833.
"""
import json
import pickle
from pathlib import Path

import numpy as np
import pandas as pd
from scipy import stats

IN = Path("/tmp/opencode_in")
SEED = 7
B = 10_000
N_BARS_MIN = 60
BONF_BAR = 0.05 / 6
EXPIRY_CUTOFF = pd.Timestamp("2025-09-01").date()

rng = np.random.default_rng(SEED)

FILES = {
    "IS": IN / "nifty_5m_IS.pkl",
    "OOS": IN / "nifty_5m_OOS.pkl",
    "OOS2": IN / "nifty_5m_OOS2.pkl",
}
VIX_FILE = IN / "india_vix_5m.pkl"


def load_bars(path):
    df = pickle.load(open(path, "rb"))
    df = df.copy()
    df.index = pd.DatetimeIndex(df.index).tz_convert("Asia/Kolkata")
    return df


def day_features(df):
    """One row per calendar date."""
    idx = df.index
    day = idx.normalize()
    rows = []
    for d, g in df.groupby(day):
        g = g.sort_index()
        times = g.index.time
        tp = (g["high"] + g["low"] + g["close"]) / 3.0
        vwap = tp.expanding().mean()
        diff = g["close"] - vwap
        s = np.sign(diff.values)
        crosses = int(np.sum(s[1:] * s[:-1] < 0))
        hi, lo = float(g["high"].max()), float(g["low"].min())
        drange = hi - lo
        last_c = float(g["close"].iloc[-1])
        last_v = float(vwap.iloc[-1])
        loc = (last_c - lo) / drange if drange > 0 else np.nan
        fh = g[[t <= pd.Timestamp("10:15").time() for t in times]]
        fh_r = float(fh["high"].max() - fh["low"].min()) if len(fh) else np.nan
        fh_s = np.sign(diff.loc[fh.index].values) if len(fh) else np.array([])
        fh_side = 0
        if len(fh_s) and np.all(fh_s > 0):
            fh_side = 1
        elif len(fh_s) and np.all(fh_s < 0):
            fh_side = -1
        pm = g[[t >= pd.Timestamp("13:00").time() for t in times]]
        pm_r = float(pm["high"].max() - pm["low"].min()) if len(pm) else np.nan
        rows.append(
            dict(
                date=pd.Timestamp(d).date(),
                n_bars=len(g),
                open=float(g["open"].iloc[0]),
                close=last_c,
                high=hi,
                low=lo,
                day_range=drange,
                vwap_close=last_v,
                dist_pts=abs(last_c - last_v),
                crosses=crosses,
                fh_range=fh_r,
                fh_side=fh_side,
                close_side=int(np.sign(diff.iloc[-1])),
                pm_range=pm_r,
                close_loc=loc,
            )
        )
    out = pd.DataFrame(rows).sort_values("date").reset_index(drop=True)
    return out


def perm_diff(a, b, B=B, seed=SEED):
    """Two-sided permutation p for difference of means. Returns (obs, p)."""
    a = np.asarray(a, float)
    b = np.asarray(b, float)
    obs = float(np.mean(a) - np.mean(b))
    pool = np.concatenate([a, b])
    na = len(a)
    r = np.random.default_rng(seed)
    ge = 0
    for _ in range(B):
        r.shuffle(pool)
        d = float(np.mean(pool[:na]) - np.mean(pool[na:]))
        if abs(d) >= abs(obs):
            ge += 1
    return obs, (1 + ge) / (1 + B)


def cohens_d(a, b):
    a = np.asarray(a, float)
    b = np.asarray(b, float)
    n1, n2 = len(a), len(b)
    v1, v2 = np.var(a, ddof=1), np.var(b, ddof=1)
    sp = np.sqrt(((n1 - 1) * v1 + (n2 - 1) * v2) / max(n1 + n2 - 2, 1))
    return float((np.mean(a) - np.mean(b)) / sp) if sp > 0 else 0.0


def per_regime(df, col_a_mask_fn, col_b_mask_fn, val_col, stat_fn):
    """Apply stat_fn(a_vals, b_vals) per regime; returns dict."""
    res = {}
    for reg in ["IS", "OOS", "OOS2"]:
        sub = df[df["regime"] == reg]
        a = sub.loc[col_a_mask_fn(sub), val_col].values
        b = sub.loc[col_b_mask_fn(sub), val_col].values
        res[reg] = stat_fn(a, b, len(sub))
    return res


def main():
    frames = []
    for reg, f in FILES.items():
        d = day_features(load_bars(f))
        d["regime"] = reg
        frames.append(d)
    days = pd.concat(frames, ignore_index=True).sort_values("date").reset_index(drop=True)

    # derived
    days["dist_frac"] = days["dist_pts"] / days["day_range"]
    days["fh_share"] = days["fh_range"] / days["day_range"]
    days["pm_share"] = days["pm_range"] / days["day_range"]
    days["near_extreme"] = (np.minimum(days["close_loc"], 1 - days["close_loc"]) <= 0.20).astype(float)
    days["range_pct"] = 100 * days["day_range"] / days["open"]
    days["x_per_100"] = days["crosses"] / (days["day_range"] / 100.0)
    days["dow"] = pd.to_datetime(days["date"]).dt.dayofweek
    days["is_expiry"] = [
        (wd == (3 if d < EXPIRY_CUTOFF else 1))
        for d, wd in zip(days["date"], days["dow"])
    ]

    # VIX open: 09:15-bar close per date (fallback: first bar of day)
    vix = load_bars(VIX_FILE)
    vix["day"] = vix.index.normalize()
    vix["tm"] = vix.index.time
    t915 = pd.Timestamp("09:15").time()
    first = vix.groupby("day").first().reset_index()
    at915 = vix[vix["tm"] == t915].copy()
    vmap = {pd.Timestamp(r["day"]).date(): float(r["close"]) for _, r in at915.iterrows()}
    fmap = {pd.Timestamp(r["day"]).date(): float(r["close"]) for _, r in first.iterrows()}
    days["vix_open"] = [vmap.get(d, fmap.get(d, np.nan)) for d in days["date"]]

    n_raw = len(days)
    days = days[(days["n_bars"] >= N_BARS_MIN) & (days["day_range"] > 0)].reset_index(drop=True)
    n_kept = len(days)

    vix_ok = days["vix_open"].notna()
    lo_cut, hi_cut = days.loc[vix_ok, "vix_open"].quantile([0.10, 0.90])
    days["vix_grp"] = "mid"
    days.loc[vix_ok & (days["vix_open"] <= lo_cut), "vix_grp"] = "lo"
    days.loc[vix_ok & (days["vix_open"] >= hi_cut), "vix_grp"] = "hi"

    print(f"days raw={n_raw} kept(>=60 bars, range>0)={n_kept}")
    print(f"VIX pooled decile cutoffs: lo<={lo_cut:.2f} hi>={hi_cut:.2f}; "
          f"hi n={int((days['vix_grp']=='hi').sum())} lo n={int((days['vix_grp']=='lo').sum())} "
          f"missing={(int((~vix_ok).sum()))}")
    print(days.groupby("regime").size().to_dict())
    print("hi/lo per regime:", days[days["vix_grp"].isin(["hi", "lo"])].groupby(["regime", "vix_grp"]).size().to_dict())

    hyps = []

    # ---------------- H1 ----------------
    ma = days["crosses"] >= 8
    mb = days["crosses"] <= 3
    A, Bc = days.loc[mb, "dist_frac"].values, days.loc[ma, "dist_frac"].values
    obs, p = perm_diff(A, Bc)
    reg_rows = {}
    for reg in ["IS", "OOS", "OOS2"]:
        s = days[days["regime"] == reg]
        a = s.loc[s["crosses"] <= 3, "dist_frac"].values
        b = s.loc[s["crosses"] >= 8, "dist_frac"].values
        o, pp = perm_diff(a, b)
        reg_rows[reg] = dict(n_few=int(len(a)), n_many=int(len(b)),
                             mean_few=round(float(np.mean(a)), 4), mean_many=round(float(np.mean(b)), 4),
                             diff=round(o, 4), p_perm=round(pp, 5))
    hyps.append(dict(
        id="H1", statement="Days with >=8 session-VWAP crosses have smaller |close-VWAP_close| than days with <=3 crosses.",
        n=dict(n_many=int(ma.sum()), n_few=int((~ma & mb).sum()),
               mean_many=round(float(np.mean(Bc)), 4), mean_few=round(float(np.mean(A)), 4)),
        effect_size=dict(diff_few_minus_many=round(obs, 4), cohens_d=round(cohens_d(A, Bc), 3),
                         metric="mean(|C-VWAP|/day_range) few(<=3) minus many(>=8)"),
        p_perm=round(p, 5), per_regime=reg_rows,
        supported=bool(p < BONF_BAR and all(r["diff"] > 0 for r in reg_rows.values())),
        notes="Time-proxy session VWAP (cummean typical). Normalised by day range for cross-era comparability."))

    # ---------------- H2 ----------------
    cond = days[days["fh_side"] != 0].copy()
    cond["match"] = (cond["fh_side"] == cond["close_side"]).astype(float)
    hr = float(cond["match"].mean())
    n2 = len(cond)
    # permutation: shuffle close_side among conditioned, recompute match rate (one-sided)
    cs = cond["close_side"].values
    fs = cond["fh_side"].values
    r2 = np.random.default_rng(SEED + 1)
    ge = 0
    for _ in range(B):
        sh = cs.copy()
        r2.shuffle(sh)
        if float(np.mean(fs == sh)) >= hr:
            ge += 1
    p2 = (1 + ge) / (1 + B)
    exp_indep = float(np.mean(fs == 1) * np.mean(cs == 1) + np.mean(fs == -1) * np.mean(cs == -1))
    binom_p = float(stats.binomtest(int(cond["match"].sum()), n2, 0.6, alternative="greater").pvalue)
    reg2 = {}
    for reg in ["IS", "OOS", "OOS2"]:
        s = cond[cond["regime"] == reg]
        reg2[reg] = dict(n=int(len(s)), hit_rate=round(float(s["match"].mean()), 4) if len(s) else None)
    hyps.append(dict(
        id="H2", statement="Price holding one side of session VWAP the whole first hour (ts<=10:15) closes on that side >60% of days.",
        n=dict(n_conditioned=n2, n_total=n_kept, frac_conditioned=round(n2 / n_kept, 3)),
        effect_size=dict(hit_rate=round(hr, 4), minus_060=round(hr - 0.60, 4),
                         expected_under_independence=round(exp_indep, 4)),
        p_perm=round(p2, 5), p_binomial_vs_060=round(binom_p, 5), per_regime=reg2,
        supported=bool(hr > 0.60 and p2 < BONF_BAR and all(v["hit_rate"] > 0.60 for v in reg2.values())),
        notes="Exact-0 diffs treated as side break (none observed at FH granularity in practice). close_side uses last-bar sign."))

    # ---------------- H7 ----------------
    E = days[days["is_expiry"]]
    N = days[~days["is_expiry"]]
    obs7, p7 = perm_diff(E["pm_share"].values, N["pm_share"].values)
    reg7 = {}
    for reg in ["IS", "OOS", "OOS2"]:
        s = days[days["regime"] == reg]
        e = s.loc[s["is_expiry"], "pm_share"].values
        n_ = s.loc[~s["is_expiry"], "pm_share"].values
        o, pp = perm_diff(e, n_)
        reg7[reg] = dict(n_E=int(len(e)), n_N=int(len(n_)), mean_E=round(float(np.mean(e)), 4),
                         mean_N=round(float(np.mean(n_)), 4), diff=round(o, 4), p_perm=round(pp, 5))
    hyps.append(dict(
        id="H7", statement="Expiry (Thu pre-Sep-2025, Tue after; weekday known pre-open) days put a larger share of range in ts>=13:00 window than non-expiry trading days.",
        n=dict(n_E=int(len(E)), n_N=int(len(N)), mean_E=round(float(E['pm_share'].mean()), 4),
               mean_N=round(float(N['pm_share'].mean()), 4)),
        effect_size=dict(diff_E_minus_N=round(obs7, 4), cohens_d=round(cohens_d(E['pm_share'].values, N['pm_share'].values), 3),
                         metric="mean(range(ts>=13:00)/day_range) E minus N"),
        p_perm=round(p7, 5), per_regime=reg7,
        supported=bool(p7 < BONF_BAR and obs7 > 0 and all(r["diff"] > 0 for r in reg7.values())),
        notes="Only trading days exist in sample; weekday holidays simply absent. Window range = max high - min low over bars >=13:00."))

    # ---------------- H8 ----------------
    dd = days[days["vix_grp"].isin(["hi", "lo"])].copy()
    Hi = dd[dd["vix_grp"] == "hi"]
    Lo = dd[dd["vix_grp"] == "lo"]
    obs8a, p8a = perm_diff(Hi["range_pct"].values, Lo["range_pct"].values)
    obs8b, p8b = perm_diff(Hi["x_per_100"].values, Lo["x_per_100"].values)
    r8a, r8b = {}, {}
    for reg in ["IS", "OOS", "OOS2"]:
        s = dd[dd["regime"] == reg]
        h, l = s[s["vix_grp"] == "hi"], s[s["vix_grp"] == "lo"]
        oa, pa = perm_diff(h["range_pct"].values, l["range_pct"].values)
        ob, pb = perm_diff(h["x_per_100"].values, l["x_per_100"].values)
        r8a[reg] = dict(n_hi=int(len(h)), n_lo=int(len(l)), mean_hi=round(float(h["range_pct"].mean()), 3),
                        mean_lo=round(float(l["range_pct"].mean()), 3), diff=round(oa, 4), p_perm=round(pa, 5))
        r8b[reg] = dict(n_hi=int(len(h)), n_lo=int(len(l)), mean_hi=round(float(h["x_per_100"].mean()), 3),
                        mean_lo=round(float(l["x_per_100"].mean()), 3), diff=round(ob, 4), p_perm=round(pb, 5))
    for sub, oid, stmt, o_, p_, rr, metric, direction_ok in [
        ("H8a", "H8a", "High-VIX-open (pooled top decile) days have larger day ranges (100*range/open).",
         obs8a, p8a, r8a, "mean range_pct hi-minus-lo", obs8a > 0),
        ("H8b", "H8b", "High-VIX-open days have fewer VWAP crosses per 100pts (crosses/(range/100)).",
         obs8b, p8b, r8b, "mean x_per_100 hi-minus-lo (expect NEGATIVE)", obs8b < 0),
    ]:
        hvals = Hi["range_pct"].values if sub == "H8a" else Hi["x_per_100"].values
        lvals = Lo["range_pct"].values if sub == "H8a" else Lo["x_per_100"].values
        hyps.append(dict(
            id=oid, statement=stmt,
            n=dict(n_hi=int(len(Hi)), n_lo=int(len(Lo)),
                   mean_hi=round(float(np.mean(hvals)), 4), mean_lo=round(float(np.mean(lvals)), 4),
                   vix_lo_cut=round(float(lo_cut), 2), vix_hi_cut=round(float(hi_cut), 2)),
            effect_size=dict(diff_hi_minus_lo=round(o_, 4), cohens_d=round(cohens_d(hvals, lvals), 3),
                             ratio_hi_lo=round(float(np.mean(hvals) / np.mean(lvals)), 3), metric=metric),
            p_perm=round(p_, 5), per_regime=rr,
            supported=bool(p_ < BONF_BAR and direction_ok and
                           all((r["diff"] > 0) == (sub == "H8a") for r in rr.values())),
            notes="VIX open = 09:15-bar close (first bar fallback); pooled deciles; days w/o VIX (post-2026-09-25 IS tail) excluded."))

    # ---------------- H10 ----------------
    gh = days["fh_share"] >= 0.6
    A10 = days.loc[gh, "near_extreme"].values
    B10 = days.loc[~gh, "near_extreme"].values
    obs10, p10 = perm_diff(A10, B10)
    reg10 = {}
    for reg in ["IS", "OOS", "OOS2"]:
        s = days[days["regime"] == reg]
        a = s.loc[s["fh_share"] >= 0.6, "near_extreme"].values
        b = s.loc[s["fh_share"] < 0.6, "near_extreme"].values
        o, pp = perm_diff(a, b)
        reg10[reg] = dict(n_high=int(len(a)), n_low=int(len(b)),
                          p_near_high=round(float(np.mean(a)), 4) if len(a) else None,
                          p_near_low=round(float(np.mean(b)), 4),
                          diff=round(o, 4), p_perm=round(pp, 5))
    hyps.append(dict(
        id="H10", statement="Days with first-hour range >=60% of full-day range close near the day extreme (outer 20%); days below close mid-range.",
        n=dict(n_high=int(gh.sum()), n_low=int((~gh).sum()),
               p_near_high=round(float(np.mean(A10)), 4), p_near_low=round(float(np.mean(B10)), 4)),
        effect_size=dict(diff_p_near=round(obs10, 4),
                         risk_ratio=round(float(np.mean(A10) / np.mean(B10)), 3),
                         metric="P(near extreme | fh_share>=0.6) minus P(near | <0.6); near = min(loc,1-loc)<=0.20"),
        p_perm=round(p10, 5), per_regime=reg10,
        supported=bool(p10 < BONF_BAR and obs10 > 0 and all(r["diff"] > 0 for r in reg10.values())),
        notes="FH window ts<=10:15 (13 five-min bars). Full-day range uses session high-low."))

    clearing = [h["id"] for h in hyps
                if (h.get("p_perm", 1) < BONF_BAR if h["id"] != "H2" else True)]
    # H2's headline test is one-sided perm vs independence + binomial; include if both pass
    h2 = next(h for h in hyps if h["id"] == "H2")
    h2_clear = bool(h2["p_perm"] < BONF_BAR and h2["p_binomial_vs_060"] < BONF_BAR)
    clearing = [h["id"] for h in hyps if h["p_perm"] < BONF_BAR and h["id"] != "H2"] + (["H2"] if h2_clear else [])

    # direction check per hypothesis (True = pooled effect has hypothesised sign)
    right_sign = {
        "H1": hyps[0]["effect_size"]["diff_few_minus_many"] > 0,
        "H2": True,  # handled separately (fixed 60% bar)
        "H7": hyps[2]["effect_size"]["diff_E_minus_N"] > 0,
        "H8a": hyps[3]["effect_size"]["diff_hi_minus_lo"] > 0,
        "H8b": hyps[4]["effect_size"]["diff_hi_minus_lo"] < 0,
        "H10": hyps[5]["effect_size"]["diff_p_near"] > 0,
    }
    verdict_bits = []
    for h in hyps:
        if h["supported"]:
            s = "SUPPORTED"
        elif h["p_perm"] < BONF_BAR and not right_sign[h["id"]]:
            s = "REVERSED(p<bar,wrong sign)"
        elif h["p_perm"] < 0.05 and right_sign[h["id"]]:
            s = "nominal-only"
        elif h["p_perm"] < 0.05 and not right_sign[h["id"]]:
            s = "reversed-nominal"
        else:
            s = "REJECTED"
        verdict_bits.append(f"{h['id']}:{s}(p={h['p_perm']})")
    verdict = ("MIXED: " + ", ".join(verdict_bits)) if any(h["supported"] for h in hyps) else ("ALL REJECTED: " + ", ".join(verdict_bits))

    result = dict(
        concept="W7-01 day-shape descriptive hypotheses H1/H2/H7/H8/H10 (no engine, no P&L)",
        verdict=verdict,
        hypotheses=hyps,
        bonferroni_bar=round(BONF_BAR, 5),
        n_days=dict(raw=n_raw, kept=n_kept,
                    per_regime={r: int((days["regime"] == r).sum()) for r in ["IS", "OOS", "OOS2"]}),
        summary="; ".join(
            f"{h['id']} eff={list(h['effect_size'].values())[0]} p={h['p_perm']} "
            f"reg={','.join(f'{k}:{v.get('diff', v.get('hit_rate'))}' for k, v in h['per_regime'].items())} "
            f"{'SUPP' if h['supported'] else 'no'}" for h in hyps),
        notes=("Session VWAP = cummean typical (H+L+C)/3 from 09:15 (time-weighted proxy; index volume=0 "
               "outside 2025-07+). 6 tests (H8a/H8b) -> Bonferroni 0.05/6=0.00833. B=10000 shuffles seed 7. "
               "HOLDOUT never touched. Clearing Bonferroni: " + (", ".join(clearing) if clearing else "none") + "."),
    )
    with open(IN / "agent_W701_result.json", "w") as f:
        json.dump(result, f, indent=2)
    for h in hyps:
        print(h["id"], "| eff", h["effect_size"], "| p_perm", h["p_perm"], "| supported", h["supported"])
        for k, v in h["per_regime"].items():
            print("   ", k, v)
    print("CLEARING:", clearing)


if __name__ == "__main__":
    main()
