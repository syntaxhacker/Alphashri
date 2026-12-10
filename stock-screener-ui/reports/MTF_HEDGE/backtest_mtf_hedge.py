"""
MTF + options-hedge backtest (READ-ONLY research).

ENGINE 1 — INDEX (real option prices, continuous hold)
    Underlying  : NIFTY 50 daily close, used as a NIFTYBEES-equivalent
                  (price return + dividend accrual on the notional).
    Hedge prices: NSE F&O bhavcopy EOD IVs
                  experiments/data/nse_bhavcopy/nifty_opt_eod.parquet
    Window      : 2020-04 .. 2025-04 (bhavcopy coverage).
    Mechanics   : fixed share count (what MTF actually is — no daily rebalance),
                  debt accrues 0.04%/day, option rolls every monthly expiry,
                  put marked daily on the fitted IV surface, Zerodha square-off
                  rule applied on every close.

ENGINE 2 — 65 STOCKS (real equity prices, MODELLED puts)
    Universe    : 65 NSE large caps, 15-min bars, calendar 2025
                  experiments/data/b15m_2025_*.pkl
    Put prices  : Black-Scholes at IV = clip(1.15 * RV20, 0.15, 0.50).
                  No single-stock option quotes exist in this repo, so engine 2
                  reports DISTRIBUTIONS (how often you get squared off, what the
                  median month looks like) and never a CAGR.

Outputs CSV into reports/MTF_HEDGE/.
"""
from __future__ import annotations

import glob
import os
from dataclasses import dataclass

import numpy as np
import pandas as pd
from scipy.stats import norm

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.abspath(os.path.join(HERE, "..", ".."))
DATA = os.path.join(REPO, "experiments", "data")
BHAV = os.path.join(DATA, "nse_bhavcopy")

# ---------------------------------------------------------------- parameters
RATE_PER_DAY = 0.0004          # Zerodha MTF: 0.04%/day on funded amount
R_FREE = 0.065
DIV_YIELD = 0.012              # accrued on notional
BROKERAGE_MTF = 20.0
STT_DELIVERY = 0.001
STAMP_DELIVERY = 0.00015
EXCH_EQUITY = 0.0000297
SEBI = 0.000001
GST = 0.18
PLEDGE_FEE = 15.0 * (1 + GST)
UNPLEDGE_FEE = 15.0 * (1 + GST)
DP_SELL = 13.5 * (1 + GST)
SQ_OFF_FEE = 50.0 * (1 + GST)

BROKERAGE_OPT = 20.0
STT_OPT_SELL = 0.00125
EXCH_OPT = 0.00035
STAMP_OPT_BUY = 0.00003

CAPITAL = 100_000.0
TRIGGER_FRAC = 0.20
HARD_FRAC = 0.80
MIN_TENOR, MAX_TENOR = 20, 45


# ------------------------------------------------------------------- pricing
def bs_price(S, K, T, sigma, r, q, kind):
    if T <= 0 or sigma <= 0 or S <= 0:
        return max(0.0, (K - S) if kind == "PE" else (S - K))
    sq = sigma * np.sqrt(T)
    d1 = (np.log(S / K) + (r - q + 0.5 * sigma ** 2) * T) / sq
    d2 = d1 - sq
    if kind == "PE":
        return K * np.exp(-r * T) * norm.cdf(-d2) - S * np.exp(-q * T) * norm.cdf(-d1)
    return S * np.exp(-q * T) * norm.cdf(d1) - K * np.exp(-r * T) * norm.cdf(d2)


def _bs_vec(S, K, T, sigma, r, q, is_put):
    sq = sigma * np.sqrt(T)
    d1 = (np.log(S / K) + (r - q + 0.5 * sigma ** 2) * T) / sq
    d2 = d1 - sq
    call = S * np.exp(-q * T) * norm.cdf(d1) - K * np.exp(-r * T) * norm.cdf(d2)
    put = K * np.exp(-r * T) * norm.cdf(-d2) - S * np.exp(-q * T) * norm.cdf(-d1)
    return np.where(is_put, put, call)


# --------------------------------------------------------------------- costs
def equity_costs(buy_value: float, sell_value: float, is_mtf: bool = True) -> float:
    buy_brok = min(BROKERAGE_MTF, buy_value * 0.003) if is_mtf else 0.0
    sell_brok = min(BROKERAGE_MTF, sell_value * 0.003) if is_mtf else 0.0
    buy = buy_brok + buy_value * STAMP_DELIVERY + buy_value * EXCH_EQUITY + buy_value * SEBI
    buy += GST * (buy_brok + buy_value * EXCH_EQUITY + buy_value * SEBI)
    sell = sell_brok + sell_value * STT_DELIVERY + sell_value * EXCH_EQUITY + sell_value * SEBI
    sell += GST * (sell_brok + sell_value * EXCH_EQUITY + sell_value * SEBI)
    fixed = (PLEDGE_FEE + UNPLEDGE_FEE + DP_SELL) if is_mtf else 0.0
    return buy + sell + fixed


