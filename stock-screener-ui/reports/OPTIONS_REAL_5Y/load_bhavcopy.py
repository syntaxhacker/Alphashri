#!/usr/bin/env python3
"""Build a real NIFTY option panel from NSE F&O bhavcopy CSVs (2020-2025).

Source: github.com/sajal101agrawal/nse-options-last-5-years -> bhavcopy/extracted/fo*BHAV.csv
(same files NSE publishes daily at https://archives.nseindia.com/content/historical/DERIVATIVES/)

One row per (date, expiry, strike, option type) with the day's OPEN/HIGH/LOW/CLOSE,
the official SETTLE_PR, traded CONTRACTS (= volume in lots), OPEN_INT and CHG_IN_OI.

Writes:
  experiments/data/nse_bhavcopy/nifty_opt_eod.parquet   the option panel
  experiments/data/nse_bhavcopy/nifty_fut_eod.parquet   the futures (spot proxy) settle
"""
from __future__ import annotations

import os
import sys
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

import pandas as pd

SRC = Path("/tmp/opencode/nse_bhavcopy_repo/bhavcopy/extracted")
OUT = Path("/home/mysyntax/Documents/Alphashri/stock-screener-ui/experiments/data/nse_bhavcopy")

USE = ["INSTRUMENT", "SYMBOL", "EXPIRY_DT", "EXPIRY_DT_FINAL", "STRIKE_PR",
       "OPTION_TYP", "OPEN", "HIGH", "LOW", "CLOSE", "SETTLE_PR", "CONTRACTS",
       "VAL_INLAKH", "OPEN_INT", "CHG_IN_OI", "TIMESTAMP"]
NUM = ["STRIKE_PR", "OPEN", "HIGH", "LOW", "CLOSE", "SETTLE_PR", "CONTRACTS",
       "VAL_INLAKH", "OPEN_INT", "CHG_IN_OI"]


def one(fn: str):
    """Return (options, futures) for NIFTY from a single daily bhavcopy.

    Two schema generations exist: pre-2024 files carry only EXPIRY_DT
    ('28-Nov-2024'), later ones add EXPIRY_DT_FINAL (ISO '2024-11-28').
    The last files (2025) are space-padded comma-separated, so both the
    header names and the string values need stripping.
    """
    try:
        d = pd.read_csv(fn, skipinitialspace=True, low_memory=False)
    except Exception:
        return None, None
    d.columns = [str(c).strip() for c in d.columns]
    if "SYMBOL" not in d.columns:
        return None, None
    for c in ("SYMBOL", "INSTRUMENT", "OPTION_TYP", "TIMESTAMP",
              "EXPIRY_DT", "EXPIRY_DT_FINAL"):
        if c in d.columns:
            d[c] = d[c].astype(str).str.strip()
    d = d[d["SYMBOL"] == "NIFTY"]
    if not len(d):
        return None, None
    d = d.copy()
    d["date"] = pd.to_datetime(d["TIMESTAMP"], format="%d-%b-%Y", errors="coerce")
    if "EXPIRY_DT_FINAL" in d.columns:
        d["expiry"] = pd.to_datetime(d["EXPIRY_DT_FINAL"], format="%Y-%m-%d",
                                     errors="coerce")
    else:
        d["expiry"] = pd.NaT
    miss = d["expiry"].isna()
    if miss.any() and "EXPIRY_DT" in d.columns:
        d.loc[miss, "expiry"] = pd.to_datetime(
            d.loc[miss, "EXPIRY_DT"], format="%d-%b-%Y", errors="coerce").values
    d = d.dropna(subset=["expiry", "date"])
    if not len(d):
        return None, None
    for c in NUM:
        if c in d.columns:
            d[c] = pd.to_numeric(d[c], errors="coerce")
    opt = d[d["INSTRUMENT"] == "OPTIDX"]
    fut = d[d["INSTRUMENT"] == "FUTIDX"]
    ocols = ["date", "expiry", "STRIKE_PR", "OPTION_TYP", "OPEN", "HIGH", "LOW",
             "CLOSE", "SETTLE_PR", "CONTRACTS", "OPEN_INT", "CHG_IN_OI"]
    fcols = ["date", "expiry", "CLOSE", "SETTLE_PR", "OPEN_INT"]
    for c in ocols:
        if c not in opt.columns:
            opt = opt.assign(**{c: float("nan")})
    for c in fcols:
        if c not in fut.columns:
            fut = fut.assign(**{c: float("nan")})
    return opt[ocols], fut[fcols]
    return (opt[["date", "expiry", "STRIKE_PR", "OPTION_TYP", "OPEN", "HIGH", "LOW",
                 "CLOSE", "SETTLE_PR", "CONTRACTS", "OPEN_INT", "CHG_IN_OI"]],
            fut[["date", "expiry", "CLOSE", "SETTLE_PR", "OPEN_INT"]])


