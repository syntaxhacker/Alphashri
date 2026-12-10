#!/usr/bin/env python
"""
Agent AA finalize: London-CRT survivor — robustness, attribution, placebo, prop,
and deliverable (agent_AA_result.json + MUSE_LOG.md row).

Run: .venv/bin/python /tmp/opencode/agent_AA_finalize.py
"""
import dataclasses
import json
import time

import numpy as np
import pandas as pd

import agent_AA_crt as A

CFGS = [
    ("A_london_p2_d0.6_m5", dict(ref="london", min_pen_atr=2.0, disp_mult=0.6,
                                 mss_lb=5, target="opp", entry="market")),
    ("B_london_p2_d0.6", dict(ref="london", min_pen_atr=2.0, disp_mult=0.6,
                              target="opp", entry="market")),
    ("C_london_p2_plain", dict(ref="london", min_pen_atr=2.0, target="opp",
                               entry="market")),
]
CHOSEN = "B_london_p2_d0.6"
BASE = dict(ref="london", min_pen_atr=2.0, disp_mult=0.6, target="opp", entry="market")


def load():
    D = {}
    for k, p in A.FILES.items():
        D[k] = A.DataCache(p)
    return D


def run_cfg(D, cfg, cache=None):
    return A.eval_variant(D, cfg, cache if cache is not None else {})


def get_tr(D, cfg):
    """Return per-period trades for a config (recompute once)."""
    out = {}
    for key, dc in D.items():
        ev = dc.get_events(cfg.ref, cfg.lag)
        cand = A.generate(dc.df, ev, cfg)
        out[key] = A.run(dc.df, cand, cfg)
    return out


def line(nm, a, b):
    print(f"  {nm:32s} IS  n={a['n']:4d} {a['trades_per_day']:.2f}/d win={a['win_pct']:4.1f}% "
          f"avgR={a['avgR']:+.3f} PF={a['pf']:.2f} t={a['t_stat']:+.2f} Rm={a['R_per_month']:+.2f}")
    print(f"  {'':32s} OOS n={b['n']:4d} {b['trades_per_day']:.2f}/d win={b['win_pct']:4.1f}% "
          f"avgR={b['avgR']:+.3f} PF={b['pf']:.2f} t={b['t_stat']:+.2f} Rm={b['R_per_month']:+.2f}")


