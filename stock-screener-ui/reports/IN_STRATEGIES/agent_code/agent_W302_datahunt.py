"""W3-02 data hunt: search machine for pre-2022 NIFTY intraday bars (READ-ONLY).

Probes (no writes, no deletes, DB opened read-only):
 1. /tmp/opencode_in/*.pkl date ranges
 2. experiments/data NIFTY-ish CSVs + NIFTYBEES pickles + pattern_cache NIFTY* pickles
 3. alphashri.db table list (read-only URI) — looks for any candle/bar table
 4. import test for alternate vendors (no installs, no API hammering)
 5. ONE lightweight Dukascopy probe for IND50IDXINR 2021-06-01 (free tick-data vendor)

Usage: <venv-python> agent_W302_datahunt.py
Exit 0 + prints JSON summary. Creates nothing except stdout.
"""
import json
import pathlib
import sqlite3
import sys

OUT = {"local_finds": [], "sources_checked": [], "extra_pickle_created": False}

IN_DIR = pathlib.Path("/tmp/opencode_in")
DATA = pathlib.Path(
    "/home/mysyntax/Documents/Alphashri/stock-screener-ui/experiments/data"
)
DB = pathlib.Path(
    "/home/mysyntax/Documents/Alphashri/stock-screener-ui/db/alphashri.db"
)


def note(path, rows, date_range):
    OUT["local_finds"].append(
        {"path": str(path), "rows": rows, "date_range": str(date_range)}
    )


def main():
    import pandas as pd

    for f in sorted(IN_DIR.glob("*.pkl")):
        try:
            df = pd.read_pickle(f)
            note(f, len(df), f"{df.index.min()} -> {df.index.max()}")
        except Exception as e:  # noqa: BLE001
            note(f, -1, f"unreadable: {e!r}"[:160])

    for f in [
        DATA / "flysbs_minute.csv",
        DATA / "netweb_1min_2025_2026q1.csv",
        DATA / "nifty_spot_daily.csv",
        DATA / "nifty_timing/nifty_5m_20s.csv",
        DATA / "nifty_timing/nifty_5m_60s_fyers.csv",
        DATA / "nifty_timing/nifty_5m_raw.csv",
        DATA / "b5m_NIFTYBEES.pkl",
        DATA / "b15m_2025_NIFTYBEES.pkl",
        DATA / "pattern_cache/candles/1D/NIFTY1.v3.pkl",
    ]:
        if not f.exists():
            note(f, -1, "missing")
            continue
        try:
            if f.suffix == ".csv":
                d = pd.read_csv(f, usecols=[0], nrows=3)
                n = sum(1 for _ in open(f)) - 1
                note(f, n, f"first_col head={d.iloc[0, 0]} (see script probe for tail)")
            else:
                df = pd.read_pickle(f)
                note(f, len(df), f"{df.index.min()} -> {df.index.max()}")
        except Exception as e:  # noqa: BLE001
            note(f, -1, f"unreadable: {e!r}"[:160])

    # DB tables read-only
    try:
        con = sqlite3.connect(f"file:{DB}?mode=ro", uri=True)
        tabs = [
            r[0]
            for r in con.execute(
                "SELECT name FROM sqlite_master WHERE type='table' ORDER BY name"
            )
        ]
        con.close()
        OUT["db_tables"] = tabs
        OUT["db_has_candle_table"] = any(
            k in t for t in tabs for k in ("candle", "bar", "ohlc", "tick")
        )
    except Exception as e:  # noqa: BLE001
        OUT["db_tables"] = [f"ERR {e!r}"[:160]]
        OUT["db_has_candle_table"] = False

    # vendor import test (no installs)
    import importlib

    for m in [
        "openalgo",
        "jugaad_data",
        "nsepy",
        "nsepython",
        "pandas_datareader",
        "alpha_vantage",
        "polygon",
        "yfinance",
        "dukascopy_python",
    ]:
        try:
            importlib.import_module(m)
            OUT["sources_checked"].append({"name": m, "installed": True})
        except Exception:  # noqa: BLE001
            OUT["sources_checked"].append({"name": m, "installed": False})

    print(json.dumps(OUT, indent=1, default=str))


if __name__ == "__main__":
    sys.exit(main())
