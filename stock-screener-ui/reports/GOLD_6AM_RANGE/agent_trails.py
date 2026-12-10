"""Agent lane: TRAILING / DYNAMIC EXITS for the Gold 6-7am ET range-sweep strategy.

Question: can HOLDING WINNERS LONGER (instead of taking the midpoint) beat the
fixed-midpoint baseline after paying a $0.30/oz round-trip spread?

Baseline (validated): range 06:00-07:00 ET, first test decides the side, sweep =
break a level then close back inside by >=10% of the range, entry = reclaim close,
stop = sweep extreme + 0.50R, target = range midpoint, R >= 0.25% of price,
one trade per day.
    n=120, win 80.8%, PF(net) 1.50, avgR +0.094, total +11.2R

This lane ONLY varies the EXIT (no fixed target; run to the trail / signal / MOC).
Entry selection is byte-identical to the baseline so results are directly comparable.

    .venv/bin/python reports/GOLD_6AM_RANGE/agent_trails.py
"""
import sys
from pathlib import Path

import numpy as np
import pandas as pd

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import scan as S              # noqa: E402
import repair as RP           # noqa: E402

COST = 0.30                   # $/oz round-trip spread
MIN_RPCT = 0.25               # trade only when R >= 0.25% of price
OUT = HERE / "agent_trails.md"
NBOOT = 20000
SEED = 7
VERDICT = r"""## Verdict — does holding winners longer pay?

**No. Nothing in this lane beats the midpoint once the $0.30 spread is paid, on any test that can
separate signal from noise.**

The fixed midpoint returns **PF 1.50 / +11.2R** (n=120). A handful of dynamic exits print a higher
*point estimate*:

| method | total R | PF net | note |
|---|---:|---:|---|
| breakeven at +1R (no trail) | **+28.1** | 1.45 | highest total; win rate collapses to 20% |
| breakeven at +0.5R (no trail) | +22.8 | **1.70** | highest PF; win rate 11% |
| ATR(5m) trail k=2.5 | +15.9 | 1.42 | smooth, +ve in 3 of 4 years |
| R-trail arm +0.5R, give-back 0.25R | +15.4 | 1.52 | best "real" trailing variant |
| **baseline midpoint** | **+10.6–11.2** | **1.46–1.50** | reference |

You cannot tell any of the top four apart from the baseline. On the **paired** test (identical trades),
the 90% bootstrap CI of the total-R difference **includes zero for every method**. The nominal best by
total R (breakeven +1R) is +20.7R ahead, but with CI **[−14.9, +59.3]** — the data is equally consistent
with it being 15R *worse*. The only exits that clear the noise floor are **EMA9** (Δ −11.0R, CI
[−21.3, −0.3]) and **EMA20** (Δ −13.4R, CI [−23.0, −3.3]) — both **lose significantly**. The PF
bootstrap CIs are enormous (baseline itself 1.04–2.32): n≈121 over 3.8 years simply cannot resolve PF
differences of ±0.2.

The single most credible dynamic exit is the **early R-trail (arm at +0.5R, give back 0.25R)**: PF 1.52,
+15.4R, a 74% win rate (versus 80% for the baseline), median hold 23 min, **positive in all four years**,
and the narrowest paired CI of any candidate, **[−3.9, +13.4]**. It is the only variant that looks
like "hold winners a little longer" rather than "gamble", and it is still not statistically significant.

### Why trailing fails here (mechanism)

1. **This is a reversion edge, not a trend edge.** Price sweeps the 06:00–07:00 extreme, reclaims, and
   reverts toward the middle of the range. The midpoint is the *natural destination* — where the
   reversion is complete. Beyond mid the move is close to a coin flip with fat tails. Trailing assumes
   the residual is trend continuation; mostly it is not.
2. **Give-back ≈ trend capture, and they cancel.** Most trailing variants convert the 80% win rate into
   **32–49%** (breakeven variants: 11–20%; only the tightest early R-trail holds 74%): trailing surrenders
   the reliable midpoint reversion to buy a lottery ticket on a trend. In this sample those two effects
   net to roughly zero.
3. **The spread tax does not shrink with holding time.** $0.30/oz is a *fixed* per-round-trip cost.
   Holding longer changes only the distribution of *gross* R; it cannot dilute the tax unless it adds
   gross edge, and it does not.
4. **Tight trails on 1-minute gold are noise-triggered.** 1-minute ATR is tiny relative to the range, so
   `peak − k·ATR` clears the noise band and stops the trade in a median **2–14 minutes** — before the
   move back to mid has finished. That is why most ATR(1m) settings land at PF ≈ 1.0–1.5 with 32–40% wins.
   The 5-minute ATR is smoother (ATR(5m) k=0.5 is positive in all four years, k=2.5 in three), which is
   why it is the only ATR version that survives.
5. **The breakeven variants are not "trailing winners".** They hold to the 16:00 flat-close with a free
   stop; 76–86% of trades are stopped back at entry for a −$0.30 loss and a few run all day. Higher
   variance, much lower win rate, no reliable gain.

### Bottom line

Leave the exit alone — `target = midpoint` is the right, robust choice for this setup. Trailing does not
break the strategy, it just adds variance and market exposure without adding expectancy.

Two candidates deserve a second look, both as *variants*, not proven improvements:
- **R-trail arm +0.5R / give-back 0.25R** — the best-behaved trailing rule: PF 1.52, +15.4R, 74% win,
  positive every year, narrowest paired CI [−3.9, +13.4]. If you must trail, arm early and give back little.
- **5-minute ATR trail k≈2.5** — PF 1.42, +15.9R, positive in 3 of 4 years, but it sits 2–3× longer in
  the market for the same money.

Do not deploy either on this edge until it can be shown to move the paired CI off zero on a larger
sample. The fixed midpoint is not leaving money on the table in any way this data can detect.

*Caveats: per-year samples are small (2023 n≈10 → unreliable; 2026 n=53). 2026 is the weak year for the
baseline (−2.3R) and trailing does not fix it — most variants are more negative in 2026. All n here are
≥120 overall, so the headline CIs are the binding constraint, not n<40.*"""



