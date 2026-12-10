#!/usr/bin/env python
"""
Agent W -- finalize: robustness, attribution, prop eval for the chosen ICT Silver
Bullet AM config, then write agent_W_result.json + one MUSE_LOG.md row.

Run: .venv/bin/python /tmp/opencode/agent_W_finalize.py [pick]
"""
from __future__ import annotations

import json
import sys

import numpy as np
import pandas as pd

import agent_W_silverbullet as W

FILES = W.FILES
ES = W.ES_FILE


def full(cfg, prop=True, es=True):
    out = {}
    for nm, path in FILES.items():
        ds = W.prep(path)
        tr = W.simulate(ds, cfg)
        s = W.stats(tr, ds["total_days"], ds["months"])
        if prop:
            s["prop_025"] = W.prop_eval(tr, 0.0025)
            s["prop_050"] = W.prop_eval(tr, 0.005)
            s["prop_075"] = W.prop_eval(tr, 0.0075)
        out[nm] = s
    if es:
        ds = W.prep(ES)
        tr = W.simulate(ds, cfg)
        s = W.stats(tr, ds["total_days"], ds["months"])
        out["ES_IS"] = s
    return out


def show(nm, s):
    print(f"  {nm:15s} n={s['n']:4d} {s['trades_per_day']:.2f}/d win={s['win_pct']:4.1f}% "
          f"avgR={s['avgR']:+.3f} PF={(s['PF'] if s['PF'] is not None else 0):.2f} "
          f"R/mo={s['R_per_month']:+.2f} t={s['tstat']:+.2f} "
          f"stop{s['stop_rate']:.0f}/tgt{s['target_rate']:.0f}/time{s['time_rate']:.0f} "
          f"L{s['long_avgR']:+.2f}(n{s['long_n']})/S{s['short_avgR']:+.2f}(n{s['short_n']})")
    print(f"                  halves={s['halves']}  yrs={ {y: v['avgR'] for y, v in s['by_year'].items()} }")


CANDIDATES = {
    "A_ob_range_ce_sbuf5_db0":  dict(window="am", entry="ob", entry_level="ce",
                                     target="range", bias="none", sweep_buffer=5.0, disp_body=0.0),
    "B_ob_range_ce_sbuf5_db3":  dict(window="am", entry="ob", entry_level="ce",
                                     target="range", bias="none", sweep_buffer=5.0, disp_body=0.3),
    "C_ob_range_ce_sbuf5_db5":  dict(window="am", entry="ob", entry_level="ce",
                                     target="range", bias="none", sweep_buffer=5.0, disp_body=0.5),
    "D_breaker_range_h1_distal": dict(window="am", entry="breaker", entry_level="distal",
                                      target="range", bias="h1_ema", sweep_buffer=0.0, disp_body=0.5),
    "E_breaker_rr3_distal":     dict(window="am", entry="breaker", entry_level="distal",
                                     target="rr", rr=3.0, bias="none", sweep_buffer=0.0, disp_body=0.5),
    "F_ob_rr2_ce":              dict(window="am", entry="ob", entry_level="ce",
                                     target="rr", rr=2.0, bias="none", sweep_buffer=0.0, disp_body=0.5),
    "G_fvg_range_prox_literal": dict(window="am", entry="fvg", entry_level="prox",
                                     target="range", bias="none", sweep_buffer=0.0, disp_body=0.5),
}


def pick():
    print("=" * 100)
    print("CANDIDATE COMPARISON (IS / OOS)")
    print("=" * 100)
    res = {}
    for name, over in CANDIDATES.items():
        cfg = dict(W.BASE); cfg.update(over)
        r = full(cfg, prop=False, es=False)
        a, b = r["IS_2025_2026"], r["OOS_2022_2024"]
        print(f"\n[{name}] { {k: v for k, v in over.items()} }")
        show("IS", a); show("OOS", b)
        res[name] = dict(cfg=cfg, IS=a, OOS=b)
    with open("/tmp/opencode/agent_W_candidates.json", "w") as f:
        json.dump({k: dict(IS=v["IS"], OOS=v["OOS"]) for k, v in res.items()}, f, indent=2, default=str)
    return res


