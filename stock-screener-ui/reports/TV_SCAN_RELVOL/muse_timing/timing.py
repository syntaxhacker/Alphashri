"""Optimal entry/exit/stop for shorting T+1 after a high-relvol day (relvol > 10).

Universe: 10 liquid watchlist names (+ optional extras via EXTRA_SYMBOLS env).
Data: Upstox V3 intraday 5-min bars, chunked monthly, cached as parquet.

Price-at-clock-time rule (documented fill assumption):
  price(t) = open of the 5-min bar starting exactly at t, if present;
             else the close of the latest bar starting before t.
  This approximates the tradable price AT clock time t (no lookahead beyond
  the bar's opening print). Exit 15:29 falls back to the 15:25 bar close.

Short return % = (entry - exit) / entry * 100. No costs applied (stated).
Stop-loss fills assumed AT the stop price (optimistic — stated).

Run: .venv/bin/python reports/TV_SCAN_RELVOL/muse_timing/timing.py
Rerun is cheap: chunks cached under cache/.
Env: EXTRA_SYMBOLS="RELIANCE,TCS,..." to add names; FROM/TO to change range.
"""
import json
import os
import sys
import time
from datetime import date
from pathlib import Path

import numpy as np
import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parent.parent.parent.parent))

OUT = Path(__file__).resolve().parent
CACHE = OUT / "cache"
FIG = OUT / "figures"
CACHE.mkdir(parents=True, exist_ok=True)
FIG.mkdir(parents=True, exist_ok=True)

BASE_SYMBOLS = ["CMLL", "AURUM", "SHRINGARMS", "PNCINFRA", "ADVANCE",
                "UDAYJEW", "LAOPALA", "RBLBANK", "PIXTRANS", "INDIAGLYCO"]
EXTRA_ENV = [s.strip().upper() for s in os.getenv("EXTRA_SYMBOLS", "").split(",") if s.strip()]
if EXTRA_ENV:
    EXTRA = EXTRA_ENV
else:
    _cf = Path(__file__).resolve().parent / "chosen_extra.txt"
    EXTRA = [l.strip().upper() for l in _cf.read_text().splitlines() if l.strip()] if _cf.exists() else []
SYMBOLS = BASE_SYMBOLS + [s for s in EXTRA if s not in BASE_SYMBOLS]

FROM = os.getenv("FROM", "2025-12-01")   # warmup month for 10d vol mean
TO = os.getenv("TO", "2026-10-14")
SIGNAL_FROM = "2026-01-01"               # signals only from here
TF = 5
SLEEP = 0.4

ENTRY_TIMES = ["09:15", "09:30", "10:00", "10:15", "11:00", "12:00"]
EXIT_TIMES = ["11:00", "12:00", "13:00", "14:00", "15:15", "15:29"]
STOPS = [0.005, 0.01, 0.015, 0.02]


def months(a: str, b: str):
    cur = pd.Timestamp(a).replace(day=1)
    end = pd.Timestamp(b)
    while cur <= end:
        nxt = (cur + pd.offsets.MonthBegin(1))
        yield cur.strftime("%Y-%m-%d"), min(nxt.strftime("%Y-%m-%d"), b)
        cur = nxt


def fetch_symbol(sym: str, api) -> pd.DataFrame:
    from market_data.market_data import fetch_candles
    parts = []
    for m0, m1 in months(FROM, TO):
        cp = CACHE / f"{sym}_{m0[:7]}_tf{TF}.parquet"
        if cp.exists():
            try:
                parts.append(pd.read_parquet(cp))
                continue
            except Exception:
                cp.unlink(missing_ok=True)
        df = None
        for attempt in range(3):
            try:
                df = fetch_candles(sym, tf=TF, from_date=m0, to_date=m1, api_client=api)
                break
            except Exception as e:
                print(f"  {sym} {m0}: attempt {attempt+1} err {e}", flush=True)
                time.sleep(2 * (attempt + 1))
        time.sleep(SLEEP)
        if df is None or df.empty:
            print(f"  {sym} {m0}: no data", flush=True)
            continue
        df.to_parquet(cp)
        parts.append(df)
        print(f"  {sym} {m0}: {len(df)} bars", flush=True)
    if not parts:
        return pd.DataFrame()
    out = pd.concat(parts)
    out = out[~out.index.duplicated(keep="first")].sort_index()
    return out


