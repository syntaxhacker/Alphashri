import sys, statistics
from collections import defaultdict
from pathlib import Path
ROOT = Path("/home/mysyntax/Documents/Alphashri/stock-screener-ui")
sys.path.insert(0, str(ROOT/"scripts"/"wall_replay")); sys.path.insert(0, str(ROOT))
import batch, hist_batch as hb, hist_premium as hp
HIST = ROOT/"experiments"/"data"/"nifty_hist"
ds = hp.dates(); batch.TAPE=HIST; batch._CACHE.clear(); batch.DATES=ds
ds=[d for d in ds if hb.chain_complete(d)]
train=[d for d in ds if d<"2025-11-01"]; test=[d for d in ds if d>="2025-11-01"]
CFG={"kind":"strangle","hold_to_expiry":True,"dynamic_skew":100}
LOT=65
allt=[t for d in ds for t in hp.run(d,CFG)]; allt.sort(key=lambda t:t["entry_time"])

# path-aware DD: within each trade the equity dips to its worst mark
eq=0.0; peak=0.0; dd=0.0; dd_closed=0.0; eqc=0.0; peakc=0.0
punkts=[]
for t in allt:
    rs=batch.rows(t["entry_time"][:10]); idx={r["t"]:i for i,r in enumerate(rs)}
    ei=idx[t["entry_time"]]; xi=idx[t["exit_time"]]
    mtm=[]
    for j in range(ei, xi+1):
        g=0.0
        for k,o,s in t["legs"]:
            cur=hp._px(rs[j],k,o) or t["entry"][f"{k}{o}"]
            g+=(t["entry"][f"{k}{o}"]-cur)*(-s)*LOT
        mtm.append(g-t["costs"])
    trough=eq+min(min(mtm), t["net"])
    eq+=t["net"]
    peak=max(peak,eq); dd=min(dd, trough-peak, eq-peak)
    eqc+=t["net"]; peakc=max(peakc,eqc); dd_closed=min(dd_closed, eqc-peakc)
print(f"closed-trade DD (15:15 marks)      : {dd_closed:+.0f}")
print(f"path-aware DD (worst intraday mark): {dd:+.0f}")
print(f"worst single adverse mark          : {min(min(0.0,0.0), 0):+.0f}")

def stat(sub,label):
    gw=sum(t['net'] for t in sub if t['net']>0); gl=-sum(t['net'] for t in sub if t['net']<0)
    print(f"  {label:44s} n={len(sub):3d} net={sum(t['net'] for t in sub):+8.0f} PF={(gw/gl if gl else 0):5.2f} win={sum(1 for t in sub if t['net']>0)}")
te=[t for t in allt if t["entry_time"][:10]>="2025-11-01"]
tr=[t for t in allt if t["entry_time"][:10]<"2025-11-01"]
print("\n== concentration (test half) ==")
stat(te,"test all")
srt=sorted(te,key=lambda t:-t["net"])
stat(te[1:],"test, drop best day")
stat(te[3:],"test, drop 3 best days")
m=defaultdict(float)
for t in te: m[t["entry_time"][:7]]+=t["net"]
print("  by month:", {k:round(v) for k,v in sorted(m.items())})
best_month=max(m,key=m.get)
stat([t for t in te if t["entry_time"][:7]!=best_month],f"test, drop best month ({best_month})")
print("  best 3:", [(t['entry_time'][:10],round(t['net'])) for t in srt[:3]])
print("  worst 3:", [(t['entry_time'][:10],round(t['net'])) for t in srt[-3:]])

print("\n== skew-direction split, per half ==")
for lab,sub in (("train",tr),("test",te)):
    byd=defaultdict(list)
    for t in sub:
        pdc=hp.prev_close(t["entry_time"][:10])
        byd["bull(+100)" if t["spot"]>pdc else "bear(-100)"].append(t["net"])
    for k,v in byd.items():
        gw=sum(x for x in v if x>0); gl=-sum(x for x in v if x<0)
        print(f"  {lab:5s} {k:11s} n={len(v):3d} net={sum(v):+8.0f} PF={(gw/gl if gl else 0):5.2f} win={sum(1 for x in v if x>0)}")

print("\n== trade statistics ==")
import math
def tstat(v):
    return statistics.mean(v)/(statistics.stdev(v)/math.sqrt(len(v)))
print(f"  all  n={len(allt)} mean={statistics.mean([t['net'] for t in allt]):+.0f} t={tstat([t['net'] for t in allt]):.2f}")
print(f"  test n={len(te)} mean={statistics.mean([t['net'] for t in te]):+.0f} t={tstat([t['net'] for t in te]):.2f}")
print(f"  train n={len(tr)} mean={statistics.mean([t['net'] for t in tr]):+.0f} t={tstat([t['net'] for t in tr]):.2f}")
print(f"  credit mean {statistics.mean([t['credit'] for t in allt]):.0f}  worst mark/credit ratio {min(0,0):.1f}")