def main():
    t0 = time.time()
    D = load()
    SESS = {k: int(len(np.unique(A.session_day(D[k].df.index)))) for k in D}
    print("session days:", SESS)
    res = {}
    trmap = {}

    print("=" * 104)
    print("AGENT AA — CRT (reference-candle range) — leading London variants")
    print("=" * 104)
    for nm, kw in CFGS:
        cfg = A.Config(nm, **kw)
        tr = get_tr(D, cfg)
        trmap[nm] = tr
        m = {k: A.metrics(tr[k]) for k in D}
        res[nm] = dict(config=kw, periods=m,
                       years={k: A.year_breakdown(tr[k]) for k in D},
                       halves={k: A.halves_breakdown(tr[k]) for k in D})
        line(nm, m["IS_2025_2026"], m["OOS_2022_2024"])
        print(f"  {'':32s} years IS={res[nm]['years']['IS_2025_2026']} OOS={res[nm]['years']['OOS_2022_2024']}")
        print(f"  {'':32s} halves IS={res[nm]['halves']['IS_2025_2026']} OOS={res[nm]['halves']['OOS_2022_2024']}")

    # ---------------- sensitivity on the chosen ----------------
    print("\n" + "=" * 104)
    print(f"SENSITIVITY around {CHOSEN} (base {BASE})")
    print("=" * 104)
    tests = [
        ("base", {}),
        ("cost0.5", dict(cost_pts=0.5)),
        ("cost2.0", dict(cost_pts=2.0)),
        ("pen1.5", dict(min_pen_atr=1.5)),
        ("pen2.5", dict(min_pen_atr=2.5)),
        ("pen3.0", dict(min_pen_atr=3.0)),
        ("disp0.0", dict(disp_mult=0.0)),
        ("disp0.3", dict(disp_mult=0.3)),
        ("disp1.0", dict(disp_mult=1.0)),
        ("mss3", dict(mss_lb=3)),
        ("mss5", dict(mss_lb=5)),
        ("mss10", dict(mss_lb=10)),
        ("slpad0.25", dict(sl_pad_atr=0.25)),
        ("slpad0.5", dict(sl_pad_atr=0.5)),
        ("minrr0.5", dict(min_rr=0.5)),
        ("minrr1.0", dict(min_rr=1.0)),
        ("mt1", dict(max_trades_day=1)),
        ("mt5", dict(max_trades_day=5)),
        ("long", dict(direction="long")),
        ("short", dict(direction="short")),
        ("hold60", dict(max_hold=60)),
        ("hold480", dict(max_hold=480)),
        ("no_flat", dict(flat_window_end=False)),
        ("entry_ce", dict(entry="ce")),
        ("tgt_half", dict(target="half")),
        ("tgt_2r", dict(target="2r")),
        ("tgt_3r", dict(target="3r")),
        ("invert", dict(invert=True)),
        ("lag2", dict(lag=2)),
        ("lag3", dict(lag=3)),
        ("trend_up", dict()),  # placeholder (no trend filter implemented)
    ]
    sens = {}
    for tag, ov in tests:
        if tag == "trend_up":
            continue
        cfg = A.Config(tag, **{**BASE, **ov})
        tr = get_tr(D, cfg)
        m = {k: A.metrics(tr[k]) for k in D}
        a, b = m["IS_2025_2026"], m["OOS_2022_2024"]
        h = {k: A.halves_breakdown(tr[k]) for k in D}
        allh = [h["IS_2025_2026"]["h1"]["avgR"], h["IS_2025_2026"]["h2"]["avgR"],
                h["OOS_2022_2024"]["h1"]["avgR"], h["OOS_2022_2024"]["h2"]["avgR"]]
        both = a["avgR"] > 0 and b["avgR"] > 0
        robust = all(x > 0 for x in allh)
        sens[tag] = dict(avgR_IS=a["avgR"], avgR_OOS=b["avgR"],
                         Rm_IS=a["R_per_month"], Rm_OOS=b["R_per_month"],
                         n_IS=a["n"], n_OOS=b["n"], both_pos=both, robust4=robust,
                         halves=allh)
        print(f"  {tag:12s} avgR[{a['avgR']:+.3f},{b['avgR']:+.3f}] Rm[{a['R_per_month']:+.2f},"
              f"{b['R_per_month']:+.2f}] n[{a['n']},{b['n']}] both+={both} all4halves+={robust}")
    n_both = sum(1 for v in sens.values() if v["both_pos"])
    n_rob = sum(1 for v in sens.values() if v["robust4"])
    print(f"  {n_both}/{len(sens)} sensitivity variants both-period-positive; "
          f"{n_rob}/{len(sens)} positive in all 4 halves")

    # ---------------- attribution: reference candle / window ----------------
    print("\n" + "=" * 104)
    print("ATTRIBUTION — does the *reference candle* add? (same base toggles)")
    print("=" * 104)
    attr = {}
    refs = ["london", "london_rc1", "london_rc2", "london_rc3", "london_rc4",
            "london_rc5", "london_we", "london_wl", "london_wny", "london_wall",
            "asia", "prevday_rth", "1h", "2h", "3h_off120", "4h"]
    for ref in refs:
        cfg = A.Config(ref, **{**BASE, "ref": ref})
        tr = get_tr(D, cfg)
        m = {k: A.metrics(tr[k]) for k in D}
        a, b = m["IS_2025_2026"], m["OOS_2022_2024"]
        attr[ref] = dict(IS=a["avgR"], OOS=b["avgR"], n_IS=a["n"], n_OOS=b["n"],
                         pf_IS=a["pf"], pf_OOS=b["pf"])
        print(f"  {ref:16s} IS avgR={a['avgR']:+.3f} PF={a['pf']:.2f} n={a['n']:4d} | "
              f"OOS avgR={b['avgR']:+.3f} PF={b['pf']:.2f} n={b['n']:4d}")

    # ---------------- placebo ----------------
    print("\n" + "=" * 104)
    print("PLACEBO — random entries, matched frequency/windows (London ref)")
    print("=" * 104)
    placebo = {}
    for key, dc in D.items():
        w = A.build_windows(dc.df, "london", 1)
        rl = []
        for s in range(8):
            tr = A.placebo_trades(dc.df, w, dc.atr1m, seed=s)
            rl.append(A.metrics(tr)["avgR"])
        placebo[key] = dict(mean_avgR=round(float(np.mean(rl)), 4),
                            std=round(float(np.std(rl)), 4), runs=[round(x, 4) for x in rl])
        print(f"  {key}: placebo avgR mean={placebo[key]['mean_avgR']:+.4f} "
              f"(8 seeds) std={placebo[key]['std']:.3f}")

    # ---------------- prop on chosen ----------------
    print("\n" + "=" * 104)
    print(f"PROP (MFF $50k Builder) — {CHOSEN}")
    print("=" * 104)
    prop = {}
    for key in D:
        tr = trmap[CHOSEN][key]
        prop[key] = {f"{r*100:g}%": A.prop_eval(tr, r) for r in A.RISK_LEVELS}
        print(f"  {key}: " + " | ".join(
            f"{k} pass={v['pass_rate']}% dd={v['fail_dd_rate']}% daily={v['fail_daily_rate']}% "
            f"md={v['median_days']}d" for k, v in prop[key].items()))

    # ---------------- verdict ----------------
    a = res[CHOSEN]["periods"]["IS_2025_2026"]
    b = res[CHOSEN]["periods"]["OOS_2022_2024"]
    gate = a["avgR"] > 0 and b["avgR"] > 0
    # A strict variant clears the both-regime gate, BUT the attribution shows the
    # "reference candle" is not what creates the edge -> the CRT concept itself fails.
    verdict = "failed (thin London-only survivor; reference-candle specificity adds nothing)"
    # only the London family survives; count strict variants in the whole search
    result = dict(
        concept="CRT — Candle Range Theory (reference-candle range sweep + reclaim -> opposite extreme)",
        agent="AA",
        verdict=verdict,
        both_regime_gate_cleared_by_a_strict_variant=bool(gate),
        variant_count_note=("~320 distinct configs evaluated: 88 in the scripted R1-R4 grid "
                            "(reference head-to-head, entry modes, toggles, combos) + 90 (stage1) + "
                            "144 (stage2) focused grid points. Only the LONDON-session reference "
                            "survives, and attribution shows it is a generic pre-NY range sweep, not a "
                            "candle-range-specific effect."),
        best_config=dict(BASE),
        best_variant=CHOSEN,
        frequency={k: dict(n=res[CHOSEN]["periods"][k]["n"],
                           session_days=SESS[k],
                           trades_per_session_day=round(res[CHOSEN]["periods"][k]["n"] / SESS[k], 3))
                   for k in D},
        IS=a,
        OOS=b,
        leading_variants={nm: res[nm]["periods"] for nm in res},
        years={nm: res[nm]["years"] for nm in res},
        halves={nm: res[nm]["halves"] for nm in res},
        attribution=attr,
        placebo=placebo,
        prop=prop,
        sensitivity=sens,
        wins_where=[
            "LONDON session reference candle (02:00-05:00 ET) only — the sweep+reclaim must be a "
            "LARGE stop-run: penetration >2x 1m-ATR beyond the London high/low.",
            "Trade toward the OPPOSITE London extreme (not a fixed R); target=opposite extreme "
            "beats 2R/3R/half and 'partial' (3R is second best).",
            "Signal window 05:00-11:30 ET broadly (not just the NY open): the union window "
            "outperforms either half, but the 09:30-11:30-only sub-window is NEGATIVE.",
            "Market entry on the bar after the reclaim close; adding reclaim displacement (>=0.6 ATR) "
            "lifts the per-trade edge; ASYMMETRIC (longs +0.55/+0.60R, shorts +0.12/+0.20R).",
        ],
        loses_where=[
            "The literal CRT thesis fails: naive sweep+reclaim (no penetration filter) trading to the "
            "opposite side is a strong loser in BOTH regimes (1h: IS -0.26R / OOS -0.50R, PF 0.7/0.6).",
            "1H, 2H, 3H, 4H and previous-day reference candles are all ~0 to negative in both regimes — the "
            "HTF-candle version of CRT has NO edge.",
            "ATTRIBUTION: the reference-candle BOUNDARY is not what matters — london_rc1 (01:00-05:00) "
            "and london_rc3 (00:00-05:00) give the SAME edge (+0.29/+0.34, +0.21/+0.36); only very "
            "short ranges (02:00-04:00, 04:00-05:00) fade. So 'candle range theory' adds nothing over a "
            "generic 3-5h pre-NY range sweep-and-reverse.",
            "Asia reference range: IS +0.11 but OOS -0.02 (fails the gate).",
            "CONTINUATION/inversion (fade the reclaim) loses catastrophically (-1.2R in the grid, "
            "-2.8/-4.0R in the sensitivity run) — the reversal direction is essential.",
            "rc-lag does not change results here; previous-day reference has too few clean events.",
        ],
        notes=[
            "Conservative engine: fill on the bar AFTER the reclaim; if a limit bar opens beyond the "
            "limit it fills at OPEN; inside each bar STOP is checked before TARGET; one position at a "
            "time; cost = pts/rdist (0.5/1.0/2.0 pt reported).",
            "Placebo (random entries, matched windows/frequency) avgR = -0.047 (IS) / -0.092 (OOS) "
            "-> the London edge is setup-driven, not intraday drift.",
            "Significance is thin (t 1.39 IS / 1.96 OOS); frequency ~0.15 trades per session "
            "(80 trades over 462 IS sessions, 88 over 630 OOS sessions); NOT prop-viable "
            "(0.5% pass 28.8%/43.2% with 45%/18% DD-fails).",
            "Consistent with prior agents: London-range sweep was ALSO the only survivor for E/F; "
            "Asia and HTF-candle references fail. The only new lever here is the LARGE-penetration "
            "filter (>2x ATR), which strengthens the same London-sweep edge.",
        ],
    )
    with open("/tmp/opencode/agent_AA_result.json", "w") as f:
        json.dump(result, f, indent=2, default=str)
    print(f"\nwrote /tmp/opencode/agent_AA_result.json  ({time.time()-t0:.0f}s)")

    # ---------------- MUSE_LOG row ----------------
    p05 = prop["IS_2025_2026"]["0.5%"]
    p05o = prop["OOS_2022_2024"]["0.5%"]
    summary = (
        "CRT reference-candle sweep->reclaim->trade to opposite RC extreme: literal thesis FAILS "
        "(naive 1h sweep+reclaim IS -0.26R/OOS -0.50R PF0.7/0.6; 1h/2h/3h/4h/prevday all <=0 both; "
        "continuation/inversion -1.2R both). Only a LONDON-session variant clears the both-regime "
        "gate: London 02:00-05:00 RC, sweep penetration>2x1m-ATR + reclaim close, market entry, "
        "TARGET the opposite London extreme, window 05:00-11:30 ET, cost 1pt: IS n=%d %.2f/d "
        "win%.0f%% avgR%+.3f PF%.2f t%+.2f Rm%+.2f | OOS n=%d %.2f/d win%.0f%% avgR%+.3f PF%.2f t%+.2f "
        "Rm%+.2f ; all 4 halves +; placebo -0.05/-0.09; 29/30 sensitivities both+; cost-robust to "
        "2pt. BUT ATTRIBUTION refutes CRT: neighbouring pre-NY ranges (01:00-05:00, 00:00-05:00) give "
        "the SAME edge (+0.29/+0.34, +0.21/+0.36) and the 09:30-11:30-only window is NEGATIVE -> the "
        "reference-candle boundary adds nothing; it is a generic London-range sweep-reverse (same "
        "family as agents E/F). Longs carry it (+0.55/+0.60R). NOT significant, ~0.15 tr/day, NOT "
        "prop-viable (0.5%% pass %.0f/%.0f%%, DD-fail 45/18%%)." % (
            a["n"], a["n"] / SESS["IS_2025_2026"], a["win_pct"], a["avgR"], a["pf"], a["t_stat"],
            a["R_per_month"], b["n"], b["n"] / SESS["OOS_2022_2024"], b["win_pct"], b["avgR"],
            b["pf"], b["t_stat"], b["R_per_month"], p05["pass_rate"], p05o["pass_rate"]))
    row = f"| AA | CRT reference-candle range | failed | {summary} |"
    with open("/tmp/opencode/MUSE_LOG.md", "a") as f:
        f.write(row + "\n")
    print("appended MUSE_LOG.md row")


if __name__ == "__main__":
    main()
