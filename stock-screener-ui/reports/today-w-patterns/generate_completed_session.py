#!/usr/bin/env python3
"""W / inverse-W (M) report for the latest completed session (2026-12-29).

Scope:
  * NIFTY (^NSEI): 2026-12-29 IST regular session, 09:15-15:30 IST.
  * NQ (NQ=F), MNQ (MNQ=F): 2026-12-29 ET regular session, 09:30-16:00 ET
    (20:00 IST on 2026-12-29 -> 02:30 IST on 2026-12-30).
  * The 10 intraday timeframes from chart_patterns.timeframes.TIMEFRAMES
    (1m, 3m, 5m, 10m, 15m, 30m, 1h, 2h, 3h, 4h) -> 30 symbol/TF pairs.

Candles come from yfinance via the existing generator's adaptation
(fetch_yf / resample_frame: lowercase OHLCV, sorted unique UTC index, NaN drop).
Detections come from chart_patterns.detectors.common.DETECTORS with
PATTERN_MIN_BARS and features.normalize_ohlcv; no threshold is relaxed.

Run from stock-screener-ui/ with the canonical venv:
    .venv/bin/python reports/today-w-patterns/generate_completed_session.py
"""
from __future__ import annotations

import datetime as dt
import json
import re
import sys
from pathlib import Path

import pandas as pd
from zoneinfo import ZoneInfo

HERE = Path(__file__).resolve().parent
if str(HERE) not in sys.path:
    sys.path.insert(0, str(HERE))

import generate as base  # noqa: E402
from chart_patterns.detectors.common import DETECTORS, PATTERN_MIN_BARS  # noqa: E402
from chart_patterns.timeframes import TIMEFRAMES  # noqa: E402

INTRADAY_TIMEFRAMES = [spec for spec in TIMEFRAMES if spec.minutes < 1440]
assert [s.id for s in INTRADAY_TIMEFRAMES] == [
    "1m", "3m", "5m", "10m", "15m", "30m", "1h", "2h", "3h", "4h"
]

IST = base.IST
ET = ZoneInfo("America/New_York")
UTC = base.UTC
OUT_HTML = HERE / "2026-12-29-completed-session.html"
OUT_JSON = HERE / "2026-12-29-completed-session.json"
TARGET_DATE = dt.date(2026, 12, 29)
PATTERN_IDS = base.TARGET_IDS
PATTERN_LABELS = base.PATTERN_LABELS

SYMBOLS = [
    {
        "id": "NIFTY", "yf": "^NSEI", "session_tz": "Asia/Kolkata", "tz": IST,
        "market": "india", "start": (9, 15), "end": (15, 30),
        "session_label": "2026-12-29 09:15-15:30 IST",
        "ist_label": "2026-12-29 09:15-15:30 IST",
    },
    {
        "id": "NQ", "yf": "NQ=F", "session_tz": "America/New_York", "tz": ET,
        "market": "usa", "start": (9, 30), "end": (16, 0),
        "session_label": "2026-12-29 09:30-16:00 ET",
        "ist_label": "2026-12-29 20:00 IST -> 2026-12-30 02:30 IST",
    },
    {
        "id": "MNQ", "yf": "MNQ=F", "session_tz": "America/New_York", "tz": ET,
        "market": "usa", "start": (9, 30), "end": (16, 0),
        "session_label": "2026-12-29 09:30-16:00 ET",
        "ist_label": "2026-12-29 20:00 IST -> 2026-12-30 02:30 IST",
    },
]


def session_bounds(sym: dict) -> tuple[pd.Timestamp, pd.Timestamp]:
    tz = sym["tz"]
    sh, sm = sym["start"]
    eh, em = sym["end"]
    return (
        pd.Timestamp(dt.datetime.combine(TARGET_DATE, dt.time(sh, sm)), tz=tz),
        pd.Timestamp(dt.datetime.combine(TARGET_DATE, dt.time(eh, em)), tz=tz),
    )


ZONE_LABELS = {"Asia/Kolkata": "IST", "America/New_York": "ET", "UTC": "UTC",
               "IST": "IST", "ET": "ET"}


def human_date(value) -> str:
    """'29 Dec 2026' from a date or timestamp."""
    return pd.Timestamp(value).strftime("%d %b %Y")