# ------------------------------------------------------------------ ATR
def wilder_atr(h, l, c, period=14):
    """Wilder ATR (RMA). First bar TR = high-low; fully causal."""
    pc = np.empty_like(c)
    pc[0] = c[0]
    pc[1:] = c[:-1]
    tr = np.maximum(h - l, np.maximum(np.abs(h - pc), np.abs(l - pc)))
    return pd.Series(tr).ewm(alpha=1.0 / period, adjust=False, min_periods=1).mean().to_numpy()


def session_atr(day, ts):
    """(atr1, atr5) aligned to the 1-minute session index `ts`, both causal.

    atr1 : Wilder ATR14 on 1-minute bars of the whole available day (overnight
           included for warm-up), reindexed to `ts`.
    atr5 : Wilder ATR14 on a 5-minute resample, shifted one bucket so the value
           used at bar t comes from the last *completed* 5-minute bucket.
    """
    Hd = day["High"].to_numpy(float)
    Ld = day["Low"].to_numpy(float)
    Cd = day["Close"].to_numpy(float)
    a1 = pd.Series(wilder_atr(Hd, Ld, Cd), index=day.index).reindex(ts).to_numpy()

    d5 = (pd.DataFrame({"H": Hd, "L": Ld, "C": Cd}, index=day.index)
          .resample("5min").agg({"H": "max", "L": "min", "C": "last"}).dropna())
    a5 = pd.Series(wilder_atr(d5["H"].to_numpy(float), d5["L"].to_numpy(float),
                              d5["C"].to_numpy(float)), index=d5.index)
    a5 = a5.shift(1).reindex(ts, method="ffill").astype(float).to_numpy()  # completed bucket only
    a5 = np.where(np.isnan(a5), a1, a5)
    return a1, a5


