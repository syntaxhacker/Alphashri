#!/usr/bin/env python
"""Agent J sensitivity + final prop detail around the R11/R12 FVG candidates."""
import importlib.util
import numpy as np

spec = importlib.util.spec_from_file_location("J", "/tmp/opencode/agent_J_fvg.py")
J = importlib.util.module_from_spec(spec)
spec.loader.exec_module(J)

BASE = dict(J.DEFAULT)

VARIANTS = [
    # R11 family (15m)
    ("15m_g30", dict(tf="15m", min_gap_atr=0.30)),
    ("15m_g35", dict(tf="15m", min_gap_atr=0.35)),
    ("15m_g40", dict(tf="15m", min_gap_atr=0.40)),
    ("15m_g35_slbuf1", dict(tf="15m", min_gap_atr=0.35, sl_buf=1.0)),
    ("15m_g35_tp15", dict(tf="15m", min_gap_atr=0.35, tpR=1.5)),
    ("15m_g35_tp25", dict(tf="15m", min_gap_atr=0.35, tpR=2.5)),
    ("15m_g35_prox", dict(tf="15m", min_gap_atr=0.35, entry_lvl="proximal")),
    ("15m_g35_ema50", dict(tf="15m", min_gap_atr=0.35, ema_span=50)),
    ("15m_g35_ema20", dict(tf="15m", min_gap_atr=0.35, ema_span=20)),
    # R12 family (5m)
    ("5m_g30", dict(tf="5m", min_gap_atr=0.30)),
    ("5m_g35", dict(tf="5m", min_gap_atr=0.35)),
    ("5m_g40", dict(tf="5m", min_gap_atr=0.40)),
    ("5m_g35_slbuf1", dict(tf="5m", min_gap_atr=0.35, sl_buf=1.0)),
    ("5m_g35_tp15", dict(tf="5m", min_gap_atr=0.35, tpR=1.5)),
    ("5m_g35_tp25", dict(tf="5m", min_gap_atr=0.35, tpR=2.5)),
    ("5m_g35_prox", dict(tf="5m", min_gap_atr=0.35, entry_lvl="proximal")),
    ("5m_g35_ema50", dict(tf="5m", min_gap_atr=0.35, ema_span=50)),
    ("5m_g35_ema20", dict(tf="5m", min_gap_atr=0.35, ema_span=20)),
    # controls
    ("5m_g35_shorts", dict(tf="5m", min_gap_atr=0.35, sides="short")),
    ("15m_g35_shorts", dict(tf="15m", min_gap_atr=0.35, sides="short")),
    ("5m_g35_counter", dict(tf="5m", min_gap_atr=0.35, context="counter")),
]

print(f"{'variant':>18} | {'IN avgR PF Rm':>20} | {'OOS avgR PF Rm':>20} | ok")
for name, over in VARIANTS:
    cfg = dict(BASE)
    cfg.update(sides="long", context="with", entry_lvl="mid", tpR=2.0)
    cfg.update(over)
    ri = J.run(J.FILES["in"], cfg["tf"], cfg)
    ro = J.run(J.FILES["oos"], cfg["tf"], cfg)
    mi = J.metrics(*ri); mo = J.metrics(*ro)
    ok = "BOTH+" if (mi["avgR"] > 0 and mo["avgR"] > 0) else ""
    print(f"{name:>18} | {mi['avgR']:>7.3f} {mi['PF']:>4.2f} {mi['Rm']:>6.2f} | "
          f"{mo['avgR']:>7.3f} {mo['PF']:>4.2f} {mo['Rm']:>6.2f} | {ok}")

print("\n--- prop detail (R11 15m g35 / R12 5m g35) ---")
for name, over in [("R11_15m_g35", dict(tf="15m", min_gap_atr=0.35)),
                   ("R12_5m_g35", dict(tf="5m", min_gap_atr=0.35))]:
    cfg = dict(BASE); cfg.update(over)
    print(f"\n{name}")
    for tag in ("in", "oos"):
        tr, nd = J.run(J.FILES[tag], cfg["tf"], cfg)
        sess = J.sessions_list(J.FILES[tag], cfg["tf"])
        m = J.metrics(tr, nd)
        print(f"  [{tag}] {J.fmt(m)} t={J.tstat([t['R'] for t in tr]):.2f}")
        for rf in (0.25, 0.5, 0.75):
            p = J.prop_eval(tr, rf, sess)
            print(f"     prop {rf}%: pass={p['pass_rate']}% dd_fail={p['fail_dd']}% med_days={p['med_days']}")
