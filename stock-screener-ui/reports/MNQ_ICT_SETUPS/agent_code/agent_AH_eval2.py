#!/usr/bin/env python
"""Agent AH round 2 -- daily-loss brake / trade-cap sweep to make the
higher-frequency variants prop-viable."""
import json
import agent_AH_fvg_plus as A

CANDS = [
    # high-freq, no brake (references)
    ("3m_base",                     dict(tf="3m")),
    ("3m_vol",                      dict(tf="3m", vol_gate=True)),
    ("5m_base",                     dict(tf="5m")),
    # daily-loss brakes on the high-freq cores
    ("3m_base_brk2.5",              dict(tf="3m", daily_stop_R=2.5)),
    ("3m_base_brk3.0",              dict(tf="3m", daily_stop_R=3.0)),
    ("3m_base_brk2.0",              dict(tf="3m", daily_stop_R=2.0)),
    ("3m_vol_brk2.5",               dict(tf="3m", vol_gate=True, daily_stop_R=2.5)),
    ("3m_vol_brk3.0",               dict(tf="3m", vol_gate=True, daily_stop_R=3.0)),
    ("3m_vol_brk2.0",               dict(tf="3m", vol_gate=True, daily_stop_R=2.0)),
    ("5m_base_brk2.5",              dict(tf="5m", daily_stop_R=2.5)),
    ("5m_base_brk3.0",              dict(tf="5m", daily_stop_R=3.0)),
    ("5m_vol_brk2.5",               dict(tf="5m", vol_gate=True, daily_stop_R=2.5)),
    # consec-loss brake
    ("3m_base_consec3",             dict(tf="3m", consec_loss_stop=3)),
    ("3m_vol_consec3",              dict(tf="3m", vol_gate=True, consec_loss_stop=3)),
    ("5m_base_consec3",             dict(tf="5m", consec_loss_stop=3)),
    # brake + mid/vol gates
    ("3m_vol+mid_brk2.5",           dict(tf="3m", vol_gate=True, mid_session=(630, 840), daily_stop_R=2.5)),
    ("3m_vol+mid_brk3.0",           dict(tf="3m", vol_gate=True, mid_session=(630, 840), daily_stop_R=3.0)),
    ("3m_vol_brk2.5_cap4",          dict(tf="3m", vol_gate=True, daily_stop_R=2.5, max_trades_day=4)),
    ("3m_vol_brk3.0_disp",          dict(tf="3m", vol_gate=True, daily_stop_R=3.0, disp_body=0.5)),
    ("5m_vol_brk2.5_disp",          dict(tf="5m", vol_gate=True, daily_stop_R=2.5, disp_body=0.5)),
    # best-of-round-1 with brake
    ("15m_base_brk3.0",             dict(tf="15m", daily_stop_R=3.0)),
]


def full(cfg):
    out = {}
    for tag, path in A.FILES.items():
        tr, nd = A.run(path, cfg)
        sess = A.sessions_list(path, cfg["tf"])
        mid = len(sess) // 2
        h1, h2 = set(sess[:mid]), set(sess[mid:])
        m = A.metrics(tr, nd)
        m1 = A.metrics([t for t in tr if t["date"] in h1], len(h1))
        m2 = A.metrics([t for t in tr if t["date"] in h2], len(h2))
        cost = {}
        for cc in (0.5, 2.0):
            c2 = dict(cfg); c2["cost_points"] = cc
            trc, ndc = A.run(path, c2)
            cost[str(cc)] = A.metrics(trc, ndc)["avgR"]
        prop = {rf: A.prop_eval(tr, rf, sess) for rf in (0.25, 0.5, 0.75)}
        out[tag] = dict(m=m, h1=m1, h2=m2, cost=cost, prop=prop)
    return out


rows = []
print(f"{'cand':26} | {'tpd':>4} {'avgR':>6} {'Rm':>5} {'t':>5} | {'tpd':>4} {'avgR':>6} {'Rm':>5} {'t':>5} | "
      f"0.5% prop IN pass/dd/daily/md | OOS")
for name, over in CANDS:
    cfg = dict(A.BASE); cfg.update(over)
    f = full(cfg)
    i, o = f["in"], f["oos"]
    pi, po = i["prop"][0.5], o["prop"][0.5]
    both = i["m"]["avgR"] > 0 and o["m"]["avgR"] > 0
    halves = all(x["avgR"] > 0 for x in (i["h1"], i["h2"], o["h1"], o["h2"]))
    c2 = i["cost"]["2.0"] > 0 and o["cost"]["2.0"] > 0
    rows.append(dict(name=name, cfg=cfg, f=f, both=both, halves=halves, c2=c2,
                     minRm=min(i["m"]["Rm"], o["m"]["Rm"])))
    print(f"{name:26} | {i['m']['tpd']:>4} {i['m']['avgR']:>6.3f} {i['m']['Rm']:>5.1f} {i['m']['t']:>5.2f} | "
          f"{o['m']['tpd']:>4} {o['m']['avgR']:>6.3f} {o['m']['Rm']:>5.1f} {o['m']['t']:>5.2f} | "
          f"{pi['pass_rate']:>5}/{pi['dd_fail']:>4}/{pi['daily_fail']:>4}/{pi['med_days']} | "
          f"{po['pass_rate']:>5}/{po['dd_fail']:>4}/{po['daily_fail']:>4}/{po['med_days']} "
          f"{'B+' if both else '  '}{'H+' if halves else '  '}{'C+' if c2 else '  '}")

json.dump(rows, open("/tmp/opencode/agent_AH_cand_eval2.json", "w"),
          indent=2, default=lambda o: o.item() if hasattr(o, "item") else str(o))
print("\nSaved -> agent_AH_cand_eval2.json")