def option_costs(premium_paid: float, premium_received: float = 0.0) -> float:
    buy = BROKERAGE_OPT + premium_paid * (STAMP_OPT_BUY + EXCH_OPT)
    buy += GST * (BROKERAGE_OPT + premium_paid * EXCH_OPT)
    sell = BROKERAGE_OPT + premium_received * (STT_OPT_SELL + EXCH_OPT)
    sell += GST * (BROKERAGE_OPT + premium_received * EXCH_OPT)
    return buy + sell


# ------------------------------------------------------- index option surface
def load_index_options():
    o = pd.read_parquet(os.path.join(BHAV, "nifty_opt_eod.parquet"))
    o["date"] = pd.to_datetime(o["date"])
    o["expiry"] = pd.to_datetime(o["expiry"])
    o = o[(o.close > 0) & (o.strike > 0)]
    n = pd.read_parquet(os.path.join(BHAV, "nifty_daily.parquet"))
    n.index = pd.to_datetime(n.index)
    return o, n.sort_index()["close"]


def build_iv_surface(opts: pd.DataFrame, spot: pd.Series) -> pd.DataFrame:
    df = opts.copy()
    df["spot"] = df["date"].map(spot)
    df = df.dropna(subset=["spot"])
    df["dte"] = (df["expiry"] - df["date"]).dt.days
    df = df[(df["dte"] >= 1) & (df["dte"] <= 60)]
    m = df["strike"] / df["spot"]
    df = df[(m >= 0.80) & (m <= 1.12)]
    df["T"] = df["dte"] / 365.0
    S = df["spot"].to_numpy(float)
    K = df["strike"].to_numpy(float)
    T = df["T"].to_numpy(float)
    P = df["close"].to_numpy(float)
    is_put = (df["opt"] == "PE").to_numpy()
    lo = np.full_like(P, 1e-4)
    hi = np.full_like(P, 3.0)
    for _ in range(60):
        mid = 0.5 * (lo + hi)
        under = _bs_vec(S, K, T, mid, R_FREE, DIV_YIELD, is_put) < P
        lo = np.where(under, mid, lo)
        hi = np.where(under, hi, mid)
    df["iv"] = 0.5 * (lo + hi)
    return df[df["iv"].between(0.04, 1.50)]


def get_surface() -> pd.DataFrame:
    path = os.path.join(HERE, "_iv_surface_cache.parquet")
    if os.path.exists(path):
        return pd.read_parquet(path)
    opts, spot = load_index_options()
    surf = build_iv_surface(opts, spot)
    surf.to_parquet(path, index=False)
    return surf


_SURF_IDX = None


def _build_surface_index() -> dict:
    """{(date, expiry): {"PE": (strikes, ivs), "CE": (strikes, ivs)}}"""
    global _SURF_IDX
    if _SURF_IDX is not None:
        return _SURF_IDX
    surf = get_surface()
    surf = surf.assign(mny=surf["strike"] / surf["spot"])
    idx: dict = {}
    for (d, e), day in surf.groupby(["date", "expiry"], sort=False):
        rec = {}
        atm = day[(day["mny"] - 1.0).abs() <= 0.02]["iv"]
        rec["atm"] = float(atm.median()) if len(atm) else float(day["iv"].median())
        for opt, grp in day.groupby("opt", sort=False):
            grp = grp.sort_values("strike")
            rec[opt] = (grp["strike"].to_numpy(float), grp["iv"].to_numpy(float))
        idx[(d, e)] = rec
    _SURF_IDX = idx
    return idx