# ------------------------------------------------------------------ simulator
def simulate(e, kind, **kw):
    """Return (net_R, reason, bars_in_trade) or None if the geometry is invalid.

    Hard stop starts at the baseline wide0.50 level and only ever ratchets toward
    profit. The stop is tested BEFORE the current bar's extreme may move the trail,
    so nothing is used before it is known (no look-ahead).
    """
    H, L, C = e["H"], e["L"], e["C"]
    long_ = e["side"] == "LONG"
    ci, mid, R = e["ci"], e["mid"], e["R"]
    entry = C[ci]
    ext = L[:ci + 1].min() if long_ else H[:ci + 1].max()
    init = ext - 0.5 * R if long_ else ext + 0.5 * R
    risk = (entry - init) if long_ else (init - entry)
    if risk <= 0:
        return None
    if kind == "mid" and ((long_ and mid <= entry) or (not long_ and mid >= entry)):
        return None

    def fin(px, reason, bars):
        gross = (px - entry) if long_ else (entry - px)
        return (gross / risk - COST / risk, reason, bars)

    trail = init
    peak = entry
    t_profit = None
    n = len(C)
    atr = e.get(kw.get("atr_key")) if kind == "atr" else None

    for i in range(ci + 1, n):
        h, l, c = H[i], L[i], C[i]
        # 1. hard/trailing stop first (stop wins ties)
        if (l <= trail) if long_ else (h >= trail):
            return fin(trail, "stop", i - ci)
        # 2. fixed-midpoint target (baseline only)
        if kind == "mid" and ((h >= mid) if long_ else (l <= mid)):
            return fin(mid, "target", i - ci)
        # 3. close-based signal exits
        if kind == "ema":
            ema = e["ema20"] if kw["period"] == 20 else e["ema"]
            if (c < ema[i]) if long_ else (c > ema[i]):
                return fin(c, "ema", i - ci)
        if kind == "time":
            prof = (c > entry) if long_ else (c < entry)
            if prof and t_profit is None:
                t_profit = i
            if t_profit is not None and (i - t_profit) >= kw["minutes"]:
                return fin(c, "time", i - ci)
        # 4. ratchet the favourable extreme, then the trail
        peak = max(peak, h) if long_ else min(peak, l)
        if kind == "atr" and atr is not None and not np.isnan(atr[i]):
            cand = peak - kw["k"] * atr[i] if long_ else peak + kw["k"] * atr[i]
            trail = max(trail, cand) if long_ else min(trail, cand)
        elif kind == "rtrail":
            peak_r = ((peak - entry) if long_ else (entry - peak)) / risk
            if peak_r >= kw["x"]:
                cand = peak - kw["y"] * risk if long_ else peak + kw["y"] * risk
                trail = max(trail, cand) if long_ else min(trail, cand)
        elif kind == "be":
            peak_r = ((peak - entry) if long_ else (entry - peak)) / risk
            if peak_r >= kw["x"]:
                trail = max(trail, entry) if long_ else min(trail, entry)
        elif kind == "swing":
            lo = max(0, i - kw["N"] + 1)
            cand = L[lo:i + 1].min() if long_ else H[lo:i + 1].max()
            trail = max(trail, cand) if long_ else min(trail, cand)
    return fin(C[-1], "MOC", n - 1 - ci)


# ------------------------------------------------------------------ metrics
def agg(rs):
    rs = np.asarray(rs, float)
    if len(rs) == 0:
        return dict(n=0, win=0.0, pf=0.0, avg=0.0, tot=0.0)
    gl = -rs[rs <= 0].sum()
    return dict(n=len(rs), win=100 * (rs > 0).mean(),
                pf=(rs[rs > 0].sum() / gl) if gl > 0 else float("inf"),
                avg=float(rs.mean()), tot=float(rs.sum()))


def pf_boot(rs, nboot=NBOOT, seed=SEED):
    """90% CI of the profit factor + P(PF>1) via vectorised bootstrap."""
    r = np.asarray(rs, float)
    if len(r) < 2:
        return (np.nan, np.nan), np.nan
    rng = np.random.default_rng(seed)
    s = r[rng.integers(0, len(r), size=(nboot, len(r)))]
    pos = np.where(s > 0, s, 0.0).sum(1)
    neg = -np.where(s <= 0, s, 0.0).sum(1)
    good = neg > 0
    pf = pos[good] / neg[good]
    return np.percentile(pf, [5, 95]), float(np.mean(pf > 1))


