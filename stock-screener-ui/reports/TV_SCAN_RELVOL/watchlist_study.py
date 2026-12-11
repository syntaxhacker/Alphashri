"""Per-symbol next-day behaviour for tonight's watchlist.

For each watchlist symbol: find every historical day with an elevated relative
volume, then measure what the NEXT session did (gap, open->close, close->close).

Decision reference (from the universe study, n=1939):
    next-day SHORT  mean +0.363%  win 61.2%  PF 1.47
    T gap flat -> SHORT  +0.778%  win 69.2%  PF 2.56
    next-day LONG   mean -0.363%  win 38.3%

Run: stock-screener-ui/.venv/bin/python reports/TV_SCAN_RELVOL/watchlist_study.py
"""
import json
from pathlib import Path

import numpy as np
import pandas as pd
import yfinance as yf

OUT = Path(__file__).resolve().parent
DATA = OUT / "data"

WATCH = ["CMLL", "AURUM", "SHRINGARMS", "PNCINFRA", "ADVANCE",
         "UDAYJEW", "LAOPALA", "RBLBANK", "PIXTRANS", "INDIAGLYCO"]

# universe-level prior (from nextday_study.py) — used to shrink thin samples
UNIV = {"mean": 0.363, "win": 61.2, "n": 1939, "sd": 3.0}

THRESH = 10.0          # primary relvol threshold
THRESH_LO = 5.0        # secondary, for more samples


def load_symbol(sym: str) -> pd.DataFrame | None:
    df = pd.read_parquet(DATA / "universe_daily.parquet", filters=[("symbol", "==", sym)])
    if len(df) >= 80:
        return df
    # not in the cached universe — fetch directly
    try:
        raw = yf.download(f"{sym}.NS", period="3y", interval="1d", auto_adjust=False, progress=False)
        if len(raw) == 0:
            return None
        if hasattr(raw.columns, "levels"):
            raw.columns = [c[0] for c in raw.columns]
        raw = raw.reset_index().rename(columns={"Date": "date"})
        raw["symbol"] = sym
        return raw[["symbol", "date", "Open", "High", "Low", "Close", "Volume"]]
    except Exception:
        return None


def enrich(df: pd.DataFrame) -> pd.DataFrame:
    df = df.sort_values("date").reset_index(drop=True)
    df["date"] = pd.to_datetime(df["date"]).dt.tz_localize(None)
    df["prev_close"] = df["Close"].shift(1)
    df["avg_vol10"] = df["Volume"].rolling(10).mean().shift(1)
    df["relvol"] = df["Volume"] / df["avg_vol10"]
    df["gap"] = (df["Open"] / df["prev_close"] - 1) * 100
    df["o2c"] = (df["Close"] / df["Open"] - 1) * 100
    df["cp"] = (df["Close"] - df["Low"]) / (df["High"] - df["Low"]).replace(0, np.nan)
    df["n_gap"] = (df["Open"].shift(-1) / df["Close"] - 1) * 100
    df["n_o2c"] = (df["Close"].shift(-1) / df["Open"].shift(-1) - 1) * 100
    df["n_c2c"] = (df["Close"].shift(-1) / df["Close"] - 1) * 100
    df["n_low"] = df["Low"].shift(-1)
    df["n_high"] = df["High"].shift(-1)
    return df


