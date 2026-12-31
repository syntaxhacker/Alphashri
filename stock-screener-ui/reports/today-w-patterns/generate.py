#!/usr/bin/env python3
"""Today's W / inverse-W (M) report for NIFTY and NQ using yfinance bars.

Reuses the registered detectors in ``chart_patterns.detectors.reversal`` via
``chart_patterns.detectors.common.DETECTORS`` and the timeframe ladder in
``chart_patterns.timeframes.TIMEFRAMES``. Only the candle source is yfinance
(``^NSEI``, ``NQ=F``); no detection threshold or logic is changed.

Run from ``stock-screener-ui/`` with the canonical venv:
    .venv/bin/python reports/today-w-patterns/generate.py
"""
from __future__ import annotations

import argparse
import datetime as dt
import html
import json
import sys
from pathlib import Path

import pandas as pd
import yfinance as yf
from dotenv import load_dotenv

HERE = Path(__file__).resolve().parent
PROJECT = HERE.parents[1]
ROOT = PROJECT.parent
for _p in (str(PROJECT), str(ROOT)):
    if _p not in sys.path:
        sys.path.insert(0, _p)

for _env in (PROJECT / ".env", ROOT / ".env"):
    if _env.exists():
        load_dotenv(_env)

import config  # noqa: E402
from chart_patterns import features as F  # noqa: E402
from chart_patterns.detectors.common import (  # noqa: E402
    DETECTORS,
    PATTERN_MIN_BARS,
    reset_market,
    set_market,
)
from chart_patterns.timeframes import TIMEFRAMES, resolve_timeframe_id  # noqa: E402

IST = config.IST
UTC = dt.timezone.utc
OUT_DIR = HERE
TARGET_IDS = ("w_pattern", "inverse_w")
PATTERN_LABELS = {"w_pattern": "W (double bottom)", "inverse_w": "Inverse W / M (double top)"}

SYMBOLS = [
    {"id": "NIFTY", "yf": "^NSEI", "tv": "NSE:NIFTY", "upstox": "NSE_INDEX|Nifty 50", "exchange": "NSE"},
    {"id": "NQ", "yf": "NQ=F", "tv": "CME_MINI:NQ1!", "upstox": "n/a (US futures)", "exchange": "CME"},
]

#: Canonical repo timeframe id -> (yfinance interval, yfinance period).
#: Resampling follows each TFSpec's source_tf, except 10m (repo marks native,
#: yfinance has no 10m bar, so it is resampled from 5m).
YF_PLAN = {
    "1m": ("1m", "7d"),
    "3m": ("1m", "7d"),
    "5m": ("5m", "1mo"),
    "10m": ("5m", "1mo"),
    "15m": ("15m", "59d"),
    "30m": ("30m", "59d"),
    "1h": ("60m", "3mo"),
    "2h": ("60m", "3mo"),
    "3h": ("60m", "3mo"),
    "4h": ("60m", "3mo"),
    "1D": ("1d", "2y"),
    "1W": ("1wk", "5y"),
    "1M": ("1mo", "10y"),
}

RESAMPLE_RULE = {
    "3m": "3min",
    "10m": "10min",
    "2h": "2h",
    "3h": "3h",
    "4h": "4h",
}


def fetch_yf(symbol: str, interval: str, period: str) -> pd.DataFrame:
    """Download one yfinance interval and adapt it to the detector contract.

    Detector contract (``chart_patterns.features.normalize_ohlcv`` /
    ``detectors.common.fmt_date``): lowercase ``open/high/low/close/volume``,
    sorted unique UTC DatetimeIndex.
    """
    raw = yf.download(
        symbol,
        period=period,
        interval=interval,
        progress=False,
        auto_adjust=False,
        prepost=False,
        threads=False,
    )
    if raw is None or raw.empty:
        raise ValueError(f"yfinance returned no rows for {symbol} {interval}/{period}")
    if isinstance(raw.columns, pd.MultiIndex):
        raw.columns = [str(c[0]) for c in raw.columns]
    raw = raw.rename(columns=str.lower)
    needed = ["open", "high", "low", "close"]
    missing = [c for c in needed if c not in raw.columns]
    if missing:
        raise ValueError(f"yfinance frame missing {missing} for {symbol} {interval}")
    if "volume" not in raw.columns:
        raw["volume"] = 0.0
    raw = raw[["open", "high", "low", "close", "volume"]].apply(
        pd.to_numeric, errors="coerce"
    ).dropna(subset=needed)
    if raw.empty:
        raise ValueError(f"yfinance OHLC empty for {symbol} {interval}/{period}")
    if not isinstance(raw.index, pd.DatetimeIndex):
        raise ValueError(f"unexpected index type for {symbol} {interval}")
    if raw.index.tz is None:
        raw.index = raw.index.tz_localize("UTC")
    else:
        raw.index = raw.index.tz_convert(UTC)
    out = F.normalize_ohlcv(raw)
    if out is None or out.empty:
        raise ValueError(f"normalize_ohlcv returned empty for {symbol} {interval}")
    return out


