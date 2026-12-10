"""Adversarial LONG hunt: find ANY condition under which buying the day AFTER
a high-relative-volume day makes money on NSE. If none exists, prove it.

Inputs (cached, do not rebuild):
  reports/TV_SCAN_RELVOL/data/intraday_features.parquet (1y hourly, 829 syms)
  reports/TV_SCAN_RELVOL/data/universe_daily.parquet     (2y daily, 784 syms)

Outputs (this dir only):
  hunt_results.json, LONG_HUNT_report.html
"""
import json
import numpy as np
import pandas as pd
from pathlib import Path

OUT = Path(__file__).parent
INTRADAY = Path("reports/TV_SCAN_RELVOL/data/intraday_features.parquet")
DAILY = Path("reports/TV_SCAN_RELVOL/data/universe_daily.parquet")
RNG = np.random.default_rng(42)
N_BOOT = 2000


def stats(x: pd.Series) -> dict:
    x = pd.to_numeric(x, errors="coerce").replace([np.inf, -np.inf], np.nan).dropna()
    n = int(x.size)
    if n == 0:
        return dict(n=0, mean=None, median=None, win=None, pf=None,
                    ci_lo=None, ci_hi=None)
    r = x.to_numpy(dtype=float)
    mean = float(r.mean())
    median = float(np.median(r))
    win = float((r > 0).mean() * 100)
    gp = float(r[r > 0].sum()) if (r > 0).any() else 0.0
    gl = float(-r[r < 0].sum()) if (r < 0).any() else 0.0
    pf = float(gp / gl) if gl > 0 else (float("inf") if gp > 0 else 0.0)
    if pf == float("inf"):
        pf = 999.0
    b = RNG.normal(size=(N_BOOT, n)) if False else None
    # vectorised bootstrap of the mean
    idx = RNG.integers(0, n, size=(N_BOOT, n))
    means = r[idx].mean(axis=1)
    lo, hi = float(np.percentile(means, 2.5)), float(np.percentile(means, 97.5))
    return dict(n=n, mean=round(mean, 4), median=round(median, 4),
                win=round(win, 2), pf=round(pf, 3), ci_lo=round(lo, 4),
                ci_hi=round(hi, 4))


