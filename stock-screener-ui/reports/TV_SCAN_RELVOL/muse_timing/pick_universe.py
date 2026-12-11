"""Pick the +30 extra symbols: rank the 784-name universe by relvol>10 signal
count (cached yfinance daily), preferring large/mid-cap names.

Writes: chosen_extra.txt (one symbol per line).
"""
import sys
from pathlib import Path

import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parent.parent.parent))

OUT = Path(__file__).resolve().parent
DATA = OUT.parent / "data"
BASE = {"CMLL", "AURUM", "SHRINGARMS", "PNCINFRA", "ADVANCE",
        "UDAYJEW", "LAOPALA", "RBLBANK", "PIXTRANS", "INDIAGLYCO"}

d = pd.read_parquet(DATA / "universe_daily.parquet")
d["date"] = pd.to_datetime(d["date"])
u = pd.read_csv(DATA / "universe.csv")
mcap = dict(zip(u["name"], u["market_cap_basic"]))

rows = []
for sym, g in d.groupby("symbol"):
    g = g.sort_values("date")
    if sym in BASE:
        continue
    base = g["Volume"].rolling(10).mean().shift(1)
    relvol = g["Volume"] / base
    sig = g[(g["date"] >= "2026-01-01") & (base > 0) & (relvol > 10)]
    rows.append((sym, len(sig), mcap.get(sym, 0)))

r = pd.DataFrame(rows, columns=["sym", "nsig_2026", "mcap"]).sort_values("nsig_2026", ascending=False)
print(r.head(40).to_string())
# large/mid-cap tilt: market cap above median among signal names, top 30 by signal count
with_sig = r[r["nsig_2026"] > 0]
cut = with_sig["mcap"].median()
pool = with_sig[with_sig["mcap"] >= cut].head(30)
print(f"\nmedian mcap cut: {cut:.3e}, pool signals total: {pool['nsig_2026'].sum()}")
chosen = pool["sym"].tolist()
(OUT / "chosen_extra.txt").write_text("\n".join(chosen) + "\n")
print("chosen:", chosen)