def sessionize(df: pd.DataFrame) -> dict:
    """IST-session dict: date -> 5-min bars (start time, o/h/l/c) within 09:15-15:30."""
    if df.empty:
        return {}
    df = df.copy()
    df.index = df.index.tz_convert("Asia/Kolkata")
    df["sess_date"] = df.index.normalize().tz_localize(None)
    t = df.index.time
    mask = (t >= pd.Timestamp("09:15").time()) & (t <= pd.Timestamp("15:30").time())
    df = df[mask & (df["close"] > 0)]
    return {d: g for d, g in df.groupby("sess_date")}


def price_at(sess: pd.DataFrame, clock: str) -> float | None:
    """Open of bar starting at `clock`, else close of latest earlier bar."""
    hh, mm = int(clock[:2]), int(clock[3:])
    bars = sess.index.time
    for i, bt in enumerate(bars):
        if bt.hour == hh and bt.minute == mm:
            return float(sess["open"].iloc[i])
    prev = sess[bars < pd.Timestamp(clock).time()]
    if len(prev) == 0:
        return None
    return float(prev["close"].iloc[-1])


def stats(rets: np.ndarray) -> dict:
    r = np.asarray(rets, dtype=float)
    n = len(r)
    if n == 0:
        return {"n": 0}
    wins = r[r > 0]
    losses = r[r < 0]
    gp = float(wins.sum()) if len(wins) else 0.0
    gl = float(-losses.sum()) if len(losses) else 0.0
    return {
        "n": n,
        "mean": round(float(r.mean()), 4),
        "median": round(float(np.median(r)), 4),
        "win_pct": round(float((r > 0).mean() * 100), 2),
        "pf": round(gp / gl, 3) if gl > 0 else None,
        "std": round(float(r.std(ddof=1)), 4) if n > 1 else 0.0,
    }