def main():
    idf = pd.read_parquet(INTRADAY).copy()
    idf["date"] = pd.to_datetime(idf["date"])
    idf = idf.sort_values(["symbol", "date"]).reset_index(drop=True)
    idf["relvol"] = idf["day_vol"] / idf["avg_day_vol10"]
    g = idf.groupby("symbol", sort=False)
    idf["nx_fh_open"] = g["fh_open"].shift(-1)     # T+1 09:15 open
    idf["nx_e_open"] = g["e_open"].shift(-1)       # T+1 10:15 open
    idf["nx_close"] = g["day_close"].shift(-1)     # T+1 close
    idf["nx2_close"] = g["day_close"].shift(-2)    # T+2 close
    idf["nx_gap"] = g["gap"].shift(-1)             # T+1 gap %
    # intraday long returns (%)
    idf["L_open_close"] = (idf["nx_close"] / idf["nx_fh_open"] - 1) * 100
    idf["L_1015_close"] = (idf["nx_close"] / idf["nx_e_open"] - 1) * 100
    idf["L_close_close2"] = (idf["nx2_close"] / idf["nx_close"] - 1) * 100

    dd = pd.read_parquet(DAILY).copy()
    dd["date"] = pd.to_datetime(dd["date"])
    dd = dd.sort_values(["symbol", "date"]).reset_index(drop=True)
    dg = dd.groupby("symbol", sort=False)
    dd["prevClose"] = dg["Close"].shift(1)
    dd["avgV10"] = dg["Volume"].transform(lambda s: s.rolling(10).mean().shift(1))
    dd["relvol_d"] = dd["Volume"] / dd["avgV10"]
    dd["dayRet"] = (dd["Close"] / dd["prevClose"] - 1) * 100
    dd["gap_d"] = (dd["Open"] / dd["prevClose"] - 1) * 100
    dd["rng"] = dd["High"] - dd["Low"]
    dd["closePos"] = np.where(dd["rng"] > 0, (dd["Close"] - dd["Low"]) / dd["rng"], 0.5)
    dd["sma20"] = dg["Close"].transform(lambda s: s.rolling(20).mean())
    dd["belowSMA20"] = dd["Close"] < dd["sma20"]
    dd["down"] = dd["Close"] < dd["prevClose"]
    # down streak ending on T (consecutive closes down)
    ds = dd["down"].to_numpy()
    streak = np.zeros(len(dd), dtype=int)
    syms = dd["symbol"].to_numpy()
    run = 0
    prev = None
    for i in range(len(dd)):
        if syms[i] != prev:
            run = 0
            prev = syms[i]
        run = run + 1 if ds[i] else 0
        streak[i] = run
    dd["downStreak"] = streak
    # consecutive relvol_d>5 streak ending on T
    hv = (dd["relvol_d"] > 5).fillna(False).to_numpy()
    hstreak = np.zeros(len(dd), dtype=int)
    run = 0
    prev = None
    for i in range(len(dd)):
        if syms[i] != prev:
            run = 0
            prev = syms[i]
        run = run + 1 if hv[i] else 0
        hstreak[i] = run
    dd["hotStreak5"] = hstreak
    # forward multi-day holds from T+1 close: +5/+10/+20 sessions
    for k in (5, 10, 20):
        dd[f"fwd{k}"] = (dg["Close"].shift(-(1 + k)) / dg["Close"].shift(-1) - 1) * 100

    keep = ["symbol", "date", "relvol_d", "dayRet", "gap_d", "closePos",
            "belowSMA20", "downStreak", "hotStreak5", "sma20",
            "fwd5", "fwd10", "fwd20", "Open", "Close", "prevClose"]
    m = idf.merge(dd[keep], on=["symbol", "date"], how="left",
                  suffixes=("", "_d"))

    sig = m[m["relvol"] > 10].copy()
    sig = sig[np.isfinite(sig["L_open_close"])]
    n_base = len(sig)
    print(f"base relvol>10 signals with next day: {n_base}")

    conds = []
    def add(name, mask, retcol, desc=""):
        s = sig.loc[mask & np.isfinite(sig[retcol]), retcol]
        st = stats(s)
        st.update(name=name, ret=retcol, desc=desc)
        conds.append(st)
        print(f"{st['n']:6d} {st['mean']:+.4f}% win {st['win']} pf {st['pf']} "
              f"CI[{st['ci_lo']},{st['ci_hi']}]  {name} [{retcol}]")

    rv = sig["relvol"]
    r_oc = sig["r_open_close"]
    nxg = sig["nx_gap"]
    cp = sig["closePos"]
    tgap = sig["gap_d"]
    tret = sig["dayRet"]
    down = sig["downStreak"].fillna(0)
    hot = sig["hotStreak5"].fillna(0)
    below = sig["belowSMA20"].fillna(False)

    LC, L10, L2 = "L_open_close", "L_1015_close", "L_close_close2"

    # 0 baseline long (buy T+1 open -> close)
    add("BASELINE long T+1 open->close | relvol>10", rv > 10, LC, "null: buy next open, sell close")
    # T+1 gap filters
    add("T+1 gap < -3%, buy 09:15 open->close", nxg < -3, LC)
    add("T+1 gap -3..-1%, buy 09:15 open->close", (nxg >= -3) & (nxg < -1), LC)
    add("T+1 gap < -3%, buy 10:15 open->close", nxg < -3, L10)
    add("T+1 gap -3..-1%, buy 10:15 open->close", (nxg >= -3) & (nxg < -1), L10)
    add("T+1 gap < -1%, buy 10:15 open->close", nxg < -1, L10)
    add("T+1 gap > +2%, buy 10:15 open->close (chase)", nxg > 2, L10)
    # signal-day close colour / position
    add("T closed RED (open->close<0), buy T+1 open->close", r_oc < 0, LC)
    add("T closed RED, buy T+1 10:15->close", r_oc < 0, L10)
    add("T closed GREEN, buy T+1 10:15->close", r_oc > 0, L10)
    add("T closed on LOW (closePos<0.2), buy T+1 open->close", cp < 0.2, LC)
    add("T closed on LOW (closePos<0.2), buy T+1 10:15->close", cp < 0.2, L10)
    add("T closed on HIGH (closePos>0.8), buy T+1 10:15->close", cp > 0.8, L10)
    add("T closed deep RED day (dayRet<-3%), buy T+1 open->close", tret < -3, LC)
    add("T closed deep RED day (dayRet<-3%), buy T+1 10:15->close", tret < -3, L10)
    # signal-day gap
    add("T gapped DOWN (gap_d<-1%), buy T+1 open->close", tgap < -1, LC)
    add("T gapped DOWN (gap_d<-1%), buy T+1 10:15->close", tgap < -1, L10)
    add("T gapped UP (gap_d>+2%), buy T+1 10:15->close", tgap > 2, L10)
    # extreme relvol (capitulation?)
    add("relvol>=80, buy T+1 open->close", rv >= 80, LC)
    add("relvol>=80, buy T+1 10:15->close", rv >= 80, L10)
    add("relvol>=100, buy T+1 open->close", rv >= 100, LC)
    add("relvol>=100, buy T+1 10:15->close", rv >= 100, L10)
    add("relvol 10..30, buy T+1 open->close", (rv >= 10) & (rv < 30), LC)
    # multi-day / streaks
    add("2 consec relvol>5 days (hotStreak>=2), buy T+1 open->close", hot >= 2, LC)
    add("2 consec relvol>5 days, buy T+1 10:15->close", hot >= 2, L10)
    add("down 2+ days into spike, buy T+1 open->close", down >= 2, LC)
    add("down 3+ days into spike, buy T+1 open->close", down >= 3, LC)
    add("down 3+ days into spike, buy T+1 10:15->close", down >= 3, L10)
    # combos
    add("T RED + T+1 gap<-1%, buy 10:15->close", (r_oc < 0) & (nxg < -1), L10)
    add("T close LOW + T+1 gap<-1%, buy 10:15->close", (cp < 0.2) & (nxg < -1), L10)
    add("T RED + closed LOW, buy 10:15->close", (r_oc < 0) & (cp < 0.2), L10)
    add("capitulation: relvol>=50 + T RED, buy 10:15->close", (rv >= 50) & (r_oc < 0), L10)
    add("capitulation: relvol>=50 + T RED, buy open->close", (rv >= 50) & (r_oc < 0), LC)
    # sma filter
    add("below 20-day SMA on T, buy T+1 open->close", below, LC)
    add("below 20-day SMA on T, buy T+1 10:15->close", below, L10)
    add("above 20-day SMA on T, buy T+1 10:15->close", ~below, L10)
    # two-day hold
    add("buy T+1 close -> T+2 close (all relvol>10)", rv > 10, L2)
    add("T RED: buy T+1 close -> T+2 close", r_oc < 0, L2)
    add("T+1 gap<-3%: buy T+1 close -> T+2 close", nxg < -3, L2)
    # weekly/monthly holds (daily dataset forwards)
    add("buy T+1 close, hold 5 sessions", rv > 10, "fwd5")
    add("buy T+1 close, hold 10 sessions", rv > 10, "fwd10")
    add("buy T+1 close, hold 20 sessions", rv > 10, "fwd20")
    add("T RED: buy T+1 close, hold 5 sessions", r_oc < 0, "fwd5")
    add("below SMA20: buy T+1 close, hold 10 sessions", below, "fwd10")
    add("relvol>=50: buy T+1 close, hold 5 sessions", rv >= 50, "fwd5")

    n_tests = len(conds)
    expected_false = n_tests * 0.05
    sig_pos = [c for c in conds[1:] if (c["mean"] or 0) > 0 and c["ci_lo"] is not None
               and c["ci_lo"] > 0]
    best = max(conds[1:], key=lambda c: (c["mean"] if c["mean"] is not None else -1e9))

    out = dict(
        meta=dict(n_base=n_base, n_conditions=n_tests,
                  expected_false_pos=round(expected_false, 2),
                  n_sig_positive_ci=len(sig_pos),
                  method="bootstrap 2000-sample 95% CI of mean; relvol=day_vol/avg_day_vol10; "
                         "T+1 legs from intraday_features groupby shift(-1); "
                         "fwd holds from universe_daily"),
        baseline=conds[0],
        best_long=best,
        conditions=conds,
    )
    (OUT / "hunt_results.json").write_text(json.dumps(out, indent=1))
    print(f"\nwrote {OUT/'hunt_results.json'}  tests={n_tests} "
          f"expected_false={expected_false:.1f} sig_pos_ci={len(sig_pos)}")
    print(f"BEST: {best['name']} n={best['n']} mean={best['mean']} CI[{best['ci_lo']},{best['ci_hi']}]")
    return out


