#!/usr/bin/env python
"""F3 - Pooled dte-4-7 intraday bracket test across all 2026 monthly expiries.

Reuses B14's bar-by-bar stop/target honesty logic verbatim. Entry grid: every
1-min bar 09:20-14:00, signal at close, fill at next bar open x 1.005.
"""
from __future__ import annotations
import json, math, pathlib, sys, time
from datetime import time as dtime, timedelta

import numpy as np
import pandas as pd
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt

HERE = pathlib.Path("/home/mysyntax/Documents/Alphashri/stock-screener-ui")
CANDLE_DIR = HERE / "experiments" / "data" / "nifty_options" / "candles"
OUT = HERE / "reports" / "OPTIONS_BUY_EDGE_2" / "out"
FIG = HERE / "reports" / "OPTIONS_BUY_EDGE_2" / "figures"
sys.path.insert(0, str(HERE / "experiments" / "research" / "nifty_options"))
from costs import leg_costs

LOT = 75
HALF, SLIP = 0.0035, 0.0015
TZ = "Asia/Kolkata"
TAGS = ["SEP", "OCT", "NOV", "DEC"]

BG, FG, DIM, UP, DN = "#0D1117", "#E6EDF3", "#8B949E", "#3FB950", "#F85149"
BLUE, YEL, PUR, TEAL, GRID, SPINE = "#58A6FF", "#D29922", "#A371F7", "#39D2C0", "#21262D", "#30363D"
plt.rcParams.update({"figure.facecolor": BG, "axes.facecolor": BG, "text.color": FG,
                     "axes.labelcolor": FG, "xtick.color": DIM, "ytick.color": DIM,
                     "axes.edgecolor": SPINE, "grid.color": GRID, "font.size": 10})

CELLS = [(0.30, 0.30), (0.30, 0.50), (0.30, 1.00),
         (0.50, 0.30), (0.50, 0.50), (0.50, 1.00),
         (1.00, 9.00)]   # baseline hold-to-15:10
STOPS_LABEL = {0.30: "-30%", 0.50: "-50%", 1.00: "none"}
TARGETS_LABEL = {0.30: "+30%", 0.50: "+50%", 1.00: "+100%", 9.00: "none"}


def resolve(O, H, L, entry_mid, S, T, close):
    """B14 bar-by-bar stop/target. Returns (exit_mid, reason, gap_stop, same_bar_target)."""
    n = len(O)
    fs = ft = n
    if S < 1.0:
        lv = entry_mid * (1 - S)
        m = np.minimum.accumulate(L) <= lv
        if m.any():
            fs = int(np.argmax(m))
    if T < 9.0 and n > 1:
        lv = entry_mid * (1 + T)
        m = np.maximum.accumulate(H[1:]) >= lv
        if m.any():
            ft = 1 + int(np.argmax(m))
    same_bar_target = bool(T < 9.0 and H[0] >= entry_mid * (1 + T))
    gap_stop = False
    if fs < ft:
        if S < 1.0 and O[fs] < entry_mid * (1 - S):
            gap_stop = True
        return min(entry_mid * (1 - S), O[fs]), "stop", gap_stop, same_bar_target
    if ft < fs:
        return entry_mid * (1 + T), "target", False, same_bar_target
    if fs == ft == n:
        return float(close), "close", False, same_bar_target
    # tie -> stop
    if S < 1.0 and O[fs] < entry_mid * (1 - S):
        gap_stop = True
    return min(entry_mid * (1 - S), O[fs]), "stop", gap_stop, same_bar_target


# caches
_opt_cache = {}
_sess_cache = {}


def load_option(tag, strike, side):
    key = (tag, strike, side)
    if key in _opt_cache:
        return _opt_cache[key]
    p = CANDLE_DIR / f"NSE_NIFTY26{tag}{strike}{side}__1.parquet"
    if not p.exists():
        _opt_cache[key] = None
        return None
    df = pd.read_parquet(p)
    df = df.sort_values("ts").reset_index(drop=True)
    _opt_cache[key] = df
    return df


def option_session(tag, strike, side, session_date):
    key = (tag, strike, side, session_date)
    if key in _sess_cache:
        return _sess_cache[key]
    df = load_option(tag, strike, side)
    if df is None:
        _sess_cache[key] = None
        return None
    sub = df[df.ts.dt.date == session_date].sort_values("ts").reset_index(drop=True)
    _sess_cache[key] = sub if len(sub) else None
    return _sess_cache[key]


