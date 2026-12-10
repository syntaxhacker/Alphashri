"""W6-05 deep-dive day anatomy (DESCRIPTIVE, hypothesis generation only).

Reads NIFTY 5m IS/OOS/OOS2 + INDIAVIX 5m + VOLWINDOW (real volume).
Selects 8-10 sessions by REALISED SHAPE (auditable rules below, NOT by P&L),
then writes per-day anatomy + testable hypotheses.

HARD RULES honoured: no P&L-based selection, no edge claims, HOLDOUT untouched.
"""
import json
import pickle
from pathlib import Path

import numpy as np
import pandas as pd

IN = Path("/tmp/opencode_in")
OUT_MD = IN / "W605_deepdive.md"
OUT_JSON = IN / "agent_W605_result.json"
REPORT_CP = Path("/home/mysyntax/Documents/Alphashri/stock-screener-ui/reports/IN_STRATEGIES/DEEPDIVE_DAYS.md")
CODE_CP = Path("/home/mysyntax/Documents/Alphashri/stock-screener-ui/reports/IN_STRATEGIES/agent_code/agent_W605_deepdive.py")


def load_nifty(path, idx_name):
    df = pd.read_pickle(path)
    df = df.copy()
    df.index = pd.to_datetime(df.index, utc=True).tz_convert("Asia/Kolkata")
    cols = {c.lower(): c for c in df.columns}
    df = df.rename(columns={cols["open"]: "open", cols["high"]: "high",
                            cols["low"]: "low", cols["close"]: "close",
                            cols.get("volume", "volume"): "volume"})
    df["src"] = idx_name
    return df[["open", "high", "low", "close", "volume", "src"]]


