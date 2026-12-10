import sys
from pathlib import Path
ROOT = Path("/home/mysyntax/Documents/Alphashri/stock-screener-ui")
sys.path.insert(0, str(ROOT/"scripts"/"wall_replay")); sys.path.insert(0, str(ROOT))
import batch, hist_batch as hb, hist_fade as hf
HIST = ROOT/"experiments"/"data"/"nifty_hist"
all_d = sorted(p.stem for p in HIST.glob("*.jsonl") if not p.stem.startswith("_") and ".gaps" not in p.stem)
batch.TAPE = HIST; batch._CACHE.clear(); batch.DATES=all_d
for d, i0, i1 in (("2026-01-12", 150, 240), ("2026-01-27", 100, 200), ("2025-07-21", 20, 120), ("2026-03-23", 180, 250)):
    rs = batch.rows(d)
    print(f"\n=== {d}  expiry {rs[0]['expiry']}  open {float(rs[0]['spot']):.0f} close {float(rs[-1]['spot']):.0f} high {max(float(r['spot']) for r in rs):.0f} low {min(float(r['spot']) for r in rs):.0f}")
    for i in range(max(0,i0), min(len(rs), i1), 10):
        r=rs[i]; w=(r.get("walls") or {}).get("puts") or []
        print(f"  {r['t'][11:16]} spot {float(r['spot']):9.2f} maxpain {float(r.get('max_pain') or 0):8.0f} putwall {w[0]['strike'] if w else 0:7.0f}")
