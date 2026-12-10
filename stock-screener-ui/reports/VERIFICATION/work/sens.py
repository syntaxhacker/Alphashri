import sys, json, itertools
from collections import defaultdict
from pathlib import Path
ROOT = Path("/home/mysyntax/Documents/Alphashri/stock-screener-ui")
sys.path.insert(0, str(ROOT/"scripts"/"wall_replay")); sys.path.insert(0, str(ROOT))
import batch, hist_batch as hb, hist_fade as hf
HIST = ROOT/"experiments"/"data"/"nifty_hist"
all_d = sorted(p.stem for p in HIST.glob("*.jsonl") if not p.stem.startswith("_") and ".gaps" not in p.stem)
batch.TAPE=HIST; batch._CACHE.clear(); batch.DATES=all_d
dates=[x for x in all_d if hb.chain_complete(x)]
tr_d=[d for d in dates if d<"2025-11-01"]; te_d=[d for d in dates if d>="2025-11-01"]
FINAL = {**hb.AGGR, "failed_fade": False, "wall_oi_rising": True, "hour_max": 12,
         "give": 0.10, "strike": "wall", "prox_atr": 1.25, "reject_bars": 2, "hold": 60,
         "fade_call": False, "wall_oi_min": 5_000_000, "corridor": 0, "time_stop_bars": 30}
def run(cfg):
    tr=[t for d in tr_d for t in hf.run(d,cfg)]; te=[t for d in te_d for t in hf.run(d,cfg)]
    a,b=hb.curve_stats(tr),hb.curve_stats(te)
    return a,b
def show(label,cfg):
    a,b=run(cfg)
    print(f"{label:36s} TR n={a['n']:2d} PF={a['pf']:5.2f} net={a['net']:+8.0f} | TE n={b['n']:2d} PF={b['pf']:5.2f} net={b['net']:+8.0f} DD={b['dd']:+7.0f} win={b['win']}/{b['n']}")
print("=== base (as claimed) ===")
show("FINAL", FINAL)
print("\n=== time stop ===")
for v in (None, 15, 20, 25, 30, 35, 40, 45, 60, 90):
    c=dict(FINAL); c.pop("time_stop_bars",None)
    if v is not None: c["time_stop_bars"]=v
    show(f"time_stop_bars={v}", c)
print("\n=== give ===")
for v in (0.05,0.10,0.15,0.20,0.25,0.30):
    c=dict(FINAL); c["give"]=v; show(f"give={v}", c)
print("\n=== hold (trail arm gate) ===")
for v in (0,20,40,60,80,999):
    c=dict(FINAL); c["hold"]=v; show(f"hold={v}", c)
print("\n=== reject_bars ===")
for v in (1,2,3):
    c=dict(FINAL); c["reject_bars"]=v; show(f"reject_bars={v}", c)
print("\n=== hour_max ===")
for v in (10,11,12,13,14,23):
    c=dict(FINAL); c["hour_max"]=v; show(f"hour_max={v}", c)
print("\n=== wall_oi_min ===")
for v in (0,1_000_000,3_000_000,5_000_000,10_000_000):
    c=dict(FINAL); c["wall_oi_min"]=v; show(f"wall_oi_min={v}", c)
print("\n=== sides ===")
for v in (False,True):
    c=dict(FINAL); c["fade_call"]=v; show(f"fade_call={v}", c)
print("\n=== prox ===")
for v in (0.5,0.75,1.0,1.25,1.5,2.0):
    c=dict(FINAL); c["prox_atr"]=v; show(f"prox_atr={v}", c)
print("\n=== stop ===")
for v in (0.10,0.15,0.20,0.25,0.35):
    c=dict(FINAL); c["stop"]=v; show(f"stop={v}", c)
print("\n=== cooldown ===")
for v in (0,5,15,30,60):
    c=dict(FINAL); c["cooldown"]=v; show(f"cooldown={v}", c)