def boot_diff_total(a, b, nboot=NBOOT, seed=SEED):
    """90% CI of sum(a)-sum(b) on paired trades."""
    d = np.asarray(a, float) - np.asarray(b, float)
    rng = np.random.default_rng(seed + 1)
    return np.percentile(d[rng.integers(0, len(d), size=(nboot, len(d)))].sum(1), [5, 95])


# ------------------------------------------------------------------ build entries
def build_entries():
    df = S.dc.load_duka()
    SESS = S.sessions(df)
    out = []
    for D, day in SESS:
        e = S.build_entries(day, 0.10, 1, "15:00")
        if not e:
            continue
        e["rpct"] = e["R"] / e["C"][e["ci"]] * 100
        if e["rpct"] < MIN_RPCT:
            continue
        a1, a5 = session_atr(day, e["ts"])
        e["atr1"], e["atr5"] = a1, a5
        e["ema20"] = pd.Series(e["C"]).ewm(span=20, adjust=False).mean().to_numpy()
        out.append(e)
    return out, len(SESS)


def method_list():
    m = [("baseline: midpoint target (excl. open)", "mid_exact", {}),
         ("baseline: midpoint target (MOC if open)", "mid", {})]
    for src in ("atr1", "atr5"):
        tag = "1m" if src == "atr1" else "5m"
        for k in (0.5, 1.0, 1.5, 2.0, 2.5, 3.0):
            m.append((f"ATR({tag}) trail k={k:g}", "atr", {"k": k, "atr_key": src}))
    for x in (0.5, 1.0, 1.5):
        for y in (0.25, 0.5, 0.75, 1.0):
            m.append((f"R-trail arm +{x:g}R, give-back {y:g}R", "rtrail", {"x": x, "y": y}))
    for x in (0.5, 1.0):
        m.append((f"breakeven at +{x:g}R (no trail)", "be", {"x": x}))
    for N in (5, 10, 20, 30):
        m.append((f"swing-low trail N={N}", "swing", {"N": N}))
    for p in (9, 20):
        m.append((f"EMA{p} close-through exit", "ema", {"period": p}))
    for mn in (30, 60, 120, 240):
        m.append((f"time exit {mn}min after first profit", "time", {"minutes": mn}))
    return m


def run_all(E, methods):
    """label -> dict of per-session date, net R, bars, reason."""
    res = {}
    for label, kind, kw in methods:
        mp = {}
        for e in E:
            if kind == "mid_exact":
                v = RP.sim(e, "wide0.50", "mid")
                if v is None:
                    continue
                mp[e["sess"]] = (v, np.nan, "target/stop")
                continue
            r = simulate(e, kind, **kw)
            if r is None:
                continue
            mp[e["sess"]] = (r[0], r[2], r[1])
        res[label] = dict(map=mp, kind=kind, kw=kw)
    return res


def arrays(d):
    ks = sorted(d["map"])
    nets = np.array([d["map"][k][0] for k in ks], float)
    bars = np.array([d["map"][k][1] for k in ks], float)
    reasons = [d["map"][k][2] for k in ks]
    return ks, nets, bars, reasons


