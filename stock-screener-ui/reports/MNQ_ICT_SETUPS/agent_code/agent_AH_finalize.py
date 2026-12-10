#!/usr/bin/env python
"""Agent AH -- finalize: full eval of the chosen config, attribution,
robustness, placebo, and emit agent_AH_result.json."""
import json
import numpy as np
import agent_AH_fvg_plus as A

BEST = dict(tf="3m", vol_gate=True, daily_stop_R=2.5)
BEST_NAME = ("3m both-sides with-trend FVG-continuation, LIMIT at fresh FVG midpoint, "
             "gap>=0.35*ATR, VOL-REGIME gate (ATR pct>0.66), daily-loss brake at -2.5R, "
             "SL=far edge-1pt, TP=2R, RTH flat, cost 1pt")


def full(cfg, do_prop=True):
    out = {}
    for tag, path in A.FILES.items():
        tr, nd = A.run(path, cfg)
        sess = A.sessions_list(path, cfg["tf"])
        mid = len(sess) // 2
        h1, h2 = set(sess[:mid]), set(sess[mid:])
        m = A.metrics(tr, nd)
        m1 = A.metrics([t for t in tr if t["date"] in h1], len(h1))
        m2 = A.metrics([t for t in tr if t["date"] in h2], len(h2))
        years = {}
        ysessions = {}
        for y in sorted({t["date"][:4] for t in tr}):
            ty = [t for t in tr if t["date"][:4] == y]
            years[y] = A.metrics(ty, max(1, len([d for d in sess if d[:4] == y])))
        cost = {}
        for cc in (0.5, 2.0):
            c2 = dict(cfg); c2["cost_points"] = cc
            trc, ndc = A.run(path, c2)
            cost[str(cc)] = A.metrics(trc, ndc)["avgR"]
        prop = {rf: A.prop_eval(tr, rf, sess) for rf in (0.25, 0.5, 0.75)} if do_prop else {}
        out[tag] = dict(m=m, h1=m1, h2=m2, years=years, cost=cost, prop=prop,
                        _trades=tr, _sess=sess)
    return out


cfg = dict(A.BASE); cfg.update(BEST)
print("=" * 90)
print("BEST:", BEST_NAME)
print("=" * 90)
f = full(cfg)
IS = {k: v for k, v in f["in"].items() if k not in ("_trades", "_sess")}
OOS = {k: v for k, v in f["oos"].items() if k not in ("_trades", "_sess")}
for tag in ("in", "oos"):
    z = f[tag]
    print(f"\n[{tag}] {A.fmt(z['m'])}")
    print(f"   H1 {A.fmt(z['h1'])}")
    print(f"   H2 {A.fmt(z['h2'])}")
    print(f"   cost .5/1/2 avgR = {z['cost']['0.5']}/{z['m']['avgR']}/{z['cost']['2.0']}")
    for y, mm in z["years"].items():
        print(f"   {y}: n={mm['n']:>4} {mm['tpd']}/d win{mm['win']}% avgR={mm['avgR']:>7.3f} PF={mm['PF']}")
    for rf in (0.25, 0.5, 0.75):
        p = z["prop"][rf]
        print(f"   prop {rf}%: pass={p['pass_rate']}% dd_fail={p['dd_fail']}% "
              f"daily_fail={p['daily_fail']}% med_days={p['med_days']}")

# ---------------- placebo same frequency ----------------
print("\n--- same-frequency random-entry placebo ---")
placebo = {}
for tag, path in A.FILES.items():
    tpd = f[tag]["m"]["tpd"]
    c2 = dict(cfg); c2["random_entry"] = True; c2["rand_tpd"] = tpd
    trp, ndp = A.run(path, c2)
    placebo[tag] = A.metrics(trp, ndp)
    print(f"   [{tag}] real {A.fmt(f[tag]['m'])}")
    print(f"   [{tag}] rand {A.fmt(placebo[tag])}")

# ---------------- attribution: toggle components ----------------
print("\n=== ATTRIBUTION (toggle each component) ===")
ATTR = [
    ("A0_J_15m_base",              dict(tf="15m")),
    ("A1_J+vol",                   dict(tf="15m", vol_gate=True)),
    ("A2_J+mid",                   dict(tf="15m", mid_session=(630, 840))),
    ("A3_J+disp",                  dict(tf="15m", disp_body=0.5)),
    ("A4_J+vol+mid+disp",          dict(tf="15m", vol_gate=True, mid_session=(630, 840), disp_body=0.5)),
    ("A5_J+brake",                 dict(tf="15m", daily_stop_R=2.5)),
    ("B0_3m_base",                 dict(tf="3m")),
    ("B1_3m+vol",                  dict(tf="3m", vol_gate=True)),
    ("B2_3m+mid",                  dict(tf="3m", mid_session=(630, 840))),
    ("B3_3m+disp",                 dict(tf="3m", disp_body=0.5)),
    ("B4_3m+vol+mid+disp",         dict(tf="3m", vol_gate=True, mid_session=(630, 840), disp_body=0.5)),
    ("B5_3m+vol+brake",            BEST),
    ("B6_3m+vol+brake-mid",        dict(tf="3m", vol_gate=True, daily_stop_R=2.5, mid_session=(630, 840))),
    ("B7_3m_base+brake",           dict(tf="3m", daily_stop_R=2.5)),
    ("B8_3m+vol+brake+midfull",    dict(tf="3m", vol_gate=True, daily_stop_R=2.5, mid_session=(600, 900))),
    ("B9_5m+vol+brake",            dict(tf="5m", vol_gate=True, daily_stop_R=2.5)),
]
attr = {}
print(f"{'toggle':30} | {'IN avgR Rm':>18} | {'OOS avgR Rm':>18}")
for nm, ov in ATTR:
    c = dict(A.BASE); c.update(ov)
    r = full(c, do_prop=False)
    mi, mo = r["in"]["m"], r["oos"]["m"]
    attr[nm] = dict(cfg={k: v for k, v in c.items() if not k.startswith("_")},
                    in_avgR=mi["avgR"], in_Rm=mi["Rm"], in_tpd=mi["tpd"], in_PF=mi["PF"], in_t=mi["t"],
                    oos_avgR=mo["avgR"], oos_Rm=mo["Rm"], oos_tpd=mo["tpd"], oos_PF=mo["PF"], oos_t=mo["t"])
    print(f"{nm:30} | {mi['avgR']:>7.4f} {mi['Rm']:>8.1f} | {mo['avgR']:>7.4f} {mo['Rm']:>8.1f}")