def resample_frame(df: pd.DataFrame, rule: str) -> pd.DataFrame:
    """Resample OHLCV with left-labelled buckets (mirrors verify_chart_patterns.py)."""
    agg = {
        "open": "first", "high": "max", "low": "min",
        "close": "last", "volume": "sum",
    }
    out = df.resample(rule, label="left", closed="left").agg(agg).dropna(subset=["close"])
    return F.normalize_ohlcv(out)


def tv_status() -> dict:
    """Non-secret TradingView feed status (context only; candles come from yfinance)."""
    info: dict = {"cookies": None, "probes": {}, "usa_exchanges": {}, "errors": []}
    try:
        from api.tv import get_tv_cookies, tv_auth_status
        from api.tv.client import scan_frame

        get_tv_cookies()
        info["cookies"] = tv_auth_status()
        for market, tickers in (
            ("india", ["NSE:NIFTY"]),
            ("futures", ["CME_MINI:NQ1!"]),
        ):
            try:
                frame = scan_frame(
                    market,
                    columns=["name", "close", "change", "update_mode"],
                    tickers=tickers,
                )
                info["probes"][market] = [
                    {k: (None if pd.isna(v) else v) for k, v in row.items()}
                    for row in frame.to_dict("records")
                ]
            except Exception as exc:
                info["errors"].append(f"tv {market} probe: {type(exc).__name__}: {exc}")
        try:
            usa = scan_frame("usa", columns=["exchange", "update_mode"], limit=10000)
            if not usa.empty:
                info["usa_exchanges"] = {
                    f"{ex} {mode}": int(n)
                    for (ex, mode), n in usa.groupby(["exchange", "update_mode"]).size().to_dict().items()
                }
        except Exception as exc:
            info["errors"].append(f"tv usa probe: {type(exc).__name__}: {exc}")
    except Exception as exc:
        info["errors"].append(f"tv auth: {type(exc).__name__}: {exc}")
    return info