def human_dt(ts, zone=None, short: bool = False) -> str:
    """Human-readable timestamp: '29 Dec 2026, 10:11 AM IST'.

    ``short=True`` gives 'Dec 29, 10:11 AM IST' for axis ticks and badges.
    Accepts tz-aware timestamps/ISO strings and legacy 'YYYY-MM-DD HH:MM IST/ET' text.
    """
    if isinstance(ts, str) and re.fullmatch(r"\d{4}-\d{2}-\d{2}", ts.strip()):
        return human_date(ts)
    if isinstance(ts, str):
        match = re.search(r"\s+(IST|ET|UTC)$", ts)
        suffix = match.group(1) if match else None
        if match:
            ts = ts[:match.start()]
        parsed = pd.Timestamp(ts)
        if parsed.tz is None:
            fallback = {"IST": IST, "ET": ET, "UTC": UTC}.get(suffix, UTC)
            parsed = parsed.tz_localize(fallback)
        t = parsed
    else:
        t = pd.Timestamp(ts)
        if t.tz is None:
            t = t.tz_localize(UTC)
    if zone is not None:
        z = ZoneInfo(zone) if isinstance(zone, str) else zone
        t = t.tz_convert(z)
    tz_str = str(t.tz)
    label = ZONE_LABELS.get(tz_str)
    if label is None:
        if tz_str.endswith("+05:30"):
            label = "IST"
        elif tz_str.endswith(("-05:00", "-04:00")):
            label = "ET"
        else:
            label = tz_str
    pattern = "%b %d, %I:%M %p" if short else "%d %b %Y, %I:%M %p"
    text = t.strftime(pattern)
    text = re.sub(r", 0(\d:\d\d [AP]M)", r", \1", text)
    return f"{text} {label}"


def fmt_ist(ts) -> str:
    return human_dt(ts, IST)


def fmt_et(ts) -> str:
    return human_dt(ts, ET)


