#!/usr/bin/env python3
"""Independent verifier for the recorder-replay HTML page.

Recomputes embedded values from the raw recorder files (tape / chain10s /
chain10s_greeks) and compares them against the page's embedded JSON.
Stdlib only. Exit 1 if any check FAILs (WARN does not fail).
"""
import argparse
import bisect
import json
import re
import sys
from collections import defaultdict
from datetime import datetime
from pathlib import Path

SENSEX_FRAMES = [0, 28, 123, 200, 231, 292, 307, 319, 374]
SENSEX_LADDER_FRAMES = [0, 231, 292, 319, 374]
SENSEX_LADDER_STRIKES = [84000, 84500, 85000, 85500]
SENSEX_GEX_FRAMES = [0, 307, 374]
SENSEX_OHLC_MINUTES = ["09:20", "09:48", "11:26", "13:57", "14:32", "15:39"]
EXPECTED_TAPE_ROWS = {"SENSEX": 375, "NIFTY": 378}  # sanity only, for 2026-12-09
EXPECTED_DAY_HL = (84919.68, 84227.09)  # sanity only, for 2026-12-09
INT_FIELDS = ["ce_oi", "pe_oi", "ce_vol", "pe_vol", "max_pain", "call_wall", "put_wall"]
TOL_FIELDS = {"spot": 0.01, "net_gex": 0.005, "pcr_oi": 0.005, "pcr_vol": 0.005}


def repo_root() -> Path:
    here = Path(__file__).resolve()
    root = here.parents[2]
    if (root / "experiments" / "data").is_dir():
        return root
    cwd = Path.cwd()
    if (cwd / "experiments" / "data").is_dir():
        return cwd
    return root


def resolve_html(value: str, root: Path) -> Path:
    p = Path(value)
    if p.is_absolute():
        return p
    if p.exists():
        return p.resolve()
    alt = root / p
    return alt.resolve() if alt.exists() else p.resolve()


def load_jsonl(path: Path):
    rows = []
    with open(path, encoding="utf-8") as fh:
        for line in fh:
            line = line.strip()
            if line:
                rows.append(json.loads(line))
    return rows


def parse_dt(text: str) -> datetime:
    return datetime.fromisoformat(text)


def aligned_index(times, target):
    """Nearest-at-or-before index, or -1 (mirrors the builder's ladder fill)."""
    return bisect.bisect_right(times, target) - 1


def to_num(value):
    if value is None:
        return 0.0
    return float(value)


def parse_highlight_value(raw):
    if raw is None:
        return None
    if isinstance(raw, (int, float)):
        return float(raw)
    m = re.search(r"[-+]?\d[\d,]*(?:\.\d+)?", str(raw))
    if not m:
        return None
    return float(m.group(0).replace(",", ""))


class Reporter:
    def __init__(self):
        self.verdicts = []  # (status, check_label)

    def verdict(self, status, label, message):
        print(f"[{label}] {status} {message}", flush=True)
        self.verdicts.append((status, label))

    def detail(self, message):
        print(f"    {message}", flush=True)

    def counts(self):
        c = {"PASS": 0, "FAIL": 0, "WARN": 0}
        for s, _ in self.verdicts:
            c[s] = c.get(s, 0) + 1
        return c


def raw_paths(root: Path, date: str):
    base = root / "experiments" / "data"
    return {
        "SENSEX": {
            "tape": base / "options_tape" / "SENSEX" / f"{date}.jsonl",
            "chain": base / "options_chain10s" / "SENSEX" / f"{date}.jsonl",
            "greeks": base / "options_chain10s_greeks" / "SENSEX" / f"{date}.jsonl",
        },
        "NIFTY": {
            "tape": base / "nifty_tape" / f"{date}.jsonl",
            "chain": base / "nifty_chain10s" / f"{date}.jsonl",
            "greeks": base / "nifty_chain10s_greeks" / f"{date}.jsonl",
        },
    }


def prepare_series(rows, sort_it):
    """Attach parsed times; optionally sort (chain/greeks only, never tape)."""
    items = [(parse_dt(r["t"]), r) for r in rows]
    if sort_it:
        items.sort(key=lambda x: x[0])
    return items


