import sys, json, statistics, math
from collections import defaultdict
from datetime import datetime
from pathlib import Path
ROOT = Path("/home/mysyntax/Documents/Alphashri/stock-screener-ui")
sys.path.insert(0, str(ROOT/"scripts"/"wall_replay")); sys.path.insert(0, str(ROOT))
import batch, hist_batch as hb, hist_premium as hp
from options_paper import costs
HIST = ROOT/"experiments"/"data"/"nifty_hist"
ds = hp.dates(); batch.TAPE=HIST; batch._CACHE.clear(); batch.DATES=ds
ds=[d for d in ds if hb.chain_complete(d)]
train=[d for d in ds if d<"2025-11-01"]; test=[d for d in ds if d>="2025-11-01"]
CFG={"kind":"strangle","hold_to_expiry":True,"dynamic_skew":100}
LOT=65
allt=[t for d in ds for t in hp.run(d,CFG)]
allt.sort(key=lambda t:t["entry_time"])

print("== 1. intraday mark-to-market (no stop -> 15:15 marks hide the path) ==")
worst=[]
for t in allt:
    rs=batch.rows(t["entry_time"][:10]); idx={r["t"]:i for i,r in enumerate(rs)}
    ei=idx[t["entry_time"]]; xi=idx[t["exit_time"]]
    mtm=[]
    for j in range(ei, xi+1):
        g=0.0
        for k,o,s in t["legs"]:
            cur=hp._px(rs[j],k,o) or t["entry"][f"{k}{o}"]
            g+=(t["entry"][f"{k}{o}"]-cur)*(-s)*LOT
        mtm.append(g)
    # same cost model as the engine: subtract round-trip cost on the worse mark
    cst=t["costs"]
    worst.append((min(mtm)-cst, t["entry_time"][:10], t["net"], min(mtm)))
worst.sort()
print("  5 worst intraday marks (already net of the round-trip cost):")
for w in worst[:8]: print(f"    {w[1]}  worst mark {w[0]:+9.0f}   at-15:15 net {w[2]:+9.0f}")
# equity curve on worst-mark marks
eq=peak=dd=0.0
for w,d,net,_ in sorted(worst, key=lambda x:x[1]):
    eq+=min(net, w); peak=max(peak,eq); dd=min(dd, eq-peak)
print(f"  closed-trade DD (as reported): -15050 (test) / engine all-session DD {hp.stats(allt)[4]:+.0f}")
print(f"  worst-mark equity DD (all sessions): {dd:+.0f}")

print("\n== 2. entry-bar look-ahead: re-price the SAME strikes/exit at the t+1 bar ==")
d1=[]; d2=[]
for t in allt:
    rs=batch.rows(t["entry_time"][:10]); idx={r["t"]:i for i,r in enumerate(rs)}
    ei=idx[t["entry_time"]]; xi=idx[t["exit_time"]]
    n1=n2=0.0
    for k,o,s in t["legs"]:
        e=hp._px(rs[ei+1],k,o) or t["entry"][f"{k}{o}"]
        x=hp._px(rs[xi],k,o) or t["entry"][f"{k}{o}"]
        n2+=costs.option_round_trip_cost(e,x,LOT,is_short=(s==-1))["net_pnl"]
        n1+=costs.option_round_trip_cost(t["entry"][f"{k}{o}"],x,LOT,is_short=(s==-1))["net_pnl"]
    d1.append(n1); d2.append(n2)
print(f"  same-bar entry (as shipped): net {sum(d1):+.0f}")
print(f"  t+1 fill:                    net {sum(d2):+.0f}   delta {sum(d2)-sum(d1):+.0f}")

print("\n== 3. skew sign: is this a directional bet? ==")
bydir=defaultdict(list)
for t in allt:
    pdc=hp.prev_close(t["entry_time"][:10])
    up = t["spot"] > pdc
    bydir["bull (spot>pdc, skew +100)" if up else "bear (skew -100)"].append(t["net"])
for k,v in bydir.items():
    gw=sum(x for x in v if x>0); gl=-sum(x for x in v if x<0)
    print(f"  {k:30s} n={len(v):3d} net={sum(v):+8.0f} PF={(gw/gl if gl else 0):5.2f} win={sum(1 for x in v if x>0)}")
# what does the *no skill* version do: fixed skew 0 and skew -100
for solo in (0, 100, -100):
    tr=[t for d in train for t in hp.run(d,{"kind":"strangle","hold_to_expiry":True,"skew_pts":solo})]
    te=[t for d in test for t in hp.run(d,{"kind":"strangle","hold_to_expiry":True,"skew_pts":solo})]
    a,b=hp.stats(tr),hp.stats(te)
    print(f"  fixed skew {solo:+5d}: TR n={a[0]} PF={a[3]:.2f} net={a[2]:+8.0f} | TE n={b[0]} PF={b[3]:.2f} net={b[2]:+8.0f} DD={b[4]:+8.0f}")

print("\n== 4. leg-vanish fallback count ==")
miss=0
for t in allt:
    rs=batch.rows(t["entry_time"][:10]); idx={r["t"]:i for i,r in enumerate(rs)}
    xi=idx[t["exit_time"]]
    for k,o,s in t["legs"]:
        if hp._px(rs[xi],k,o)<=0: miss+=1
print("  exit-bar legs missing from the chain (P&L forced to 0):", miss)

print("\n== 5. lot-size and cost scaling ==")
print(f"  at LOT=65 net(all)={sum(t['net'] for t in allt):+.0f}; at LOT=75 -> x{(75-65)/65:.3f} = {sum(t['net'] for t in allt)*75/65:+.0f} (approx; costs partly flat)")
print(f"  costs as share of gross: costs={sum(t['costs'] for t in allt):.0f} gross={sum(t['gross'] for t in allt):.0f} net={sum(t['net'] for t in allt):+.0f}")
