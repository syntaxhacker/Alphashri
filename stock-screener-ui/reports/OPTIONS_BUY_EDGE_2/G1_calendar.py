#!/usr/bin/env python3
"""G1 — Long calendar / time spread on NIFTY options (untested buyer structure).

At entry: SELL the nearest listed expiry (dte>=1) and BUY the next listed
expiry after it, BOTH at the entry-day ATM strike (listed strike nearest the
^NSEI close).  Hold to the near leg's expiry date.  On that date the short near
leg settles at its real published `settle` and the long far leg is closed at its
real published `settle`.  PnL is in premium points per lot (LOT=75).

Fills follow the frozen convention:
  entry long  = raw * (1 + 0.0035 + 0.0015) = raw * 1.005
  entry short = raw * (1 - 0.0035 - 0.0015) = raw * 0.995
  raw entry price = bhavcopy `close` if that strike's volume > 0 that day,
                    else its `settle` (the close is garbage for untraded strikes)
  exit prices = the real published `settle` that day (no wedge), fees on all
  four events.  A 3x-cost column scales the wedge to 3x and the fees to 3x.

Cycles with a missing leg, a non-positive implied near/far price, or a
negative calendar debit are DROPPED and COUNTED.

Entry dates restricted to 2020-04-13 .. 2025-04-30.  Six cells:
  2 option types (CE calendar, PE calendar) x 3 conditions
  (unconditional; |gap|>=1.5%; cheap IV = pooled trailing-365d iv_rank<=0.20).
"""
from __future__ import annotations

import json
import math
import sys
from pathlib import Path

import numpy as np
import pandas as pd
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt

ROOT = Path("/home/mysyntax/Documents/Alphashri/stock-screener-ui")
sys.path.insert(0, str(ROOT / "reports" / "OPTIONS_REAL_5Y"))
from opteng import LOT, leg_fee  # noqa: E402

HERE = ROOT / "reports" / "OPTIONS_BUY_EDGE_2"
OUT = HERE / "out"
FIG = HERE / "figures"
OUT.mkdir(parents=True, exist_ok=True)
FIG.mkdir(parents=True, exist_ok=True)
D = ROOT / "experiments" / "data" / "nse_bhavcopy"

BG, FG, DIM = "#0D1117", "#E6EDF3", "#8B949E"
UP, DN, BLUE, YEL, GREEN, RED = "#3FB950", "#F85149", "#58A6FF", "#D29922", "#3FB950", "#F85149"
SPINE, GRIDC = "#30363D", "#21262D"
plt.rcParams.update({
    "figure.facecolor": BG, "axes.facecolor": BG, "text.color": FG,
    "axes.labelcolor": FG, "xtick.color": DIM, "ytick.color": DIM,
    "axes.edgecolor": SPINE, "grid.color": GRIDC, "font.size": 10})

WEDGE = 0.0035 + 0.0015          # half-spread + slippage
REGIMES = [("2020-2021", pd.Timestamp("2020-04-13"), pd.Timestamp("2021-12-31")),
           ("2022-2023", pd.Timestamp("2022-01-01"), pd.Timestamp("2023-12-31")),
           ("2024-2025", pd.Timestamp("2024-01-01"), pd.Timestamp("2025-04-30"))]
ENTRY_START = pd.Timestamp("2020-04-13")
ENTRY_END = pd.Timestamp("2025-04-30")
CONDS = ["unconditional", "|gap|>=1.5%", "iv_rank<=0.20"]
OPT_TYPES = ["CE", "PE"]


def regime_of(d: pd.Timestamp) -> str:
    for name, a, b in REGIMES:
        if a <= d <= b:
            return name
    return "other"


def real_entry_price(close, volume, settle) -> float | None:
    """close if volume>0 (traded), else settle; None if non-positive."""
    if volume is not None and int(volume) > 0 and close is not None and float(close) > 0:
        return float(close)
    if settle is not None and float(settle) > 0:
        return float(settle)
    return None


