import sys, statistics, math
from collections import defaultdict
from pathlib import Path
ROOT = Path("/home/mysyntax/Documents/Alphashri/stock-screener-ui")
sys.path.insert(0, str(ROOT/"scripts"/"wall_replay")); sys.path.insert(0, str(ROOT))
import batch, hist_batch as hb, hist_fade as hf
TAPE=ROOT/"experiments"/"data"/"nifty_tape"
FIN = {**hb.AGGR, "failed_fade": False, "wall_oi_rising": True, "hour_max": 12,
       "give": 0.10, "strike": "wall", "prox_atr": 1.25, "reject_bars": 2, "hold": 60,
       "fade_call": False, "wall_oi_min": 5_000_000, "corridor": 0, "time_stop_bars": 30}
live=sorted(p.stem for p in TAPE.glob("2026-*.jsonl") if ".gaps" not in p.stem)
batch.TAPE=TAPE; batch._CACHE.clear(); batch.DATES=live
tr=[]
for d in live: tr += hf.run(d, FIN)
print("live sessions:", len(live), live)
print("live trades:", [(t["entry_time"][:16], t["opt"], int(t["strike"]), t["entry"], t["exit"], t["reason"], round(t["net"])) for t in tr])
print("live net", round(sum(t["net"] for t in tr)))

# partial contribution
HIST=ROOT/"experiments"/"data"/"nifty_hist"
all_d=sorted(p.stem for p in HIST.glob("*.jsonl") if not p.stem.startswith("_") and ".gaps" not in p.stem)
batch.TAPE=HIST; batch._CACHE.clear(); batch.DATES=all_d
dates=[x for x in all_d if hb.chain_complete(x)]
tr2=[t for d in dates for t in hf.run(d,FIN)]
part=[t for t in tr2 if t.get("partial")]
print(f"\npartials taken on {len(part)}/{len(tr2)} trades; partial net = {sum(t.get('partial_net',0) for t in tr2):+.0f} of {sum(t['net'] for t in tr2):+.0f}")
# per-session stats
bys=defaultdict(list)
for t in tr2: bys[t["entry_time"][:10]].append(t["net"])
v=[sum(x) for x in bys.values()]
print(f"sessions traded: {len(v)}  mean {statistics.mean(v):+.0f}  t={statistics.mean(v)/(statistics.stdev(v)/math.sqrt(len(v))):.2f}")
print("  n trades/session:", {k:len(x) for k,x in bys.items()})
# relative contribution
s=sorted(tr2, key=lambda t:-t["net"])
print("  top-3 share of net: %.0f%%" % (100*sum(t["net"] for t in s[:3])/sum(t["net"] for t in tr2)))
print("  net if every trade exited at entry (costs only): %.0f" % sum(-t["costs"] for t in tr2))