def summarise(sym: str, df: pd.DataFrame, thr: float, sign: float) -> dict:
    """sign = -1 to express the SHORT side (matches the universe edge)."""
    s = df[(df.relvol > thr) & df.n_o2c.notna()]
    n = len(s)
    if n == 0:
        return {"symbol": sym, "thr": thr, "n": 0}
    # shrunk estimate: blend this symbol with the universe prior
    w = n / (n + 20.0)                      # weight given to the symbol's own data
    raw = float((sign * s.n_o2c).mean())
    est = w * raw + (1 - w) * UNIV["mean"]
    return {
        "symbol": sym, "thr": thr, "n": n,
        "t1_gap": round(float(s.n_gap.mean()), 2),
        "short_raw": round(raw, 3),
        "short_shrunk": round(est, 3),
        "win": round(float((sign * s.n_o2c > 0).mean() * 100), 1),
        "best": round(float(np.percentile(sign * s.n_o2c, 90)), 2),
        "worst": round(float(np.percentile(sign * s.o2c * 0 + s.n_o2c, 10)) * (1 if sign > 0 else 1), 2),
        "gap_fill": round(float((s.n_low <= s.Close).mean() * 100), 1),
    }


print(f"{'symbol':12}{'hist':>6}{'relvol>10':>10}{'T+1 gap':>9}{'SHORT T+1 raw':>15}"
      f"{'shrunk':>9}{'win%':>7}")
rows = []
for sym in WATCH:
    df = load_symbol(sym)
    if df is None or len(df) < 40:
        print(f"  {sym:12}  insufficient history")
        rows.append({"symbol": sym, "history": 0 if df is None else len(df), "n": 0})
        continue
    df = enrich(df)
    r = summarise(sym, df, THRESH, -1)
    r["history"] = len(df)
    r["days_recent"] = int((df.date >= df.date.max() - pd.Timedelta(days=365)).sum())
    rows.append(r)
    if r["n"]:
        print(f"  {sym:12}{len(df):>6}{r['n']:>10}{r['t1_gap']:>8}%{r['short_raw']:>14}%"
              f"{r['short_shrunk']:>9}%{r['win']:>6}%")
    else:
        print(f"  {sym:12}{len(df):>6}{0:>10}        n/a       n/a   n/a")

print("\n=== broader threshold relvol>5 (more samples, weaker signal) ===")
print(f"{'symbol':12}{'n':>5}{'T+1 gap':>9}{'SHORT T+1':>11}{'shrunk':>9}{'win%':>7}")
for sym in WATCH:
    df = load_symbol(sym)
    if df is None or len(df) < 40:
        continue
    r = summarise(sym, enrich(df), THRESH_LO, -1)
    if r["n"]:
        print(f"  {sym:12}{r['n']:>5}{r['t1_gap']:>8}%{r['short_raw']:>10}%{r['short_shrunk']:>9}%{r['win']:>6}%")

# ---- the tradeable question: does the T+1 gap direction filter help per symbol? ----
print("\n=== T+1 gap-up vs gap-down (SHORT side), all thresholds pooled ===")
print(f"{'symbol':12}{'gap-up n':>9}{'SHORT ret':>11}{'win%':>7}{'gap-dn n':>9}{'SHORT ret':>11}")
detail = {}
for sym in WATCH:
    df = load_symbol(sym)
    if df is None or len(df) < 40:
        continue
    e = enrich(df)
    s = e[(e.relvol > THRESH) & e.n_o2c.notna()]
    if len(s) < 3:
        continue
    up, dn = s[s.n_gap > 0], s[s.n_gap <= 0]
    detail[sym] = {
        "up_n": len(up), "up_short": round(float((-up.n_o2c).mean()), 2) if len(up) else None,
        "up_win": round(float((-up.n_o2c > 0).mean() * 100), 1) if len(up) else None,
        "dn_n": len(dn), "dn_short": round(float((-dn.n_o2c).mean()), 2) if len(dn) else None,
    }
    d = detail[sym]
    print(f"  {sym:12}{d['up_n']:>9}{str(d['up_short'])+'%':>11}{str(d['up_win'])+'%':>7}"
          f"{d['dn_n']:>9}{str(d['dn_short'])+'%':>11}")

(OUT / "watchlist_stats.json").write_text(json.dumps(
    {"rows": rows, "gap_detail": detail,
     "universe_prior": UNIV}, indent=2, default=str))
print(f"\nwrote {OUT / 'watchlist_stats.json'}")
