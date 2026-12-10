import sys, json
from pathlib import Path
ROOT = Path("/home/mysyntax/Documents/Alphashri/stock-screener-ui")
sys.path.insert(0, str(ROOT/"scripts"/"wall_replay")); sys.path.insert(0, str(ROOT))
import batch, hist_batch as hb, hist_fade as hf

HIST = ROOT/"experiments"/"data"/"nifty_hist"
all_d = sorted(p.stem for p in HIST.glob("*.jsonl") if not p.stem.startswith("_") and ".gaps" not in p.stem)
batch.TAPE = HIST; batch._CACHE.clear(); batch.DATES = all_d
dates = [x for x in all_d if hb.chain_complete(x)]
train = [d for d in dates if d < "2025-11-01"]; test=[d for d in dates if d>="2025-11-01"]
print("files", len(all_d), "complete", len(dates), "first", dates[0], "last", dates[-1])
print("train sessions", len(train), "test sessions", len(test))
print("train range", train[0], train[-1], "test range", test[0], test[-1])

FINAL = {**hb.AGGR, "failed_fade": False, "wall_oi_rising": True, "hour_max": 12,
         "give": 0.10, "strike": "wall", "prox_atr": 1.25, "reject_bars": 2, "hold": 60,
         "fade_call": False, "wall_oi_min": 5_000_000, "corridor": 0, "time_stop_bars": 30}
tr=[]
for d in dates: tr += hf.run(d, FINAL)
a=hb.curve_stats([t for t in tr if t["entry_time"][:10]<"2025-11-01"])
b=hb.curve_stats([t for t in tr if t["entry_time"][:10]>="2025-11-01"])
s=hb.curve_stats(tr)
for lab,x in (("TRAIN",a),("TEST",b),("ALL",s)):
    print(f"{lab:6s} n={x['n']:3d} win={x['win']:3d} net={x['net']:+9.0f} PF={x['pf']:5.2f} DD={x['dd']:+8.0f} avg={x['avg']:+6.0f} gross={x['gross']:+.0f} costs={x['costs']:.0f}")
json.dump([{k:t.get(k) for k in ("entry_time","exit_time","opt","strike","entry","exit","net","gross","costs","reason","why","entry_i","best","stop","partial")} for t in tr], open(ROOT/"reports/VERIFICATION/work/fade_trades.json","w"), indent=1, default=str)
