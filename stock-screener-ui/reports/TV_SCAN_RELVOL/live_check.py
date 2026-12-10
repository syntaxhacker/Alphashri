"""Live check — where are the watchlist names right now vs their levels?

Uses the Upstox V3 API for today's intraday candles + the cached daily bars for
the signal session (Tue 13 Oct 2026) levels.

Run: stock-screener-ui/.venv/bin/python reports/TV_SCAN_RELVOL/live_check.py
"""
import sys
from datetime import datetime
from pathlib import Path

import pandas as pd

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
from market_data.market_data import fetch_candles, get_api_client  # noqa: E402

OUT = Path(__file__).resolve().parent
DATA = OUT / "data"
IST = "Asia/Kolkata"

WATCH = ["CMLL", "AURUM", "SHRINGARMS", "PNCINFRA", "ADVANCE",
         "UDAYJEW", "LAOPALA", "RBLBANK", "PIXTRANS", "INDIAGLYCO"]

# signal-session levels (Tue 13 Oct) cached earlier
SIGNAL = {}
for s in WATCH:
    f = DATA / f"upstox_daily_{s}.parquet"
    if f.exists():
        d = pd.read_parquet(f)
        SIGNAL[s] = d.iloc[-1]

api = get_api_client()
now = datetime.now(pd.Timestamp.now(tz=IST).tzinfo)
print(f"IST now: {now:%Y-%m-%d %H:%M:%S}   (NSE session 09:15-15:30)\n")


def today_ohlc(sym):
    df = fetch_candles(sym, tf=5, from_date="2026-10-14", to_date="2026-10-14", api_client=api)
    if df is None or df.empty:
        return None
    df = df.copy()
    df.index = df.index.tz_convert(IST)
    reg = df[df.index.normalize().strftime("%Y-%m-%d") == "2026-10-14"]
    if reg.empty:
        return None
    return {
        "open": float(reg["open"].iloc[0]),
        "high": float(reg["high"].max()),
        "low": float(reg["low"].min()),
        "last": float(reg["close"].iloc[-1]),
        "vol": float(reg["volume"].sum()),
        "bars": len(reg),
        "last_ts": reg.index[-1].strftime("%H:%M"),
    }


rows = []
print(f"{'sym':11}{'13Oct close':>12}{'open':>9}{'gap%':>7}{'last':>9}{'chg%':>7}"
      f"{'today H':>9}{'today L':>9}{'vs stop':>9}{'to T1':>8}")
for s in WATCH:
    sig = SIGNAL.get(s)
    t = today_ohlc(s)
    if sig is None or t is None:
        print(f"  {s:11}   no data")
        continue
    c = float(sig["close"]); sh = float(sig["high"]); sl = float(sig["low"])
    gap = (t["open"] / c - 1) * 100
    chg = (t["last"] / c - 1) * 100
    vs_stop = (t["last"] / sh - 1) * 100      # <0 means below the stop level -> good for a short
    to_t1 = (t["last"] / sl - 1) * 100        # distance down to target 1
    rows.append(dict(symbol=s, prev_close=c, open=t["open"], gap=gap, last=t["last"], chg=chg,
                     high=t["high"], low=t["low"], stop=sh, t1=sl,
                     vs_stop=vs_stop, to_t1=to_t1, bars=t["bars"], last_ts=t["last_ts"]))
    print(f"  {s:11}{c:>12,.2f}{t['open']:>9,.2f}{gap:>+7.2f}{t['last']:>9,.2f}{chg:>+7.2f}"
          f"{t['high']:>9,.2f}{t['low']:>9,.2f}{vs_stop:>+9.2f}{to_t1:>+8.2f}")

if rows:
    print("\n=== read (short side: sell at open, buy back at close) ===")
    print(f"{'sym':11}{'gap dir':>9}{'P&L if shorted at OPEN':>24}{'P&L if shorted NOW':>21}{'state':>26}")
    for r in rows:
        pnl_open = -((r["last"] / r["open"] - 1) * 100)
        pnl_now = 0.0
        gd = "UP" if r["gap"] > 0.1 else ("DOWN" if r["gap"] < -0.1 else "flat")
        state = []
        if r["vs_stop"] >= 0:
            state.append("ABOVE stop (fade failed)")
        else:
            state.append("below stop")
        if r["last"] <= r["t1"]:
            state.append("T1 hit")
        print(f"  {r['symbol']:11}{gd:>9}{pnl_open:>23.2f}%{pnl_now:>20.2f}%   {', '.join(state)}")

    pd.DataFrame(rows).to_csv(DATA / "live_check.csv", index=False)
    print(f"\nsaved {DATA / 'live_check.csv'}")