def html(out: dict):
    def fmt(v, suf=""):
        return "n/a" if v is None else f"{v}{suf}"
    rows = []
    for c in out["conditions"]:
        ci = "n/a" if c["ci_lo"] is None else f"[{c['ci_lo']:+.3f}, {c['ci_hi']:+.3f}]"
        ci_bad = c["ci_lo"] is not None and c["ci_lo"] <= 0
        flag = " ⚠️ CI∋0" if (c["mean"] or 0) > 0 and ci_bad else ""
        if c["n"] < 30:
            flag += " ⚠️ n<30"
        cls = "pos" if (c["mean"] or 0) > 0 and c["ci_lo"] is not None and c["ci_lo"] > 0 \
            else ("neg" if (c["mean"] or 0) < 0 else "flat")
        rows.append(
            f"<tr><td>{c['name']}{flag}</td><td>{c['ret']}</td><td>{c['n']}</td>"
            f"<td class='{cls}'>{fmt(c['mean'],'%')}</td><td>{fmt(c['median'],'%')}</td>"
            f"<td>{fmt(c['win'],'%')}</td><td>{fmt(c['pf'])}</td><td>{ci}</td></tr>")
    b = out["best_long"]
    verdict = (
        "NO tradeable long setup found." if not (
            (b["mean"] or 0) > 0 and b["ci_lo"] is not None and b["ci_lo"] > 0)
        else f"One candidate ({b['name']}) has CI&gt;0 — needs OOS validation.")
    doc = f"""<!DOCTYPE html><html><head><meta charset='utf-8'>
<title>LONG hunt after volume spikes</title>
<style>body{{background:#0d1117;color:#c9d1d9;font-family:system-ui,sans-serif;
margin:24px}}h1,h2{{color:#f0f6fc}}table{{border-collapse:collapse;width:100%;
font-size:13px}}th,td{{border:1px solid #30363d;padding:6px 8px;text-align:right}}
td:first-child,th:first-child{{text-align:left}}.pos{{color:#3fb950;font-weight:bold}}
.neg{{color:#f85149}}.flat{{color:#d29922}}th{{background:#161b22;color:#f0f6fc}}
.verdict{{background:#161b22;border:1px solid #30363d;padding:16px;border-radius:8px;
margin:16px 0}}.k{{color:#8b949e}}</style></head><body>
<h1>LONG hunt: buying the day after a relvol&gt;10 day (NSE)</h1>
<div class='verdict'><h2>Verdict: {verdict}</h2>
<p><span class='k'>Base signals:</span> {out['meta']['n_base']} relvol&gt;10 days with a next session &nbsp;
<span class='k'>Conditions tested:</span> {out['meta']['n_conditions']} &nbsp;
<span class='k'>Expected false-positives @5%:</span> {out['meta']['expected_false_pos']} &nbsp;
<span class='k'>Conditions with mean&gt;0 and CI&gt;0:</span> {out['meta']['n_sig_positive_ci']}</p>
<p><span class='k'>Best long:</span> {b['name']} [{b['ret']}] — n={b['n']}, mean={b['mean']}%, median={b['median']}%, win={b['win']}%, PF={b['pf']}, CI=[{b['ci_lo']}, {b['ci_hi']}]. "
"With ~{out['meta']['n_conditions']} tests, ≈{out['meta']['expected_false_pos']} will look 'good' by chance alone; "
"any winner whose CI contains zero is noise until proven out-of-sample.</p>
<p><span class='k'>Method:</span> {out['meta']['method']}</p></div>
<h2>Every condition (returns in %)</h2>
<table><tr><th>Condition</th><th>Leg</th><th>n</th><th>Mean</th><th>Median</th>
<th>Win</th><th>PF</th><th>95% CI</th></tr>{''.join(rows)}</table>
<p class='k'>Legs: L_open_close = buy T+1 09:15 open → T+1 close; L_1015_close = buy T+1 10:15 open → close; "
"L_close_close2 = buy T+1 close → T+2 close; fwd5/10/20 = buy T+1 close, hold N sessions (daily bars).</p>
</body></html>"""
    (OUT / "LONG_HUNT_report.html").write_text(doc)
    print(f"wrote {OUT/'LONG_HUNT_report.html'}")


if __name__ == "__main__":
    html(main())
