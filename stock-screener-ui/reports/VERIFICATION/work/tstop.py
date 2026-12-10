import sys, json
from collections import defaultdict
from pathlib import Path
ROOT = Path("/home/mysyntax/Documents/Alphashri/stock-screener-ui")
sys.path.insert(0, str(ROOT/"scripts"/"wall_replay")); sys.path.insert(0, str(ROOT))
import batch, hist_batch as hb, hist_fade as hf
HIST=ROOT/"experiments"/"data"/"nifty_hist"
all_d=sorted(p.stem for p in HIST.glob("*.jsonl") if not p.stem.startswith("_") and ".gaps" not in p.stem)
batch.TAPE=HIST; batch._CACHE.clear(); batch.DATES=all_d
dates=[x for x in all_d if hb.chain_complete(x)]
FIN = {**hb.AGGR, "failed_fade": False, "wall_oi_rising": True, "hour_max": 12,
       "give": 0.10, "strike": "wall", "prox_atr": 1.25, "reject_bars": 2, "hold": 60,
       "fade_call": False, "wall_oi_min": 5_000_000, "corridor": 0, "time_stop_bars": 30}
tr=[t for d in dates for t in hf.run(d,FIN)]; tr.sort(key=lambda t:t["entry_time"])
TIME=[t for t in tr if t["reason"]=="TIME"]
print("== counterfactual: the 8 TIME trades, exits re-run with no time stop ==")
NOSTOP={**FIN}; NOSTOP.pop("time_stop_bars")
tot_now=sum(t["net"] for t in TIME); tot_alt=0
for t in TIME:
    rs=batch.rows(t["entry_time"][:10]); idx={r["t"]:i for i,r in enumerate(rs)}
    ei=idx[t["entry_time"]]
    calls=(rs[ei-1].get("walls") or {}).get("calls") or []
    tgt=(calls[0]["strike"] if calls else 1e9)
    sys.path.insert(0, str(ROOT/"reports"/"VERIFICATION"/"work"))
    import simlib
    sim=simlib.simulate(rs, ei, t["strike"], t["opt"], tgt, NOSTOP)
    alt = sim["net"] if sim else None
    print(f"  {t['entry_time'][:16]} now {t['net']:+7.0f} (TIME at bar {t['exit_time'][11:16]})"
          f"  without the time stop -> {(format(alt,'+8.0f') + ' (' + sim['reason'] + ')') if sim else 'none'}")
    if alt is not None: tot_alt+=alt
print(f"  TIME trades as booked: {tot_now:+.0f}   without the time stop: {tot_alt:+.0f}")

print("\n== path-aware drawdown for the fade book ==")
eq=peak=dpath=0.0
for t in tr:
    rs=batch.rows(t["entry_time"][:10]); idx={r["t"]:i for i,r in enumerate(rs)}
    ei=idx[t["entry_time"]]; xi=idx[t["exit_time"]]
    worst=0.0
    for j in range(ei, xi+1):
        p=hf._px(rs[j],t["strike"],t["opt"])
        if p>0: worst=min(worst,(p-t["entry"])*65)
    trough=eq+min(worst, t["net"]-(-0) , t["gross"])
    eq+=t["net"]; peak=max(peak,eq); dpath=min(dpath, eq-peak, trough+ -t["costs"]-peak)
print(f"  closed-trade DD (as reported): {hb.curve_stats(tr)['dd']:+.0f}")
print(f"  path-aware DD (intra-trade min): {dpath:+.0f}")