def iv_for_strike(date, expiry, strike: float, kind: str, n_near: int = 5):
    idx = _build_surface_index()
    rec = idx.get((date, expiry))
    if not rec or kind not in rec or kind not in ("PE", "CE"):
        return None
    ks, ivs = rec[kind]
    if len(ks) == 0:
        return None
    pos = np.searchsorted(ks, strike)
    lo = max(0, pos - n_near // 2)
    hi = min(len(ks), lo + n_near)
    sel = ivs[lo:hi]
    sel = sel[np.isfinite(sel)]
    if not len(sel):
        return None
    atm = rec.get("atm", np.nan)
    iv = float(np.median(sel))
    if np.isfinite(atm) and atm > 0:
        # index put skew at 3-10% OTM is ~1.15-1.5x ATM; clamp stale prints out
        iv = float(np.clip(iv, 0.85 * atm, 1.70 * atm))
    return float(np.clip(iv, 0.06, 0.80))


def expiries_on(date) -> list:
    idx = _build_surface_index()
    return sorted(idx_by_date(idx).get(date, []))


def idx_by_date(idx) -> dict:
    out: dict = {}
    for (d, e) in idx.keys():
        out.setdefault(d, []).append(e)
    return out


# ------------------------------------------------------- engine 1: continuous
@dataclass
class Structure:
    name: str
    put_otm: float | None = None
    call_otm: float | None = None


def run_index(lev: float, st: Structure, cap: float = CAPITAL,
              trigger: float = TRIGGER_FRAC, end: str | None = None) -> pd.DataFrame:
    """Fixed-share leveraged hold with a rolled option overlay.

    Returns a daily NAV dataframe.
    """
    _build_surface_index()
    spotdf = pd.read_parquet(os.path.join(BHAV, "nifty_daily.parquet"))
    spotdf.index = pd.to_datetime(spotdf.index)
    spotdf = spotdf.sort_index()
    spot = spotdf["close"]
    first_surface = min(d for (d, _) in _SURF_IDX.keys())
    last_surface = max(d for (d, _) in _SURF_IDX.keys())
    stop = min(pd.Timestamp(end), last_surface) if end else last_surface
    spot = spot.loc[first_surface:stop]
    dates = spot.index

    # monthly roll dates: the last expiry of each calendar month present in data
    all_exp = sorted({e for (_, e) in _SURF_IDX.keys()})
    exps = pd.Series(all_exp, index=all_exp)
    monthly = (exps.groupby([pd.DatetimeIndex(exps.index).year,
                             pd.DatetimeIndex(exps.index).month])
               .max().sort_values().values)
    monthly = pd.DatetimeIndex([pd.Timestamp(x) for x in monthly])
    rolls = [d for d in monthly if d >= dates[0] and d <= dates[-1]]

    S0 = float(spot.iloc[0])
    q = lev * cap / S0
    debt0 = (lev - 1) * cap
    start_costs = equity_costs(lev * cap, lev * cap, True)
    costs_cum = start_costs
    put_pnl_cum = 0.0

    cur = None          # dict: K, expiry, premium, iv
    nav_rows = []
    exited = False

    def put_value(S, row, d):
        if row is None or "K" not in row:
            return 0.0
        rem = max((row["expiry"] - d).days, 0)
        if rem == 0:
            return max(0.0, row["K"] - S)
        iv = iv_for_strike(d, row["expiry"], row["K"], "PE")
        return bs_price(S, row["K"], rem / 365.0, iv or row["iv"], R_FREE,
                        DIV_YIELD, "PE")

    def call_value(S, row, d):
        if row is None or "Kc" not in row:
            return 0.0
        rem = max((row["expiry"] - d).days, 0)
        if rem == 0:
            return max(0.0, S - row["K"])
        iv = iv_for_strike(d, row["expiry"], row["K"], "CE")
        return bs_price(S, row["K"], rem / 365.0, iv or row["iv"], R_FREE,
                        DIV_YIELD, "CE")

    for d in dates:
        S = float(spot.loc[d])
        # roll / settle on expiry dates
        exp_hit = cur is not None and d >= cur["expiry"]
        if exp_hit or cur is None:
            exps_now = expiries_on(d)
            if not exps_now:
                if cur is None:
                    break
                exps_now = []
            # settle old
            if cur is not None:
                pay = max(0.0, cur["K"] - S) * q if "K" in cur else 0.0
                prem = cur["premium"]
                put_pnl_cum += pay - prem
                if "Kc" in cur:
                    cpay = max(0.0, S - cur["Kc"]) * q
                    put_pnl_cum += cur["premium_c"] - cpay
                costs_cum += option_costs(prem, pay)
            # open new
            cands = [pd.Timestamp(e) for e in exps_now if
                     MIN_TENOR <= (pd.Timestamp(e) - d).days <= MAX_TENOR]
            if not cands:
                cur = None
            else:
                exp = min(cands)
                T0 = max((exp - d).days, 1) / 365.0
                newcur = {"expiry": exp, "premium": 0.0, "premium_c": 0.0}
                if st.put_otm:
                    K = round(S * (1 - st.put_otm) / 50) * 50
                    iv = iv_for_strike(d, exp, K, "PE")
                    if iv is None:
                        cur = None
                        continue
                    newcur.update(K=K, iv=iv, premium=bs_price(
                        S, K, T0, iv, R_FREE, DIV_YIELD, "PE") * q)
                if st.call_otm:
                    Kc = round(S * (1 + st.call_otm) / 50) * 50
                    ivc = iv_for_strike(d, exp, Kc, "CE")
                    newcur.update(Kc=Kc, premium_c=(
                        bs_price(S, Kc, T0, ivc, R_FREE, DIV_YIELD, "CE") * q
                        if ivc else 0.0))
                cur = newcur

        days = (d - dates[0]).days
        interest = debt0 * RATE_PER_DAY * days
        pv = put_value(S, cur, d) * q
        cv = call_value(S, cur, d) * q
        prem_out = cur["premium"] if (cur and "K" in cur) else 0.0
        prem_in = cur["premium_c"] if (cur and "Kc" in cur) else 0.0
        div = q * DIV_YIELD * S0 * days / 365.0
        nav = max(0.0, (q * S - debt0 - interest + div + put_pnl_cum
                        + (pv - prem_out) + (prem_in - cv) - costs_cum))

        # Zerodha square-off on the position's own loss
        if not exited and lev > 1 and (S0 - S) * q > trigger * debt0:
            exited = True
            exit_costs = equity_costs(q * S0, q * S, True)
            nav -= exit_costs
            nav_rows.append(dict(date=d, nav=nav, S=S, lev=lev,
                                 struct=st.name, forced=True))
            break

        nav_rows.append(dict(date=d, nav=nav, S=S, lev=lev, struct=st.name,
                             forced=False))
    df = pd.DataFrame(nav_rows)
    if not df.empty:
        df["nav_pct"] = df["nav"] / cap
    return df


# ------------------------------------------------- engine 2: stock cross-section
def load_stock_daily() -> dict[str, pd.Series]:
    """Daily closes from the 2025 15-min bars.

    Excludes SIEMENS (Siemens Energy India demerger ex-date 2025-04-07, a -42%
    "return" that is not a loss) and drops 2025-03-28 (broken bar affecting at
    least INDUSINDBK -37% and BDL +28%).
    """
    out = {}
    for f in sorted(glob.glob(os.path.join(DATA, "b15m_2025_*.pkl"))):
        sym = os.path.basename(f).split("b15m_2025_")[1][:-4]
        if sym == "SIEMENS":
            continue
        d = pd.read_pickle(f)
        day = d["close"].resample("1D").last().dropna()
        idx = pd.to_datetime(day.index)
        idx = idx.tz_localize(None) if idx.tz is not None else idx
        day.index = idx.normalize()
        day = day[~day.index.duplicated()]
        day = day[day.index != pd.Timestamp("2025-03-28")]
        out[sym] = day
    return out


def run_stock(lev: float, put_otm: float | None, cap: float = CAPITAL,
              iv_mult: float = 1.15, trigger: float = TRIGGER_FRAC) -> pd.DataFrame:
    daily = load_stock_daily()
    rows = []
    for sym, s in daily.items():
        rv = s.pct_change().rolling(20).std() * np.sqrt(252)
        entries = pd.Series(s.index, index=s.index).groupby(
            [s.index.year, s.index.month]).first().sort_values().values
        entries = pd.DatetimeIndex(entries)
        for i, t in enumerate(entries[:-1]):
            if t not in s.index:
                continue
            exp = entries[i + 1]
            win = s[(s.index >= t) & (s.index <= exp)]
            if len(win) < 5:
                continue
            S0 = float(s.loc[t])
            N = lev * cap
            D = (lev - 1) * cap
            days = max((win.index[-1] - t).days, 1)
            T = days / 365.0
            rv_prev = rv.loc[:t].iloc[-1]
            iv = float(np.clip((rv_prev if np.isfinite(rv_prev) else 0.30) * iv_mult,
                               0.15, 0.50))
            Kp = prem = 0.0
            if put_otm is not None:
                Kp = S0 * (1 - put_otm)
                prem = bs_price(S0, Kp, T, iv, R_FREE, 0.0, "PE") / S0

            forced = None
            S1 = float(win.iloc[-1])
            if D > 0:
                for d in win.index:
                    Sd = float(s.loc[d])
                    if (S0 - Sd) * N / S0 > trigger * D:
                        forced, S1 = d, Sd
                        break
            eq_pnl = (S1 / S0 - 1.0) * N
            pay = max(0.0, Kp - S1) / S0 if Kp else 0.0
            hedge = (pay - prem) * N
            interest = D * RATE_PER_DAY * days
            costs = equity_costs(N, N + eq_pnl, True) + option_costs(prem * N)
            if forced is not None:
                costs += SQ_OFF_FEE
            rows.append(dict(sym=sym, lev=lev,
                             put=("none" if put_otm is None else put_otm),
                             entry=t, ret=eq_pnl / N, iv=iv, prem_pct=prem,
                             forced=forced is not None, trigger=trigger,
                             pnl=eq_pnl + hedge - interest - costs,
                             pnl_pct=(eq_pnl + hedge - interest - costs) / cap,
                             stock_ret=S1 / S0 - 1))
    return pd.DataFrame(rows)


# --------------------------------------------------------------------- driver
def nav_stats(df: pd.DataFrame, cap: float = CAPITAL) -> dict:
    nav = df["nav"].to_numpy(float)
    d = pd.to_datetime(df["date"])
    years = (d.iloc[-1] - d.iloc[0]).days / 365.0
    nav = np.maximum(nav, 1.0)
    peak = np.maximum.accumulate(nav)
    dd = float((nav / peak - 1).min())
    tot = nav[-1] / cap
    cagr = tot ** (1 / years) - 1 if tot > 0 else -1.0
    r = pd.Series(nav, index=d).pct_change().dropna()
    return dict(months=round(years * 12, 1),
                terminal=round(float(nav[-1]), 0),
                total_ret=round((tot - 1) * 100, 1),
                cagr=round(cagr * 100, 2),
                vol=round(float(r.std() * np.sqrt(252)) * 100, 1),
                max_dd=round(dd * 100, 1),
                forced=bool(df["forced"].any()))


def main() -> None:
    structures = [
        Structure("A_unhedged"),
        Structure("B_put_3", put_otm=0.03),
        Structure("C_put_5", put_otm=0.05),
        Structure("D_put_8", put_otm=0.08),
        Structure("E_collar_5_5", put_otm=0.05, call_otm=0.05),
        Structure("F_collar_5_8", put_otm=0.05, call_otm=0.08),
    ]
    rows, trades = [], []
    for trig in (0.20, 0.80):
        for lev in (1.0, 2.0, 3.0, 4.0, 5.0):
            for st in structures:
                nav = run_index(lev, st, trigger=trig)
                if nav.empty:
                    continue
                nav["trigger"] = trig
                trades.append(nav)
                r = nav_stats(nav)
                r.update(lev=lev, struct=st.name, trigger=trig)
                rows.append(r)
    pd.concat(trades, ignore_index=True).to_csv(
        os.path.join(HERE, "data_backtest_index_nav.csv"), index=False)
    idx = pd.DataFrame(rows)
    idx.to_csv(os.path.join(HERE, "data_backtest_index_summary.csv"), index=False)
    print("=== ENGINE 1: NIFTY (NIFTYBEES proxy), continuous hold 2020-04..2025-04 ===")
    print(idx.to_string(index=False))

    srows, strd = [], []
    for trig in (0.20, 0.80):
        for lev in (1.0, 1.5, 2.0, 3.0, 4.0):
            for put in (None, 0.06, 0.10):
                tr = run_stock(lev, put, trigger=trig)
                if tr.empty:
                    continue
                strd.append(tr)
                srows.append(dict(
                    lev=lev, put=("none" if put is None else f"{put:.0%}"),
                    trigger=trig, n_stock_months=len(tr),
                    median_pnl_pct=round(float(tr.pnl_pct.median()) * 100, 2),
                    mean_pnl_pct=round(float(tr.pnl_pct.mean()) * 100, 2),
                    pct_negative=round(float((tr.pnl_pct < 0).mean()) * 100, 1),
                    pct_forced=round(float(tr.forced.mean()) * 100, 1),
                    pct_lost_gt40=round(float((tr.pnl_pct < -40).mean()) * 100, 1),
                    median_prem_pct=round(float(tr.prem_pct.median()) * 100, 2),
                    median_iv=round(float(tr.iv.median()) * 100, 1)))
    stt = pd.concat(strd, ignore_index=True)
    stt.to_csv(os.path.join(HERE, "data_backtest_stock_trades.csv"), index=False)
    sts = pd.DataFrame(srows)
    sts.to_csv(os.path.join(HERE, "data_backtest_stock_summary.csv"), index=False)
    print("\n=== ENGINE 2: 65 stocks, one-month MTF holds, 2025 (modelled puts) ===")
    print(sts.to_string(index=False))


if __name__ == "__main__":
    main()