def run() -> dict:
    now_ist = dt.datetime.now(IST)
    now_et = dt.datetime.now(ET)
    detectors = dict(DETECTORS)
    for pid in PATTERN_IDS:
        if pid not in detectors:
            raise RuntimeError(f"registered detector missing: {pid}")

    raw_cache: dict[tuple[str, str, str], pd.DataFrame] = {}
    coverage: list[dict] = []
    hits: list[dict] = []
    all_hits: list[dict] = []
    detector_errors: list[dict] = []
    session_bounds_by_sym = {s["id"]: session_bounds(s) for s in SYMBOLS}

    for sym in SYMBOLS:
        sid, yf_ticker = sym["id"], sym["yf"]
        start, end = session_bounds_by_sym[sid]
        sym_frame_bounds: list[tuple[pd.Timestamp, pd.Timestamp]] = []
        for spec in INTRADAY_TIMEFRAMES:
            tf = spec.id
            interval, period = base.YF_PLAN[tf]
            key = (yf_ticker, interval, period)
            rule = base.RESAMPLE_RULE.get(tf)
            try:
                if key not in raw_cache:
                    raw_cache[key] = base.fetch_yf(yf_ticker, interval, period)
                frame = base.resample_frame(raw_cache[key], rule) if rule else raw_cache[key]
            except Exception as exc:
                coverage.append({
                    "symbol": sid, "yf": yf_ticker, "tf": tf,
                    "interval": interval, "period": period,
                    "resampled_from": (spec.source_tf or interval) if rule else None,
                    "status": "fetch_failed", "error": f"{type(exc).__name__}: {exc}",
                    "history_bars": 0, "bars_in_session": 0,
                    "spec_min_bars": int(spec.min_bars),
                    "detector_min_bars": max(int(spec.min_bars), PATTERN_MIN_BARS["w_pattern"]),
                    "detector_ran": False,
                    "first_in_session": None, "last_in_session": None,
                    "last_bar_ist": None, "last_bar_et": None,
                })
                continue

            local_index = frame.index.tz_convert(sym["tz"])
            mask = (local_index >= start) & (local_index <= end)
            bars_in_session = int(mask.sum())
            sess_index = local_index[mask]
            sym_frame_bounds.append((local_index[0], local_index[-1]))
            effective_min = max(int(spec.min_bars), PATTERN_MIN_BARS["w_pattern"],
                                PATTERN_MIN_BARS["inverse_w"])
            coverage.append({
                "symbol": sid, "yf": yf_ticker, "tf": tf,
                "interval": interval, "period": period,
                "resampled_from": (spec.source_tf or interval) if rule else None,
                "status": "ok", "error": None,
                "history_bars": int(len(frame)), "bars_in_session": bars_in_session,
                "spec_min_bars": int(spec.min_bars),
                "detector_min_bars": effective_min,
                "detector_ran": bool(len(frame) >= effective_min),
                "first_in_session": fmt_ist(sess_index[0]) if bars_in_session else None,
                "last_in_session": fmt_ist(sess_index[-1]) if bars_in_session else None,
                "last_in_session_et": fmt_et(sess_index[-1]) if bars_in_session else None,
                "last_bar_ist": fmt_ist(frame.index[-1]),
                "last_bar_et": fmt_et(frame.index[-1]),
            })

            # Run registered detectors on full history (pivots/ATR need warmup),
            # then keep only decision/breakout bars inside the target session.
            token = base.set_market(sym["market"])
            try:
                for pid in PATTERN_IDS:
                    if len(frame) < effective_min:
                        continue
                    try:
                        found = detectors[pid](frame, {
                            "symbol": sid, "timeframe": tf, "min_bars": int(spec.min_bars),
                        }) or []
                    except Exception as exc:
                        detector_errors.append({
                            "symbol": sid, "tf": tf, "pattern": pid,
                            "error": f"{type(exc).__name__}: {exc}",
                        })
                        continue
                    for hit in found:
                        try:
                            end_pos = int(len(frame) - 1 - hit.bars_ago)
                            end_ts = pd.Timestamp(frame.index[end_pos])
                        except Exception as exc:
                            detector_errors.append({
                                "symbol": sid, "tf": tf, "pattern": pid,
                                "error": f"hit timestamp: {type(exc).__name__}: {exc}",
                            })
                            continue
                        row = {
                            "symbol": sid, "yf": yf_ticker, "tf": tf,
                            "pattern_id": hit.pattern_id, "pattern": PATTERN_LABELS[hit.pattern_id],
                            "status": hit.status, "quality": hit.quality,
                            "confidence": hit.confidence,
                            "detector_start": hit.start_date,
                            "decision_ist": fmt_ist(end_ts),
                            "decision_et": fmt_et(end_ts),
                            "decision_utc": end_ts.tz_convert(UTC).isoformat(),
                            "in_session": bool(start <= end_ts.tz_convert(sym["tz"]) <= end),
                            "start_price": hit.start_price,
                            "end_price": hit.end_price,
                            "neckline": hit.breakout_level,
                            "target": hit.target, "stop": hit.stop, "rr": hit.rr,
                            "bars_ago": hit.bars_ago,
                            "volume_confirmed": hit.volume_confirmed,
                            "pivots": hit.pivots, "notes": hit.notes,
                            "direction": hit.direction,
                        }
                        all_hits.append(row)
                        if row["in_session"]:
                            hits.append(row)
            finally:
                base.reset_market(token)

    hits.sort(key=lambda r: (r["symbol"], r["tf"], r["decision_utc"], r["pattern_id"]))
    first_local, last_local = (None, None)
    if sym_frame_bounds:
        first_local = min(x[0] for x in sym_frame_bounds)
        last_local = max(x[1] for x in sym_frame_bounds)
    return {
        "generated_ist": now_ist.isoformat(timespec="seconds"),
        "generated_et": now_et.isoformat(timespec="seconds"),
        "generated_utc": dt.datetime.now(UTC).isoformat(timespec="seconds"),
        "target_date": TARGET_DATE.isoformat(),
        "session_bounds_utc": {
            sid: [b[0].tz_convert(UTC).isoformat(), b[1].tz_convert(UTC).isoformat()]
            for sid, b in session_bounds_by_sym.items()
        },
        "coverage": coverage, "hits": hits, "all_hits": all_hits,
        "detector_errors": detector_errors,
        "sanity_total_hits": len(all_hits),
        "earliest_local_bar": str(first_local), "latest_local_bar": str(last_local),
    }


def esc(value) -> str:
    return base.esc(value)