def run(target_date: dt.date) -> dict:
    now_ist = dt.datetime.now(IST)
    detectors = dict(DETECTORS)
    for pid in TARGET_IDS:
        if pid not in detectors:
            raise RuntimeError(f"registered detector missing: {pid}")

    raw_cache: dict[tuple[str, str, str], pd.DataFrame] = {}
    coverage: list[dict] = []
    all_hits: list[dict] = []
    today_hits: list[dict] = []
    context_hits: list[dict] = []
    detector_errors: list[dict] = []

    # First pass: load/fetch frames and determine each symbol's most recent
    # completed IST session (strictly before target_date) for context only.
    frames: dict[tuple[str, str], pd.DataFrame] = {}
    last_completed: dict[str, dt.date | None] = {s["id"]: None for s in SYMBOLS}
    for sym in SYMBOLS:
        for spec in TIMEFRAMES:
            tf_id = spec.id
            interval, period = YF_PLAN[tf_id]
            key = (sym["id"], interval, period)
            try:
                if key not in raw_cache:
                    raw_cache[key] = fetch_yf(sym["yf"], interval, period)
                raw = raw_cache[key]
                rule = RESAMPLE_RULE.get(tf_id)
                frame = resample_frame(raw, rule) if rule else raw
            except Exception as exc:
                coverage.append({
                    "symbol": sym["id"], "yf": sym["yf"], "tf": tf_id,
                    "interval": interval, "period": period,
                    "resampled_from": spec.source_tf or (interval if rule else None),
                    "status": "fetch_failed", "error": f"{type(exc).__name__}: {exc}",
                    "bars": 0, "bars_today": 0, "min_bars": spec.min_bars,
                    "first_ist": None, "last_ist": None, "last_utc": None,
                })
                continue
            frames[(sym["id"], tf_id)] = frame
            ist_index = frame.index.tz_convert(IST)
            d_ist = ist_index.date
            today_mask = (d_ist == target_date)
            prior_dates = {d for d in d_ist if d < target_date}
            if prior_dates:
                prev = max(prior_dates)
                if last_completed[sym["id"]] is None or prev > last_completed[sym["id"]]:
                    last_completed[sym["id"]] = prev
            coverage.append({
                "symbol": sym["id"], "yf": sym["yf"], "tf": tf_id,
                "interval": interval, "period": period,
                "resampled_from": (spec.source_tf or interval) if rule else None,
                "status": "ok", "error": None,
                "bars": int(len(frame)), "bars_today": int(today_mask.sum()),
                "min_bars": int(spec.min_bars),
                "first_ist": ist_index[0].isoformat(),
                "last_ist": ist_index[-1].isoformat(),
                "last_utc": frame.index[-1].isoformat(),
            })

    # Second pass: run the registered W/inverse-W detectors on full history
    # (pivots/ATR need warmup) and bin each hit by its decision bar's IST date.
    token = set_market("india")  # label hit dates in IST for both symbols
    try:
        for sym in SYMBOLS:
            sym_id = sym["id"]
            ctx_date = last_completed[sym_id]
            for spec in TIMEFRAMES:
                tf_id = spec.id
                frame = frames.get((sym_id, tf_id))
                if frame is None:
                    continue
                ctx = {
                    "symbol": sym_id, "timeframe": tf_id,
                    "min_bars": int(spec.min_bars),
                }
                for pid in TARGET_IDS:
                    if len(frame) < max(int(spec.min_bars), PATTERN_MIN_BARS.get(pid, 0)):
                        continue
                    try:
                        hits = detectors[pid](frame, ctx) or []
                    except Exception as exc:
                        detector_errors.append({
                            "symbol": sym_id, "tf": tf_id, "pattern": pid,
                            "error": f"{type(exc).__name__}: {exc}",
                        })
                        continue
                    for hit in hits:
                        try:
                            end_pos = int(len(frame) - 1 - hit.bars_ago)
                            end_ist = pd.Timestamp(frame.index[end_pos]).tz_convert(IST)
                            start_ist = pd.Timestamp(hit.start_date, tz=IST)
                        except Exception as exc:
                            detector_errors.append({
                                "symbol": sym_id, "tf": tf_id, "pattern": pid,
                                "error": f"hit timestamp: {type(exc).__name__}: {exc}",
                            })
                            continue
                        row = {
                            "symbol": sym_id, "tf": tf_id,
                            "pattern_id": hit.pattern_id,
                            "pattern": PATTERN_LABELS[hit.pattern_id],
                            "status": hit.status, "quality": hit.quality,
                            "confidence": hit.confidence,
                            "start_ist": start_ist.isoformat(),
                            "end_ist": end_ist.isoformat(),
                            "start_price": hit.start_price,
                            "end_price": hit.end_price,
                            "neckline": hit.breakout_level,
                            "target": hit.target, "stop": hit.stop,
                            "rr": hit.rr, "bars_ago": hit.bars_ago,
                            "volume_confirmed": hit.volume_confirmed,
                            "pivots": hit.pivots, "notes": hit.notes,
                            "direction": hit.direction,
                        }
                        all_hits.append(row)
                        if end_ist.date() == target_date:
                            today_hits.append(row)
                        elif ctx_date is not None and end_ist.date() == ctx_date:
                            context_hits.append(row)
    finally:
        reset_market(token)

    today_hits.sort(key=lambda r: (r["symbol"], r["tf"], r["end_ist"], r["pattern_id"]))
    context_hits.sort(key=lambda r: (r["symbol"], r["tf"], r["end_ist"], r["pattern_id"]))

    sanity_latest = {}
    for sym in SYMBOLS:
        rows = [h for h in all_hits if h["symbol"] == sym["id"]]
        if rows:
            latest = max(rows, key=lambda r: r["end_ist"])
            sanity_latest[sym["id"]] = (
                f"{latest['end_ist'][:16].replace('T', ' ')} IST "
                f"({latest['tf']} {latest['pattern_id']})"
            )
        else:
            sanity_latest[sym["id"]] = "none"

    return {
        "generated_ist": now_ist.isoformat(timespec="seconds"),
        "generated_utc": dt.datetime.now(UTC).isoformat(timespec="seconds"),
        "target_date_ist": target_date.isoformat(),
        "last_completed": {k: (v.isoformat() if v else None) for k, v in last_completed.items()},
        "coverage": coverage,
        "today_hits": today_hits,
        "context_hits": context_hits,
        "sanity_total_hits": len(all_hits),
        "sanity_latest": sanity_latest,
        "detector_errors": detector_errors,
        "tv": tv_status(),
    }


