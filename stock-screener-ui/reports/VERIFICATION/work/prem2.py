import sys, json, statistics
from pathlib import Path
ROOT = Path("/home/mysyntax/Documents/Alphashri/stock-screener-ui")
sys.path.insert(0, str(ROOT/"scripts"/"wall_replay")); sys.path.insert(0, str(ROOT))
import batch, hist_batch as hb, hist_premium as hp, premium_report as pr
HIST = ROOT/"experiments"/"data"/"nifty_hist"
ds = hp.dates(); batch.TAPE=HIST; batch._CACHE.clear(); batch.DATES=ds
ds=[d for d in ds if hb.chain_complete(d)]
train=[d for d in ds if d<"2025-11-01"]; test=[d for d in ds if d>="2025-11-01"]
print("== all 7 structures evaluated in premium_report.STRUCTS ==")
print(f"{'structure':34s} {'TRn':>4s} {'TRPF':>5s} {'TRnet':>8s} | {'TEn':>4s} {'TEPF':>5s} {'TEnet':>8s} {'TEDD':>8s}")
for key,label,cfg in pr.STRUCTS:
    a=[t for d in train for t in hp.run(d,cfg)]; b=[t for d in test for t in hp.run(d,cfg)]
    sa,sb=hp.stats(a),hp.stats(b)
    print(f"{label:34s} {sa[0]:4d} {sa[3]:5.2f} {sa[2]:+8.0f} | {sb[0]:4d} {sb[3]:5.2f} {sb[2]:+8.0f} {sb[4]:+8.0f}")