def main() -> None:
    print("[G1] loading bhavcopy ...", flush=True)
    opt = pd.read_parquet(D / "nifty_opt_eod.parquet")
    opt["date"] = pd.to_datetime(opt["date"]).dt.normalize()
    opt["expiry"] = pd.to_datetime(opt["expiry"]).dt.normalize()
    opt["opt"] = opt["opt"].astype(str)

    nd = pd.read_parquet(D / "nifty_daily.parquet").sort_index()
    nd.index = pd.to_datetime(nd.index).normalize()
    if nd.index.tz is not None:
        nd.index = nd.index.tz_localize(None)
    spot_close = nd["close"].astype(float)
    gap_series = (nd["open"].astype(float) / nd["close"].astype(float).shift(1)) - 1.0

    atm_iv = pd.read_parquet(D / "atm_iv.parquet")
    atm_iv["date"] = pd.to_datetime(atm_iv["date"]).dt.normalize()
    atm_iv["expiry"] = pd.to_datetime(atm_iv["expiry"]).dt.normalize()
    iv_lookup = {(r.date, r.expiry): float(r.iv)
                 for r in atm_iv.itertuples(index=False)
                 if r.iv is not None and math.isfinite(float(r.iv)) and float(r.iv) > 0}

    # price lookup: (date, expiry, opt, strike) -> (close, volume, settle)
    print("[G1] building price lookup ...", flush=True)
    price_lookup: dict = {}
    for r in opt.itertuples(index=False):
        price_lookup[(r.date, r.expiry, r.opt, float(r.strike))] = (
            float(r.close), int(r.volume), float(r.settle))
    strikes_by_de = {}
    expiries_by_date = {}
    for (d, e), g in opt.groupby(["date", "expiry"]):
        strikes_by_de[(d, e)] = sorted(set(float(x) for x in g["strike"]))
        expiries_by_date.setdefault(d, set()).add(e)

    # pooled IV for iv_rank: every listed expiry's ATM IV per session
    by_date_iv: dict = {}
    for r in atm_iv.itertuples(index=False):
        if r.iv is not None and math.isfinite(float(r.iv)) and float(r.iv) > 0:
            by_date_iv.setdefault(r.date, []).append(float(r.iv))
    iv_dates_sorted = np.array(sorted(by_date_iv))

    def iv_rank_for(d: pd.Timestamp, val: float) -> float:
        """Pooled trailing-365-calendar-day percentile (entry day included) of
        the cycle's own ATM IV against the IVs of ALL listed expiries in the
        trailing 365 days.  Expanding pool; no look-ahead beyond entry day."""
        if not math.isfinite(val):
            return float("nan")
        lo = d - pd.Timedelta(days=365)
        pool_dates = iv_dates_sorted[(iv_dates_sorted >= lo) & (iv_dates_sorted <= d)]
        if len(pool_dates) == 0:
            return float("nan")
        pool = np.concatenate([np.asarray(by_date_iv[x], dtype=float) for x in pool_dates])
        if len(pool) < 30:
            return float("nan")
        pool = np.sort(pool)
        return float(np.searchsorted(pool, val, side="right") / len(pool))

    print("[G1] assembling calendar cycles ...", flush=True)
    dropped = 0
    cycles: list[dict] = []
    entry_dates = sorted(d for d in expiries_by_date if ENTRY_START <= d <= ENTRY_END)
    for d in entry_dates:
        if d not in spot_close.index:
            continue
        sc = float(spot_close.loc[d])
        exps = sorted(e for e in expiries_by_date[d] if (e - d).days >= 1)
        if len(exps) < 2:
            continue
        near, far = exps[0], exps[1]
        near_strikes = strikes_by_de.get((d, near))
        far_strikes = strikes_by_de.get((d, far))
        if not near_strikes or not far_strikes:
            continue
        atm = min(near_strikes, key=lambda k: abs(k - sc))
        if atm not in far_strikes:
            # missing leg for both option types on this date
            dropped += 2
            continue
        far_strikes_set = set(far_strikes)
        iv_near = iv_lookup.get((d, near), float("nan"))
        ivr = iv_rank_for(d, iv_near)
        gappct = gap_series.get(d, float("nan"))
        reg = regime_of(d)
        dte_near = int((near - d).days)
        dte_far = int((far - d).days)

        for ot in OPT_TYPES:
            nr = price_lookup.get((d, near, ot, atm))
            fr = price_lookup.get((d, far, ot, atm))
            if nr is None or fr is None:
                dropped += 1
                continue
            near_raw = real_entry_price(nr[0], nr[1], nr[2])
            far_raw = real_entry_price(fr[0], fr[1], fr[2])
            if near_raw is None or far_raw is None or near_raw <= 0 or far_raw <= 0:
                dropped += 1
                continue

            # exit rows on the near expiry date
            ner = price_lookup.get((near, near, ot, atm))
            fer = price_lookup.get((near, far, ot, atm))
            if ner is None or fer is None:
                dropped += 1
                continue
            underlying_settle = ner[2]   # near leg's row settle is the UNDERLYING
                                          # settlement level (NSE quirk)
            far_exit = fer[2]
            if underlying_settle is None or far_exit is None or float(underlying_settle) <= 0 or float(far_exit) <= 0:
                dropped += 1
                continue
            underlying_settle = float(underlying_settle)
            far_exit = float(far_exit)
            # near leg held to expiry -> cash-settled at INTRINSIC against the
            # published underlying settlement (not the raw underlying level)
            if ot == "CE":
                near_exit_value = max(0.0, underlying_settle - float(atm))
            else:
                near_exit_value = max(0.0, float(atm) - underlying_settle)

            near_entry_1 = near_raw * (1.0 - WEDGE)
            far_entry_1 = far_raw * (1.0 + WEDGE)
            debit_1 = far_entry_1 - near_entry_1
            if debit_1 <= 0:
                dropped += 1
                continue

            fees_1 = (leg_fee(far_entry_1, LOT, "BUY")
                      + leg_fee(near_entry_1, LOT, "SELL")
                      + leg_fee(far_exit, LOT, "SELL")
                      + leg_fee(near_exit_value, LOT, "BUY")) / LOT
            pnl_1 = (far_exit - far_entry_1) + (near_entry_1 - near_exit_value) - fees_1

            near_entry_3 = near_raw * (1.0 - 3.0 * WEDGE)
            far_entry_3 = far_raw * (1.0 + 3.0 * WEDGE)
            fees_3 = (3.0 * (leg_fee(far_entry_3, LOT, "BUY")
                            + leg_fee(near_entry_3, LOT, "SELL"))
                      + 3.0 * (leg_fee(far_exit, LOT, "SELL")
                               + leg_fee(near_exit_value, LOT, "BUY"))) / LOT
            pnl_3 = (far_exit - far_entry_3) + (near_entry_3 - near_exit_value) - fees_3

            # zero-cost (mid fills, no wedge, no fees)
            pnl_0 = (far_exit - far_raw) + (near_raw - near_exit_value)

            be_payout = far_exit - near_exit_value
            be_cost = debit_1 + fees_1
            be_ratio = (be_payout / be_cost) if be_cost > 0 else float("nan")

            cycles.append({
                "date": d, "near": near, "far": far, "opt_type": ot,
                "atm": atm, "dte_near": dte_near, "dte_far": dte_far,
                "pnl_1": float(pnl_1), "pnl_3": float(pnl_3), "pnl_0": float(pnl_0),
                "be_ratio": float(be_ratio), "iv_rank": float(ivr),
                "gap": float(gappct) if gappct is not None and math.isfinite(float(gappct)) else float("nan"),
                "regime": reg,
            })

    print(f"[G1] cycles kept: {len(cycles)}; dropped: {dropped}", flush=True)

    def cond_ok(c: dict, cond: str) -> bool:
        if cond == "unconditional":
            return True
        if cond == "|gap|>=1.5%":
            return math.isfinite(c["gap"]) and abs(c["gap"]) >= 0.015
        if cond == "iv_rank<=0.20":
            return math.isfinite(c["iv_rank"]) and c["iv_rank"] <= 0.20
        return False

    # pooled dte buckets (zero-cost and 1x), all cycles
    le90 = [c for c in cycles if c["dte_far"] <= 90]
    gt90 = [c for c in cycles if c["dte_far"] > 90]
    pooled_le90_zero = float(np.mean([c["pnl_0"] for c in le90])) if le90 else float("nan")
    pooled_gt90_zero = float(np.mean([c["pnl_0"] for c in gt90])) if gt90 else float("nan")
    pooled_le90_1x = float(np.mean([c["pnl_1"] for c in le90])) if le90 else float("nan")
    pooled_gt90_1x = float(np.mean([c["pnl_1"] for c in gt90])) if gt90 else float("nan")
    print(f"[G1] pooled dte_far<=90: n={len(le90)} zero-cost mean={pooled_le90_zero:+.2f} "
          f"1x mean={pooled_le90_1x:+.2f}", flush=True)
    print(f"[G1] pooled dte_far>90:  n={len(gt90)} zero-cost mean={pooled_gt90_zero:+.2f} "
          f"1x mean={pooled_gt90_1x:+.2f}", flush=True)

    # tabulate cells
    rows_out = []
    for ot in OPT_TYPES:
        for cond in CONDS:
            sub = [c for c in cycles if c["opt_type"] == ot and cond_ok(c, cond)]
            if not sub:
                rows_out.append({
                    "structure": f"{ot} calendar", "condition": cond, "n": 0,
                    "mean": float("nan"), "median": float("nan"), "win": float("nan"),
                    "cost3x_mean": float("nan"),
                    "r2020_2021": float("nan"), "r2022_2023": float("nan"),
                    "r2024_2025": float("nan"), "be_ratio_median": float("nan"),
                    "passes_gate": False,
                })
                continue
            pnl1 = np.asarray([c["pnl_1"] for c in sub], dtype=float)
            pnl3 = np.asarray([c["pnl_3"] for c in sub], dtype=float)
            be = np.asarray([c["be_ratio"] for c in sub], dtype=float)
            reg_means = {}
            for name, _, _ in REGIMES:
                rr = [c["pnl_1"] for c in sub if c["regime"] == name]
                reg_means[name] = float(np.mean(rr)) if rr else float("nan")
            gate = (len(sub) >= 30 and float(np.mean(pnl1)) > 0
                    and all(math.isfinite(reg_means[r[0]]) and reg_means[r[0]] > 0
                            for r in REGIMES)
                    and float(np.mean(pnl3)) > 0)
            rows_out.append({
                "structure": f"{ot} calendar", "condition": cond, "n": int(len(sub)),
                "mean": round(float(np.mean(pnl1)), 2),
                "median": round(float(np.median(pnl1)), 2),
                "win": round(float(np.mean(pnl1 > 0)), 4),
                "cost3x_mean": round(float(np.mean(pnl3)), 2),
                "r2020_2021": round(reg_means["2020-2021"], 2),
                "r2022_2023": round(reg_means["2022-2023"], 2),
                "r2024_2025": round(reg_means["2024-2025"], 2),
                "be_ratio_median": round(float(np.nanmedian(be)), 4),
                "passes_gate": bool(gate),
            })

    df_out = pd.DataFrame(rows_out, columns=[
        "structure", "condition", "n", "mean", "median", "win", "cost3x_mean",
        "r2020_2021", "r2022_2023", "r2024_2025", "be_ratio_median",
        "passes_gate"])
    df_out.to_csv(OUT / "G1_calendar.csv", index=False)
    print(df_out.to_string(index=False), flush=True)

    n_pass = int(df_out["passes_gate"].sum())
    best_df = df_out.sort_values("mean", ascending=False).head(6)
    best_list = []
    for r in best_df.itertuples(index=False):
        best_list.append({
            "name": f"{r.structure} | {r.condition}",
            "n": int(r.n),
            "mean": float(r.mean),
            "median": float(r.median),
            "win": float(r.win),
            "regimes": {
                "2020-2021": float(r.r2020_2021),
                "2022-2023": float(r.r2022_2023),
                "2024-2025": float(r.r2024_2025),
            },
            "cost3x_mean": float(r.cost3x_mean),
        })

    # figure
    fig, axes = plt.subplots(1, 2, figsize=(13, 6))
    labels = [f"{r['structure']}\n{r['condition']}" for r in rows_out]
    y = np.arange(len(labels))
    for ax, metric, title in ((axes[0], "mean", "Mean PnL (pts, 1x cost)"),
                              (axes[1], "cost3x_mean", "Mean PnL (pts, 3x cost)")):
        vals = np.asarray([r[metric] for r in rows_out], dtype=float)
        colors = [GREEN if (math.isfinite(v) and v > 0) else RED for v in vals]
        ax.barh(y, vals, color=colors, edgecolor=SPINE, height=0.62)
        ax.axvline(0, color=DIM, linewidth=1)
        ax.set_yticks(y)
        ax.set_yticklabels(labels, fontsize=8)
        ax.invert_yaxis()
        ax.set_title(title, color=FG, fontsize=11)
        ax.grid(True, axis="x", alpha=0.3)
        for i, v in enumerate(vals):
            if math.isfinite(v):
                ax.text(v, i, f" {v:+.1f}", va="center", ha="left" if v >= 0 else "right",
                        color=FG, fontsize=8)
    fig.suptitle("G1 — Long calendar / time spread (NIFTY options)", color=FG, fontsize=12)
    fig.tight_layout(rect=[0, 0, 1, 0.96])
    fig.savefig(FIG / "G1_calendar.png", dpi=150, facecolor=BG)
    plt.close(fig)

    if n_pass > 0:
        headline = "At least one calendar cell cleared the gate."
    else:
        headline = "No calendar cell cleared the gate; the buyer's vol-premium loss is not rescued by this time spread."

    result = {
        "status": "complete",
        "gate": "pass" if n_pass > 0 else "fail",
        "n_variants_tried": 6,
        "headline": headline,
        "best": best_list,
        "notes": (
            "Method: long calendar (sell nearest listed expiry dte>=1, buy the next "
            "listed expiry after it) at the entry-day ATM strike (listed strike "
            "nearest the ^NSEI close); held to the near leg's expiry. The near leg "
            "is cash-settled at INTRINSIC against the published underlying "
            "settlement (the bhavcopy `settle` on an expiring row is the "
            "underlying level, not an option premium); the far leg is closed at "
            "its option `settle`. PnL = (far_settle_exit - far_entry_px) + "
            "(near_entry_px - near_intrinsic_exit) - fees on all four events. Entry fills: long pays 1.005x, short "
            "receives 0.995x of the real entry price (close if volume>0 else settle); "
            "exits at the real published settle with no wedge. 3x column uses a "
            "3x wedge on entry fills and a 3x fee load (entry fees recomputed at "
            "the 3x-wedge prices, exit fees tripled). iv_rank is the pooled "
            "trailing-365-calendar-day percentile (entry day included) of the near "
            "expiry's ATM IV against the IVs of ALL listed expiries in the trailing "
            "365 days (expanding pool, no look-ahead). gap = entry open / previous "
            "session close - 1 from nifty_daily. Entry dates 2020-04-13..2025-04-30. "
            f"Dropped cycles (missing leg, non-positive implied price, or negative "
            f"calendar debit): {dropped}. Pooled by far-leg dte: "
            f"far_dte<=90 n={len(le90)} zero-cost mean={pooled_le90_zero:+.2f} pts "
            f"(1x mean={pooled_le90_1x:+.2f}); far_dte>90 n={len(gt90)} zero-cost "
            f"mean={pooled_gt90_zero:+.2f} pts (1x mean={pooled_gt90_1x:+.2f}). "
            "No extra strike dimension was added; n_variants_tried=6."
        ),
    }
    (OUT / "G1_result.json").write_text(json.dumps(result, indent=2, default=str))
    print(json.dumps(result, default=str))


if __name__ == "__main__":
    main()
