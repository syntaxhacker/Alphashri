import sys, json, statistics, math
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
A=[t for d in train for t in hp.run(d,CFG)]; B=[t for d in test for t in hp.run(d,CFG)]
sa, sb = hp.stats(A), hp.stats(B)
print(f"train n={sa[0]} win={sa[1]} net={sa[2]:+.0f} PF={sa[3]:.2f} DD={sa[4]:+.0f}")
print(f"test  n={sb[0]} win={sb[1]} net={sb[2]:+.0f} PF={sb[3]:.2f} DD={sb[4]:+.0f}")
print("sessions train", len(train), "test", len(test))
json.dump([{k:(v if k!="legs" else v) for k,v in t.items()} for t in A+B],
          open(ROOT/"reports/VERIFICATION/work/prem_trades.json","w"), indent=1, default=str)

print("\n== OTM enforcement check (call >= ATM+50, put <= ATM-50) ==")
bad=0; margins=[]
for t in A+B:
    a = hp.atm(t["spot"])
    for k,o,s in t["legs"]:
        if o=="CE" and k < a+50: bad+=1; print("  VIOLATION call", t["entry_time"], k, a)
        if o=="PE" and k > a-50: bad+=1; print("  VIOLATION put", t["entry_time"], k, a)
    ce=[k for k,o,s in t["legs"] if o=="CE"][0]; pe=[k for k,o,s in t["legs"] if o=="PE"][0]
    margins.append((ce-a, a-pe))
print(f"  violations {bad} / {len(A+B)} trades")
print(f"  call OTM distance: min {min(m[0] for m in margins):.0f} max {max(m[0] for m in margins):.0f}")
print(f"  put  OTM distance: min {min(m[1] for m in margins):.0f} max {max(m[1] for m in margins):.0f}")

print("\n== credit / cost / net distribution ==")
allt=sorted(A+B, key=lambda t:t["entry_time"])
print("  credit range", min(t["credit"] for t in allt), max(t["credit"] for t in allt))
print("  mean cost/trade", round(statistics.mean([t["costs"] for t in allt])))
print("  mean credit", round(statistics.mean([t["credit"] for t in allt])))
worst=sorted(allt,key=lambda t:t["net"])[:5]
print("  worst:", [(t["entry_time"][:10], round(t["net"]), round(t["credit"])) for t in worst])
best=sorted(allt,key=lambda t:-t["net"])[:5]
print("  best: ", [(t["entry_time"][:10], round(t["net"]), round(t["credit"])) for t in best])
print("  exit reasons:", {k:(len(v),round(sum(x['net'] for x in v))) for k,v in
      [(k,[t for t in allt if t['reason']==k]) for k in {t['reason'] for t in allt}]})