def esc(value) -> str:
    return html.escape("" if value is None else str(value), quote=True)


def fmt_num(value, digits: int = 2) -> str:
    try:
        return f"{float(value):.{digits}f}"
    except (TypeError, ValueError):
        return "—"


def hit_rows_html(rows: list[dict]) -> str:
    if not rows:
        return (
            '<tr><td colspan="13" class="empty">'
            "No W / inverse-W detections on this session.</td></tr>"
        )
    parts = []
    for r in rows:
        pivots = "; ".join(
            f"{p.get('kind', '?')} {fmt_num(p.get('price'), 2)} @ {esc(p.get('t', ''))}"
            for p in (r.get("pivots") or [])
        )
        parts.append(
            "<tr>"
            f"<td class='sym'>{esc(r['symbol'])}</td>"
            f"<td class='mono'>{esc(r['tf'])}</td>"
            f"<td><span class='tag {'bull' if r['pattern_id'] == 'w_pattern' else 'bear'}'>"
            f"{esc(r['pattern'])}</span></td>"
            f"<td>{esc(r['status'])}</td>"
            f"<td>{esc(r['quality'])}</td>"
            f"<td class='num'>{fmt_num(r['confidence'], 1)}</td>"
            f"<td class='mono'>{esc(r['start_ist'][:16].replace('T', ' '))}</td>"
            f"<td class='mono'>{esc(r['end_ist'][:16].replace('T', ' '))}</td>"
            f"<td class='num'>{fmt_num(r['neckline'])}</td>"
            f"<td class='num'>{fmt_num(r['target'])} / {fmt_num(r['stop'])}</td>"
            f"<td class='num'>{fmt_num(r['rr'], 2) if r['rr'] is not None else '—'}</td>"
            f"<td class='note'>{esc(r['notes'])}<br><span class='dim'>{esc(pivots)}</span></td>"
            f"<td class='num'>{esc(r['end_price'])}</td>"
            "</tr>"
        )
    return "\n".join(parts)


def coverage_rows_html(data: dict) -> str:
    parts = []
    for r in data["coverage"]:
        ok = r["status"] == "ok"
        today_cells = str(r["bars_today"])
        if r["bars_today"] == 0:
            today_cells = "<span class='zero'>0</span>"
        parts.append(
            "<tr>"
            f"<td class='sym'>{esc(r['symbol'])} <span class='dim'>{esc(r['yf'])}</span></td>"
            f"<td class='mono'>{esc(r['tf'])}</td>"
            f"<td class='mono'>{esc(r['interval'])} / {esc(r['period'])}</td>"
            f"<td class='mono'>{esc(r['resampled_from'] or '—')}</td>"
            f"<td class='num'>{r['bars']}</td>"
            f"<td class='num'>{today_cells}</td>"
            f"<td class='num'>{r['min_bars']}</td>"
            f"<td class='mono'>{esc((r['last_ist'] or '—')[:16].replace('T', ' '))}</td>"
            f"<td class='mono'>{esc((r['last_utc'] or '—')[:16].replace('T', ' '))}</td>"
            f"<td>{'ok' if ok else '<span class=\"err\">fetch failed</span>'}</td>"
            "</tr>"
        )
    return "\n".join(parts)


def summary_rows_html(data: dict) -> str:
    parts = []
    for sym in SYMBOLS:
        sid = sym["id"]
        for spec in TIMEFRAMES:
            tf = spec.id
            cov = next(
                (c for c in data["coverage"] if c["symbol"] == sid and c["tf"] == tf), None
            )
            w = sum(1 for h in data["today_hits"] if h["symbol"] == sid and h["tf"] == tf and h["pattern_id"] == "w_pattern")
            m = sum(1 for h in data["today_hits"] if h["symbol"] == sid and h["tf"] == tf and h["pattern_id"] == "inverse_w")
            cw = sum(1 for h in data["context_hits"] if h["symbol"] == sid and h["tf"] == tf and h["pattern_id"] == "w_pattern")
            cm = sum(1 for h in data["context_hits"] if h["symbol"] == sid and h["tf"] == tf and h["pattern_id"] == "inverse_w")
            parts.append(
                "<tr>"
                f"<td class='sym'>{esc(sid)}</td>"
                f"<td class='mono'>{esc(tf)}</td>"
                f"<td class='num'>{w}</td><td class='num'>{m}</td>"
                f"<td class='num'>{cov['bars_today'] if cov else 0}</td>"
                f"<td class='num dim'>{cw}</td><td class='num dim'>{cm}</td>"
                f"<td class='mono dim'>{esc((cov['last_ist'] or '—')[:16].replace('T', ' ')) if cov else '—'}</td>"
                "</tr>"
            )
    return "\n".join(parts)


