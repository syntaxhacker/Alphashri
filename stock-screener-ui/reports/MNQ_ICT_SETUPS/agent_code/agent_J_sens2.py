#!/usr/bin/env python
"""Agent J — final sensitivity around the 15m / gap-0.35 both-sides FVG config."""
import importlib.util

spec = importlib.util.spec_from_file_location("J", "/tmp/opencode/agent_J_fvg.py")
J = importlib.util.module_from_spec(spec)
spec.loader.exec_module(J)

BASE = dict(J.DEFAULT)
BASE.update(tf="15m", sides="both", context="with", entry_lvl="mid", tpR=2.0, min_gap_atr=0.35)

PERT = [
    ("base", {}),
    ("slbuf_0.25", dict(sl_buf=0.25)),
    ("slbuf_0.5", dict(sl_buf=0.5)),
    ("slbuf_1.0", dict(sl_buf=1.0)),
    ("slbuf_2.0", dict(sl_buf=2.0)),
    ("gap_0.20", dict(min_gap_atr=0.20)),
    ("gap_0.25", dict(min_gap_atr=0.25)),
    ("gap_0.30", dict(min_gap_atr=0.30)),
    ("gap_0.35", dict(min_gap_atr=0.35)),
    ("gap_0.45", dict(min_gap_atr=0.45)),
    ("gap_0.60", dict(min_gap_atr=0.60)),
    ("tpR_1.5", dict(tpR=1.5)),
    ("tpR_2.5", dict(tpR=2.5)),
    ("tpR_3.0", dict(tpR=3.0)),
    ("ema_20", dict(ema_span=20)),
    ("ema_100", dict(ema_span=100)),
    ("ctx_dayopen", dict(ctx_src="dayopen")),
    ("ctx_both", dict(ctx_src="both")),
    ("entry_proximal", dict(entry_lvl="proximal")),
    ("swing_look3", dict(swing_look=3)),
]

print(f"{'perturbation':>16} | {'IN avgR PF Rm':>20} | {'OOS avgR PF Rm':>20} | both+")
n_pos = 0
for name, over in PERT:
    cfg = dict(BASE); cfg.update(over)
    mi = J.metrics(*J.run(J.FILES["in"], cfg["tf"], cfg))
    mo = J.metrics(*J.run(J.FILES["oos"], cfg["tf"], cfg))
    ok = mi["avgR"] > 0 and mo["avgR"] > 0
    n_pos += ok
    print(f"{name:>16} | {mi['avgR']:>7.3f} {mi['PF']:>4.2f} {mi['Rm']:>6.2f} | "
          f"{mo['avgR']:>7.3f} {mo['PF']:>4.2f} {mo['Rm']:>6.2f} | {'YES' if ok else 'no'}")
print(f"\n{n_pos}/{len(PERT)} perturbations positive in BOTH regimes")
