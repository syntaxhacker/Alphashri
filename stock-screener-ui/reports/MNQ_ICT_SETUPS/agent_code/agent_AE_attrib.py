#!/usr/bin/env python
"""Agent AE — attribution phase.

Does the VWAP band genuinely add over (a) a same-frequency random entry and
(b) a plain "move from the day's open" (ATR-from-open) control?
"""
import json

import numpy as np

import agent_AE_vwapbands as A

FEATS = {k: A.load_feat(v) for k, v in A.FILES.items()}


def full(cfg):
    out = {}
    for reg, feat in FEATS.items():
        tr = A.simulate(feat, cfg)
        out[reg] = A.stats(tr, feat["n_days"], feat["months"])
        out[reg + "_trades"] = tr
    return out


def day_sides(trades):
    d = {}
    for t in trades:
        d.setdefault(t["day_code"], []).append(t["side"])
    return d


BASE_FADE = dict(A.BASE, arm="fade", sigma=3.0, signal_style="reject",
                 target_mode="band1", stop_mode="bar_extreme")

print("=" * 110)
print("BASE FADE (3-sigma reject, target +1sigma band, stop bar-extreme)")
print("=" * 110)
base = full(BASE_FADE)
for reg in ("IS_2025_2026", "OOS_2022_2024"):
    s = base[reg]
    print(f"  {reg:<14} n={s['n']:4d} {s['tr_day']:.2f}/d win={s['win']:4.1f}% "
          f"avgR={s['avgR']:+.3f} PF={s['PF']:.2f} Rm={s['Rmonth']:+.2f} t={s['tstat']:+.2f} "
          f"(L{s['long_avgR']:+.2f}/S{s['short_avgR']:+.2f})")

# ---------------------------------------------------------------- random placebo
print("\n" + "=" * 110)
print("RANDOM-ENTRY PLACEBO (same per-day frequency + side mix, market next open, same stop/target)")
print("=" * 110)
for reg, feat in FEATS.items():
    ds = day_sides(base[reg + "_trades"])
    Rs = []
    for seed in range(30):
        tr = A.simulate_random(feat, BASE_FADE, ds, seed)
        s = A.stats(tr, feat["n_days"], feat["months"])
        Rs.append(s["avgR"])
    Rs = np.array(Rs)
    print(f"  {reg:<14} placebo avgR mean={Rs.mean():+.3f} sd={Rs.std():.3f} "
          f"p5={np.percentile(Rs,5):+.3f} p95={np.percentile(Rs,95):+.3f} "
          f"frac>0={100*(Rs>0).mean():.0f}%  (base={base[reg]['avgR']:+.3f})")

# ------------------------------------------------------ ATR-from-open control
print("\n" + "=" * 110)
print("ATR-FROM-OPEN CONTROL (fade |close-dayopen|>=k*ATR, same stop/target; calibrate k to freq)")
print("=" * 110)
for k in (1.5, 2.0, 2.5, 3.0, 3.5):
    cfg = dict(BASE_FADE, signal_mode="atr_open", atr_open_k=k)
    r = full(cfg)
    a, b = r["IS_2025_2026"], r["OOS_2022_2024"]
    print(f"  k={k:<4} IS n={a['n']:4d} {a['tr_day']:.2f}/d avgR={a['avgR']:+.3f} "
          f"PF={a['PF']:.2f} t={a['tstat']:+.2f} | OOS n={b['n']:4d} {b['tr_day']:.2f}/d "
          f"avgR={b['avgR']:+.3f} PF={b['PF']:.2f} t={b['tstat']:+.2f}")

# ------------------------------------------------------ component attribution
print("\n" + "=" * 110)
print("COMPONENT TOGGLES (on the 3-sigma fade)")
print("=" * 110)
toggles = [
    ("base", {}),
    ("style_plain", dict(signal_style="plain")),
    ("style_engulf", dict(signal_style="engulf")),
    ("sigma_2.0", dict(sigma=2.0)),
    ("sigma_2.5", dict(sigma=2.5)),
    ("sigma_3.5", dict(sigma=3.5)),
    ("target_vwap", dict(target_mode="vwap")),
    ("target_fixed1R", dict(target_mode="fixed", target_R=1.0)),
    ("target_fixed2R", dict(target_mode="fixed", target_R=2.0)),
    ("stop_atr", dict(stop_mode="atr")),
    ("stop_band", dict(stop_mode="band")),
    ("slope_opposed", dict(slope_mode="opposed")),
    ("slope_aligned", dict(slope_mode="aligned")),
    ("tod_firsthour", dict(tod=(570, 630))),
    ("tod_mid", dict(tod=(630, 840))),
    ("tod_pm", dict(tod=(840, 955))),
    ("cost_0.5pt", dict(cost_pts=0.5)),
    ("cost_2.0pt", dict(cost_pts=2.0)),
    ("entry_limit_close", dict(entry="limit")),
    ("maxperday_1", dict(max_per_day=1)),
    ("maxperday_6", dict(max_per_day=6)),
    ("buffer_5pt", dict(sl_buffer=5.0)),
    ("buffer_0pt", dict(sl_buffer=0.0)),
]
attrib = {}
for tag, over in toggles:
    cfg = dict(BASE_FADE)
    cfg.update(over)
    r = full(cfg)
    a, b = r["IS_2025_2026"], r["OOS_2022_2024"]
    both = a["avgR"] > 0 and b["avgR"] > 0
    attrib[tag] = dict(IS=a["avgR"], IS_t=a["tstat"], IS_n=a["n"], OOS=b["avgR"],
                       OOS_t=b["tstat"], OOS_n=b["n"], both=both,
                       IS_PF=a["PF"], OOS_PF=b["PF"],
                       IS_Rm=a["Rmonth"], OOS_Rm=b["Rmonth"])
    print(f"  {tag:<18} IS {a['avgR']:+.3f} t{a['tstat']:+.2f} n{a['n']:4d} PF{a['PF']:.2f} "
          f"| OOS {b['avgR']:+.3f} t{b['tstat']:+.2f} n{b['n']:4d} PF{b['PF']:.2f}  both={both}")

json.dump(dict(base={k: v for k, v in base.items() if not k.endswith("_trades")},
               attrib=attrib),
          open("/tmp/opencode/ae_attrib.json", "w"), indent=1, default=str)
print("\nsaved -> /tmp/opencode/ae_attrib.json")