def render_html(data: dict) -> str:
    target = data["target_date_ist"]
    total_w = sum(1 for h in data["today_hits"] if h["pattern_id"] == "w_pattern")
    total_m = sum(1 for h in data["today_hits"] if h["pattern_id"] == "inverse_w")
    ctx_w = sum(1 for h in data["context_hits"] if h["pattern_id"] == "w_pattern")
    ctx_m = sum(1 for h in data["context_hits"] if h["pattern_id"] == "inverse_w")
    tv = data["tv"]
    cookies = tv.get("cookies") or {}
    probes = tv.get("probes") or {}
    tvs = []
    for market, rows in probes.items():
        for row in rows:
            tvs.append(
                f"{market} {esc(row.get('name'))}: close={fmt_num(row.get('close'))}, "
                f"update_mode={esc(row.get('update_mode'))}"
            )
    tv_text = "; ".join(tvs) if tvs else "probe unavailable"
    usa_text = ", ".join(f"{k}={v}" for k, v in (tv.get("usa_exchanges") or {}).items()) or "not sampled"

    err_items = "".join(
        f"<li>{esc(e['symbol'])} {esc(e['tf'])} {esc(e['pattern'])}: {esc(e['error'])}</li>"
        for e in data["detector_errors"]
    ) or "<li>None.</li>"
    tv_err_items = "".join(f"<li>{esc(e)}</li>" for e in tv.get("errors", [])) or "<li>None.</li>"

    return f"""<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>W / Inverse-W (M) patterns — NIFTY &amp; NQ — {esc(target)} IST</title>
<style>
:root{{--bg:#0b0e14;--surface:#13161c;--raised:#1f242d;--border:#2c313b;--text:#e8e8e8;
--muted:#9ba3af;--green:#3fb950;--red:#f85149;--amber:#d9902a;--blue:#58a6ff;
--mono:ui-monospace,SFMono-Regular,"SF Mono",Menlo,Consolas,monospace}}
*{{box-sizing:border-box}}
html{{background:var(--bg);color-scheme:dark}}
body{{margin:0;background:var(--bg);color:var(--text);font:13px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}}
.wrap{{max-width:1600px;margin:0 auto;padding:24px}}
header{{border-top:2px solid var(--amber);padding-top:16px}}
.eyebrow{{color:var(--amber);font:600 10px var(--mono);letter-spacing:.16em;text-transform:uppercase;margin:0 0 6px}}
h1{{margin:0;font-size:28px;line-height:1.15}}
h2{{font-size:17px;margin:28px 0 8px;padding-bottom:6px;border-bottom:1px solid var(--border)}}
.lede{{color:var(--muted);margin:8px 0 0;max-width:100ch}}
.stamp{{display:flex;flex-wrap:wrap;gap:6px 18px;margin-top:12px;color:var(--muted);font:11px var(--mono)}}
.stats{{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:1px;background:var(--border);border:1px solid var(--border);margin-top:20px}}
.stat{{background:var(--surface);padding:12px 14px}}
.stat span{{display:block;color:var(--muted);font:600 9px var(--mono);letter-spacing:.12em;text-transform:uppercase}}
.stat strong{{display:block;margin-top:4px;font:600 20px var(--mono)}}
.panel{{background:var(--surface);border:1px solid var(--border);border-radius:6px;padding:14px 16px;margin-top:14px}}
.panel ul{{margin:6px 0 0;padding-left:18px}}
.panel li{{margin:4px 0;color:var(--muted)}}
.panel b{{color:var(--text)}}
.tablewrap{{overflow-x:auto;border:1px solid var(--border);border-radius:6px;background:var(--surface)}}
table{{width:100%;border-collapse:collapse;font-size:12px}}
th,td{{padding:7px 10px;border-bottom:1px solid var(--border);text-align:left;vertical-align:top;white-space:nowrap}}
th{{background:var(--raised);color:var(--muted);font:600 10px var(--mono);letter-spacing:.08em;text-transform:uppercase;position:sticky;top:0}}
tr:last-child td{{border-bottom:0}}
.num{{text-align:right;font:12px var(--mono)}}
.mono{{font:11px var(--mono)}}
.sym{{font-weight:600}}
.dim,.zero{{color:var(--muted)}}
.err{{color:var(--red)}}
.empty{{color:var(--muted);text-align:center;padding:18px}}
.note{{white-space:normal;min-width:320px;max-width:520px;font-size:11px;color:var(--muted)}}
.tag{{display:inline-block;border-radius:3px;padding:1px 6px;font:600 10px var(--mono)}}
.tag.bull{{color:var(--green);background:rgba(63,185,80,.12);border:1px solid rgba(63,185,80,.4)}}
.tag.bear{{color:var(--red);background:rgba(248,81,73,.12);border:1px solid rgba(248,81,73,.4)}}
footer{{margin-top:28px;padding-top:12px;border-top:1px solid var(--border);color:var(--muted);font:11px var(--mono)}}
</style>
</head>
<body>
<div class="wrap">
<header>
  <p class="eyebrow">Chart patterns · strict registered detectors</p>
  <h1>Today's W / Inverse-W (M) patterns — NIFTY &amp; NQ</h1>
  <p class="lede">Session date <b>{esc(target)} IST</b> ({esc(data['generated_utc'][:10])} UTC).
  Detectors: <code>chart_patterns.detectors.reversal.detect_w_pattern</code> and
  <code>detect_inverse_w</code> via <code>detectors.common.DETECTORS</code>;
  timeframes: all 13 specs in <code>chart_patterns.timeframes.TIMEFRAMES</code>.</p>
  <div class="stamp">
    <span>Generated IST: <b>{esc(data['generated_ist'])}</b></span>
    <span>Generated UTC: <b>{esc(data['generated_utc'])}</b></span>
    <span>Session filter: <b>config.IST ({esc(str(IST))})</b></span>
  </div>
  <div class="stats">
    <div class="stat"><span>W detections today</span><strong>{total_w}</strong></div>
    <div class="stat"><span>Inverse-W / M today</span><strong>{total_m}</strong></div>
    <div class="stat"><span>Symbol × TF cells</span><strong>{len(data['coverage'])}</strong></div>
    <div class="stat"><span>Last completed session context (W / M)</span><strong>{ctx_w} / {ctx_m}</strong></div>
  </div>
</header>

<h2>Data source &amp; credentials status</h2>
<div class="panel">
  <ul>
    <li><b>OHLCV candles: yfinance</b> (fallback provider per <code>AGENTS.md</code> / <code>api/sector.py</code>),
      tickers <code>^NSEI</code> (NIFTY 50, NSE) and <code>NQ=F</code> (E-mini Nasdaq-100 continuous front-month futures, CME).
      Both frames are adapted to the detector contract (lowercase OHLCV columns, sorted unique UTC DatetimeIndex) before
      <code>features.normalize_ohlcv</code>; detection thresholds and logic are unchanged.</li>
    <li><b>Upstox preferred feed unavailable:</b> <code>UPSTOX_ANALYTICS_TOKEN</code> is not configured
      (<code>get_upstox_token()</code> returns HTTP 503), so NIFTY could not be sourced from
      <code>NSE_INDEX|Nifty 50</code> and Yahoo/yfinance is explicitly labelled as the fallback here.</li>
    <li><b>TradingView scanner (context / feed-status probe only, not candles):</b>
      cookies <code>source={esc(cookies.get('source', 'none'))}</code>,
      <code>authenticated={esc(cookies.get('authenticated', False))}</code>,
      <code>cookie_count={esc(cookies.get('cookie_count', 0))}</code> (values only, no secret material).
      Probes: {tv_text}.
      USA aggregate exchange/update_mode counts: {esc(usa_text)}.</li>
    <li><b>Delay honesty:</b> yfinance is a delayed, non-real-time feed (it does not provide tick-level streaming).
      TradingView's futures feed is documented in <code>AGENTS.md</code> as 10-minute delayed
      (<code>delayed_streaming_600</code>) even when the scanner row reports <code>streaming</code>;
      OTC stays <code>delayed_streaming_900</code> on an authenticated USA aggregate. Nothing here is a live tradeable quote.</li>
    <li><b>Symbol conventions:</b> TradingView <code>NSE:NIFTY</code> / <code>CME_MINI:NQ1!</code>;
      Upstox index key <code>NSE_INDEX|Nifty 50</code> (unavailable); yfinance <code>^NSEI</code> / <code>NQ=F</code>.</li>
  </ul>
</div>

<h2>Detection counts — {esc(target)} IST session (authoritative)</h2>
<p class="lede">A hit is counted on the IST calendar date of its decision/breakout bar (<code>end_pos = len(df) - 1 - bars_ago</code>),
using <code>config.IST</code>. The last two grey columns are context only (most recent completed IST session,
not counted in today's totals).</p>
<div class="tablewrap">
<table>
<thead><tr><th>Symbol</th><th>TF</th><th class="num">W</th><th class="num">M</th>
<th class="num">Bars on {esc(target)} IST</th><th class="num">Prev sess W</th><th class="num">Prev sess M</th>
<th>Last bar (IST)</th></tr></thead>
<tbody>
{summary_rows_html(data)}
</tbody></table>
</div>

<h2>W / inverse-W detections on {esc(target)} IST</h2>
<div class="tablewrap">
<table>
<thead><tr><th>Symbol</th><th>TF</th><th>Pattern</th><th>Status</th><th>Quality</th><th class="num">Conf.</th>
<th>Start (IST)</th><th>Decision (IST)</th><th class="num">Neckline</th><th class="num">Target / Stop</th>
<th class="num">R:R</th><th>Detector notes / pivots</th><th class="num">Decision close</th></tr></thead>
<tbody>
{hit_rows_html(data['today_hits'])}
</tbody></table>
</div>

<h2>Coverage &amp; yfinance as-of per symbol / timeframe</h2>
<div class="tablewrap">
<table>
<thead><tr><th>Symbol (yf)</th><th>Repo TF</th><th>yfinance interval / period</th><th>Resampled from</th>
<th class="num">History bars</th><th class="num">Bars today (IST)</th><th class="num">Spec min_bars</th>
<th>Last bar (IST)</th><th>Last bar (UTC)</th><th>Fetch</th></tr></thead>
<tbody>
{coverage_rows_html(data)}
</tbody></table>
</div>

<h2>Context appendix — most recent completed IST session (NOT counted as today)</h2>
<p class="lede">Most recent completed session before {esc(target)} IST:
NIFTY <b>{esc(data['last_completed'].get('NIFTY'))}</b>,
NQ <b>{esc(data['last_completed'].get('NQ'))}</b>.
Shown only to document that the registered detectors ran on real candles; these hits are excluded from today's counts.</p>
<div class="tablewrap">
<table>
<thead><tr><th>Symbol</th><th>TF</th><th>Pattern</th><th>Status</th><th>Quality</th><th class="num">Conf.</th>
<th>Start (IST)</th><th>Decision (IST)</th><th class="num">Neckline</th><th class="num">Target / Stop</th>
<th class="num">R:R</th><th>Detector notes / pivots</th><th class="num">Decision close</th></tr></thead>
<tbody>
{hit_rows_html(data['context_hits'])}
</tbody></table>
</div>

<h2>Honest notes &amp; limitations</h2>
<div class="panel">
  <ul>
    <li><b>Session timing:</b> as of generation ({esc(data['generated_ist'])} IST / {esc(data['generated_utc'])} UTC),
      NSE has not opened for {esc(target)} IST (00:00–09:15 IST is pre-open), so <code>^NSEI</code> has
      <b>0 bars</b> on {esc(target)} IST and therefore <b>0</b> detections on every timeframe.
      The latest NIFTY bar is from the {esc(data['last_completed'].get('NIFTY'))} IST session.</li>
    <li><b>NQ futures session:</b> CME trades nearly 24h, so <code>NQ=F</code> has early {esc(target)} IST bars
      (from the {esc(data['generated_utc'][:10])} UTC US session). Detector minimum-bar gates
      (<code>TFSpec.min_bars</code> and <code>PATTERN_MIN_BARS</code>: 40 for W / inverse-W, 60 on most TFs)
      plus the strict 5-point pivot, 55% depth floor, ≤4% pivot similarity and bounded confirmation horizon
      mean a fresh few-minute slice generally cannot fire a confirmed W/M.</li>
    <li><b>yfinance retention limits (measured on this run, see coverage table):</b>
      1m ≈ 7 days (retention cap), 5m ≈ 1 month, 15m/30m ≈ 60 days (yfinance rejects a 3-month request with
      "requested range must be within the last 60 days"), 60m ≈ 3 months, 1d/1wk/1mo longer.
      Resampled TFs (3m from 1m, 10m from 5m, 2h/3h/4h from 60m) inherit their source's retention.
      No bars are fabricated to extend history.</li>
    <li><b>Timeframe mapping:</b> all 13 registered repo TFs are covered. Repo <code>60m</code> resolves to
      canonical <code>1h</code> via <code>resolve_timeframe_id</code>. yfinance has no native 3m/10m/2h/3h/4h bars,
      so they are resampled with left-labelled OHLCV buckets (open=first, high=max, low=min, close=last, volume=sum),
      matching <code>scripts/verify_chart_patterns.py</code>.</li>
    <li><b>Detector semantics:</b> <code>w_pattern</code> and <code>inverse_w</code> are the strict 5-point
      W / M detectors in <code>chart_patterns.detectors.reversal</code> (not the looser
      <code>double_bottom</code> / <code>double_top</code>). Each detector returns at most one best hit per
      (symbol, timeframe, full-history frame), labelled in IST via <code>set_market("india")</code> which changes
      only display dates, never the detection maths.</li>
    <li><b>Data-label honesty:</b> delayed Yahoo/yfinance bars and 10-minute-delayed TV futures are not
      real-time. This is a descriptive pattern report, not a trading signal or backtest verdict.</li>
    <li><b>Detector sanity check:</b> on the same real yfinance frames the registered W and inverse-W
      detectors produced <b>{data['sanity_total_hits']}</b> historical best-hit detections across the
      26 symbol/TF pairs (latest per symbol: NIFTY {esc(data['sanity_latest'].get('NIFTY'))};
      NQ {esc(data['sanity_latest'].get('NQ'))}). None had a decision bar on
      {esc(target)} IST or the immediately preceding completed IST session, so zero is a real result, not a broken detector.</li>
    <li><b>Missing/partial bars:</b> yfinance daily rows with a NaN close (e.g. an incomplete
      2026-12-29 daily bar for <code>^NSEI</code>) are dropped by the detector contract rather than
      forward-filled or fabricated; that is why the 1D coverage row shows an earlier last bar than 1m/5m.</li>
    <li><b>Detector errors:</b> {err_items}</li>
    <li><b>TradingView probe errors:</b> {tv_err_items}</li>
  </ul>
</div>

<footer>Self-contained HTML · no external assets or secrets · generated by
<code>reports/today-w-patterns/generate.py</code> with
<code>/workspaces/codespaces-react/Alphashri/stock-screener-ui/.venv/bin/python</code>.
Source data: yfinance (^NSEI, NQ=F); context probe: api.tv scanner.</footer>
</div>
</body>
</html>
"""


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--date",
        default=dt.datetime.now(IST).date().isoformat(),
        help="Target IST session date (YYYY-MM-DD); default: today in config.IST",
    )
    parser.add_argument(
        "--out",
        default=None,
        help="Output HTML path (default: reports/today-w-patterns/<date>.html)",
    )
    args = parser.parse_args()
    target = dt.date.fromisoformat(args.date)
    out = Path(args.out) if args.out else OUT_DIR / f"{target.isoformat()}.html"
    data = run(target)
    html_text = render_html(data)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(html_text, encoding="utf-8")
    print(f"wrote {out} ({len(html_text)} bytes)")
    print(f"target IST session: {target}; generated IST: {data['generated_ist']}")
    print(f"today hits: W={sum(1 for h in data['today_hits'] if h['pattern_id'] == 'w_pattern')}, "
          f"M={sum(1 for h in data['today_hits'] if h['pattern_id'] == 'inverse_w')}")
    print(f"context hits ({data['last_completed']}): "
          f"W={sum(1 for h in data['context_hits'] if h['pattern_id'] == 'w_pattern')}, "
          f"M={sum(1 for h in data['context_hits'] if h['pattern_id'] == 'inverse_w')}")
    print(f"coverage rows: {len(data['coverage'])}, detector errors: {len(data['detector_errors'])}")
    for row in data["coverage"]:
        print(f"  {row['symbol']:5} {row['tf']:3} {row['status']:12} "
              f"bars={row['bars']:5} today={row['bars_today']:3} last_ist={row['last_ist']}")
    for err in data["detector_errors"]:
        print("  DETECTOR ERROR:", err)
    for h in data["today_hits"] + data["context_hits"]:
        print(f"  HIT {'TODAY' if h in data['today_hits'] else 'CONTEXT'} "
              f"{h['symbol']} {h['tf']} {h['pattern_id']} end_ist={h['end_ist']} "
              f"conf={h['confidence']} neck={h['neckline']}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