def main():
    from market_data.market_data import get_api_client
    api = get_api_client()
    print(f"symbols: {SYMBOLS}", flush=True)

    per_sym_sessions = {}
    for sym in SYMBOLS:
        df = fetch_symbol(sym, api)
        per_sym_sessions[sym] = sessionize(df)
        print(f"{sym}: {len(per_sym_sessions[sym])} sessions", flush=True)

    # --- signal days: relvol > 10 on daily volume from 5-min bars ---
    events = []  # (sym, T, T1)
    sig_count = {}
    for sym, sess in per_sym_sessions.items():
        dates = sorted(sess.keys())
        vols = pd.Series({d: float(sess[d]["volume"].sum()) for d in dates}).sort_index()
        base = vols.rolling(10).mean().shift(1)
        relvol = vols / base
        sigs = [d for d in vols.index
                if d >= pd.Timestamp(SIGNAL_FROM) and base.get(d, np.nan) > 0
                and relvol.get(d, 0) > 10]
        sig_count[sym] = (len(sigs), len(dates))
        dateset = set(dates)
        for d in sigs:
            # next session present in data
            later = [x for x in dates if x > d]
            if later:
                events.append((sym, d, later[0]))
    print("signals per symbol (sig, sessions):", sig_count, flush=True)
    print(f"total events: {len(events)}", flush=True)

    # --- per-event price tapes ---
    ev = []
    for sym, dT, d1 in events:
        s0, s1 = per_sym_sessions[sym].get(dT), per_sym_sessions[sym].get(d1)
        if s0 is None or s1 is None or len(s1) < 10:
            continue
        px = {}
        ok = True
        for t in ENTRY_TIMES + EXIT_TIMES:
            p = price_at(s1, t)
            if p is None or p <= 0:
                ok = False
                break
            px[t] = p
        if not ok:
            continue
        gap = (px["09:15"] / float(s0["close"].iloc[-1]) - 1) * 100
        ev.append({"sym": sym, "T": str(dT.date()), "T1": str(d1.date()),
                   "gap_pct": round(gap, 3), "px": px,
                   "bars": s1[["open", "high", "low", "close"]].copy()})
    print(f"events with full tape: {len(ev)}", flush=True)
    if not ev:
        print("NO EVENTS — abort")
        return

    # --- 1. entry x exit grids ---
    short_grid, long_grid = {}, {}
    for en in ENTRY_TIMES:
        for ex in EXIT_TIMES:
            if ex <= en:
                continue
            rs, rl = [], []
            for e in ev:
                a, b = e["px"][en], e["px"][ex]
                rs.append((a - b) / a * 100)
                rl.append((b - a) / a * 100)
            short_grid[f"{en}>{ex}"] = stats(np.array(rs))
            long_grid[f"{en}>{ex}"] = stats(np.array(rl))

    # --- 2. stops on 10:15 entry -> 15:29 exit ---
    stop_rows = {}
    entry_px = np.array([e["px"]["10:15"] for e in ev])
    exit_px = np.array([e["px"]["15:29"] for e in ev])
    full_ret = (entry_px - exit_px) / entry_px * 100
    for s in STOPS + [None]:
        if s is None:
            r = full_ret
            stopped_frac = 0.0
        else:
            # stopped if any bar high from 10:15 bar onward breaches entry*(1+s)
            stopped = np.zeros(len(ev), dtype=bool)
            for i, e in enumerate(ev):
                bars = e["bars"]
                mask = bars.index.time >= pd.Timestamp("10:15").time()
                if (bars[mask]["high"] >= entry_px[i] * (1 + s)).any():
                    stopped[i] = True
            r = np.where(stopped, -s * 100, full_ret)
            stopped_frac = float(stopped.mean() * 100)
        d = stats(r)
        d["stopped_pct"] = round(stopped_frac, 2)
        stop_rows["no-stop" if s is None else f"+{s*100:.1f}%"] = d

    # --- 3. excursions for short 10:15 -> 15:29 ---
    mae, mfe = [], []  # worst adverse %, best favourable %
    for i, e in enumerate(ev):
        bars = e["bars"]
        mask = bars.index.time >= pd.Timestamp("10:15").time()
        seg = bars[mask]
        en = entry_px[i]
        mae.append(float(seg["high"].max() / en - 1) * 100)
        mfe.append(float(1 - seg["low"].min() / en) * 100)
    mae, mfe = np.array(mae), np.array(mfe)

    def pct(a):
        return {f"p{p}": round(float(np.percentile(a, p)), 3)
                for p in [5, 10, 25, 50, 75, 90, 95, 99]}
    excursions = {
        "adverse_MAE_pct": {"mean": round(float(mae.mean()), 3),
                            "median": round(float(np.median(mae)), 3),
                            **pct(mae)},
        "favourable_MFE_pct": {"mean": round(float(mfe.mean()), 3),
                               "median": round(float(np.median(mfe)), 3),
                               **pct(mfe)},
    }

    # --- 5. time-of-day fade profile from 09:15 ---
    prof = {}
    for e in ev:
        p0 = e["px"]["09:15"]
        for ts, row in e["bars"].iterrows():
            key = ts.strftime("%H:%M")
            prof.setdefault(key, []).append((p0 - float(row["close"])) / p0 * 100)
    tod = [{"t": k, "mean": round(float(np.mean(v)), 4),
            "median": round(float(np.median(v)), 4), "n": len(v)}
           for k, v in sorted(prof.items())]

    # gap split for 10:15->15:29 short
    gap_up = full_ret[np.array([e["gap_pct"] for e in ev]) > 0]
    gap_dn = full_ret[np.array([e["gap_pct"] for e in ev]) <= 0]

    results = {
        "meta": {"symbols": SYMBOLS, "from": FROM, "signal_from": SIGNAL_FROM,
                 "to": TO, "tf": TF, "n_events": len(ev),
                 "price_rule": "open of bar at clock time else prior close; no costs; stops fill at stop px (optimistic)"},
        "signals_per_symbol": {k: {"signals": v[0], "sessions": v[1]} for k, v in sig_count.items()},
        "short_grid": short_grid,
        "long_grid": long_grid,
        "stops_1015_to_close": stop_rows,
        "excursions_1015_to_close": excursions,
        "tod_profile_short_from_0915": tod,
        "gap_split_1015_short": {"gap_up": stats(gap_up), "gap_down_or_flat": stats(gap_dn)},
    }
    with open(OUT / "timing_results.json", "w") as f:
        json.dump(results, f, indent=1)

    # console dump
    print("\n=== SHORT grid (mean / win% / PF / n) ===")
    hdr = "entry\\exit " + "".join(f"{x:>24}" for x in EXIT_TIMES)
    print(hdr)
    for en in ENTRY_TIMES:
        row = f"{en:>10}"
        for ex in EXIT_TIMES:
            c = short_grid.get(f"{en}>{ex}")
            row += (" " * 24) if c is None else f"{c['mean']:>+7.3f} {c['win_pct']:>5.1f}% pf{c['pf'] if c['pf'] else '-':>5} n{c['n']:<4}"
        print(row)
    print("\n=== LONG grid (mean) ===")
    for en in ENTRY_TIMES:
        row = f"{en:>10}"
        for ex in EXIT_TIMES:
            c = long_grid.get(f"{en}>{ex}")
            row += (" " * 24) if c is None else f"{c['mean']:>+7.3f} {c['win_pct']:>5.1f}% pf{c['pf'] if c['pf'] else '-':>5} n{c['n']:<4}"
        print(row)
    print("\n=== STOPS (10:15 short) ===")
    for k, v in stop_rows.items():
        print(f"  {k}: stopped {v['stopped_pct']}%, mean {v['mean']:+.3f}%, med {v['median']:+.3f}%, win {v['win_pct']}%, pf {v['pf']}, n {v['n']}")
    print("\n=== EXCURSIONS (10:15 short) ===")
    print("  adverse:", excursions["adverse_MAE_pct"])
    print("  favour :", excursions["favourable_MFE_pct"])
    print("\n=== GAP SPLIT (10:15 short) ===")
    print("  gap up  :", results["gap_split_1015_short"]["gap_up"])
    print("  gap dn  :", results["gap_split_1015_short"]["gap_down_or_flat"])
    print("\n=== TOD profile (every ~30m) ===")
    for p in tod:
        if p["t"].endswith(("00", "15", "30", "45")) and int(p["t"][:2]) >= 9:
            print(f"  {p['t']}: mean {p['mean']:+.3f}% med {p['median']:+.3f}%")

    # --- figures ---
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt

    def grid_heatmap(grid, title, fn):
        mat = np.full((len(ENTRY_TIMES), len(EXIT_TIMES)), np.nan)
        for i, en in enumerate(ENTRY_TIMES):
            for j, ex in enumerate(EXIT_TIMES):
                c = grid.get(f"{en}>{ex}")
                if c:
                    mat[i, j] = c["mean"]
        fig, ax = plt.subplots(figsize=(10, 5))
        fig.patch.set_facecolor("#111318")
        ax.set_facecolor("#111318")
        im = ax.imshow(mat, cmap="RdYlGn", aspect="auto", vmin=-0.5, vmax=0.5)
        for i in range(len(ENTRY_TIMES)):
            for j in range(len(EXIT_TIMES)):
                if not np.isnan(mat[i, j]):
                    ax.text(j, i, f"{mat[i, j]:+.2f}%", ha="center", va="center",
                            fontsize=9, color="white",
                            bbox=dict(boxstyle="round,pad=0.2", fc="black", alpha=0.55, ec="none"))
        ax.set_xticks(range(len(EXIT_TIMES)), EXIT_TIMES)
        ax.set_yticks(range(len(ENTRY_TIMES)), ENTRY_TIMES)
        ax.set_xlabel("exit", color="white")
        ax.set_ylabel("entry", color="white")
        ax.set_title(title, color="white")
        ax.tick_params(colors="white")
        fig.colorbar(im, ax=ax, label="mean %")
        fig.tight_layout()
        fig.savefig(FIG / fn, dpi=100)
        plt.close(fig)

    grid_heatmap(short_grid, f"SHORT T+1 after relvol>10 — mean % by entry x exit (n={len(ev)})", "short_grid.png")
    grid_heatmap(long_grid, f"LONG T+1 after relvol>10 — mean % by entry x exit (n={len(ev)})", "long_grid.png")

    fig, ax = plt.subplots(figsize=(10, 4.5))
    fig.patch.set_facecolor("#111318")
    ax.set_facecolor("#111318")
    xs = [p["t"] for p in tod]
    ax.plot(xs, [p["mean"] for p in tod], label="mean cum. short ret from 09:15", color="#4ade80")
    ax.plot(xs, [p["median"] for p in tod], label="median", color="#60a5fa", linestyle="--")
    ax.axhline(0, color="gray", linewidth=0.8)
    ax.set_title(f"Intraday fade profile — short from 09:15 (n={len(ev)})", color="white")
    ax.set_xlabel("IST", color="white")
    ax.set_ylabel("cumulative %", color="white")
    ax.tick_params(colors="white")
    plt.setp(ax.get_xticklabels(), rotation=60, ha="right")
    ax.legend(facecolor="#1a1d23", labelcolor="white")
    fig.tight_layout()
    fig.savefig(FIG / "fade_profile.png", dpi=100)
    plt.close(fig)

    fig, axes = plt.subplots(1, 2, figsize=(10, 4))
    fig.patch.set_facecolor("#111318")
    for ax, a, ttl, col in zip(axes, [mae, mfe],
                               ["Worst adverse excursion (MAE) %", "Best favourable excursion (MFE) %"],
                               ["#f87171", "#4ade80"]):
        ax.set_facecolor("#111318")
        ax.hist(a, bins=40, color=col, alpha=0.85)
        ax.axvline(np.median(a), color="white", linestyle="--", label=f"med {np.median(a):.2f}%")
        ax.set_title(ttl, color="white")
        ax.set_xlabel("%", color="white")
        ax.tick_params(colors="white")
        ax.legend(facecolor="#1a1d23", labelcolor="white")
    fig.suptitle(f"Excursions — short 10:15→close (n={len(ev)})", color="white")
    fig.tight_layout()
    fig.savefig(FIG / "excursions.png", dpi=100)
    plt.close(fig)

    # --- HTML report ---
    def grid_table(grid):
        h = "<table><tr><th>entry \\ exit</th>" + "".join(f"<th>{x}</th>" for x in EXIT_TIMES) + "</tr>"
        for en in ENTRY_TIMES:
            h += f"<tr><td><b>{en}</b></td>"
            for ex in EXIT_TIMES:
                c = grid.get(f"{en}>{ex}")
                if c is None:
                    h += "<td class='na'>—</td>"
                else:
                    cls = "pos" if c["mean"] > 0 else "neg"
                    h += (f"<td class='{cls}'><b>{c['mean']:+.3f}%</b><br>"
                          f"<span>win {c['win_pct']}% · pf {c['pf']} · n {c['n']}</span></td>")
            h += "</tr>"
        return h + "</table>"

    stop_rows_html = "".join(
        f"<tr><td><b>{k}</b></td><td>{v['stopped_pct']}%</td><td>{v['mean']:+.3f}%</td>"
        f"<td>{v['median']:+.3f}%</td><td>{v['win_pct']}%</td><td>{v['pf']}</td><td>{v['n']}</td></tr>"
        for k, v in stop_rows.items())
    exc = excursions
    best = max(short_grid.items(), key=lambda kv: kv[1]["mean"])
    html = f"""<!DOCTYPE html><html><head><meta charset="utf-8"><title>RelVol timing report</title>
<style>body{{background:#111318;color:#e5e7eb;font-family:system-ui,sans-serif;max-width:1100px;margin:0 auto;padding:24px}}
table{{border-collapse:collapse;width:100%;margin:12px 0}}th,td{{border:1px solid #2a2e37;padding:6px 8px;text-align:center;font-size:13px}}
th{{background:#1a1d23}}td.pos{{background:rgba(74,222,128,.12)}}td.neg{{background:rgba(248,113,113,.10)}}
td span{{color:#9ca3af;font-size:11px}}.na{{color:#555}}img{{max-width:100%;border:1px solid #2a2e37;border-radius:8px;margin:12px 0}}
.card{{background:#1a1d23;border:1px solid #2a2e37;border-radius:8px;padding:16px;margin:12px 0}}h1,h2{{color:#fff}}.warn{{color:#fbbf24}}</style>
</head><body>
<h1>Short T+1 after relvol &gt; 10 — entry / exit / stop timing</h1>
<div class="card"><b>Universe:</b> {', '.join(SYMBOLS)} · <b>events:</b> {len(ev)} · range {SIGNAL_FROM}→{TO} · 5-min Upstox bars<br>
<b>Fill rule:</b> open of bar at clock time else prior close · <b>no costs</b> · stops fill at stop price (<span class="warn">optimistic</span>).</div>
<h2>Verdict</h2>
<div class="card">Best short cell: <b>{best[0]} → mean {best[1]['mean']:+.3f}%, win {best[1]['win_pct']}%, PF {best[1]['pf']}, n={best[1]['n']}</b>.
See tables below for robustness vs neighbours. Long grid confirms/denies the mirror.</div>
<h2>SHORT grid — mean % (win% · PF · n)</h2>{grid_table(short_grid)}
<img src="figures/short_grid.png">
<h2>LONG grid — mean % (win% · PF · n)</h2>{grid_table(long_grid)}
<img src="figures/long_grid.png">
<h2>Stop loss — short 10:15 → 15:29 (stop fill at stop price, optimistic)</h2>
<div class="card">Baseline (no stop): mean {stop_rows['no-stop']['mean']:+.3f}%, win {stop_rows['no-stop']['win_pct']}%, PF {stop_rows['no-stop']['pf']}.</div>
<table><tr><th>stop</th><th>stopped %</th><th>mean %</th><th>median %</th><th>win%</th><th>PF</th><th>n</th></tr>{stop_rows_html}</table>
<h2>Excursions — short 10:15 → close</h2>
<div class="card">Adverse (MAE): mean {exc['adverse_MAE_pct']['mean']}% · median {exc['adverse_MAE_pct']['median']}% ·
p75 {exc['adverse_MAE_pct']['p75']}% · p90 {exc['adverse_MAE_pct']['p90']}% · p95 {exc['adverse_MAE_pct']['p95']}% · p99 {exc['adverse_MAE_pct']['p99']}%<br>
Favourable (MFE): mean {exc['favourable_MFE_pct']['mean']}% · median {exc['favourable_MFE_pct']['median']}% · p25 {exc['favourable_MFE_pct']['p25']}%</div>
<img src="figures/excursions.png">
<h2>Intraday fade profile — cumulative short return from 09:15</h2>
<img src="figures/fade_profile.png">
<h2>Gap split — short 10:15 → close</h2>
<div class="card">Gap up: {results['gap_split_1015_short']['gap_up']} <br>Gap down/flat: {results['gap_split_1015_short']['gap_down_or_flat']}</div>
<h2>Caveats</h2>
<div class="card"><ul><li>Sample: {len(ev)} events, 10 names — small; one name/year can dominate.</li>
<li>Fills at bar-open prints, no spread/slippage/costs; stop fills optimistic (no gap-through).</li>
<li>Survivorship: current watchlist names; delisted/renamed symbols absent.</li>
<li>5-min resolution misses intra-bar stop triggers (understates stop-outs).</li>
<li>Multiple-cells tested — best cell partly luck; judge by neighbourhood robustness.</li></ul></div>
</body></html>"""
    with open(OUT / "TIMING_report.html", "w") as f:
        f.write(html)
    print("wrote timing_results.json, TIMING_report.html, figures/", flush=True)


if __name__ == "__main__":
    main()
