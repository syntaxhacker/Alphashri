"""TradingView scanner — NSE relative-volume hunting query (the one we use).

Filters (mirrors the TV chart screenshot):
    exchange = NSE
    close            > 100        (Price > 100 INR)
    relative_volume_10d_calc > 10  (Rel vol > 10)
    average_volume_10d_calc  > 200000 (Avg vol 10D > 200K)

Run:  stock-screener-ui/.venv/bin/python reports/TV_SCAN_RELVOL/tv_relvol_scan.py
Writes: reports/TV_SCAN_RELVOL/tv_relvol_scan.csv  (+ prints a table)

Uses the same tradingview_screener Query/Column API as scanners/trending_upside.py.
"""
import sys
from pathlib import Path

import pandas as pd
from tradingview_screener import Column, Query

_REPO_ROOT = Path(__file__).resolve().parents[2]
if str(_REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(_REPO_ROOT))

from api.tv import get_scanner_data  # noqa: E402

OUT = Path(__file__).resolve().parent
LIMIT = 100

# --- edit these to change the screen ---------------------------------------
MIN_PRICE = 100
MIN_RELVOL = 10
MIN_AVG_VOL_10D = 200_000
EXCHANGE = "NSE"
# ---------------------------------------------------------------------------

SELECT = [
    "name", "close", "SMA50", "SMA200",
    "relative_volume_10d_calc", "average_volume_10d_calc",
    "volume", "change", "Perf.W", "market_cap_basic", "sector",
]


def build_query() -> Query:
    return (
        Query()
        .set_markets("india")
        .select(*SELECT)
        .where(
            Column("exchange") == EXCHANGE,
            Column("close") > MIN_PRICE,
            Column("relative_volume_10d_calc") > MIN_RELVOL,
            Column("average_volume_10d_calc") > MIN_AVG_VOL_10D,
        )
        .order_by("relative_volume_10d_calc", ascending=False)
        .limit(LIMIT)
    )


def main() -> None:
    total, df = get_scanner_data(build_query())
    print(f"matched: {total} | returned: {len(df)}")
    if df.empty:
        print("no rows")
        return

    df = df.rename(columns={
        "relative_volume_10d_calc": "relvol",
        "average_volume_10d_calc": "avgvol10d",
        "Perf.W": "chg_1w",
    })
    df["mcap_cr"] = (df["market_cap_basic"] / 1e7).round(0)
    df["avgvol10d"] = df["avgvol10d"].round(0)
    df["vs_sma50_pct"] = ((df["close"] / df["SMA50"] - 1) * 100).round(2)

    cols = ["name", "close", "SMA50", "vs_sma50_pct", "relvol", "avgvol10d",
            "volume", "change", "chg_1w", "mcap_cr", "sector"]
    out = df[cols]
    pd.set_option("display.width", 220)
    pd.set_option("display.max_rows", 200)
    print(out.to_string(index=False))
    out.to_csv(OUT / "tv_relvol_scan.csv", index=False)
    print(f"\nwrote {OUT / 'tv_relvol_scan.csv'}")


if __name__ == "__main__":
    main()