def fmt_num(value, digits: int = 2) -> str:
    return base.fmt_num(value, digits)


def hit_rows_html(rows: list[dict]) -> str:
    if not rows:
        return ('<tr><td colspan="14" class="empty">'
                "No strict W / inverse-W detections with a decision bar in the target session.</td></tr>")
    parts = []
    for r in rows:
        pivots = "; ".join(
            f"{p.get('kind', '?')} {fmt_num(p.get('price'), 2)} @ "
            f"{esc(human_dt(p.get('t', ''), IST if r['symbol'] == 'NIFTY' else ET))}"
            for p in (r.get("pivots") or [])
        )
        parts.append(
            "<tr>"
            f"<td class='sym'>{esc(r['symbol'])} <span class='dim'>{esc(r['yf'])}</span></td>"
            f"<td class='mono'>{esc(r['tf'])}</td>"
            f"<td><span class='tag {'bull' if r['pattern_id'] == 'w_pattern' else 'bear'}'>"
            f"{esc(r['pattern'])}</span></td>"
            f"<td>{esc(r['status'])}</td>"
            f"<td>{esc(r['quality'])}</td>"
            f"<td class='num'>{fmt_num(r['confidence'], 1)}</td>"
            f"<td class='mono'>{esc(human_dt(r['decision_ist'], IST))}</td>"
            f"<td class='mono'>{esc(human_dt(r['decision_et'], ET))}</td>"
            f"<td class='num'>{fmt_num(r['start_price'])} / {fmt_num(r['end_price'])}</td>"
            f"<td class='num'>{fmt_num(r['neckline'])}</td>"
            f"<td class='num'>{fmt_num(r['target'])} / {fmt_num(r['stop'])}</td>"
            f"<td class='num'>{fmt_num(r['rr'], 2) if r['rr'] is not None else '—'}</td>"
            f"<td class='note'>{esc(human_dt(r['detector_start'], IST if r['symbol'] == 'NIFTY' else ET))} · {esc(r['notes'])}"
            f"<br><span class='dim'>{esc(pivots)}</span></td>"
            f"<td class='num'>{esc(r['direction'])}</td>"
            "</tr>"
        )
    return "\n".join(parts)


def summary_rows_html(data: dict) -> str:
    parts = []
    for sym in SYMBOLS:
        sid = sym["id"]
        for spec in INTRADAY_TIMEFRAMES:
            tf = spec.id
            cov = next((c for c in data["coverage"] if c["symbol"] == sid and c["tf"] == tf), None)
            w = sum(1 for h in data["hits"] if h["symbol"] == sid and h["tf"] == tf
                    and h["pattern_id"] == "w_pattern")
            m = sum(1 for h in data["hits"] if h["symbol"] == sid and h["tf"] == tf
                    and h["pattern_id"] == "inverse_w")
            parts.append(
                "<tr>"
                f"<td class='sym'>{esc(sid)} <span class='dim'>{esc(sym['yf'])}</span></td>"
                f"<td class='mono'>{esc(tf)}</td>"
                f"<td class='num'>{w}</td><td class='num'>{m}</td>"
                f"<td class='num'>{cov['bars_in_session'] if cov else 0}</td>"
                f"<td class='num'>{cov['spec_min_bars'] if cov else spec.min_bars}</td>"
                f"<td class='num'>{cov['detector_min_bars'] if cov else max(spec.min_bars, 40)}</td>"
                f"<td class='num'>{cov['history_bars'] if cov else 0}</td>"
                f"<td>{'yes' if cov and cov['detector_ran'] else '<span class=\"err\">no</span>'}</td>"
                f"<td class='mono dim'>{esc(human_dt(cov['last_bar_ist'], IST)) if cov and cov['last_bar_ist'] else '—'}</td>"
                "</tr>"
            )
    return "\n".join(parts)