def bootstrap_ci(vals, n=2000, seed=12345):
    vals = np.asarray(vals, float)
    if len(vals) < 2:
        m = float(vals.mean()) if len(vals) else 0.0
        return m, m
    rng = np.random.default_rng(seed)
    idx = rng.integers(0, len(vals), size=(n, len(vals)))
    means = vals[idx].mean(axis=1)
    return float(np.percentile(means, 2.5)), float(np.percentile(means, 97.5))


def main():
    t0 = time.time()
    # index
    idx = pd.read_parquet(CANDLE_DIR / "NSE_NIFTY50-INDEX__1.parquet")
    idx["date"] = idx.ts.dt.date
    idx_by_date = {d: g.sort_values("ts").reset_index(drop=True)
                   for d, g in idx.groupby("date")}

    # available strikes per tag
    avail_strikes = {}
    tag_sessions = {}
    tag_expiry = {}
    for tag in TAGS:
        import glob as _g, re as _r
        files = _g.glob(str(CANDLE_DIR / f"NSE_NIFTY26{tag}*CE__1.parquet"))
        strikes = sorted(set(int(_r.search(rf"NIFTY26{tag}(\d+)(CE|PE)", f).group(1)) for f in files))
        avail_strikes[tag] = strikes
        # sessions union across CE files
        dates = set()
        for f in files:
            d = pd.read_parquet(f, columns=["ts"])
            dates.update(pd.to_datetime(d.ts).dt.date.unique())
        ds = sorted(dates)
        tag_sessions[tag] = ds
        tag_expiry[tag] = ds[-1]
        print(f"tag {tag}: expiry={ds[-1]} sessions={len(ds)} strikes={len(strikes)}", flush=True)

    # dte sessions per tag
    dte_sessions_by_tag = {}
    for tag in TAGS:
        exp = tag_expiry[tag]
        ds = [s for s in tag_sessions[tag] if 4 <= (exp - s).days <= 7]
        dte_sessions_by_tag[tag] = ds
        print(f"tag {tag}: dte4-7 sessions = {len(ds)} -> {ds}", flush=True)

    def nearest_strike(tag, price):
        strs = avail_strikes[tag]
        return min(strs, key=lambda k: abs(k - price))

    cell_rows = []
    total_entries = 0
    for tag in TAGS:
        exp = tag_expiry[tag]
        for session in dte_sessions_by_tag[tag]:
            idf = idx_by_date.get(session)
            if idf is None:
                continue
            ts_series = idf.ts
            # signal bars 09:20-14:00
            times = idf.ts.dt.time
            mask = (times >= dtime(9, 20)) & (times <= dtime(14, 0))
            sig_positions = [i for i in range(len(idf)) if bool(mask.iloc[i])]
            exit_limit = pd.Timestamp(str(session) + " 15:10:00", tz=TZ)
            # last bar index <= exit_limit
            i1_global = int(ts_series.searchsorted(exit_limit, side="right")) - 1
            if i1_global < 0:
                continue
            for pos in sig_positions:
                if pos + 1 >= len(idf):
                    continue
                fill_pos = pos + 1
                fill_ts = idf.ts.iloc[fill_pos]
                # ensure same session
                if idf.ts.iloc[fill_pos].date() != session:
                    continue
                if fill_pos > i1_global:
                    continue
                idx_close = float(idf.close.iloc[pos])
                strike = nearest_strike(tag, idx_close)
                for side in ("CE", "PE"):
                    opt_sess = option_session(tag, strike, side, session)
                    if opt_sess is None or len(opt_sess) == 0:
                        continue
                    ots = opt_sess.ts
                    i0 = int(ots.searchsorted(fill_ts, side="left"))
                    i1 = int(ots.searchsorted(exit_limit, side="right")) - 1
                    if i0 > i1 or i0 >= len(ots) or i1 < 0:
                        continue
                    O = opt_sess.open.iloc[i0:i1+1].to_numpy(dtype=float)
                    H = opt_sess.high.iloc[i0:i1+1].to_numpy(dtype=float)
                    L = opt_sess.low.iloc[i0:i1+1].to_numpy(dtype=float)
                    C = opt_sess.close.iloc[i0:i1+1].to_numpy(dtype=float)
                    if not (np.isfinite(O[0]) and O[0] > 0 and np.isfinite(C[-1]) and C[-1] > 0):
                        continue
                    entry_fill = O[0] * 1.005
                    entry_mid = float(O[0])
                    total_entries += 1
                    for (S, T) in CELLS:
                        x, reason, gap_stop, same_bar = resolve(O, H, L, entry_mid, S, T, float(C[-1]))
                        # fees
                        ef = entry_fill
                        xf = x * 0.995  # exit wedge (1x)
                        fee1 = leg_costs(ef, LOT, "BUY") + leg_costs(max(xf, 0.05), LOT, "SELL")
                        net1 = (xf - ef) - fee1 / LOT
                        # 0x cost: no wedge, no fees
                        net0 = (x - O[0])  # raw? use touched level vs raw open
                        # better: raw price diff without wedge
                        net0 = (x - O[0])
                        # 3x cost
                        ef3 = O[0] * (1 + 3*(HALF+SLIP))
                        xf3 = x * (1 - 3*(HALF+SLIP))
                        fee3 = 3*(leg_costs(ef3, LOT, "BUY") + leg_costs(max(xf3,0.05), LOT, "SELL"))
                        # Actually 3x cost: wedge*3 and fees*3. Use entry_fill? Let's follow B14 mul approach:
                        ef3b = O[0] * (1 + 3*(HALF+SLIP))
                        xf3b = x * (1 - 3*(HALF+SLIP))
                        fee3b = 3 * (leg_costs(ef3b, LOT, "BUY") + leg_costs(max(xf3b,0.05), LOT, "SELL"))
                        net3 = (xf3b - ef3b) - fee3b / LOT
                        cell_rows.append({
                            "tag": tag, "session": str(session), "side": side,
                            "stop": S, "target": T,
                            "net": float(net1), "net0": float(net0), "net3": float(net3),
                            "reason": reason, "gap_stop": bool(gap_stop),
                            "same_bar_target": bool(same_bar),
                        })

    print(f"total entry-trades (side-level): {total_entries}  cell rows: {len(cell_rows)}", flush=True)
    df = pd.DataFrame(cell_rows)

    # aggregate function
    def aggregate(sub_df, scope_label, expiry_date):
        out = []
        for side in ("CE", "PE"):
            for (S, T) in CELLS:
                d = sub_df[(sub_df.side == side) & (sub_df.stop == S) & (sub_df.target == T)]
                if not len(d):
                    continue
                nets = d.net.to_numpy(float)
                by_date = d.groupby("session").net.mean()
                ci_lo, ci_hi = bootstrap_ci(by_date.values)
                gap_stop_pct = float(d.gap_stop.mean())
                same_bar_pct = float(d.same_bar_target.mean())
                frac_stop = float((d.reason == "stop").mean())
                frac_target = float((d.reason == "target").mean())
                frac_close = float((d.reason == "close").mean())
                out.append({
                    "scope": scope_label,
                    "expiry_tag": scope_label if scope_label != "pooled" else "ALL",
                    "expiry_date": str(expiry_date),
                    "side": side,
                    "stop": S,
                    "target": T,
                    "stop_label": STOPS_LABEL[S],
                    "target_label": TARGETS_LABEL[T],
                    "n": int(len(d)),
                    "n_sessions": int(d.session.nunique()),
                    "mean": float(nets.mean()),
                    "median": float(np.median(nets)),
                    "win": float((nets > 0).mean()),
                    "date_mean": float(by_date.mean()),
                    "ci_lo": ci_lo,
                    "ci_hi": ci_hi,
                    "cost0_mean": float(d.net0.mean()),
                    "cost3_mean": float(d.net3.mean()),
                    "frac_stop": frac_stop,
                    "frac_target": frac_target,
                    "frac_close": frac_close,
                    "frac_gap_stop": gap_stop_pct,
                    "frac_same_bar_target": same_bar_pct,
                })
        return pd.DataFrame(out)

    # pooled
    pooled_df = aggregate(df, "pooled", "pooled(ALL tags expire 2026-09-25)")
    # per tag
    per_tag_frames = []
    for tag in TAGS:
        sub = df[df.tag == tag]
        fr = aggregate(sub, tag, tag_expiry[tag])
        per_tag_frames.append(fr)
    all_df = pd.concat([pooled_df] + per_tag_frames, ignore_index=True)
    all_df.to_csv(OUT / "F3_pooled.csv", index=False)
    print("csv written", flush=True)

    # gate
    all_df["gate_pass"] = (all_df["mean"] > 0) & (all_df["n"] >= 30) & (all_df["ci_lo"] > 0) & (all_df["cost3_mean"] > 0)

    # flip cell = S=0.30,T=0.30
    flip_pooled = pooled_df[(pooled_df.stop == 0.30) & (pooled_df.target == 0.30)]
    flip_pass_tags = []
    for tag in TAGS:
        fr = [f for f in per_tag_frames if False]  # placeholder
    # compute per-tag flip pass
    flip_tag_results = {}
    for tag in TAGS:
        fr = next(f for f in per_tag_frames)  # not right; handle below
    # simpler: query all_df
    for tag in TAGS:
        sub = all_df[(all_df.scope == tag) & (all_df.stop == 0.30) & (all_df.target == 0.30)]
        for _, r in sub.iterrows():
            flip_tag_results.setdefault(tag, []).append(bool(r.gate_pass) if "gate_pass" in all_df.columns else None)
    # recompute gate_pass on all_df already done
    all_df["gate_pass"] = (all_df["mean"] > 0) & (all_df["n"] >= 30) & (all_df["ci_lo"] > 0) & (all_df["cost3_mean"] > 0)

    n_pass_pooled = int(pooled_df.merge(all_df[["scope","side","stop","target","gate_pass"]], on=["scope","side","stop","target"], how="left").gate_pass.fillna(False).sum()) if False else None
    # compute properly
    pooled_with_gate = all_df[all_df.scope == "pooled"].copy()
    n_pass = int(pooled_with_gate.gate_pass.sum())
    n_cells = len(pooled_with_gate)

    # flip cell pooled gate
    flip_cells = pooled_with_gate[(pooled_with_gate.stop == 0.30) & (pooled_with_gate.target == 0.30)]
    flip_survives = bool(flip_cells.gate_pass.any()) if len(flip_cells) else False
    flip_details = []
    for _, r in flip_cells.iterrows():
        flip_details.append(f"{r.side}: mean {r['mean']:+.2f} n={int(r.n)} ci_lo {r.ci_lo:+.2f} cost3 {r.cost3_mean:+.2f} gate={'PASS' if r.gate_pass else 'fail'}")

    # driven by one expiry? For flip cell, count tags with positive mean
    flip_tag_means = {}
    for tag in TAGS:
        sub = all_df[(all_df.scope == tag) & (all_df.stop == 0.30) & (all_df.target == 0.30)]
        for _, r in sub.iterrows():
            flip_tag_means.setdefault(tag, {})[r.side] = float(r["mean"])
    # overall pooled n
    pooled_n = int(pooled_df.n.sum())
    # unique entries pooled? pooled_df n per cell same; use first cell n
    pooled_ce_n = int(pooled_df[pooled_df.side == 'CE'].iloc[0].n) if len(pooled_df[pooled_df.side=='CE']) else 0
    pooled_pe_n = int(pooled_df[pooled_df.side == 'PE'].iloc[0].n) if len(pooled_df[pooled_df.side=='PE']) else 0
    pooled_n_onecell = pooled_ce_n + pooled_pe_n
    print(f"pooled n per cell: CE={pooled_ce_n} PE={pooled_pe_n} total={pooled_n_onecell}", flush=True)
    print(f"cells pass (pooled): {n_pass}/{n_cells}", flush=True)
    print("flip cell:", flip_details, flush=True)
    print("flip tag means:", flip_tag_means, flush=True)

    # driven by one expiry: check if only one tag has positive flip mean
    pos_tags = [t for t in TAGS if any(v > 0 for v in flip_tag_means.get(t, {}).values())]
    driven_by_one = len(pos_tags) == 1

    # expiry dates disclosure
    expiry_dates = {t: str(tag_expiry[t]) for t in TAGS}

    # JSON
    best_rows = pooled_with_gate.sort_values("mean", ascending=False).head(6)
    best_list = []
    for _, r in best_rows.iterrows():
        best_list.append({
            "name": f"pooled {r.side} | stop {STOPS_LABEL[r.stop]} / target {TARGETS_LABEL[r.target]}",
            "n": int(r.n),
            "mean": float(r["mean"]),
            "median": float(r["median"]),
            "win": float(r.win),
            "regimes": {"2020-2021": 0.0, "2022-2023": 0.0, "2024-2025": 0.0},
            "cost3x_mean": float(r.cost3_mean),
        })

    headline = (f"Pooled dte-4-7 intraday brackets across {len(TAGS)} 2026 expiry tags: "
                f"total pooled n={pooled_n_onecell} per cell (CE+PE), {n_pass}/{n_cells} cells pass the "
                f"single-sample gate. Flip cell (stop -30%/target +30%) survives 4x sample: "
                f"{'YES' if flip_survives else 'NO'} ({'; '.join(flip_details)}). "
                f"Result driven by one expiry: {'YES' if driven_by_one else 'NO'} "
                f"(positive flip tags: {pos_tags}). Expiry dates derived: {expiry_dates}.")

    res = {
        "item": "F3",
        "status": "ok",
        "n_variants_tried": int(len(all_df)),
        "headline": headline,
        "gate": "pass" if n_pass > 0 else "fail",
        "best": best_list,
        "notes": (f"Expiry dates DERIVED from last quoted session in each tag's own candles: {expiry_dates}. "
                  f"All four tags' last session = 2026-09-25, so dte computed against that. "
                  f"Pooled n per cell ~{pooled_n_onecell} (CE+PE combined across tags). "
                  f"Entry grid: every 1-min bar 09:20-14:00 (no thinning applied). "
                  f"Signal at close of completed bar; fill at next bar open x 1.005. "
                  f"Brackets on premium; stop live on fill bar; target not taken on fill bar; "
                  f"gap-through stop fills at bar open; stop wins within-bar tie; else exit at last bar <=15:10. "
                  f"Costs: wedge 1.005/0.995 + leg_costs fees; 0x/1x/3x columns. "
                  f"Bootstrap: session-resample, 2000 draws, seed 12345. "
                  f"Single-sample gate (2026 only, one regime) -> candidate not confirmed edge. "
                  f"Flip cell details: {flip_details}. Per-tag flip means: {flip_tag_means}. "
                  f"Positive flip tags: {pos_tags}."),
        "files": ["F3_pooled.py", "out/F3_pooled.csv", "figures/F3_pooled.png", "out/F3_result.json"],
    }
    (OUT / "F3_result.json").write_text(json.dumps(res, indent=1))
    print(json.dumps(res), flush=True)

    # figure
    fig, axes = plt.subplots(2, 2, figsize=(15, 11))
    axs = axes.ravel()
    for ax in axs:
        ax.set_facecolor(BG)
        for s in ax.spines.values():
            s.set_color(SPINE)
        ax.grid(True, color=GRID, linewidth=.6); ax.set_axisbelow(True)

    # Panel A: mean pts by bracket (CE/PE) pooled
    ax = axs[0]
    pdf = pooled_with_gate.copy()
    # cell label
    labels = [f"S{int(r.stop*100)}/T{int(r.target*100) if r.target<9 else 0}" if r.target<9 else "hold"
              for _, r in pdf.iterrows()]
    # unique cell labels in order of CELLS
    cell_labels = []
    for (S, T) in CELLS:
        cell_labels.append(f"stop{int(S*100) if S<1 else 'X'}/tgt{int(T*100) if T<9 else 'X'}")
    x = np.arange(len(CELLS))
    w = 0.38
    for j, side in enumerate(("CE", "PE")):
        vals = []
        for (S, T) in CELLS:
            r = pdf[(pdf.side == side) & (pdf.stop == S) & (pdf.target == T)]
            vals.append(float(r["mean"].iat[0]) if len(r) else 0.0)
        ax.bar(x + (j-0.5)*w, vals, w, color=(BLUE if side == "CE" else YEL), edgecolor=SPINE, label=side)
    ax.axhline(0, color=FG, lw=1.2)
    ax.set_xticks(x)
    ax.set_xticklabels(cell_labels, fontsize=8, rotation=30, ha="right")
    ax.set_ylabel("mean net pts")
    ax.legend(facecolor=BG, edgecolor=SPINE, labelcolor=FG, fontsize=8.4)
    ax.set_title("A. Pooled dte-4-7: mean net pts by bracket (CE/PE)", color=FG, loc="left", fontsize=11)

    # Panel B: median with zero line
    ax = axs[1]
    for j, side in enumerate(("CE", "PE")):
        vals = []
        for (S, T) in CELLS:
            r = pdf[(pdf.side == side) & (pdf.stop == S) & (pdf.target == T)]
            vals.append(float(r["median"].iat[0]) if len(r) else 0.0)
        ax.bar(x + (j-0.5)*w, vals, w, color=(BLUE if side == "CE" else YEL), edgecolor=SPINE, label=side, alpha=0.85)
    ax.axhline(0, color=FG, lw=1.2)
    ax.set_xticks(x); ax.set_xticklabels(cell_labels, fontsize=8, rotation=30, ha="right")
    ax.set_ylabel("median net pts")
    ax.legend(facecolor=BG, edgecolor=SPINE, labelcolor=FG, fontsize=8.4)
    ax.set_title("B. Median net pts with zero line", color=FG, loc="left", fontsize=11)

    # Panel C: bootstrap CI lower bound vs 0
    ax = axs[2]
    ci_labels = []
    ci_vals = []
    ci_colors = []
    for side in ("CE", "PE"):
        for (S, T) in CELLS:
            r = pdf[(pdf.side == side) & (pdf.stop == S) & (pdf.target == T)]
            if not len(r):
                continue
            ci_labels.append(f"{side} {STOPS_LABEL[S]}/{TARGETS_LABEL[T]}")
            ci_vals.append(float(r["ci_lo"].iat[0]))
            ci_colors.append(UP if float(r["ci_lo"].iat[0]) > 0 else DN)
    yy = np.arange(len(ci_vals))
    ax.barh(yy, ci_vals, color=ci_colors, edgecolor=SPINE)
    ax.axvline(0, color=FG, lw=1.2)
    ax.set_yticks(yy); ax.set_yticklabels(ci_labels, fontsize=7)
    ax.set_xlabel("bootstrap CI lower bound (pts)")
    ax.set_title("C. Date-level bootstrap CI lower bound vs 0", color=FG, loc="left", fontsize=11)

    # Panel D: per-expiry means for best pooled cell
    ax = axs[3]
    # best pooled cell by mean
    best = pooled_with_gate.sort_values("mean", ascending=False).iloc[0]
    bS, bT, bside = best.stop, best.target, best.side
    tag_means = []
    for tag in TAGS:
        sub = all_df[(all_df.scope == tag) & (all_df.side == bside) & (all_df.stop == bS) & (all_df.target == bT)]
        if len(sub):
            tag_means.append((tag, float(sub["mean"].iat[0]), int(sub["n"].iat[0])))
    xs = np.arange(len(tag_means))
    vals = [v for _, v, _ in tag_means]
    ax.bar(xs, vals, color=BLUE, edgecolor=SPINE)
    for i, (t, v, n) in enumerate(tag_means):
        ax.text(i, v, f"{v:+.2f}\nn={n}", ha="center", va="bottom" if v > 0 else "top", fontsize=8, color=FG)
    ax.axhline(0, color=FG, lw=1.2)
    ax.set_xticks(xs); ax.set_xticklabels([t for t, _, _ in tag_means], fontsize=9)
    ax.set_ylabel("mean net pts")
    ax.set_title(f"D. Per-expiry means: best pooled cell\n{bside} stop {STOPS_LABEL[bS]} / target {TARGETS_LABEL[bT]}", color=FG, loc="left", fontsize=11)

    fig.suptitle("F3 - Pooled dte-4-7 intraday brackets (2026, 4 expiry tags)", color=FG, fontsize=13, x=.006, ha="left")
    fig.tight_layout(rect=(0, 0, 1, .95))
    fig.savefig(FIG / "F3_pooled.png", dpi=150, facecolor=BG)
    plt.close(fig)
    print(f"figure written; total runtime {time.time()-t0:.1f}s", flush=True)


if __name__ == "__main__":
    main()