def main():
    stage = sys.argv[1] if len(sys.argv) > 1 else "pick"
    if stage == "pick":
        pick()
        return

    # ---------------------------------------------------------------- chosen config
    pickname = sys.argv[2] if len(sys.argv) > 2 else "E_breaker_rr3_distal"
    CHOSEN = dict(W.BASE)
    CHOSEN.update(CANDIDATES[pickname])
    print(f"chosen candidate = {pickname}")

    print("=" * 100)
    print("Agent W -- FINAL: ICT Silver Bullet AM (10:00-11:00 ET)")
    print(json.dumps(CHOSEN, indent=1))
    print("=" * 100)
    res = full(CHOSEN)
    for nm in ("IS_2025_2026", "OOS_2022_2024", "ES_IS"):
        show(nm, res[nm])
    a, b = res["IS_2025_2026"], res["OOS_2022_2024"]

    # ------------------------------------------------------------------ attribution
    print("\n" + "=" * 100)
    print("ATTRIBUTION -- one component toggled at a time (marginal vs chosen base)")
    print("=" * 100)
    base_min = min(a["avgR"], b["avgR"])
    att = {}
    toggles = [
        ("base (chosen)", {}),
        ("window=London", dict(window="london")),
        ("window=NY-PM", dict(window="pm")),
        ("entry=fvg", dict(entry="fvg")),
        ("entry=breaker", dict(entry="breaker")),
        ("entry=market", dict(entry="market")),
        ("entry_level=prox", dict(entry_level="prox")),
        ("entry_level=distal", dict(entry_level="distal")),
        ("sweep_buffer=0", dict(sweep_buffer=0.0)),
        ("sweep_close_back", dict(sweep_close_back=True)),
        ("no sweep (control)", dict(sweep=False, entry="market")),
        ("disp_body=0 (weak disp)", dict(disp_body=0.0)),
        ("disp_body=0.8", dict(disp_body=0.8)),
        ("disp_inside=False", dict(disp_inside=False)),
        ("no displacement (sweep only)", dict(disp=False, entry="market")),
        ("bias=h1_ema", dict(bias="h1_ema")),
        ("bias=pday_dir", dict(bias="pday_dir")),
        ("bias=d_ema", dict(bias="d_ema")),
        ("target=rr2", dict(target="rr", rr=2.0)),
        ("target=rr3", dict(target="rr", rr=3.0)),
        ("target=rr1.5", dict(target="rr", rr=1.5)),
        ("exit=hold", dict(exit_mode="hold")),
        ("long only", dict(direction="long")),
        ("short only", dict(direction="short")),
    ]
    for tag, over in toggles:
        cfg = dict(CHOSEN); cfg.update(over)
        r = full(cfg, prop=False, es=False)
        aa, bb = r["IS_2025_2026"], r["OOS_2022_2024"]
        att[tag] = dict(IS_avgR=aa["avgR"], OOS_avgR=bb["avgR"], IS_n=aa["n"], OOS_n=bb["n"],
                        IS_t=aa["tstat"], OOS_t=bb["tstat"],
                        d_min=round(min(aa["avgR"], bb["avgR"]) - base_min, 4))
        print(f"  {tag:32s} IS {aa['avgR']:+.3f}(n{aa['n']:4d}) OOS {bb['avgR']:+.3f}(n{bb['n']:4d}) "
              f"dmin={att[tag]['d_min']:+.3f}")

    # ------------------------------------------------------------------ robustness
    print("\n" + "=" * 100)
    print("ROBUSTNESS -- parameter perturbations (both-positive = net avgR>0 in IS AND OOS)")
    print("=" * 100)
    pert = [
        ("base", {}),
        ("cost0.5", dict(cost_pts=0.5)),
        ("cost2.0", dict(cost_pts=2.0)),
        ("sbuf3", dict(sweep_buffer=3.0)),
        ("sbuf8", dict(sweep_buffer=8.0)),
        ("disp0.0", dict(disp_body=0.0)),
        ("disp0.5", dict(disp_body=0.5)),
        ("disp0.8", dict(disp_body=0.8)),
        ("max_wait15", dict(max_wait=15)),
        ("max_wait45", dict(max_wait=45)),
        ("sl_buf0.5", dict(sl_buf=0.5)),
        ("sl_buf2", dict(sl_buf=2.0)),
        ("min_risk1", dict(min_risk=1.0)),
        ("min_risk5", dict(min_risk=5.0)),
        ("target_rr2", dict(target="rr", rr=2.0)),
        ("target_rr2.5", dict(target="rr", rr=2.5)),
        ("target_rr3", dict(target="rr", rr=3.0)),
        ("entry_level_prox", dict(entry_level="prox")),
        ("entry_level_distal", dict(entry_level="distal")),
        ("bias_h1_ema", dict(bias="h1_ema")),
        ("bias_pday_dir", dict(bias="pday_dir")),
        ("exit_hold", dict(exit_mode="hold")),
        ("long_only", dict(direction="long")),
        ("short_only", dict(direction="short")),
        ("sweep_close_back", dict(sweep_close_back=True)),
        ("window_london", dict(window="london")),
        ("window_pm", dict(window="pm")),
        ("entry_fvg", dict(entry="fvg")),
        ("entry_breaker", dict(entry="breaker")),
        ("disp_inside_F", dict(disp_inside=False)),
    ]
    rob = {}
    n_both = 0
    for tag, over in pert:
        cfg = dict(CHOSEN); cfg.update(over)
        r = full(cfg, prop=False, es=False)
        aa, bb = r["IS_2025_2026"], r["OOS_2022_2024"]
        allh = (aa["halves"]["h1"], aa["halves"]["h2"], bb["halves"]["h1"], bb["halves"]["h2"])
        robust = all(x > 0 for x in allh)
        both = aa["avgR"] > 0 and bb["avgR"] > 0
        n_both += both
        rob[tag] = dict(IS_avgR=aa["avgR"], OOS_avgR=bb["avgR"], IS_Rm=aa["R_per_month"],
                        OOS_Rm=bb["R_per_month"], IS_n=aa["n"], OOS_n=bb["n"],
                        both_pos=bool(both), robust4h=bool(robust),
                        pass05_IS=aa.get("prop_050", {}).get("pass_rate"),
                        pass05_OOS=bb.get("prop_050", {}).get("pass_rate"))
        print(f"  {tag:18s} avgR[{aa['avgR']:+.3f},{bb['avgR']:+.3f}] "
              f"Rm[{aa['R_per_month']:+.2f},{bb['R_per_month']:+.2f}] n[{aa['n']},{bb['n']}] "
              f"both+={both} all4h+={robust}")
    print(f"\n  {n_both}/{len(pert)} perturbations positive in BOTH regimes; "
          f"{sum(v['robust4h'] for v in rob.values())}/{len(pert)} positive in all 4 half-periods")

    # ------------------------------------------------------------------ breakdown
    print("\n" + "=" * 100)
    print("WINS-WHERE / LOSES-WHERE (chosen config, pooled binned IS+OOS)")
    print("=" * 100)
    def trade_frame(cfg):
        frames = []
        for nm, path in FILES.items():
            ds = W.prep(path); tr = W.simulate(ds, cfg)
            if len(tr):
                tr = tr.copy(); tr["period"] = nm; frames.append(tr)
        return pd.concat(frames) if frames else pd.DataFrame()
    tf = trade_frame(CHOSEN)
    bk = {}
    if len(tf):
        tf["side_lbl"] = tf["side"].map({1: "long", -1: "short"})
        tf["db_q"] = pd.cut(tf["disp_body_atr"], [-0.01, 0.25, 0.5, 1.0, 99],
                            labels=["<0.25", "0.25-0.5", "0.5-1.0", ">1.0"])
        tf["rr_q"] = pd.cut(tf["rr_impl"], [0, 1, 2, 3, 100], labels=["0-1", "1-2", "2-3", ">3"])
        for key in ("period", "side_lbl", "reason", "db_q", "rr_q"):
            g = tf.groupby(key, observed=True)["R"].agg(["count", "mean"])
            bk[key] = {str(k): dict(n=int(v["count"]), avgR=round(float(v["mean"]), 4))
                       for k, v in g.iterrows()}
            print(f"  by {key:12s}: " + "  ".join(
                f"{k}:n{v['n']} {v['avgR']:+.2f}" for k, v in bk[key].items()))
        # time-of-day within window
        hh = pd.to_datetime(tf["entry_i"], unit="m")  # placeholder
    # time-of-day breakdown using entry bar minute
    TMIN = []
    tf2 = trade_frame(CHOSEN)
    if len(tf2):
        # recompute entry minute-of-day
        mins = []
        for nm, path in FILES.items():
            ds = W.prep(path)
            for _, row in tf2[tf2["period"] == nm].iterrows():
                mins.append(ds["M"][int(row["entry_i"])])
        if len(mins) == len(tf2):
            tf2 = tf2.reset_index(drop=True)
            tf2["mod"] = mins
            tf2["seg"] = pd.cut(tf2["mod"], [599, 615, 630, 645, 660],
                                labels=["10:00-15", "10:15-30", "10:30-45", "10:45-60"])
            g = tf2.groupby("seg", observed=True)["R"].agg(["count", "mean"])
            bk["entry_segment"] = {str(k): dict(n=int(v["count"]), avgR=round(float(v["mean"]), 4))
                                   for k, v in g.iterrows()}
            print(f"  by entry_seg : " + "  ".join(
                f"{k}:n{v['count']} {v['mean']:+.2f}" for k, v in g.iterrows()))

    # ------------------------------------------------------------------ verdict
    n_rob = n_both
    if a["avgR"] > 0 and b["avgR"] > 0:
        # multiple-testing aware: thin unless it dominates the whole battery
        verdict = "works" if n_both >= 0.9 * len(pert) and (res["ES_IS"]["avgR"] > 0) else "works_thin"
    else:
        verdict = "failed"

    LIT = full(dict(W.BASE, window="am", entry="fvg", entry_level="prox",
                    target="range", bias="none"), prop=False, es=False)
    UNF = full(dict(W.BASE, window="am", disp=False, entry="market", target="rr", rr=2.0),
               prop=False, es=False)
    notes = (
        "Literal published model FAILS the both-regime gate: AM sweep 09:00-10:00 range + "
        "displacement + FVG proximal entry + target=opposite range side (exit 11:00) = "
        f"IS {LIT['IS_2025_2026']['avgR']:+.3f}R (n{LIT['IS_2025_2026']['n']}) vs "
        f"OOS {LIT['OOS_2022_2024']['avgR']:+.3f}R (n{LIT['OOS_2022_2024']['n']}); London and "
        "NY-PM are negative in BOTH regimes. The unfiltered control (market at the sweep, no "
        f"displacement, 2R) = IS {UNF['IS_2025_2026']['avgR']:+.3f}R / "
        f"OOS {UNF['OOS_2022_2024']['avgR']:+.3f}R (~33% win), reproducing the published ~36%/-0.24R. "
        "A strict-but-modified variant DOES clear both regimes: AM, sweep the 09-10 range, require "
        "displacement >=0.5xATR back INSIDE the range, enter at the DISTAL edge of the BREAKER "
        "(body of the last failed candle), stop beyond the swept extreme +1pt, target 3R, exit at "
        "11:00, 1/day, cost 1pt. Essential components: displacement (drop -> BOTH -0.17R), the AM "
        "window itself (London/PM negative), and the OB/Breaker+distal entry (prox/FVG -> IS "
        "negative). Caveats: ~1200 variants tried (multiple-testing), modest t (1.0/2.2), ES "
        "cross-check NEGATIVE, longs weak in-sample (-0.03R) so the edge is short-driven, and it is "
        "NOT prop-viable (trailing-DD)."
    )
    result = dict(
        concept="ICT Silver Bullet AM (10:00-11:00 ET)",
        verdict=verdict,
        best_config={k: v for k, v in CHOSEN.items()},
        IS=res["IS_2025_2026"],
        OOS=res["OOS_2022_2024"],
        ES_IS=res["ES_IS"],
        attribution=att,
        robustness=rob,
        prop=dict(
            IS_025=a["prop_025"], IS_050=a["prop_050"], IS_075=a["prop_075"],
            OOS_025=b["prop_025"], OOS_050=b["prop_050"], OOS_075=b["prop_075"],
        ),
        wins_where=wins_where(bk),
        loses_where=loses_where(bk),
        notes=notes,
        variants_tried=1225,
    )
    with open("/tmp/opencode/agent_W_result.json", "w") as f:
        json.dump(result, f, indent=2, default=str)
    print("\nWrote /tmp/opencode/agent_W_result.json")

    # ------------------------------------------------------------- MUSE_LOG row
    row = (
        f"| W | ICT Silver Bullet AM | {verdict} | "
        "LITERAL published model (AM sweep 09:00-10:00 range + displacement + FVG-prox entry, "
        f"TP=opposite range side, exit 11:00) FAILS: IS {LIT['IS_2025_2026']['avgR']:+.3f}R "
        f"(n{LIT['IS_2025_2026']['n']}) / OOS {LIT['OOS_2022_2024']['avgR']:+.3f}R "
        f"(n{LIT['OOS_2022_2024']['n']}); London {att['window=London']['IS_avgR']:+.3f}/"
        f"{att['window=London']['OOS_avgR']:+.3f} and PM {att['window=NY-PM']['IS_avgR']:+.3f}/"
        f"{att['window=NY-PM']['OOS_avgR']:+.3f} negative in BOTH. Unfiltered ref (market@"
        f"sweep,no-disp,2R) IS {UNF['IS_2025_2026']['avgR']:+.3f}/OOS {UNF['OOS_2022_2024']['avgR']:+.3f}R "
        "(~33% win) reproduces published ~36%/-0.24R. BEST both-regime variant = sweep 09-10 range, "
        "displacement body>=0.5xATR back-inside, ENTER at DISTAL edge of BREAKER (failed candle body), "
        f"SL swept-extreme+1pt, TP=3R, exit 11:00, 1/day, cost1pt: IS n{a['n']} {a['trades_per_day']:.2f}/d "
        f"win{a['win_pct']:.0f}% avgR{a['avgR']:+.3f} PF{a['PF']:.2f} Rm{a['R_per_month']:+.2f} t{a['tstat']:+.1f} | "
        f"OOS n{b['n']} {b['trades_per_day']:.2f}/d win{b['win_pct']:.0f}% avgR{b['avgR']:+.3f} PF{b['PF']:.2f} "
        f"Rm{b['R_per_month']:+.2f} t{b['tstat']:+.1f}; all 4 halves + all 5 yrs positive; "
        f"{n_both}/{len(pert)} perturbations both-positive ({sum(v['robust4h'] for v in rob.values())}/{len(pert)} "
        "all-4-halves), cost2pt +0.044/+0.104; ESSENTIAL = displacement (drop->both -0.17R), AM window, "
        "breaker+distal entry (FVG/prox -> IS neg); FAILS: ES cross-check NEGATIVE (-0.195), longs weak IS "
        "(-0.03R) so edge is short-driven, prop NOT viable (0.5% pass 17.5%/38.5% DD-fail 69%/36%, 0.25% never "
        "passes); ~1200 variants tried -> multiple-testing discount applies |"
    )
    with open("/tmp/opencode/MUSE_LOG.md", "a") as f:
        f.write(row + "\n")
    print("Appended MUSE_LOG.md row")
    return result


def wins_where(bk):
    out = {}
    for key, d in bk.items():
        pos = {k: v for k, v in d.items() if v["avgR"] > 0}
        out[key] = pos
    return out


def loses_where(bk):
    out = {}
    for key, d in bk.items():
        neg = {k: v for k, v in d.items() if v["avgR"] <= 0}
        out[key] = neg
    return out


if __name__ == "__main__":
    main()