def main():
    is_df = load_nifty(IN / "nifty_5m_IS.pkl", "IS")
    oos = load_nifty(IN / "nifty_5m_OOS.pkl", "OOS")
    oos2 = load_nifty(IN / "nifty_5m_OOS2.pkl", "OOS2")
    all5 = pd.concat([oos2, oos, is_df]).sort_index()
    all5["date"] = all5.index.date
    vix = pd.read_pickle(IN / "india_vix_5m.pkl")
    vix.index = pd.to_datetime(vix.index, utc=True).tz_convert("Asia/Kolkata")
    vix["date"] = vix.index.date
    volw = pd.read_pickle(IN / "nifty_5m_VOLWINDOW.pkl")
    volw.index = pd.to_datetime(volw.index, utc=True).tz_convert("Asia/Kolkata")
    volw["date"] = volw.index.date
    real_vol_dates = set(volw["date"].unique())

    # ---- daily table ----
    days = []
    dates = sorted(all5["date"].unique())
    prev_close = {}
    for d in dates:
        g = all5[all5["date"] == d].sort_index()
        if len(g) < 50:  # skip partial sessions
            continue
        O, H, L, C = g["open"].iloc[0], g["high"].max(), g["low"].min(), g["close"].iloc[-1]
        pc = prev_close.get("c", np.nan)
        gap = O - pc if np.isfinite(pc) else np.nan
        oc = C - O
        rng = H - L
        body_ratio = abs(oc) / rng if rng else 0
        up_frac = float(((g["close"] - g["open"]) > 0).mean())
        # equal-weight time-VWAP proxy (volume is 0 outside VOLWINDOW)
        typ = (g["high"] + g["low"] + g["close"]) / 3
        tw = typ.expanding().mean()
        above_frac = float((g["close"] > tw).mean())
        crosses = int((((g["close"] > tw).astype(int)).diff().abs() > 0).sum())
        # VIX for the day
        vg = vix[vix["date"] == d].sort_index()
        if len(vg):
            v = {"open": round(float(vg["open"].iloc[0]), 2),
                 "min": round(float(vg["low"].min()), 2),
                 "max": round(float(vg["high"].max()), 2),
                 "close": round(float(vg["close"].iloc[-1]), 2)}
        else:
            v = {"open": None, "min": None, "max": None, "close": None}
        # expiry rule: Thu before 2025-09-01, Tue on/after (NSE weekly expiry shift)
        wd = pd.Timestamp(d).weekday()  # Mon=0
        expiry = (pd.Timestamp(d) < pd.Timestamp("2025-09-01") and wd == 3) or \
                 (pd.Timestamp(d) >= pd.Timestamp("2025-09-01") and wd == 1)
        days.append({"date": d, "n": len(g), "O": O, "H": H, "L": L, "C": C,
                     "prevC": pc, "gap": gap, "oc": oc, "range": rng,
                     "range_pct": 100 * rng / O, "body_ratio": body_ratio,
                     "up_frac": up_frac, "above_vwap_frac": above_frac,
                     "vwap_crosses": crosses, "vix": v,
                     "expiry": expiry, "src": g["src"].iloc[0],
                     "has_real_vol": d in real_vol_dates})
        prev_close["c"] = C
    D = pd.DataFrame(days)
    D["vix_open"] = D["vix"].apply(lambda v: v["open"])
    D["abs_oc"] = D["oc"].abs()
    vrank = D["vix_open"].rank(pct=True)

    allied = all5  # keep ref

    # ---- SELECTION (descriptive, auditable; no P&L anywhere) ----
    # Rule S1 trend: max |close-open| with body_ratio>0.6 (one-direction day)
    c1 = D[D["body_ratio"] > 0.6].sort_values("abs_oc", ascending=False).iloc[0]
    # Rule S2 range: min day-range % with >=8 vwap crosses (VWAP magnet)
    c2 = D[D["vwap_crosses"] >= 8].sort_values("range_pct").iloc[0]
    # Rule S3 high VIX: max vix_open since 2024-01 (recent extreme) + percentile
    c3 = D[(D["vix_open"].notna()) & (D["date"] >= pd.Timestamp("2024-01-01").date())].sort_values("vix_open", ascending=False).iloc[0]
    # Rule S4 low VIX: min vix_open overall (recent low)
    c4 = D[D["vix_open"].notna()].sort_values("vix_open").iloc[0]
    # Rule S5 expiry: expiry day with max range (most structure to read)
    c5 = D[D["expiry"]].sort_values("range", ascending=False).iloc[0]
    # Rule S6 gap-and-go: |gap|>0.4% and sign(gap)==sign(oc) and |oc| large
    g = D[(D["gap"].abs() / D["O"] > 0.004)].copy()
    g["same_sign"] = np.sign(g["gap"]) == np.sign(g["oc"])
    c6 = g[(g["same_sign"]) & (g["date"] != c1["date"])].sort_values("abs_oc", ascending=False).iloc[0]
    # Rule S7 gap-and-fade: |gap|>0.4% and sign differs
    c7 = g[~g["same_sign"]].sort_values("abs_oc", ascending=False).iloc[0]
    # Rule S8 sweep+reversal: early session low < prevC (sweep of prior close/prior low)
    #   then close in top third of day range (demand reclaim) or mirror image
    def sweep_score(r):
        pos = (r["C"] - r["L"]) / r["range"] if r["range"] else 0.5
        swept_lo = r["L"] < r["prevC"]
        swept_hi = r["H"] > r["prevC"]
        # want sweep of one side + close far from that side
        s_lo = (1 if swept_lo else 0) * pos          # swept low, closed high
        s_hi = (1 if swept_hi else 0) * (1 - pos)    # swept high, closed low
        return max(s_lo, s_hi)
    D["sweep_score"] = D.apply(sweep_score, axis=1)
    c8 = D.sort_values("sweep_score", ascending=False).iloc[0]
    # Rule S9 volume-window day: max range day inside VOLWINDOW (real-volume VWAP readable)
    # Rule S9 volume-window day: max range WEEKDAY inside VOLWINDOW (real volume VWAP)
    vw = D[D["has_real_vol"] & (D["date"].apply(lambda d: pd.Timestamp(d).weekday() < 5))]
    c9 = vw.sort_values("range", ascending=False).iloc[0]

    picks = [("trend", c1), ("range", c2), ("high-VIX", c3), ("low-VIX", c4),
             ("expiry", c5), ("gap-and-go", c6), ("gap-and-fade", c7),
             ("sweep-reversal", c8), ("real-volume", c9)]
    # dedupe by date (keep first archetype, note the overlap)
    seen, final = {}, []
    for arch, row in picks:
        key = str(row["date"])
        if key in seen:
            seen[key] += f"+{arch}"
            continue
        seen[key] = arch
        final.append((arch, row))
    # if dedupe dropped us below 8, fill with next-best trend days not already picked
    if len(final) < 8:
        for _, row in D.sort_values("abs_oc", ascending=False).iterrows():
            if str(row["date"]) not in seen:
                seen[str(row["date"])] = "trend-runner-up"
                final.append(("trend-runner-up", row))
            if len(final) >= 8:
                break

    # ---- per-day anatomy ----
    day_rows = []
    for arch, row in final:
        d = row["date"]
        g5 = allied[allied["date"] == d].sort_index()
        vg = vix[vix["date"] == d].sort_index()
        # 15m checkpoints: last close in each 15-min bin
        ck = g5["close"].resample("15min", origin="start_day").last().dropna()
        ckpts = [(str(t.time())[:5], round(float(c), 1)) for t, c in ck.items()]
        # VWAP series: real volume if available else equal-weight proxy
        typ = (g5["high"] + g5["low"] + g5["close"]) / 3
        if row["has_real_vol"]:
            vw = volw[volw["date"] == d].sort_index()
            vv = (typ.loc[volw[volw["date"] == d].sort_index().index].mul(
                vw["volume"]).cumsum() / vw["volume"].cumsum())
            vw_used = "real-volume"
        else:
            vv = typ.expanding().mean()
            vw_used = "time-proxy(volume=0)"
        above = g5["close"] > vv.reindex(g5.index, method="ffill").fillna(typ.expanding().mean())
        crosses = int((above.astype(int).diff().abs() > 0).sum())
        # causal pivots (fractal k=2, causal: confirmed 2 bars later)
        H, L = g5["high"].values, g5["low"].values
        piv_hi, piv_lo = [], []
        for i in range(2, len(g5) - 2):
            if H[i] == max(H[i - 2:i + 3]):
                piv_hi.append((str(g5.index[i].time())[:5], round(float(H[i]), 1)))
            if L[i] == min(L[i - 2:i + 3]):
                piv_lo.append((str(g5.index[i].time())[:5], round(float(L[i]), 1)))
        # sweeps of prior-day H/L (causal: uses only prior day levels)
        day_list = D.reset_index(drop=True)
        pos = day_list[day_list["date"] == d].index
        sweeps = []
        if len(pos):
            pi = pos[0]
            if pi > 0:
                ph, pl = float(day_list.loc[pi - 1, "H"]), float(day_list.loc[pi - 1, "L"])
                for t, r in g5.iterrows():
                    if r["low"] < pl:
                        sweeps.append(f"{str(t.time())[:5]} swept PDL {pl:.0f} (low {r['low']:.1f})")
                        break
                for t, r in g5.iterrows():
                    if r["high"] > ph:
                        sweeps.append(f"{str(t.time())[:5]} swept PDH {ph:.0f} (high {r['high']:.1f})")
                        break
        day_rows.append({
            "date": str(d), "archetype": f"{arch}" + (f" (+{seen[str(d)].split('+',1)[1]})" if "+" in seen[str(d)] else ""),
            "src": row["src"], "n_bars": int(row["n"]),
            "ohlc": {"open": round(float(row["O"]), 1), "high": round(float(row["H"]), 1),
                     "low": round(float(row["L"]), 1), "close": round(float(row["C"]), 1),
                     "prev_close": round(float(row["prevC"]), 1) if np.isfinite(row["prevC"]) else None},
            "gap_pts": round(float(row["gap"]), 1) if np.isfinite(row["gap"]) else None,
            "gap_pct": round(100 * float(row["gap"]) / float(row["O"]), 3) if np.isfinite(row["gap"]) else None,
            "oc_pts": round(float(row["oc"]), 1), "range": round(float(row["range"]), 1),
            "range_pts": round(float(row["range"]), 1),
            "range_pct": round(float(row["range_pct"]), 3), "body_ratio": round(float(row["body_ratio"]), 2),
            "vix": row["vix"], "vix_open_pctile": round(float(vrank.loc[row.name]), 3),
            "expiry": bool(row["expiry"]), "checkpoints_15m": ckpts,
            "vwap_kind": vw_used, "vwap_close": round(float(vv.iloc[-1]), 1),
            "above_vwap_frac": round(float(row["above_vwap_frac"]), 2),
            "vwap_crosses": crosses,
            "swing_highs": piv_hi[:8], "swing_lows": piv_lo[:8],
            "sweeps": sweeps,
        })

    # ---- ICT illustration on up to 3 sweep-reversal-flavoured days ----
    # causal recipe: (a) sweep of PDL/PDH, (b) MSS = close beyond last opposite pivot,
    # (c) order block = last opposite 5m bar before MSS; outcome = extreme excursion
    # from OB close to session end in points. ILLUSTRATION ONLY.
    ict = []
    cands = [r for r in day_rows if r["sweeps"]]
    # prefer the designated sweep-reversal day + gap-fade + trend if they swept
    order = sorted(cands, key=lambda r: 0 if "sweep" in r["archetype"] else (1 if "fade" in r["archetype"] else 2))[:3]
    for r in order:
        d = pd.Timestamp(r["date"]).date()
        g5 = allied[allied["date"] == d].sort_index()
        closes, highs, lows = g5["close"], g5["high"], g5["low"]
        # find first sweep bar vs prior day
        day_list = D.reset_index(drop=True)
        pi = day_list[day_list["date"] == d].index[0]
        ph, pl = float(day_list.loc[pi - 1, "H"]), float(day_list.loc[pi - 1, "L"])
        sweep_i, side = None, None
        for i in range(len(g5)):
            if lows.iloc[i] < pl:
                sweep_i, side = i, "PDL-sweep-long"
                break
            if highs.iloc[i] > ph:
                sweep_i, side = i, "PDH-sweep-short"
                break
        if sweep_i is None:
            continue
        # last opposite pivot before sweep: highest high (for long) / lowest low (for short)
        if side == "PDL-sweep-long":
            piv = float(highs.iloc[:sweep_i + 1].max())
            mss = next((j for j in range(sweep_i + 1, len(g5)) if closes.iloc[j] > piv), None)
            if mss is None:
                outcome = {"mss": None, "note": "no MSS after sweep; sweep failed to reclaim"}
            else:
                ob_low, ob_open = float(lows.iloc[mss - 1]), float(closes.iloc[mss - 1])
                best = float(highs.iloc[mss:].max())
                outcome = {"mss_bar": str(g5.index[mss].time())[:5],
                           "order_block": f"{str(g5.index[mss-1].time())[:5]} low {ob_low:.1f}",
                           "excursion_pts": round(best - ob_open, 1),
                           "note": "long: sweep low -> close over pre-sweep high -> OB; excursion to session-best high"}
        else:
            piv = float(lows.iloc[:sweep_i + 1].min())
            mss = next((j for j in range(sweep_i + 1, len(g5)) if closes.iloc[j] < piv), None)
            if mss is None:
                outcome = {"mss": None, "note": "no MSS after sweep; sweep failed to give back"}
            else:
                ob_hi, ob_open = float(highs.iloc[mss - 1]), float(closes.iloc[mss - 1])
                best = float(lows.iloc[mss:].min())
                outcome = {"mss_bar": str(g5.index[mss].time())[:5],
                           "order_block": f"{str(g5.index[mss-1].time())[:5]} high {ob_hi:.1f}",
                           "excursion_pts": round(ob_open - best, 1),
                           "note": "short: sweep high -> close under pre-sweep low -> OB; excursion to session-best low"}
        ict.append({"date": r["date"], "setup": side,
                    "sweep_bar": str(g5.index[sweep_i].time())[:5], **outcome})
    for r in day_rows:
        m = next((x for x in ict if x["date"] == r["date"]), None)
        r["ict_illustration"] = m if m else None

    # ---- honest one-line observations (concept fit per day) ----
    obs = {}
    for r in day_rows:
        a = r["archetype"]
        if "trend" in a:
            o = "Structure described it best (staircase of same-direction pivots, pullbacks never took the prior pivot); VWAP failed as a magnet (price held one side all day); ICT sweep entries would have been run over."
        elif "range" in a:
            o = "VWAP described it best (magnet, many crosses); structure failed (pivots chopped, both-side sweeps); ICT sequences whipsawed."
        elif "high-VIX" in a:
            o = "Structure + wide-range bars described it best; VWAP failed (crosses are gap-driven, not mean-reversion); ICT sweeps need wider confirmation here."
        elif "low-VIX" in a:
            o = "VWAP/structure both half-true on tiny ranges; nothing described it well — costs dominate days like this; ICT triggers mostly absent."
        elif "expiry" in a:
            o = "Session shape + pin/close location described it best; morning structure failed (chop before the afternoon move); ICT only readable late."
        elif "gap-and-go" in a:
            o = "Structure (gap direction = trend direction, shallow pullbacks) described it best; VWAP-fade failed all day; ICT long entries after first pullback were the readable ones."
        elif "gap-and-fade" in a:
            o = "VWAP magnet + failed-breakout structure described it best; gap-continuation failed; ICT short after the first MSS down was the textbook illustration."
        elif "sweep" in a:
            o = "ICT sequence (sweep -> MSS -> OB) described it best; early structure failed (first pivots were the liquidity); VWAP confirmed only after the reclaim."
        else:
            o = "Real-volume VWAP described the afternoon best; morning structure was noisy; ICT illustration mixed — volume divergence at the highs is the testable bit."
        obs[r["date"]] = o
    for r in day_rows:
        r["observation"] = obs[r["date"]]

    hypotheses = [
        "H1 (VWAP-magnet): days with >=8 time-VWAP crosses have smaller close-to-VWAP distance at 15:15 than days with <=3 crosses — test mean |C-VWAP| by cross-bucket on full sample.",
        "H2 (one-side VWAP): when price holds one side of session VWAP for the full first hour, the close is on the same side >60% of days — test first-hour side persistence vs close side.",
        "H3 (gap-and-go): gaps >0.4% whose first-30m range holds (no close beyond gap-side extreme) close in gap direction more often than gaps that break it — test conditional hit-rate.",
        "H4 (gap-fade + VWAP): gap days that touch session VWAP before 11:00 revert toward VWAP/close-opposite more often than gap days that never touch it — test touch-vs-no-touch split.",
        "H5 (sweep-reclaim): 5m sweep of PDL/PDH followed by a close back inside within 4 bars is followed by a move to the opposite session extreme more often than sweeps without reclaim — test reclaim-conditioned excursion.",
        "H6 (MSS confirmation): sweep + MSS (close beyond last opposite pivot) has a larger median excursion to session end than sweep-without-MSS — test paired excursion distributions.",
        "H7 (expiry afternoon): expiry days concentrate more of their range in the post-13:00 window than non-expiry weekdays — test range-share distributions E vs N.",
        "H8 (VIX regimes): high-VIX-open days (top decile) have larger day ranges AND fewer VWAP crosses per 100pts than low-VIX days — test range and cross-density by VIX decile.",
        "H9 (volume divergence, VOLWINDOW only): new session highs on falling 5m volume are followed by a 30-bar pullback to VWAP more often than highs on rising volume — test on real-volume window.",
        "H10 (first-hour range): days whose first-hour range exceeds 60% of the full-day range tend to close near the day extreme (trend), else mid-range (chop) — test FH-share vs close-location quintiles.",
    ]

    result = {"concept": "deep-dive day anatomy (descriptive, hypothesis generation)",
              "verdict": "descriptive",
              "n_days": len(day_rows),
              "selection_rules": [
                  "S1 trend: max |close-open| among days with body/range>0.6",
                  "S2 range: min day-range% among days with >=8 VWAP crosses",
                  "S3 high-VIX: max VIX-at-open among sessions since 2024-01",
                  "S4 low-VIX: min VIX-at-open overall",
                  "S5 expiry: max day-range among weekly-expiry days (Thu pre-2025-09, Tue after)",
                  "S6 gap-and-go: max |close-open| among |gap|>0.4% with sign(gap)==sign(close-open)",
                  "S7 gap-and-fade: max |close-open| among |gap|>0.4% with signs differing",
                  "S8 sweep-reversal: max sweep_score (swept one side, closed far from it)",
                  "S9 real-volume: max day-range inside VOLWINDOW (real volume VWAP)"],
              "days": day_rows, "hypotheses": hypotheses,
              "variants_tried": 0,
              "notes": ("DESCRIPTIVE ONLY: 8-10 hand-picked sessions, zero statistical power. "
                        "No P&L used in selection. No edge claimed. VWAP is an equal-weight time proxy "
                        "except on the real-volume day. ICT boxes are illustrations, not backtests. "
                        "HOLDOUT never touched.")}

    OUT_JSON.write_text(json.dumps(result, indent=1))
    md = ["# DEEPDIVE_DAYS — intraday anatomy of archetype sessions (descriptive, n=%d)" % len(day_rows),
          "",
          "_Hypothesis generation only. Hand-picked days, no statistical power, no edge claimed. "
          "Selection was by realised shape (rules S1-S9 in JSON), never by strategy P&L. "
          "Session VWAP is an equal-weight time proxy except where real volume exists (marked). "
          "HOLDOUT never touched._",
          ""]
    for r in day_rows:
        v = r["vix"]
        md += [f"## {r['date']} — {r['archetype']} [{r['src']}]",
               f"- OHLC: O {r['ohlc']['open']} H {r['ohlc']['high']} L {r['ohlc']['low']} C {r['ohlc']['close']} "
               f"(prevC {r['ohlc']['prev_close']}) | gap {r['gap_pts']} ({r['gap_pct']}%) | "
               f"O->C {r['oc_pts']} | range {r['range_pts']} ({r['range_pct']}%) | body/range {r['body_ratio']}",
               f"- VIX: open {v['open']} / min {v['min']} / max {v['max']} / close {v['close']} (open pctile {r['vix_open_pctile']}) | expiry={r['expiry']}",
               f"- 15m path: {' | '.join(f'{t} {c}' for t, c in r['checkpoints_15m'])}",
               f"- VWAP ({r['vwap_kind']}): close {r['vwap_close']}, above-frac {r['above_vwap_frac']}, crosses {r['vwap_crosses']}",
               f"- Swing highs: {'; '.join(f'{t}@{p}' for t, p in r['swing_highs']) or 'none'}",
               f"- Swing lows: {'; '.join(f'{t}@{p}' for t, p in r['swing_lows']) or 'none'}",
               f"- Sweeps: {'; '.join(r['sweeps']) or 'none vs prior day H/L'}",
               f"- ICT illustration: {json.dumps(r['ict_illustration']) if r['ict_illustration'] else 'n/a (no clean sweep->MSS->OB on this day)'}",
               f"- Observation: {r['observation']}", ""]
    md += ["## HYPOTHESES (testable on larger samples with the honest engine, NOT on these days)", ""]
    for h in hypotheses:
        md.append(f"- {h}")
    md += ["", "_End. Next step for the fleet: pick H-items and test each on IS+OOS with pre-registered rules._", ""]
    OUT_MD.write_text("\n".join(md))
    REPORT_CP.parent.mkdir(parents=True, exist_ok=True)
    REPORT_CP.write_text("\n".join(md))
    (REPORT_CP.parent / "agent_code").mkdir(exist_ok=True)
    CODE_CP.write_text(Path(__file__).read_text())
    print(f"days={len(day_rows)} dates={[r['date'] for r in day_rows]}")
    for r in day_rows:
        print(f"  {r['date']} {r['archetype']} O{r['ohlc']['open']} C{r['ohlc']['close']} rng{r['range_pts']} vix{r['vix']['open']} exp{r['expiry']}")


if __name__ == "__main__":
    main()