def coverage_rows_html(data: dict) -> str:
    parts = []
    for r in data["coverage"]:
        ok = r["status"] == "ok"
        parts.append(
            "<tr>"
            f"<td class='sym'>{esc(r['symbol'])} <span class='dim'>{esc(r['yf'])}</span></td>"
            f"<td class='mono'>{esc(r['tf'])}</td>"
            f"<td class='mono'>{esc(r['interval'])} / {esc(r['period'])}</td>"
            f"<td class='mono'>{esc(r['resampled_from'] or '—')}</td>"
            f"<td class='num'>{r['bars_in_session']}</td>"
            f"<td class='mono'>{esc(human_dt(r['first_in_session'], IST)) if r['first_in_session'] else '—'}</td>"
            f"<td class='mono'>{esc(human_dt(r['last_in_session'], IST)) if r['last_in_session'] else '—'}</td>"
            f"<td class='num'>{r['history_bars']}</td>"
            f"<td>{'ok' if ok else '<span class=\"err\">fetch failed</span>'}</td>"
            f"<td class='note'>{esc(r['error'] or '')}</td>"
            "</tr>"
        )
    return "\n".join(parts)


def render_html(data: dict) -> str:
    total_w = sum(1 for h in data["hits"] if h["pattern_id"] == "w_pattern")
    total_m = sum(1 for h in data["hits"] if h["pattern_id"] == "inverse_w")
    nifty_1m = next(c for c in data["coverage"] if c["symbol"] == "NIFTY" and c["tf"] == "1m")
    nq_1m = next(c for c in data["coverage"] if c["symbol"] == "NQ" and c["tf"] == "1m")
    et_last = human_dt(nq_1m["last_in_session_et"]) if nq_1m["bars_in_session"] else "none"
    et_bars = nq_1m["bars_in_session"]
    nifty_note = (
        f"yfinance 1m bars cover {human_dt(nifty_1m['first_in_session'])} through "
        f"{human_dt(nifty_1m['last_in_session'])} ({nifty_1m['bars_in_session']} bars)."
    )
    et_note = (
        f"On this run the 1m regular-session coverage ends at <b>{esc(et_last)}</b> "
        f"({et_bars} bars between 9:30 AM and 4:00 PM ET), so the remaining tail up to 4:00 PM ET "
        "is absent in yfinance's delayed feed — not zero-filled."
    )
    gen_ist, gen_et, gen_utc = (human_dt(data[k]) for k in ("generated_ist", "generated_et", "generated_utc"))
    day_str = human_date(data["target_date"])
    bounds_utc = [human_dt(x) for x in data["session_bounds_utc"]["NQ"]]
    err_items = "".join(
        f"<li>{esc(e['symbol'])} {esc(e['tf'])} {esc(e['pattern'])}: {esc(e['error'])}</li>"
        for e in data["detector_errors"]
    ) or "<li>None.</li>"
    return f"""<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>W / Inverse-W (M) patterns — latest completed session {esc(day_str)} (NIFTY, NQ, MNQ)</title>
<style>
:root{{--bg:#0b0e14;--surface:#13161c;--raised:#1f242d;--border:#2c313b;--text:#e8e8e8;
--muted:#9ba3af;--green:#3fb950;--red:#f85149;--amber:#d9902a;--mono:ui-monospace,SFMono-Regular,"SF Mono",Menlo,Consolas,monospace}}
*{{box-sizing:border-box}}
html{{background:var(--bg);color-scheme:dark}}
body{{margin:0;background:var(--bg);color:var(--text);font:13px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}}
.wrap{{max-width:1700px;margin:0 auto;padding:24px}}
header{{border-top:2px solid var(--amber);padding-top:16px}}
.eyebrow{{color:var(--amber);font:600 10px var(--mono);letter-spacing:.16em;text-transform:uppercase;margin:0 0 6px}}
h1{{margin:0;font-size:26px;line-height:1.15}}
h2{{font-size:17px;margin:28px 0 8px;padding-bottom:6px;border-bottom:1px solid var(--border)}}
.lede{{color:var(--muted);margin:8px 0 0;max-width:120ch}}
.stamp{{display:flex;flex-wrap:wrap;gap:6px 18px;margin-top:12px;color:var(--muted);font:11px var(--mono)}}
.stats{{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:1px;background:var(--border);border:1px solid var(--border);margin-top:20px}}
.stat{{background:var(--surface);padding:12px 14px}}
.stat span{{display:block;color:var(--muted);font:600 9px var(--mono);letter-spacing:.12em;text-transform:uppercase}}
.stat strong{{display:block;margin-top:4px;font:600 20px var(--mono)}}
.panel{{background:var(--surface);border:1px solid var(--border);border-radius:6px;padding:14px 16px;margin-top:14px}}
.panel ul{{margin:6px 0 0;padding-left:18px}}
.panel li{{margin:5px 0;color:var(--muted)}}
.panel b{{color:var(--text)}}
.tablewrap{{overflow-x:auto;border:1px solid var(--border);border-radius:6px;background:var(--surface)}}
table{{width:100%;border-collapse:collapse;font-size:12px}}
th,td{{padding:7px 10px;border-bottom:1px solid var(--border);text-align:left;vertical-align:top;white-space:nowrap}}
th{{background:var(--raised);color:var(--muted);font:600 10px var(--mono);letter-spacing:.08em;text-transform:uppercase;position:sticky;top:0}}
tr:last-child td{{border-bottom:0}}
.num{{text-align:right;font:12px var(--mono)}}
.mono{{font:11px var(--mono)}}
.sym{{font-weight:600}}
.dim{{color:var(--muted)}}
.err{{color:var(--red)}}
.empty{{color:var(--muted);text-align:center;padding:18px}}
.note{{white-space:normal;min-width:280px;max-width:520px;font-size:11px;color:var(--muted)}}
.tag{{display:inline-block;border-radius:3px;padding:1px 6px;font:600 10px var(--mono)}}
.tag.bull{{color:var(--green);background:rgba(63,185,80,.12);border:1px solid rgba(63,185,80,.4)}}
.tag.bear{{color:var(--red);background:rgba(248,81,73,.12);border:1px solid rgba(248,81,73,.4)}}
footer{{margin-top:28px;padding-top:12px;border-top:1px solid var(--border);color:var(--muted);font:11px var(--mono)}}
</style>
</head>
<body>
<div class="wrap">
<header>
  <p class="eyebrow">Chart patterns · strict registered detectors · latest completed session</p>
  <h1>W / Inverse-W (M) patterns — {esc(day_str)} completed session (intraday)</h1>
  <p class="lede">NIFTY (^NSEI), NQ (NQ=F) and MNQ (MNQ=F) across the 10 intraday timeframes
  (1m, 3m, 5m, 10m, 15m, 30m, 1h, 2h, 3h, 4h from <code>chart_patterns.timeframes.TIMEFRAMES</code>);
  1D / 1W / 1M are excluded. Registered detectors
  <code>detect_w_pattern</code> / <code>detect_inverse_w</code> via
  <code>chart_patterns.detectors.common.DETECTORS</code>, gated by <code>PATTERN_MIN_BARS</code>
  and <code>features.normalize_ohlcv</code>. No threshold was relaxed and no hit was invented.</p>
  <div class="stamp">
    <span>Generated IST: <b>{esc(gen_ist)}</b></span>
    <span>Generated ET: <b>{esc(gen_et)}</b></span>
    <span>Generated UTC: <b>{esc(gen_utc)}</b></span>
    <span>Scope: <b>latest completed session, not "today only"</b></span>
  </div>
  <div class="stats">
    <div class="stat"><span>W detections in session</span><strong>{total_w}</strong></div>
    <div class="stat"><span>Inverse-W / M in session</span><strong>{total_m}</strong></div>
    <div class="stat"><span>Symbol × TF cells</span><strong>{len(data['coverage'])}</strong></div>
    <div class="stat"><span>Historical best hits (sanity)</span><strong>{data['sanity_total_hits']}</strong></div>
  </div>
</header>

<h2>Session definition per symbol</h2>
<div class="panel">
  <ul>
    <li><b>NIFTY (<code>^NSEI</code>, NSE):</b> {esc(day_str)} regular session <b>9:15 AM–3:30 PM IST</b>.
      This session is complete; {nifty_note}</li>
    <li><b>NQ (<code>NQ=F</code>) and MNQ (<code>MNQ=F</code>), CME:</b>
      {esc(day_str)} regular session <b>9:30 AM–4:00 PM ET</b>, displayed in IST as
      <b>{esc(human_dt(data['session_bounds_utc']['NQ'][0], IST))} → {esc(human_dt(data['session_bounds_utc']['NQ'][1], IST))}</b> (crosses IST midnight).
      Session bounds in UTC: {esc(bounds_utc[0])} → {esc(bounds_utc[1])}.</li>
    <li><b>Session membership rule:</b> a detection is counted when its decision/breakout bar
      timestamp (converted from the UTC index to the symbol's session timezone) falls within
      the inclusive regular-session window above. Bar coverage is the count of that timeframe's
      bars in the same window; detector minimum bars is <code>max(TFSpec.min_bars, PATTERN_MIN_BARS)</code>
      (= <code>max(spec.min_bars, 40)</code> for W and inverse-W).</li>
  </ul>
</div>

<h2>Data source, intervals &amp; retention</h2>
<div class="panel">
  <ul>
    <li><b>yfinance (delayed, fallback provider)</b> — <code>^NSEI</code>, <code>NQ=F</code>, <code>MNQ=F</code>.
      Candles are adapted exactly as in <code>reports/today-w-patterns/generate.py</code>:
      lowercase <code>open/high/low/close/volume</code>, numeric coercion, NaN-row drop,
      sorted unique UTC DatetimeIndex, then <code>features.normalize_ohlcv</code>.
      Upstox preferred feed is not used for this fallback report.</li>
    <li><b>Intervals / periods per intraday TF:</b> 1m→1m/7d, 3m←1m/7d, 5m→5m/1mo, 10m←5m/1mo,
      15m→15m/59d, 30m→30m/59d, 1h→60m/3mo, 2h/3h/4h←60m/3mo.
      Resampled TFs use left-labelled OHLCV buckets (open=first, high=max, low=min, close=last, volume=sum).</li>
    <li><b>yfinance retention limits:</b> 1m ≈ 7 days, 5m ≈ 1 month, 15m/30m ≈ 60 days,
      60m ≈ 3 months; resampled TFs inherit their source's retention.
      No bars are fabricated to extend history. Latest bar seen on this run:
      <span class='mono'>{esc(human_dt(data['latest_local_bar']) if data['latest_local_bar'] else '—')}</span> (per-symbol local clock).</li>
  </ul>
</div>

<h2>Summary — W / M counts by symbol &amp; timeframe</h2>
<div class="tablewrap">
<table>
<thead><tr><th>Symbol (yf)</th><th>TF</th><th class="num">W hits</th><th class="num">M hits</th>
<th class="num">Bars in session</th><th class="num">TFSpec min_bars</th><th class="num">Detector min bars</th>
<th class="num">History bars</th><th>Detector ran</th><th>Last bar (IST)</th></tr></thead>
<tbody>
{summary_rows_html(data)}
</tbody></table>
</div>

<h2>Exact hit details — decision/breakout bar inside the target session</h2>
<p class="lede">Base, neckline (breakout level), target and stop are detector outputs on unmodified strict 5-point
W / M logic. Decision timestamps are shown in both IST and ET; <code>Detector start</code> is the detector's
own start-date label (IST for NIFTY, ET for NQ/MNQ via <code>set_market</code>).</p>
<div class="tablewrap">
<table>
<thead><tr><th>Symbol (yf)</th><th>TF</th><th>Pattern</th><th>Status</th><th>Quality</th><th class="num">Conf.</th>
<th>Decision (IST)</th><th>Decision (ET)</th><th class="num">Base start / end</th>
<th class="num">Neckline</th><th class="num">Target / Stop</th><th class="num">R:R</th>
<th>Detector start / notes / pivots</th><th>Direction</th></tr></thead>
<tbody>
{hit_rows_html(data['hits'])}
</tbody></table>
</div>

<h2>Bar coverage in target session — all 30 intraday symbol / TF pairs</h2>
<div class="tablewrap">
<table>
<thead><tr><th>Symbol (yf)</th><th>TF</th><th>yfinance interval / period</th><th>Resampled from</th>
<th class="num">Bars in session</th><th>First in session (IST)</th><th>Last in session (IST)</th>
<th class="num">History bars</th><th>Fetch</th><th>Error</th></tr></thead>
<tbody>
{coverage_rows_html(data)}
</tbody></table>
</div>

<h2>Honest limitations</h2>
<div class="panel">
  <ul>
    <li><b>Delayed / non-live data:</b> yfinance provides delayed, non-real-time candles; there is no
      live tradeable quote, no tick-level feed, and no claim of execution feasibility here.
      This is a descriptive pattern report, not a trading signal or backtest verdict.</li>
    <li><b>ET regular session completeness:</b> at generation time
      (<span class='mono'>{esc(gen_et)}</span> / <span class='mono'>{esc(gen_ist)}</span>),
      the {esc(day_str)} ET regular session ends at 4:00 PM ET. {et_note}
      NIFTY's {esc(day_str)} IST regular session is complete.</li>
    <li><b>Strict 5-point detector:</b> <code>w_pattern</code> / <code>inverse_w</code> are the strict
      registered 5-point W / M detectors (not the looser <code>double_bottom</code> / <code>double_top</code>).
      Each detector returns at most one best hit per (symbol, timeframe, full-history frame), so a
      zero count means no qualifying hit on that frame, not a broken detector. On this run the
      detectors produced <b>{data['sanity_total_hits']}</b> historical best-hit detections across the
      30 intraday symbol/TF pairs; detector errors: {err_items}</li>
    <li><b>Intraday bar stamping:</b> resampled TFs (3m, 10m, 2h, 3h, 4h) carry the left edge of
      their bucket; strict timestamp-in-session membership is used for both coverage and decision
      bars, and no bar is re-labelled into the session. 1D / 1W / 1M are excluded from this report.</li>
    <li><b>NaN / partial bars:</b> yfinance rows with NaN OHLC are dropped by the detector contract;
      missing or partial bars are never forward-filled or fabricated.</li>
    <li><b>Context only:</b> <code>set_market('india'/'usa')</code> changes only detector display-date
      formatting, never the detection maths.</li>
  </ul>
</div>

<footer>Self-contained HTML · no external assets or secrets · generated by
<code>reports/today-w-patterns/generate_completed_session.py</code> via
<code>/workspaces/codespaces-react/Alphashri/stock-screener-ui/.venv/bin/python</code>.
Candles: yfinance (^NSEI, NQ=F, MNQ=F); detectors: chart_patterns.detectors.common.DETECTORS.</footer>
</div>
</body>
</html>
"""