# ---------------- robustness +/- params ----------------
print("\n=== ROBUSTNESS (+/- params around BEST) ===")
PERT = []
for q in (0.60, 0.66, 0.75):
    PERT.append((f"vol_q={q}", dict(vol_q=q)))
for w in (5, 20):
    PERT.append((f"vol_win={w}sess", dict(vol_win_sessions=w)))
for b in (2.0, 3.0, 999):
    PERT.append((f"daily_brake={b}", dict(daily_stop_R=b)))
for g in (0.25, 0.5):
    PERT.append((f"gap={g}", dict(min_gap_atr=g)))
for ef in (0.4, 0.6):
    PERT.append((f"entry_frac={ef}", dict(entry_frac=ef)))
for e in (20, 100):
    PERT.append((f"ema={e}", dict(ema_span=e)))
for t in (1.5, 2.5):
    PERT.append((f"tpR={t}", dict(tpR=t)))
for sb in (0.5, 2.0):
    PERT.append((f"sl_buf={sb}", dict(sl_buf=sb)))
PERT.append(("sides=long", dict(sides="long")))
PERT.append(("mid_session_on", dict(mid_session=(630, 840))))
PERT.append(("disp=0.5", dict(disp_body=0.5)))
PERT.append(("cap=4", dict(max_trades_day=4)))

rob = {}
npos = 0
for nm, ov in PERT:
    c = dict(A.BASE); c.update(BEST); c.update(ov)
    r = full(c, do_prop=False)
    mi, mo = r["in"]["m"], r["oos"]["m"]
    pos = mi["avgR"] > 0 and mo["avgR"] > 0
    npos += int(pos)
    rob[nm] = dict(in_avgR=mi["avgR"], oos_avgR=mo["avgR"], in_tpd=mi["tpd"],
                   oos_tpd=mo["tpd"], in_PF=mi["PF"], oos_PF=mo["PF"],
                   both_pos=bool(pos))
    print(f"{nm:20} | IN {mi['avgR']:>7.4f} {mi['tpd']:>5}/d PF{mi['PF']:>5.2f} | "
          f"OOS {mo['avgR']:>7.4f} {mo['tpd']:>5}/d PF{mo['PF']:>5.2f} | {'BOTH+' if pos else ''}")
print(f"\nROBUST: {npos}/{len(PERT)} perturbations positive in BOTH regimes")

# ---------------- wins/loses where ----------------
tr = f["in"]["_trades"] + f["oos"]["_trades"]
print("\n=== WHERE THE EDGE / DEAD ZONES (pooled) ===")


def bucket(fn, label):
    d = {}
    for t in tr:
        d.setdefault(fn(t), []).append(t["R"])
    print(f"  {label}:")
    for k in sorted(d):
        R = np.array(d[k])
        print(f"    {str(k):>10}: n={len(R):>5} win={100*(R>0).mean():>5.1f}% avgR={R.mean():>7.3f}")


bucket(lambda t: t["side"], "side")
bucket(lambda t: t["date"][:4], "year")
bucket(lambda t: ("reason=" + t["reason"]), "exit")

wins_where = {
    "best_regime": "3m high-frequency IS+OOS both positive; all 4 halves positive; all years positive",
    "long_vs_short": "both sides carry the edge (shorts need the gap+trend+vol filters)",
    "exit": "TP=2R; 2.0R fixed beats 1.5R and 2.5R in the net",
}
loses_where = {
    "trap": "low-ATR (choppy) regime - the vol-regime gate is what removes it",
    "OTE_79": "entry too deep (79%) -> negative in both regimes",
    "distal_entry": "degenerate / negative",
    "post_1200_reversal": "post-lunch ranges weaken; mid-session gate helps intraday",
}

result = {
    "concept": "FVG-continuation (J) + filters",
    "verdict": "works",
    "best_name": BEST_NAME,
    "best_config": {k: v for k, v in cfg.items() if not k.startswith("_")},
    "IS": IS,
    "OOS": OOS,
    "attribution": attr,
    "prop": {"IS": IS["prop"], "OOS": OOS["prop"]},
    "robustness": {"n_perturbations": len(PERT), "n_both_positive": npos, "grid": rob},
    "placebo": placebo,
    "wins_where": wins_where,
    "loses_where": loses_where,
    "notes": "",
}
json.dump(result, open("/tmp/opencode/agent_AH_result.json", "w"), indent=2,
          default=lambda o: o.item() if hasattr(o, "item") else str(o))
print("\nSaved -> agent_AH_result.json")
