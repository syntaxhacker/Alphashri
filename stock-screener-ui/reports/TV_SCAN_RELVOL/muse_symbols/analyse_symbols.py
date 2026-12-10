"""Per-symbol next-day playbook after a high-relative-volume day (relvol>10).

For each of 10 watchlist symbols, using its own long Upstox daily history:
  relvol(T) = volume(T) / mean(volume[T-10:T-1])   (shifted -> no look-ahead)
  SIGNAL DAY T: relvol > 10
  NEXT DAY T+1: SHORT return = (open-close)/open*100 ; LONG = -SHORT

Outputs: symbol_stats.json + SYMBOLS_report.html (same dir).
Run: .venv/bin/python reports/TV_SCAN_RELVOL/muse_symbols/analyse_symbols.py
Uses ONLY cached parquets at ../data/upstox_daily_<SYM>.parquet (through 2026-10-13).
"""
import json
from pathlib import Path

import numpy as np
import pandas as pd

HERE = Path(__file__).resolve().parent
DATA = HERE.parent / "data"
SYMBOLS = ["CMLL", "AURUM", "SHRINGARMS", "PNCINFRA", "ADVANCE",
           "UDAYJEW", "LAOPALA", "RBLBANK", "PIXTRANS", "INDIAGLYCO"]
PRIOR_SHORT = 0.363  # universe short mean %, used for shrinkage
N_BOOT = 1000
SEED = 7


def sstats(s: pd.Series):
    s = pd.Series(s).dropna()
    n = int(len(s))
    if n == 0:
        return {"n": 0, "mean": None, "median": None, "win": None, "pf": None}
    gp = float(s[s > 0].sum())
    gl = float(-s[s <= 0].sum())
    return {"n": n, "mean": round(float(s.mean()), 3),
            "median": round(float(s.median()), 3),
            "win": round(float((s > 0).mean() * 100), 1),
            "pf": round(gp / gl, 2) if gl else None}


def boot_ci(s: pd.Series, n_boot=N_BOOT, seed=SEED):
    """90% percentile bootstrap CI for the mean. Returns (lo, hi) or (None, None)."""
    a = np.asarray(pd.Series(s).dropna(), dtype=float)
    n = len(a)
    if n < 5:
        return None, None
    rng = np.random.default_rng(seed)
    means = np.empty(n_boot)
    for i in range(n_boot):
        means[i] = a[rng.integers(0, n, n)].mean()
    return round(float(np.percentile(means, 5)), 3), round(float(np.percentile(means, 95)), 3)


def bucket(g):
    if g > 10:
        return ">+10%"
    if g > 5:
        return "+5..10%"
    if g > 0:
        return "0..5%"
    if g > -5:
        return "-5..0%"
    return "<-5%"