def main() -> int:
    data = run()
    html_text = render_html(data)
    OUT_HTML.write_text(html_text, encoding="utf-8")
    OUT_JSON.write_text(json.dumps(data, indent=2, default=str), encoding="utf-8")
    w = sum(1 for h in data["hits"] if h["pattern_id"] == "w_pattern")
    m = sum(1 for h in data["hits"] if h["pattern_id"] == "inverse_w")
    print(f"wrote {OUT_HTML} ({len(html_text)} bytes)")
    print(f"generated_ist={data['generated_ist']} generated_et={data['generated_et']}")
    print(f"coverage rows={len(data['coverage'])} detector_ran="
          f"{sum(1 for c in data['coverage'] if c['detector_ran'])}"
          f" detector_errors={len(data['detector_errors'])} sanity_hits={data['sanity_total_hits']}")
    print(f"in-session hits: W={w} M={m}")
    for sym in SYMBOLS:
        for spec in INTRADAY_TIMEFRAMES:
            c = next(x for x in data["coverage"] if x["symbol"] == sym["id"] and x["tf"] == spec.id)
            hw = sum(1 for h in data["hits"] if h["symbol"] == sym["id"] and h["tf"] == spec.id
                     and h["pattern_id"] == "w_pattern")
            hm = sum(1 for h in data["hits"] if h["symbol"] == sym["id"] and h["tf"] == spec.id
                     and h["pattern_id"] == "inverse_w")
            print(f"  {sym['id']:5} {spec.id:3} bars={c['bars_in_session']:4} "
                  f"min={c['detector_min_bars']:2} ran={str(c['detector_ran']):5} W={hw} M={hm}")
    for h in data["hits"]:
        print("  HIT", h["symbol"], h["tf"], h["pattern_id"], h["decision_ist"],
              h["decision_et"], "conf=", h["confidence"], "neck=", h["neckline"])
    for h in data["all_hits"]:
        if not h["in_session"]:
            print("  HIST", h["symbol"], h["tf"], h["pattern_id"], h["decision_ist"],
                  h["decision_et"], "conf=", h["confidence"], "neck=", h["neckline"])
    for e in data["detector_errors"]:
        print("  DETECTOR ERROR:", e)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