def main() -> None:
    files = sorted(str(p) for p in SRC.glob("fo*BHAV.csv")
                   if not p.name.startswith("._"))
    # case-insensitive glob fallback
    if not files:
        files = sorted(str(p) for p in SRC.glob("fo*bhav.csv")
                       if not p.name.startswith("._"))
    print(f"[load] {len(files)} bhavcopy files", flush=True)
    if not files:
        raise SystemExit(f"no CSVs under {SRC}")

    opts, futs = [], []
    n = int(os.environ.get("LOAD_WORKERS", "8"))
    with ProcessPoolExecutor(max_workers=n) as ex:
        for i, (o, f) in enumerate(ex.map(one, files, chunksize=8), 1):
            if o is not None and len(o):
                opts.append(o)
            if f is not None and len(f):
                futs.append(f)
            if i % 200 == 0:
                print(f"  {i}/{len(files)}", flush=True)

    O = pd.concat(opts, ignore_index=True)
    F = pd.concat(futs, ignore_index=True)
    O = O.rename(columns={"STRIKE_PR": "strike", "OPTION_TYP": "opt",
                          "SETTLE_PR": "settle", "CONTRACTS": "volume",
                          "OPEN_INT": "oi", "CHG_IN_OI": "doi",
                          "OPEN": "open", "HIGH": "high", "LOW": "low",
                          "CLOSE": "close"})
    F = F.rename(columns={"SETTLE_PR": "settle", "CLOSE": "close", "OPEN_INT": "oi"})
    O = O[["date", "expiry", "strike", "opt", "open", "high", "low", "close",
           "settle", "volume", "oi", "doi"]]
    O["opt"] = O["opt"].astype("category")
    O["strike"] = O["strike"].astype("float32")
    for c in ["open", "high", "low", "close", "settle"]:
        O[c] = O[c].astype("float32")
    O["volume"] = O["volume"].astype("int64")
    O["oi"] = O["oi"].astype("int64")
    O["doi"] = O["doi"].astype("int64")
    O = O.sort_values(["date", "expiry", "strike", "opt"]).reset_index(drop=True)
    F = F.sort_values(["date", "expiry"]).reset_index(drop=True)

    OUT.mkdir(parents=True, exist_ok=True)
    O.to_parquet(OUT / "nifty_opt_eod.parquet", index=False)
    F.to_parquet(OUT / "nifty_fut_eod.parquet", index=False)
    print(f"[load] options {len(O):,} rows  {O.date.min().date()} -> {O.date.max().date()}"
          f"  days {O.date.nunique()}  expiries {O.expiry.nunique()}"
          f"  strikes {int(O.strike.min())}-{int(O.strike.max())}")
    print(f"[load] futures {len(F):,} rows  expiries {F.expiry.nunique()}")
    print(f"[load] wrote {OUT}")


if __name__ == "__main__":
    sys.exit(main())