def gex_recompute(tape_row, chain_rows_by_strike, greeks_rows_by_strike, strikes, spot):
    per_strike = {}
    for st in strikes:
        key = float(st)
        grow = greeks_rows_by_strike.get(key)
        crow = chain_rows_by_strike.get(key)
        if grow is None or crow is None:
            per_strike[st] = 0.0
        else:
            g_ce = to_num((grow.get("ce") or {}).get("gamma"))
            g_pe = to_num((grow.get("pe") or {}).get("gamma"))
            per_strike[st] = round((g_ce * crow[2] - g_pe * crow[5]) * spot / 1e7, 2)
    full_total = 0.0
    for st, grow in greeks_rows_by_strike.items():
        crow = chain_rows_by_strike.get(st)
        if crow is None:
            continue
        g_ce = to_num((grow.get("ce") or {}).get("gamma"))
        g_pe = to_num((grow.get("pe") or {}).get("gamma"))
        full_total += round((g_ce * crow[2] - g_pe * crow[5]) * spot / 1e7, 2)
    return per_strike, round(full_total, 2)


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--html", default="reports/sensex_2026-12-09/recorder-replay.html")
    ap.add_argument("--date", default="2026-12-09")
    args = ap.parse_args(argv)

    root = repo_root()
    html_path = resolve_html(args.html, root)
    date = args.date
    rep = Reporter()

    try:
        st0 = html_path.stat()
        stat_line = (
            f"html={html_path} size={st0.st_size} "
            f"mtime={datetime.fromtimestamp(st0.st_mtime).isoformat(timespec='seconds')}"
        )
    except OSError as exc:
        stat_line = f"html={html_path} size=? mtime=? (stat failed: {exc})"
        st0 = None
    print(f"recorder_replay_verify date={date}")
    print(f"  {stat_line}", flush=True)

    html_text = ""
    data = None
    parse_error = None
    try:
        html_text = html_path.read_text(encoding="utf-8")
    except OSError as exc:
        parse_error = f"cannot read html: {exc}"
    if parse_error is None:
        m = re.search(
            r'<script[^>]*id\s*=\s*(["\'])replay-data\1[^>]*>(.*?)</script>',
            html_text, re.S,
        )
        if m is None:
            parse_error = 'embedded JSON script id="replay-data" not found'
        else:
            try:
                data = json.loads(m.group(2))
            except json.JSONDecodeError as exc:
                parse_error = f"embedded JSON parse failed: {exc}"

    paths = raw_paths(root, date)
    raw = {}
    raw_error = {}
    for sym in ("SENSEX", "NIFTY"):
        raw[sym] = {}
        for kind, p in paths[sym].items():
            try:
                rows = load_jsonl(p)
            except (OSError, json.JSONDecodeError) as exc:
                raw_error[f"{sym}/{kind}"] = f"{p}: {exc}"
                rows = []
            raw[sym][kind] = rows
    for key, msg in sorted(raw_error.items()):
        rep.detail(f"raw load problem {key}: {msg}")
    tape = {s: raw[s]["tape"] for s in raw}
    # chain/greeks sorted by time for bisect; tape order is frame order, keep as-is.
    chain_sorted = {}
    greeks_sorted = {}
    for sym in raw:
        chain_sorted[sym] = prepare_series(raw[sym]["chain"], True) if raw[sym]["chain"] else []
        greeks_sorted[sym] = prepare_series(raw[sym]["greeks"], True) if raw[sym]["greeks"] else []
    tape_times = {s: [parse_dt(r["t"]) for r in tape[s]] for s in tape}

    def sym_data(sym):
        try:
            return data["symbols"][sym]
        except (TypeError, KeyError):
            return {}

    # ---- Check 1: embedded JSON parses; frame counts match tape rows ----
    if parse_error is not None:
        rep.verdict("FAIL", "1", f"embedded JSON: {parse_error}")
    else:
        problems = []
        lines = []
        for sym in ("SENSEX", "NIFTY"):
            sd = sym_data(sym)
            frames = sd.get("frames") or []
            ladder = sd.get("ladder") or []
            n_tape = len(tape[sym])
            ok = len(frames) == n_tape
            if date == "2026-12-09" and n_tape != EXPECTED_TAPE_ROWS[sym]:
                ok = False
                problems.append(f"{sym} tape rows {n_tape} != sanity expected {EXPECTED_TAPE_ROWS[sym]}")
            if len(ladder) != len(frames):
                ok = False
                problems.append(f"{sym} ladder len {len(ladder)} != frames len {len(frames)}")
            meta = sd.get("meta") or {}
            if "frames" in meta and meta["frames"] != len(frames):
                ok = False
                problems.append(f"{sym} meta.frames {meta['frames']} != embedded frames {len(frames)}")
            expect = f" (sanity expected {EXPECTED_TAPE_ROWS[sym]})" if date == "2026-12-09" else ""
            lines.append(
                f"{sym}: embedded frames={len(frames)} tape rows={n_tape}{expect} "
                f"ladder={len(ladder)} meta.frames={meta.get('frames')}"
            )
            if not ok:
                problems.append(f"{sym} frame-count mismatch")
        for line in lines:
            rep.detail(line)
        if problems:
            rep.verdict("FAIL", "1", "frame counts: " + "; ".join(problems))
        else:
            rep.verdict("PASS", "1", "embedded JSON parses; frame counts == tape rows for both symbols")

    have_data = data is not None and not parse_error

    # ---- Check 2: sampled frames vs tape ----
    if not have_data:
        rep.verdict("FAIL", "2", "skipped (no embedded data)")
    else:
        mismatches = []
        maxdiff = {}
        t_warns = []
        plan = [("SENSEX", SENSEX_FRAMES), ("NIFTY", [0, 307, len(tape["NIFTY"]) - 1])]
        for sym, idxs in plan:
            frames = sym_data(sym).get("frames") or []
            for idx in idxs:
                if idx < 0 or idx >= len(frames) or idx >= len(tape[sym]):
                    mismatches.append(f"{sym} idx{idx}: out of range (emb={len(frames)} tape={len(tape[sym])})")
                    continue
                emb, trow = frames[idx], tape[sym][idx]
                for f in INT_FIELDS:
                    if emb.get(f) != trow.get(f):
                        mismatches.append(f"{sym} idx{idx} {f}: tape={trow.get(f)!r} emb={emb.get(f)!r}")
                for f, tol in TOL_FIELDS.items():
                    ev, tv = emb.get(f), trow.get(f)
                    if ev is None or tv is None:
                        mismatches.append(f"{sym} idx{idx} {f}: tape={tv!r} emb={ev!r} (missing)")
                        continue
                    d = abs(float(ev) - float(tv))
                    maxdiff[f] = max(maxdiff.get(f, 0.0), d)
                    if d > tol:
                        mismatches.append(f"{sym} idx{idx} {f}: tape={tv!r} emb={ev!r} diff={d:.4f}>{tol}")
                emb_t = str(emb.get("t", ""))
                tape_hms = tape_times[sym][idx].strftime("%H:%M:%S")
                if re.fullmatch(r"\d{2}:\d{2}:\d{2}", emb_t) and emb_t != tape_hms:
                    mismatches.append(f"{sym} idx{idx} t: tape={tape_hms} emb={emb_t}")
                elif not re.fullmatch(r"\d{2}:\d{2}:\d{2}", emb_t):
                    t_warns.append(f"{sym} idx{idx} t format emb={emb_t!r}")
        diff_str = " ".join(f"max|{k}|={v:.4f}" for k, v in sorted(maxdiff.items()))
        rep.detail(f"compared fields={INT_FIELDS + list(TOL_FIELDS)} {diff_str}")
        for w in t_warns:
            rep.detail(f"t-format note: {w}")
        if mismatches:
            for mm in mismatches[:40]:
                rep.detail(f"mismatch: {mm}")
            rep.verdict("FAIL", "2", f"sampled frames vs tape: {len(mismatches)} mismatch(es) (first shown above)")
        else:
            rep.verdict("PASS", "2", "sampled frames spot/net_gex/pcr/oi/vol/walls/max_pain == tape within tolerance")

    # ---- Check 3: ladder cells vs raw chain (nearest-at-or-before) ----
    if not have_data:
        rep.verdict("FAIL", "3", "skipped (no embedded data)")
    else:
        sd = sym_data("SENSEX")
        strikes = sd.get("strikes") or []
        ladder = sd.get("ladder") or []
        citems = chain_sorted["SENSEX"]
        ctimes = [t for t, _ in citems]
        problems = []
        checked = 0
        skipped = []
        for idx in SENSEX_LADDER_FRAMES:
            if idx >= len(tape["SENSEX"]) or idx >= len(ladder):
                problems.append(f"frame {idx}: out of range")
                continue
            j = aligned_index(ctimes, tape_times["SENSEX"][idx])
            if j < 0:
                problems.append(f"frame {idx}: no chain row at-or-before tape t={tape['SENSEX'][idx]['t']}")
                continue
            crow = {float(r[0]): r for r in citems[j][1]["rows"]}
            for st in SENSEX_LADDER_STRIKES:
                if st not in strikes:
                    skipped.append(f"strike {st} not in grid")
                    continue
                si = strikes.index(st)
                cell = ladder[idx][si]
                row = crow.get(float(st))
                if row is None:
                    exp = [0, 0, 0, 0]
                else:
                    exp = [row[2], row[5], row[3], row[6]]  # ce_oi, pe_oi, ce_vol, pe_vol
                got = [cell[0], cell[1], cell[3], cell[4]]
                checked += 1
                if got != [int(x) for x in exp]:
                    problems.append(
                        f"frame {idx} strike {st}: emb[ce_oi,pe_oi,ce_vol,pe_vol]={got} raw={exp} chain_idx={j}"
                    )
        for s in skipped:
            rep.detail(f"skip: {s}")
        rep.detail(f"cells compared={checked} frames={SENSEX_LADDER_FRAMES} strikes={SENSEX_LADDER_STRIKES}")
        if problems:
            for pp in problems:
                rep.detail(f"mismatch: {pp}")
            rep.verdict("FAIL", "3", f"ladder cells vs raw chain: {len(problems)} mismatch(es)")
        else:
            rep.verdict("PASS", "3", "ladder [ce_oi,pe_oi,ce_vol,pe_vol] == raw chain nearest-at-or-before for all sampled cells")

    # ---- Check 4: per-strike net GEX + summed total vs tape net_gex ----
    if not have_data:
        rep.verdict("FAIL", "4", "skipped (no embedded data)")
    else:
        def run_gex(sym, idxs):
            sd = sym_data(sym)
            strikes = sd.get("strikes") or []
            ladder = sd.get("ladder") or []
            citems, gitems = chain_sorted[sym], greeks_sorted[sym]
            ctimes = [t for t, _ in citems]
            gtimes = [t for t, _ in gitems]
            out = []
            for idx in idxs:
                if idx < 0 or idx >= len(tape[sym]):
                    out.append((idx, None, None, None, "out of range"))
                    continue
                tt = tape_times[sym][idx]
                cj = aligned_index(ctimes, tt)
                gj = aligned_index(gtimes, tt)
                crow = {float(r[0]): r for r in citems[cj][1]["rows"]} if cj >= 0 else {}
                grow = {float(r["strike"]): r for r in gitems[gj][1]["rows"]} if gj >= 0 else {}
                spot = float(tape[sym][idx]["spot"])
                per, full_total = gex_recompute(tape[sym][idx], crow, grow, strikes, spot)
                grid_total = round(sum(per.values()), 2)
                worst, worst_st = -1.0, (strikes[0] if strikes else None)
                if idx < len(ladder):
                    for si, st in enumerate(strikes):
                        err = abs(float(ladder[idx][si][2]) - per[st])
                        if err > worst:
                            worst, worst_st = err, st
                tape_net = float(tape[sym][idx]["net_gex"])
                out.append((idx, worst, worst_st, full_total, tape_net, grid_total, cj, gj))
            return out

        s_rows = run_gex("SENSEX", SENSEX_GEX_FRAMES)
        s_fail = []
        for r in s_rows:
            if r[1] is None:
                s_fail.append(f"idx{r[0]}: {r[4]}")
                continue
            idx, worst, worst_st, full_total, tape_net, grid_total, cj, gj = r
            diff = abs(full_total - tape_net)
            rep.detail(
                f"SENSEX idx{idx} chain={cj} greeks={gj} max_strike_err={worst:.2f}@{worst_st} "
                f"full_total={full_total:.2f} tape_net={tape_net:.2f} diff={diff:.2f} grid_only_sum={grid_total:.2f}"
            )
            if worst > 0.06:
                s_fail.append(f"idx{idx} strike {worst_st} err {worst:.2f}>0.06")
            if diff > 0.15:
                s_fail.append(f"idx{idx} summed diff {diff:.2f}>0.15")
        rep.detail("note: summed total sums ALL raw strikes at the aligned row (tape convention); grid-only sum shown for transparency")
        if s_fail:
            rep.verdict("FAIL", "4", "SENSEX GEX recompute: " + "; ".join(s_fail))
        else:
            # NIFTY: report sampled max summed error; WARN per spec (known mismatch ~10.91).
            n_idxs = [0, 307, len(tape["NIFTY"]) - 1]
            n_rows = run_gex("NIFTY", n_idxs)
            n_strike_fail = []
            n_max_diff = 0.0
            for r in n_rows:
                if r[1] is None:
                    n_strike_fail.append(f"idx{r[0]}: {r[4]}")
                    continue
                idx, worst, worst_st, full_total, tape_net, grid_total, cj, gj = r
                diff = abs(full_total - tape_net)
                n_max_diff = max(n_max_diff, diff)
                rep.detail(
                    f"NIFTY idx{idx} chain={cj} greeks={gj} max_strike_err={worst:.2f}@{worst_st} "
                    f"full_total={full_total:.2f} tape_net={tape_net:.2f} diff={diff:.2f} grid_only_sum={grid_total:.2f}"
                )
                if worst > 0.06:
                    n_strike_fail.append(f"idx{idx} strike {worst_st} err {worst:.2f}>0.06")
            meta_err = (sym_data("NIFTY").get("meta") or {}).get("max_gex_err")
            if n_strike_fail:
                rep.verdict("FAIL", "4", "NIFTY per-strike GEX vs embedded ladder: " + "; ".join(n_strike_fail))
            elif n_max_diff > 0.15:
                rep.verdict(
                    "WARN", "4",
                    f"NIFTY summed-total max error {n_max_diff:.2f} over sampled frames {n_idxs} "
                    f"(builder meta max_gex_err={meta_err}); expected NIFTY recorder-tape vs 10s chain/greeks "
                    "snapshot misalignment (tape t precedes / lags the 10s grid), classified WARN not FAIL per spec. "
                    "SENSEX per-strike (<=0.06) and summed (<=0.15) passed.",
                )
            else:
                rep.verdict("PASS", "4", "SENSEX and NIFTY GEX recompute within tolerance")

    # ---- Check 5: OHLC candles from raw chain10s spot ----
    if not have_data:
        rep.verdict("FAIL", "5", "skipped (no embedded data)")
    else:
        by_minute = defaultdict(list)
        for tval, row in chain_sorted["SENSEX"]:
            by_minute[tval.strftime("%H:%M")].append(float(row["spot"]))
        candles = {}
        for minute, spots in by_minute.items():
            candles[minute] = [spots[0], max(spots), min(spots), spots[-1]]
        frames = sym_data("SENSEX").get("frames") or []
        by_emb_minute = defaultdict(list)
        for i, f in enumerate(frames):
            by_emb_minute[str(f.get("t", ""))[:5]].append(i)
        problems = []
        for minute in SENSEX_OHLC_MINUTES:
            rec = candles.get(minute)
            idxs = by_emb_minute.get(minute, [])
            if rec is None:
                problems.append(f"{minute}: no raw chain spots")
                continue
            if not idxs:
                problems.append(f"{minute}: no embedded frame")
                continue
            for i in idxs:
                emb = frames[i].get("ohlc")
                if emb is None or len(emb) != 4:
                    problems.append(f"{minute} frame{i}: embedded ohlc={emb!r}")
                    continue
                diffs = [abs(float(a) - float(b)) for a, b in zip(emb, rec)]
                rep.detail(f"{minute} frame{i} emb={emb} recomp={rec} maxdiff={max(diffs):.2f} n_chain={len(by_minute[minute])}")
                if max(diffs) > 0.01:
                    problems.append(f"{minute} frame{i}: maxdiff {max(diffs):.2f}>0.01")
        if candles:
            day_high = max(c[1] for c in candles.values())
            day_low = min(c[2] for c in candles.values())
        else:
            day_high = day_low = None
        meta = sym_data("SENSEX").get("meta") or {}
        rep.detail(f"derived day high={day_high} low={day_low} meta={meta.get('ohlc_day_high')}/{meta.get('ohlc_day_low')} minutes={len(candles)}")
        if date == "2026-12-09":
            if day_high is None or abs(day_high - EXPECTED_DAY_HL[0]) > 0.01 or abs(day_low - EXPECTED_DAY_HL[1]) > 0.01:
                problems.append(f"derived day HL {day_high}/{day_low} != sanity {EXPECTED_DAY_HL}")
        if day_high is not None and meta.get("ohlc_day_high") is not None:
            if abs(float(meta["ohlc_day_high"]) - day_high) > 0.01:
                problems.append(f"meta high {meta['ohlc_day_high']} != derived {day_high}")
        if day_low is not None and meta.get("ohlc_day_low") is not None:
            if abs(float(meta["ohlc_day_low"]) - day_low) > 0.01:
                problems.append(f"meta low {meta['ohlc_day_low']} != derived {day_low}")
        if problems:
            rep.verdict("FAIL", "5", "OHLC: " + "; ".join(problems))
        else:
            rep.verdict("PASS", "5", "sampled 1-min OHLC == recomputed from raw chain10s (<=0.01); day HL matches meta")

    # ---- Check 6: heatmap net dOI5 inputs (frame 319 vs 314) ----
    if not have_data:
        rep.verdict("FAIL", "6", "skipped (no embedded data)")
    else:
        sd = sym_data("SENSEX")
        strikes = sd.get("strikes") or []
        ladder = sd.get("ladder") or []
        citems = chain_sorted["SENSEX"]
        ctimes = [t for t, _ in citems]
        problems = []
        for st in (85000, 84400):
            if st not in strikes:
                problems.append(f"strike {st} not in grid")
                continue
            si = strikes.index(st)
            raw_vals = {}
            for idx in (319, 314):
                j = aligned_index(ctimes, tape_times["SENSEX"][idx])
                crow = {float(r[0]): r for r in citems[j][1]["rows"]} if j >= 0 else {}
                row = crow.get(float(st))
                raw_vals[idx] = (row[2], row[5]) if row else (0.0, 0.0)
                rep.detail(f"strike {st} frame{idx} chain_idx={j} raw_ce_oi={raw_vals[idx][0]:.0f} raw_pe_oi={raw_vals[idx][1]:.0f}")
            raw_dce = raw_vals[319][0] - raw_vals[314][0]
            raw_dpe = raw_vals[319][1] - raw_vals[314][1]
            raw_net = raw_dce + raw_dpe
            e319, e314 = ladder[319][si], ladder[314][si]
            emb_dce = e319[0] - e314[0]
            emb_dpe = e319[1] - e314[1]
            emb_net = emb_dce + emb_dpe
            rep.detail(
                f"strike {st}: raw dCE={raw_dce:.0f} dPE={raw_dpe:.0f} net={raw_net:.0f} | "
                f"embedded dCE={emb_dce} dPE={emb_dpe} net={emb_net}"
            )
            if int(raw_dce) != int(emb_dce) or int(raw_dpe) != int(emb_dpe) or int(raw_net) != int(emb_net):
                problems.append(f"strike {st}: raw net {raw_net:.0f} (dCE {raw_dce:.0f}, dPE {raw_dpe:.0f}) != embedded net {emb_net} (dCE {emb_dce}, dPE {emb_dpe})")
        if problems:
            rep.verdict("FAIL", "6", "heatmap dOI5: " + "; ".join(problems))
        else:
            rep.verdict("PASS", "6", "frame319-vs-314 net dOI5 agrees raw chain == embedded ladder for strikes 85000/84400")

    # ---- Check 7: highlights extrema vs tape ----
    if not have_data:
        rep.verdict("FAIL", "7", "skipped (no embedded data)")
    else:
        trows = tape["SENSEX"]

        def argmax(key):
            i = max(range(len(trows)), key=lambda k: trows[k][key])
            return i, trows[i][key]

        def argmin(key):
            i = min(range(len(trows)), key=lambda k: trows[k][key])
            return i, trows[i][key]

        extrema = {
            "PEAK_GEX": argmax("net_gex"),
            "TROUGH_GEX": argmin("net_gex"),
            "CE_OI_PEAK": argmax("ce_oi"),
            "PE_OI_PEAK": argmax("pe_oi"),
        }
        spot_max, spot_min = argmax("spot"), argmin("spot")
        rep.detail(
            f"recomputed: PEAK_GEX idx{extrema['PEAK_GEX'][0]}={extrema['PEAK_GEX'][1]} "
            f"TROUGH_GEX idx{extrema['TROUGH_GEX'][0]}={extrema['TROUGH_GEX'][1]} "
            f"CE_OI_PEAK idx{extrema['CE_OI_PEAK'][0]}={extrema['CE_OI_PEAK'][1]} "
            f"PE_OI_PEAK idx{extrema['PE_OI_PEAK'][0]}={extrema['PE_OI_PEAK'][1]} "
            f"spot_max idx{spot_max[0]}={spot_max[1]} spot_min idx{spot_min[0]}={spot_min[1]}"
        )
        problems, warns = [], []
        if date == "2026-12-09":
            expect = {
                "PEAK_GEX": (307, 31.96), "TROUGH_GEX": (237, -10.64),
                "CE_OI_PEAK": (292, 54225420), "PE_OI_PEAK": (231, 46196780),
            }
            for tag, (eidx, eval_) in expect.items():
                ridx, rval = extrema[tag]
                if ridx != eidx or abs(float(rval) - float(eval_)) > 0.01:
                    problems.append(f"{tag} recomputed idx{ridx}={rval} != sanity idx{eidx}={eval_}")
            if spot_max != (28, 84912.03) and not (spot_max[0] == 28 and abs(spot_max[1] - 84912.03) <= 0.01):
                problems.append(f"spot_max recomputed {spot_max} != sanity (28, 84912.03)")
            if not (spot_min[0] == 277 and abs(spot_min[1] - 84232.54) <= 0.01):
                problems.append(f"spot_min recomputed {spot_min} != sanity (277, 84232.54)")
        else:
            rep.detail("sanity constants skipped (date != 2026-12-09); extrema still compared to embedded highlights")
        highlights = sym_data("SENSEX").get("highlights")
        if not isinstance(highlights, list) or not highlights:
            warns.append("embedded highlights missing/empty; tag comparison skipped")
        else:
            by_tag = {}
            for h in highlights:
                by_tag.setdefault(h.get("tag"), []).append(h)
            for tag, (ridx, rval) in extrema.items():
                entries = by_tag.get(tag)
                if not entries:
                    warns.append(f"highlight tag {tag} not present in embedded JSON")
                    continue
                h = entries[0]
                parsed = parse_highlight_value(h.get("value"))
                tol = 0.01
                if h.get("frame") != ridx:
                    problems.append(f"{tag} embedded frame={h.get('frame')} != recomputed idx{ridx}")
                if parsed is None or abs(parsed - float(rval)) > tol:
                    problems.append(f"{tag} embedded value={h.get('value')!r} parsed={parsed} != tape {rval}")
                else:
                    rep.detail(f"{tag}: embedded frame={h.get('frame')} value={h.get('value')!r} == recomputed idx{ridx} val={rval}")
            for label, (ridx, rval) in (("spot_max", spot_max), ("spot_min", spot_min)):
                hits = [h for h in highlights if h.get("frame") == ridx]
                ok = False
                for h in hits:
                    yv = h.get("y")
                    pv = parse_highlight_value(h.get("value"))
                    if yv is not None and abs(float(yv) - float(rval)) <= 0.01:
                        ok = True
                    elif pv is not None and abs(pv - float(rval)) <= 0.01:
                        ok = True
                if hits and ok:
                    rep.detail(f"{label}: highlight at frame {ridx} matches spot {rval} (tags={[h.get('tag') for h in hits]})")
                elif hits:
                    problems.append(f"{label} highlight(s) at frame {ridx} do not carry spot {rval}: {[(h.get('tag'), h.get('value'), h.get('y')) for h in hits]}")
                else:
                    warns.append(f"no embedded highlight at {label} frame {ridx} (spot {rval})")
        for w in warns:
            rep.detail(f"warn: {w}")
        if problems:
            rep.verdict("FAIL", "7", "highlights/extrema vs tape: " + "; ".join(problems))
        elif warns:
            rep.verdict("WARN", "7", "extrema recomputed from tape match sanity/present highlights; missing-tag notes above")
        else:
            rep.verdict("PASS", "7", "highlights extrema (GEX/OI/spot) match tape recomputation")

    # ---- Check 8: structural ----
    s_probs, s_warns = [], []
    for el_id in ("play", "scrub", "fit-toggle", "tooltip", "canvas-heat", "canvas-ladder"):
        n = len(re.findall(r'\bid\s*=\s*(["\'])' + re.escape(el_id) + r"\1", html_text))
        n += len(re.findall(r"\bid\s*=\s*" + re.escape(el_id) + r"(?=[\s>/])", html_text))
        rep.detail(f"id {el_id}: count={n}")
        if n != 1:
            s_probs.append(f"id {el_id} count {n} != 1")
    n_http = html_text.count("http://")
    n_https = html_text.count("https://")
    rep.detail(f"http:// count={n_http} https:// count={n_https}")
    if n_http or n_https:
        m = re.search(r"https?://[^\s\"'<>]{0,120}", html_text)
        ctx = m.group(0)[:150] if m else ""
        s_probs.append(f"external URL refs present (http={n_http} https={n_https}) first={ctx!r}")
    n_tok = html_text.count("__TOKEN__")
    rep.detail(f"__TOKEN__ count={n_tok}")
    if n_tok:
        s_probs.append(f"leftover __TOKEN__ x{n_tok}")
    others = sorted(set(re.findall(r"__[A-Z][A-Z0-9_]{2,}__", html_text)) - {"__TOKEN__"})
    if others:
        s_warns.append(f"other __TOKEN__-style placeholders present: {others[:10]}")
    for w in s_warns:
        rep.detail(f"warn: {w}")
    if s_probs:
        rep.verdict("FAIL", "8", "structural: " + "; ".join(s_probs))
    elif s_warns:
        rep.verdict("WARN", "8", "ids/external/token structural checks pass except notes above")
    else:
        rep.verdict("PASS", "8", "ids play/scrub/fit-toggle/tooltip/canvas-heat/canvas-ladder once each; no http(s) refs; no __TOKEN__")

    # Re-stat: concurrent builder may have regenerated the file mid-run.
    try:
        st1 = html_path.stat()
        if st0 is not None and (st1.st_size != st0.st_size or st1.st_mtime != st0.st_mtime):
            rep.detail(
                f"NOTE html changed during verification: was size={st0.st_size} "
                f"mtime={datetime.fromtimestamp(st0.st_mtime).isoformat(timespec='seconds')} "
                f"now size={st1.st_size} mtime={datetime.fromtimestamp(st1.st_mtime).isoformat(timespec='seconds')}; "
                "results describe the snapshot read at start"
            )
    except OSError as exc:
        rep.detail(f"NOTE html re-stat failed: {exc}")

    c = rep.counts()
    print(
        f"SUMMARY PASS={c.get('PASS', 0)} FAIL={c.get('FAIL', 0)} WARN={c.get('WARN', 0)} "
        f"exit={1 if c.get('FAIL', 0) else 0}",
        flush=True,
    )
    return 1 if c.get("FAIL", 0) else 0


if __name__ == "__main__":
    sys.exit(main())
