import sys, json, random, statistics, math
from collections import defaultdict
from pathlib import Path
ROOT = Path("/home/mysyntax/Documents/Alphashri/stock-screener-ui")
d=json.load(open(ROOT/"reports/VERIFICATION/work/fade_trades.json"))
nets=[t["net"] for t in sorted(d, key=lambda x:x["entry_time"])]
n=len(nets); mean=statistics.mean(nets); sd=statistics.stdev(nets)
tstat=mean/(sd/math.sqrt(n))
print(f"n={n} mean={mean:+.0f} sd={sd:.0f} t={tstat:.2f}  (df={n-1})")
# bootstrap
rnd=random.Random(7); B=20000
ms=[];pfs=[]
for _ in range(B):
    s=[nets[rnd.randrange(n)] for _ in range(n)]
    m=statistics.mean(s); ms.append(m)
    gw=sum(x for x in s if x>0); gl=-sum(x for x in s if x<0)
    pfs.append(gw/gl if gl else float('inf'))
ms.sort(); pfs2=sorted(p for p in pfs if p<1e9)
print(f"bootstrap 95% CI mean: [{ms[int(.025*B)]:+.0f}, {ms[int(.975*B)]:+.0f}]  P(mean<=0)={sum(1 for x in ms if x<=0)/B:.3f}")
print(f"bootstrap 95% CI PF  : [{pfs2[int(.025*len(pfs2))]:.2f}, {pfs2[int(.975*len(pfs2))]:.2f}]  P(PF<=1)={sum(1 for x in pfs2 if x<=1)/len(pfs2):.3f}")
# PF point
gw=sum(x for x in nets if x>0); gl=-sum(x for x in nets if x<0)
print(f"PF point={gw/gl:.2f}  gross win={gw:+.0f} gross loss={-gl:+.0f}  win rate={sum(1 for x in nets if x>0)}/{n}")
print("\n== concentration ==")
srt=sorted(d, key=lambda x:-x["net"])
def stat(sub,label):
    nn=len(sub); net=sum(t["net"] for t in sub)
    gw=sum(t["net"] for t in sub if t["net"]>0); gl=-sum(t["net"] for t in sub if t["net"]<0)
    print(f"  {label:42s} n={nn:3d} net={net:+8.0f} PF={(gw/gl if gl else 0):5.2f}")
stat(d,"all")
stat(d[1:],"drop single best trade")
stat(d[3:],"drop 3 best trades")
stat([t for t in d if t["entry_time"][:7]!="2026-01"],"drop best month (2026-01)")
stat([t for t in d if t["entry_time"][:7] not in ("2026-01","2025-07")],"drop best 2 months")
stat([t for t in d if t["entry_time"][:10]<"2025-11-01"],"train only")
stat([t for t in d if t["entry_time"][:10]>="2025-11-01"],"test only")
stat([t for t in sorted(d,key=lambda x:-x["net"])[1:] if t["entry_time"][:10]>="2025-11-01"],"test, drop best trade")
stat([t for t in sorted(d,key=lambda x:-x["net"])[2:] if t["entry_time"][:10]>="2025-11-01"],"test, drop 2 best")
print("\n  top trades:", [ (t["entry_time"][:10], round(t["net"])) for t in srt[:5]])
print("  worst:", [ (t["entry_time"][:10], round(t["net"])) for t in srt[-5:]])
te=[t for t in d if t["entry_time"][:10]>="2025-11-01"]
print(f"\n  test n={len(te)} mean={statistics.mean([t['net'] for t in te]):+.0f} "
      f"sd={statistics.stdev([t['net'] for t in te]):.0f} t={statistics.mean([t['net'] for t in te])/(statistics.stdev([t['net'] for t in te])/math.sqrt(len(te))):.2f}")
tr=[t for t in d if t["entry_time"][:10]<"2025-11-01"]
print(f"  train n={len(tr)} t={statistics.mean([t['net'] for t in tr])/(statistics.stdev([t['net'] for t in tr])/math.sqrt(len(tr))):.2f}  (n=5: meaningless)")
print("\n  sensitivity of mean to exit-time assumption (all 21): test-half mean per trade:")
print("   test mean per trade", round(statistics.mean([t['net'] for t in te])))