results = {}
for sym in SYMBOLS:
    d = pd.read_parquet(DATA / f"upstox_daily_{sym}.parquet").copy()
    d["date"] = pd.to_datetime(d["date"])
    d = d.sort_values("date").reset_index(drop=True)
    first, last = str(d["date"].iloc[0].date()), str(d["date"].iloc[-1].date())
    nbars = int(len(d))
    d["avg_vol10"] = d["volume"].rolling(10).mean().shift(1)
    d["relvol"] = d["volume"] / d["avg_vol10"]
    d["sig_gain"] = (d["close"] - d["open"]) / d["open"] * 100  # T open->close %
    d["open_next"] = d["open"].shift(-1)
    d["close_next"] = d["close"].shift(-1)
    d["gap_next"] = (d["open_next"] / d["close"] - 1) * 100
    d["o2c_next"] = (d["close_next"] / d["open_next"] - 1) * 100
    d["short_next"] = -d["o2c_next"]
    d["long_next"] = d["o2c_next"]

    sig = d[(d["relvol"] > 10) & d["o2c_next"].notna()].copy()
    n = int(len(sig))
    short = sstats(sig["short_next"])
    long = sstats(sig["long_next"])
    lo, hi = boot_ci(sig["short_next"])
    raw = short["mean"] if n else None
    w = n / (n + 20) if n else 0.0
    shrunk = round(w * raw + (1 - w) * PRIOR_SHORT, 3) if raw is not None else None

    gap_up = sstats(sig.loc[sig["gap_next"] > 0, "short_next"])
    gap_dn = sstats(sig.loc[sig["gap_next"] <= 0, "short_next"])
    gap_up_l = sstats(sig.loc[sig["gap_next"] > 0, "long_next"])
    gap_dn_l = sstats(sig.loc[sig["gap_next"] <= 0, "long_next"])

    sig["gb"] = sig["sig_gain"].map(bucket)
    by_gain = {}
    for lab in [">+10%", "+5..10%", "0..5%", "-5..0%", "<-5%"]:
        sub = sig[sig["gb"] == lab]
        by_gain[lab] = {"short": sstats(sub["short_next"]),
                        "long": sstats(sub["long_next"])}

    if n == 0:
        verdict, reason = "NO EDGE", "zero signal days in history"
    elif n < 5:
        verdict = "NO EDGE"
        reason = f"n={n} far too small; CI not computable; shrunk est {shrunk}% leans on prior"
    elif lo is not None and lo > 0:
        verdict = "SHORT edge"
        reason = f"90% CI [{lo}, {hi}] excludes 0 on short side (n={n})"
    elif lo is not None and hi < 0:
        verdict = "LONG edge"
        reason = f"90% CI [{lo}, {hi}] is entirely negative for short = long wins (n={n})"
    else:
        lean = "leans SHORT" if (raw or 0) > 0 else "leans LONG"
        small = "; n<10 so CI is wide/not meaningful" if n < 10 else ""
        verdict = "NO EDGE"
        reason = f"90% CI [{lo}, {hi}] spans 0, {lean} (raw {raw}%, shrunk {shrunk}%){small}"

    results[sym] = {
        "history": {"first": first, "last": last, "bars": nbars, "n_signals": n},
        "short": short, "long": long,
        "short_gap_up": gap_up, "short_gap_down": gap_dn,
        "long_gap_up": gap_up_l, "long_gap_down": gap_dn_l,
        "by_gain": by_gain,
        "shrink_w": round(w, 3), "short_raw": raw, "short_shrunk": shrunk,
        "ci90_short": [lo, hi],
        "ci_meaningful": bool(n >= 10),
        "verdict": verdict, "reason": reason,
    }
    ci = f"[{lo}, {hi}]" if lo is not None else "n/a (n<5)"
    print(f"{sym:10} bars={nbars:5} {first}->{last} n={n:3} "
          f"short mean={raw}% win={short['win']} PF={short['pf']} "
          f"shrunk={shrunk}% CI90={ci} -> {verdict}")

(HERE / "symbol_stats.json").write_text(json.dumps(results, indent=2))
print(f"\nwrote {HERE / 'symbol_stats.json'}")

# ---- HTML report ----
def fmt(x, suf="%"):
    return "n/a" if x is None else f"{x}{suf}"