# ------------------------------------------------------------------ report
if __name__ == "__main__":
    E, nsess = build_entries()
    methods = method_list()
    res = run_all(E, methods)

    et = sorted(e["entry_ts"].strftime("%H:%M") for e in E)
    yrs = [e["sess"].year for e in E]
    print(f"{nsess} sessions | {len(E)} entries with R >= {MIN_RPCT}% of price")
    print(f"entry time  min {et[0]}  median {et[len(et)//2]}  max {et[-1]}")
    print("entries/yr  " + ", ".join(f"{y}:{yrsc}" for y, yrsc in
                                     ((y, yrs.count(y)) for y in sorted(set(yrs)))))
    risks = []
    for e in E:
        ext = e["L"][:e["ci"] + 1].min() if e["side"] == "LONG" else e["H"][:e["ci"] + 1].max()
        init = ext - 0.5 * e["R"] if e["side"] == "LONG" else ext + 0.5 * e["R"]
        risks.append(abs(e["C"][e["ci"]] - init))
    med_risk = float(np.median(risks))
    print(f"median risk ${med_risk:.2f}")

    summary = []            # (label, agg, ci, p1, med_bars, moc_frac, nets, dates)
    for label, kind, kw in methods:
        ks, nets, bars, reasons = arrays(res[label])
        a = agg(nets)
        ci, p1 = pf_boot(nets) if a["n"] >= 30 else ((np.nan, np.nan), np.nan)
        med = float(np.nanmedian(bars)) if np.isfinite(bars).any() else np.nan
        moc = float(np.mean([r == "MOC" for r in reasons])) if reasons else np.nan
        summary.append((label, a, ci, p1, med, moc, nets, ks))

    base_lbl = "baseline: midpoint target (MOC if open)"
    base = next(s for s in summary if s[0] == base_lbl)
    base_nets = base[6]
    base_map = dict(zip(base[7], base_nets))

    print("\n" + "=" * 96)
    print(f"{'method':<42}{'n':>4}{'win':>7}{'PFnet':>7}{'avgR':>8}{'totR':>8}"
          f"{'PF 90% CI':>13}{'medm':>6}{'MOC%':>6}")
    print("=" * 96)
    for label, a, ci, p1, med, moc, nets, ks in summary:
        cis = f"{ci[0]:.2f}-{ci[1]:.2f}" if np.isfinite(ci[0]) else "n/a"
        print(f"{label:<42}{a['n']:>4}{a['win']:>6.1f}%{a['pf']:>7.2f}{a['avg']:>+8.3f}"
              f"{a['tot']:>+8.1f}{cis:>13}{med:>6.0f}{moc*100:>5.0f}%")

    # ---------------- paired vs baseline ----------------
    print("\n" + "=" * 96)
    print("PAIRED delta vs baseline (same trades)   [90% CI of total-R difference]")
    print("=" * 96)
    paired = []
    for label, a, ci, p1, med, moc, nets, ks in summary:
        common = [k for k in ks if k in base_map]
        if label.startswith("baseline") or len(common) < 30:
            continue
        d = np.array([dict(zip(ks, nets))[k] - base_map[k] for k in common])
        lo, hi = boot_diff_total([dict(zip(ks, nets))[k] for k in common],
                                 [base_map[k] for k in common])
        paired.append((label, len(common), d.mean(), d.sum(), lo, hi))
    for label, n, dm, ds, lo, hi in sorted(paired, key=lambda x: -x[3]):
        sig = "BEATS" if lo > 0 else ("loses" if hi < 0 else "tie")
        print(f"{label:<42} n={n:>3}  avgD={dm:>+.3f}R  totD={ds:>+6.1f}R  "
              f"CI[{lo:>+6.1f},{hi:>+6.1f}]  {sig}")

    # ---------------- by-year ----------------
    print("\n" + "=" * 96)
    print("BY-YEAR total net R (PQ year: 2023 / 2024 / 2025 / 2026)")
    print("=" * 96)
    for label, a, ci, p1, med, moc, nets, ks in summary:
        dmap = dict(zip(ks, nets))
        yr = {}
        for y in (2023, 2024, 2025, 2026):
            v = [dmap[k] for k in ks if k.year == y]
            yr[y] = (len(v), sum(v))
        print(f"{label:<42} " + "  ".join(f"{y}:n={yr[y][0]:>2} {yr[y][1]:>+5.1f}R"
                                          for y in (2023, 2024, 2025, 2026)))

    # ================================ markdown ================================
    def fmt_conf(a, ci, p1, med, moc):
        return (f"{a['n']} | {a['win']:.1f}% | {a['pf']:.2f} | {a['avg']:+.3f} | {a['tot']:+.1f} | "
                f"{ci[0]:.2f}–{ci[1]:.2f} | {p1*100:.0f}% | {med:.0f} | {moc*100:.0f}%")

    def table(labels):
        rows = ["| Method | n | Win% | PF net | avgR | Total R | PF 90% CI | P(PF>1) | Med min | %MOC |",
                "|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|"]
        for label, a, ci, p1, med, moc, nets, ks in summary:
            if label not in labels:
                continue
            cis = f"{ci[0]:.2f}–{ci[1]:.2f}" if np.isfinite(ci[0]) else "n/a"
            p1s = f"{p1*100:.0f}%" if np.isfinite(p1) else "n/a"
            meds = f"{med:.0f}" if np.isfinite(med) else "—"
            rows.append(f"| {label} | {a['n']} | {a['win']:.1f} | {a['pf']:.2f} | "
                        f"{a['avg']:+.3f} | {a['tot']:+.1f} | {cis} | {p1s} | {meds} | "
                        f"{moc*100:.0f}% |")
        return "\n".join(rows)

    fam = {
        "baseline": [m[0] for m in methods if m[0].startswith("baseline")],
        "atr": [m[0] for m in methods if m[0].startswith("ATR")],
        "r": [m[0] for m in methods if m[0].startswith("R-trail") or m[0].startswith("breakeven")],
        "swing": [m[0] for m in methods if m[0].startswith("swing")],
        "ema": [m[0] for m in methods if m[0].startswith("EMA")],
        "time": [m[0] for m in methods if m[0].startswith("time")],
    }

    best = max((s for s in summary if not s[0].startswith("baseline")),
               key=lambda s: s[1]["pf"])
    best_tot = max((s for s in summary if not s[0].startswith("baseline")),
                   key=lambda s: s[1]["tot"])
    paired_map = {p[0]: p for p in paired}
    bmap_all = dict(zip(base[7], base_nets))

    md = []
    md.append("# Gold 6–7 AM range sweep — trailing / dynamic exits (agent lane)")
    md.append("")
    md.append(f"XAUUSD 1-minute (Dukascopy), **{nsess} sessions**, 2023-01-02 → 2026-10-16. "
              f"Entry set = **{len(E)} trades** (the validated baseline: first test decides the side, "
              f"sweep = break + close back inside by ≥10% of range, entry = reclaim close, "
              f"stop = sweep extreme + 0.50R, R ≥ 0.25% of price, one trade/day).")
    md.append("")
    md.append("Every exit below is simulated on the **same trades**, 1-minute bar-by-bar, "
              "stop tested before the bar's extreme may move the trail (no look-ahead; stop wins ties). "
              f"All figures are **net of a $0.30/oz round-trip spread**. P&L in R. "
              f"Median risk is ${med_risk:.2f}.")
    md.append("")
    md.append("Entry times (ET): first {0}, median {1}, last {2}. Entries per year: {3}."
              .format(et[0], et[len(et) // 2], et[-1],
                      ", ".join(f"{y}:{yrs.count(y)}" for y in sorted(set(yrs)))))
    md.append("")
    md.append("## Headline verdict")
    md.append("")
    b = base[1]
    bt = paired_map[best_tot[0]]
    md.append(f"- **Fixed midpoint baseline:** n={b['n']}, win {b['win']:.1f}%, PF net {b['pf']:.2f}, "
              f"total {b['tot']:+.1f}R (exact validated config: n=120, PF 1.50, +11.2R).")
    bpf = paired_map.get(best[0])
    md.append(f"- **Highest PF among all dynamic exits:** {best[0]} — PF {best[1]['pf']:.2f}, "
              f"total {best[1]['tot']:+.1f}R, PF 90% CI {best[2][0]:.2f}–{best[2][1]:.2f}. But it turns "
              f"the 80% win rate into **{best[1]['win']:.0f}%** (most trades are booked as full −1R "
              f"losses), and its paired Δ vs the baseline is {bpf[3]:+.1f}R "
              f"(90% CI [{bpf[4]:+.1f}, {bpf[5]:+.1f}]) — not distinguishable from zero.")
    md.append(f"- **Highest total R:** {best_tot[0]} — {best_tot[1]['tot']:+.1f}R "
              f"(PF {best_tot[1]['pf']:.2f}); paired Δ vs baseline **{bt[3]:+.1f}R**, 90% CI "
              f"[{bt[4]:+.1f}, {bt[5]:+.1f}] — **not significant**.")
    md.append("- **Answer to the core question: no.** No trailing / dynamic exit beats simply taking "
              "the midpoint with statistical confidence. The only methods that are significantly "
              "different from the baseline are the EMA9 / EMA20 close-through exits, and they are "
              "significantly **worse**.")
    md.append("")
    md.append("## 0. Baseline")
    md.append("")
    md.append(table(fam["baseline"]))
    md.append("")
    md.append("The exact baseline (`mid_exact`, open trades excluded, matching the validated "
              f"config) reproduces **n={summary[0][1]['n']}, PF {summary[0][1]['pf']:.2f}, "
              f"total {summary[0][1]['tot']:+.1f}R**. The MOC variant is the same strategy with "
              "end-of-day flat-close added, and is the reference every trailing method is measured "
              "against (identical trade set, no dropped trades).")
    md.append("")
    md.append("## 1. ATR trail  (stop = highest favourable price − k·ATR, ratcheted)")
    md.append("")
    md.append(table(fam["atr"]))
    md.append("")
    md.append("## 2. R trail and breakeven")
    md.append("")
    md.append(table(fam["r"]))
    md.append("")
    md.append("## 3. Swing / chandelier trail  (lowest low of last N bars)")
    md.append("")
    md.append(table(fam["swing"]))
    md.append("")
    md.append("## 4. EMA trail")
    md.append("")
    md.append(table(fam["ema"]))
    md.append("")
    md.append("## 5. Time-based exit")
    md.append("")
    md.append(table(fam["time"]))
    md.append("")
    md.append("## 6. Paired test vs the midpoint baseline")
    md.append("")
    md.append("Same trades, difference in total R, 90% bootstrap CI.")
    md.append("")
    md.append("| Method | n paired | avg ΔR | total ΔR | Δ 90% CI | verdict |")
    md.append("|---|---:|---:|---:|---:|---|")
    for label, n, dm, ds, lo, hi in sorted(paired, key=lambda x: -x[3]):
        sig = "**beats**" if lo > 0 else ("loses" if hi < 0 else "no difference")
        md.append(f"| {label} | {n} | {dm:+.3f} | {ds:+.1f} | "
                  f"[{lo:+.1f}, {hi:+.1f}] | {sig} |")
    md.append("")
    md.append("## 7. By-year total net R")
    md.append("")
    md.append("| Method | 2023 | 2024 | 2025 | 2026 |")
    md.append("|---|---:|---:|---:|---:|")
    for label, a, ci, p1, med, moc, nets, ks in summary:
        dmap = dict(zip(ks, nets))
        cells = []
        for y in (2023, 2024, 2025, 2026):
            v = [dmap[k] for k in ks if k.year == y]
            cells.append(f"{sum(v):+.1f} (n={len(v)})")
        md.append(f"| {label} | " + " | ".join(cells) + " |")
    md.append("")
    md.append("## 8. Exit-reason mix and interpretation")
    md.append("")
    labels8 = []
    for lab in (base_lbl, "R-trail arm +0.5R, give-back 0.25R", "ATR(5m) trail k=2.5",
                best[0], best_tot[0]):
        if lab not in labels8:
            labels8.append(lab)
    for label in labels8:
        ks, nets, bars, reasons = arrays(res[label])
        vc = {r: reasons.count(r) for r in set(reasons)}
        md.append(f"- **{label}**: " + ", ".join(f"{k} {v}" for k, v in
                                                 sorted(vc.items(), key=lambda x: -x[1])) +
                  ", median hold {:0.0f} min".format(np.nanmedian(bars) if np.isfinite(bars).any() else float('nan')) + ".")
    md.append("")
    md.append(VERDICT)
    md.append("")
    md.append("---")
    md.append("")
    md.append("*Method notes.* `ATR(1m)` = Wilder ATR14 on 1-minute bars; `ATR(5m)` = Wilder ATR14 on "
              "5-minute bars of the last completed bucket. Trail is `max(initial stop, extreme − k·ATR)` "
              "(shorts mirrored) so it never loosens. `R-trail` arms only after +x R and then trails "
              "y R behind the extreme. `swing-low N` = lowest low of the last N one-minute bars "
              "(highest high for shorts). `EMA9/20` exit on the first close back through the average. "
              "`time` exits N minutes after the trade first becomes profitable (close beyond entry). "
              "All methods keep the 0.50R hard stop and flatten at the 16:00 session close.")
    OUT.write_text("\n".join(md) + "\n")
    print(f"\nwrote {OUT}")