def row(sym, r):
    h, s, lg = r["history"], r["short"], r["long"]
    lo, hi = r["ci90_short"]
    ci = "n/a" if lo is None else f"[{lo}, {hi}]"
    cls = ("up" if r["verdict"].startswith("SHORT") else
           "dn" if r["verdict"].startswith("LONG") else "mut")
    g = r["by_gain"]
    def gcell(lab):
        b = g[lab]["short"]
        return "—" if b["n"] == 0 else f"n={b['n']} {b['mean']}%"
    return (f"<tr><td><b>{sym}</b></td><td>{h['bars']}</td><td>{h['first']}→{h['last']}</td>"
            f"<td>{h['n_signals']}</td>"
            f"<td>{fmt(s['mean'])}</td><td>{fmt(s['median'])}</td>"
            f"<td>{fmt(s['win'])}</td><td>{s['pf'] if s['pf'] is not None else 'n/a'}</td>"
            f"<td>{fmt(lg['mean'])}</td><td>{fmt(lg['win'])}</td>"
            f"<td>{fmt(r['short_raw'])}/{fmt(r['short_shrunk'])}</td><td>{ci}</td>"
            f"<td class='{cls}'><b>{r['verdict']}</b></td></tr>"
            f"<tr class='sub'><td></td><td colspan='13'>gap-up short: {fmt(r['short_gap_up']['mean'])} "
            f"(n={r['short_gap_up']['n']}, win {fmt(r['short_gap_up']['win'])}) · gap-dn short: "
            f"{fmt(r['short_gap_down']['mean'])} (n={r['short_gap_down']['n']}, win "
            f"{fmt(r['short_gap_down']['win'])}) · by T-gain — &gt;10%: {gcell('>+10%')} · "
            f"5-10%: {gcell('+5..10%')} · 0-5%: {gcell('0..5%')} · −5-0%: {gcell('-5..0%')} · "
            f"&lt;−5%: {gcell('<-5%')} · <i>{r['reason']}</i></td></tr>")


verdicts = "".join(
    f"<h2>{s}</h2><p><b>{results[s]['verdict']}</b> — {results[s]['reason']}. "
    f"History {results[s]['history']['first']}→{results[s]['history']['last']} "
    f"({results[s]['history']['bars']} bars, n={results[s]['history']['n_signals']}). "
    f"SHORT open→close: mean {fmt(results[s]['short']['mean'])}, median "
    f"{fmt(results[s]['short']['median'])}, win {fmt(results[s]['short']['win'])}, "
    f"PF {results[s]['short']['pf'] if results[s]['short']['pf'] is not None else 'n/a'}. "
    f"LONG: mean {fmt(results[s]['long']['mean'])}, win {fmt(results[s]['long']['win'])}, "
    f"PF {results[s]['long']['pf'] if results[s]['long']['pf'] is not None else 'n/a'}.</p>"
    for s in SYMBOLS)

html = f"""<!DOCTYPE html><html><head><meta charset="utf-8"><title>Relvol&gt;10 next-day — 10 symbols</title>
<style>body{{background:#0D1117;color:#E6EDF3;font-family:system-ui,sans-serif;margin:24px}}
table{{border-collapse:collapse;width:100%;font-size:13px}}th,td{{border:1px solid #30363D;padding:6px 8px;text-align:right}}
th{{background:#161B22}}td:first-child,th:first-child{{text-align:left}}tr.sub td{{text-align:left;color:#9AA4B2;font-size:12px}}
.up{{color:#3FB950}}.dn{{color:#F85149}}.mut{{color:#9AA4B2}}h1,h2{{color:#E6EDF3}}p{{max-width:1000px;line-height:1.5}}
.note{{color:#9AA4B2}}</style></head><body>
<h1>After a relvol&gt;10 day: next-day SHORT vs LONG (enter T+1 open, exit T+1 close)</h1>
<p class="note">relvol = volume / 10-day mean volume shifted by 1 (no look-ahead). Signal-day gain = T open→close %.
Shrinkage: w=n/(n+20), shrunk = w·raw + (1−w)·0.363 (0.363 = universe short prior).
90% CI = 1000 bootstrap resamples of the short-return mean (seed 7); n&lt;10 → CI not meaningful, n&lt;5 → not computed.
Timing: daily bars only give open→close; for intraday timing use the universe prior — entering at 10:15 (+0.363%) beat 09:15 (+0.303%).
Data: cached Upstox daily bars through 2026-10-13.</p>
<table><tr><th>sym</th><th>bars</th><th>window</th><th>n</th><th>short mean</th><th>short med</th>
<th>short win</th><th>short PF</th><th>long mean</th><th>long win</th><th>raw/shrunk</th><th>90% CI</th><th>verdict</th></tr>
{"".join(row(s, results[s]) for s in SYMBOLS)}</table>
{verdicts}</body></html>"""
(HERE / "SYMBOLS_report.html").write_text(html)
print(f"wrote {HERE / 'SYMBOLS_report.html'}")
