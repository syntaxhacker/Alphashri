"""Lane 3 gallery: real MNQ=F exemplars for candlestick + continuation patterns.

Scans the cached MNQ bars with the production detectors, keeps every real hit,
picks one exemplar per pattern and renders a dark candlestick chart with the
detector's own geometry (span, trendlines, pivots, breakout/target/stop).

Read-only on the bar cache; writes only into the lane's own directories.
"""

from __future__ import annotations

import argparse
import json
import math
import sys
from datetime import datetime, timezone
from pathlib import Path

import matplotlib

matplotlib.use("Agg")
import matplotlib.dates as mdates  # noqa: E402
import matplotlib.pyplot as plt  # noqa: E402
import numpy as np  # noqa: E402
import pandas as pd  # noqa: E402
from matplotlib.lines import Line2D  # noqa: E402
from matplotlib.patches import Patch  # noqa: E402

REPO = Path("/workspaces/Alphashri/stock-screener-ui")
DATA_DIR = REPO / "reports/MNQ_W_PATTERN/data"
LANE = REPO / "reports/MNQ_PATTERN_RESEARCH"
OUT_DIR = LANE / "figures/gallery"
SCRIPT_DIR = LANE / "scripts/gallery_candle_cont"
CACHE = SCRIPT_DIR / "hits_cache.json"
MANIFEST = OUT_DIR / "manifest_candle_cont.json"

sys.path.insert(0, str(REPO))

from chart_patterns.detectors import candlestick as cs  # noqa: E402
from chart_patterns.detectors import consolidation as cons  # noqa: E402
from chart_patterns.detectors import continuation as cont  # noqa: E402
from chart_patterns.detectors.common import (  # noqa: E402
    PATTERN_CATALOG,
    PROXIMITY_PCT,
    _status_from_close,
)
from chart_patterns.features import normalize_ohlcv  # noqa: E402

TFS = ("5m", "15m", "30m", "60m")
TF_PREF = {"15m": 3, "30m": 2, "60m": 1, "5m": 0}

CANDLE_PATTERNS = [
    "hammer",
    "shooting_star",
    "bullish_engulfing",
    "bearish_engulfing",
    "morning_star",
    "evening_star",
    "bullish_harami",
    "bearish_harami",
    "piercing_line",
    "dark_cloud_cover",
    "three_white_soldiers",
    "black_crows",
]
CONT_PATTERNS = [
    "ascending_channel",
    "descending_channel",
    "bull_flag",
    "bear_flag",
    "pennant",
    "rectangle",
    "ascending_triangle",
    "descending_triangle",
    "symmetric_triangle",
    "broadening_formation",
    "consolidation",
]
ALL_PATTERNS = CANDLE_PATTERNS + CONT_PATTERNS

DETECTORS = {pid: fn for pid, fn in cs.__dict__.items() if pid.startswith("detect_")}
DETECTORS = {}
for mod in (cs, cont, cons):
    for name, fn in vars(mod).items():
        if name.startswith("detect_") and callable(fn):
            DETECTORS[name[len("detect_"):]] = fn

CONFIRM_BARS = 6  # status window after the pattern's last bar


def load_bars(tf: str) -> pd.DataFrame:
    df = pd.read_csv(DATA_DIR / f"MNQ_{tf}_UTC.csv", parse_dates=["datetime"], index_col="datetime")
    data = normalize_ohlcv(df)
    if data is None:
        raise SystemExit(f"no data for {tf}")
    return data


def _date_positions(df: pd.DataFrame) -> dict[str, list[int]]:
    from chart_patterns.detectors.common import fmt_date

    out: dict[str, list[int]] = {}
    for p, ts in enumerate(df.index):
        out.setdefault(fmt_date(ts), []).append(p)
    return out


SCAN_WINDOW = 250  # >= every detector lookback (consolidation windows max out here)


def scan(
    detector, df: pd.DataFrame, max_hits: int = 250, stride: int = 40
) -> list[tuple[object, int, int]]:
    """Stride backwards over the frame feeding only the trailing lookback window.

    Every detector only reads its own trailing window (<= 250 bars), so a
    250-bar slice gives byte-identical hits at O(250) per call. Continuation
    detectors are edge-conditioned (a flag is only reported while the window
    ends inside it), so they pass a small stride; candlestick hits stay the
    latest occurrence for many bars and tolerate a coarse one.
    """
    out: list[tuple[object, int, int]] = []
    date_pos = _date_positions(df)
    close = df["close"].to_numpy(dtype=float)
    seen: set[tuple[str, str]] = set()
    end = len(df)
    while end >= 30 and len(out) < max_hits:
        offset = max(0, end - SCAN_WINDOW)
        sub = df.iloc[offset:end]
        hits = detector(sub, {})
        if hits:
            floors = []
            for hit in hits:
                key = (hit.start_date, hit.end_date)
                end_pos = offset + len(sub) - 1 - int(hit.bars_ago)
                cands = [p for p in date_pos.get(hit.start_date, []) if offset <= p <= end_pos]
                start_pos = end_pos
                for p in reversed(cands):
                    if abs(close[p] - hit.start_price) <= 1e-4 * max(1.0, abs(hit.start_price)):
                        start_pos = p
                        break
                floors.append(start_pos)
                if key in seen:
                    continue
                seen.add(key)
                out.append((hit, int(start_pos), int(end_pos)))
            end = max(1, min(end - 1, min(floors)))
        else:
            end -= stride
    return out


def outcome(close: np.ndarray, pos: int, direction: str) -> dict:
    res = {}
    sign = -1.0 if direction == "bearish" else 1.0
    for k in (5, 10, 20):
        if pos + k >= len(close):
            res[k] = None
            continue
        ret = (close[pos + k] / close[pos] - 1.0) * 100.0
        base = np.mean((close[k:] / close[:-k] - 1.0) * 100.0)
        res[k] = {
            "signed_pct": round(float(sign * ret), 3),
            "baseline_pct": round(float(sign * base), 3),
        }
    return res


def status_at(df: pd.DataFrame, hit, end_pos: int) -> str:
    stop = min(len(df), end_pos + 1 + CONFIRM_BARS)
    close = df["close"].to_numpy(dtype=float)[:stop]
    return _status_from_close(close, float(hit.breakout_level), hit.direction, end_pos, PROXIMITY_PCT)


def scan_all(rescan: bool) -> dict:
    if CACHE.exists() and not rescan:
        return json.loads(CACHE.read_text())
    cached: dict = {}
    for tf in TFS:
        df = load_bars(tf)
        print(f"[scan] {tf}: {len(df)} bars", flush=True)
        for pid in ALL_PATTERNS:
            det = DETECTORS.get(pid)
            if det is None:
                continue
            stride = 5 if pid in CONT_PATTERNS else 40
            hits = scan(det, df, stride=stride)
            rows = []
            for hit, s, e in hits:
                rows.append(
                    {
                        "pattern": pid,
                        "tf": tf,
                        "start_pos": s,
                        "end_pos": e,
                        "start_date": hit.start_date,
                        "end_date": hit.end_date,
                        "direction": hit.direction,
                        "status_detect": hit.status,
                        "quality": hit.quality,
                        "confidence": hit.confidence,
                        "breakout_level": hit.breakout_level,
                        "target": hit.target,
                        "stop": hit.stop,
                        "rr": hit.rr,
                        "notes": hit.notes,
                        "volume_confirmed": hit.volume_confirmed,
                        "trendlines": hit.trendlines,
                        "pivots": hit.pivots,
                        "base_days": hit.base_days,
                        "range_pct": hit.range_pct,
                        "range_pos": hit.range_pos,
                    }
                )
            cached.setdefault(pid, {})[tf] = rows
            print(f"  {pid:24s} {len(rows):4d}", flush=True)
    CACHE.write_text(json.dumps(cached, indent=1))
    return cached


def pick_exemplar(rows: list[dict], df: pd.DataFrame, n: int) -> dict | None:
    best = None
    for r in rows:
        s, e = r["start_pos"], r["end_pos"]
        if s < 55 or e >= n - 21:  # need pre-context and forward outcome
            continue
        status = status_at(df, _HitView(r), e)
        span = e - s + 1
        rank = (
            {"confirmed": 3, "forming": 2, "failed": 1}.get(status, 0),
            {"textbook": 3, "strong": 2, "fair": 1, "marginal": 0}.get(r["quality"], 0),
            r["confidence"],
            TF_PREF.get(r["tf"], 0),
            min(span, 20) / 20.0,
        )
        if best is None or rank > best[0]:
            best = (rank, r, status)
    if best is None:
        return None
    return {**best[1], "status": best[2]}


class _HitView:
    """Minimal hit stand-in for status recomputation on cached rows."""

    def __init__(self, row: dict):
        self.breakout_level = row["breakout_level"]
        self.direction = row["direction"]


# --------------------------------------------------------------------------
# plotting


COL = {
    "bg": "#0D1117",
    "panel": "#111820",
    "grid": "#21262D",
    "text": "#E6EDF3",
    "muted": "#8B949E",
    "up": "#3FB950",
    "down": "#F85149",
    "span": "#58A6FF",
    "bo": "#58A6FF",
    "target": "#3FB950",
    "stop": "#F85149",
    "tl_a": "#D29922",
    "tl_b": "#A371F7",
    "pivot": "#8B949E",
}


def ist(ts) -> pd.Timestamp:
    return pd.Timestamp(ts).tz_convert("Asia/Kolkata")


def fmt_price(v: float) -> str:
    return f"{v:,.2f}"


def draw(df: pd.DataFrame, r: dict, outcome_map: dict, fname: str | None = None) -> Path:
    tf = r["tf"]
    s, e = int(r["start_pos"]), int(r["end_pos"])
    span = e - s + 1
    pre = 50 if span <= 3 else min(max(40, span), 80)
    post = 30 if span <= 3 else 40
    x0 = max(0, s - pre)
    x1 = min(len(df) - 1, e + post)
    view = df.iloc[x0 : x1 + 1]
    o = view["open"].to_numpy(float)
    h = view["high"].to_numpy(float)
    l = view["low"].to_numpy(float)
    c = view["close"].to_numpy(float)
    xs = np.arange(len(view))
    ts = view.index

    pid = r["pattern"]
    name, family, _ = PATTERN_CATALOG[pid]
    direction = r["direction"]
    status = r["status"]
    end_ist = ist(ts[e - x0])
    title_date = end_ist.strftime("%Y-%m-%d")

    fig = plt.figure(figsize=(12.5, 4.7), dpi=120, facecolor=COL["bg"])
    ax = fig.add_axes([0.055, 0.275, 0.895, 0.565])
    ax.set_facecolor(COL["bg"])

    # shaded detection span
    ax.axvspan(s - x0 - 0.5, e - x0 + 0.5, color=COL["span"], alpha=0.11, lw=0, zorder=0)

    # candles
    rng = float(max(h.max() - l.min(), 1e-9))
    min_body = rng * 0.0012
    for i in range(len(view)):
        up = c[i] >= o[i]
        col = COL["up"] if up else COL["down"]
        ax.vlines(xs[i], l[i], h[i], color=col, lw=0.7, zorder=2, alpha=0.95)
        body_lo = min(o[i], c[i])
        body_h = max(abs(c[i] - o[i]), min_body)
        ax.add_patch(
            plt.Rectangle(
                (xs[i] - 0.32, body_lo),
                0.64,
                body_h,
                facecolor=col,
                edgecolor=col,
                lw=0.4,
                zorder=3,
                alpha=0.95,
            )
        )

    # detector trendlines
    tmap = {tsv: i for i, tsv in enumerate(ts)}
    tl_handles = []
    for idx, line in enumerate(r.get("trendlines") or []):
        pts = []
        for p in line:
            t = pd.Timestamp(p["t"])
            if t in tmap:
                pts.append((tmap[t], float(p["price"])))
        if len(pts) < 2:
            continue
        color = COL["tl_a"] if idx % 2 == 0 else COL["tl_b"]
        ax.plot(
            [p[0] for p in pts],
            [p[1] for p in pts],
            color=color,
            lw=1.0,
            ls=(0, (5, 3)),
            zorder=4,
            alpha=0.9,
        )
        tl_handles.append(Line2D([0], [0], color=color, lw=1.0, ls=(0, (5, 3)), label="trendline"))

    # pivots
    piv_hi = [(tmap[pd.Timestamp(p["t"])], p["price"]) for p in r.get("pivots") or []
              if p["kind"] == "high" and pd.Timestamp(p["t"]) in tmap]
    piv_lo = [(tmap[pd.Timestamp(p["t"])], p["price"]) for p in r.get("pivots") or []
              if p["kind"] == "low" and pd.Timestamp(p["t"]) in tmap]
    if piv_hi:
        ax.scatter([p[0] for p in piv_hi], [p[1] for p in piv_hi], marker="v", s=16,
                   color=COL["pivot"], zorder=6, alpha=0.85)
    if piv_lo:
        ax.scatter([p[0] for p in piv_lo], [p[1] for p in piv_lo], marker="^", s=16,
                   color=COL["pivot"], zorder=6, alpha=0.85)

    # breakout / target / stop levels
    bo = float(r["breakout_level"])
    target = float(r["target"])
    stop = float(r["stop"])
    y_lo = float(l.min())
    y_hi = float(h.max())
    pad = (y_hi - y_lo) * 0.08
    lo_lim, hi_lim = y_lo - pad, y_hi + pad
    # let sensible levels extend the window, never a far-away measured move
    for lvl in (bo, target, stop):
        if lo_lim - rng * 0.4 <= lvl <= hi_lim + rng * 0.4:
            lo_lim = min(lo_lim, lvl - pad * 0.4)
            hi_lim = max(hi_lim, lvl + pad * 0.4)

    drawn_lines = []
    x_right = e - x0 + (x1 - e)
    if lo_lim <= bo <= hi_lim:
        ax.hlines(bo, s - x0, x_right, color=COL["bo"], lw=1.0, ls=(0, (2, 2)), zorder=5)
        drawn_lines.append((bo, COL["bo"], f"breakout {fmt_price(bo)}"))
    if lo_lim <= target <= hi_lim:
        ax.hlines(target, s - x0, x_right, color=COL["target"], lw=1.0, ls=(0, (2, 2)), zorder=5)
        drawn_lines.append((target, COL["target"], f"target {fmt_price(target)}"))
    if lo_lim <= stop <= hi_lim:
        ax.hlines(stop, s - x0, x_right, color=COL["stop"], lw=1.0, ls=(0, (2, 2)), zorder=5)
        drawn_lines.append((stop, COL["stop"], f"stop {fmt_price(stop)}"))

    # right-margin labels, staggered so they never overlap
    drawn_lines.sort(key=lambda t: t[0])
    min_gap = (hi_lim - lo_lim) * 0.045
    last_y = None
    for y, col, label in drawn_lines:
        ty = y if last_y is None else max(y, last_y + min_gap)
        last_y = ty
        ax.annotate(
            label,
            xy=(x_right, y),
            xytext=(x_right - 0.5, ty),
            color=col,
            fontsize=6.8,
            va="center",
            ha="right",
            zorder=7,
            bbox=dict(boxstyle="round,pad=0.18", fc=COL["bg"], ec="none", alpha=0.85),
        )

    # entry / breakout marker
    ax.axvline(e - x0, color="#F0F6FC", lw=0.9, ls=(0, (1, 2)), alpha=0.75, zorder=5)
    ax.annotate(
        "signal",
        xy=(e - x0, hi_lim),
        xytext=(3, -9),
        textcoords="offset points",
        color="#F0F6FC",
        fontsize=6.8,
        va="top",
        ha="left",
        zorder=7,
    )

    # axes cosmetics
    ax.set_xlim(-0.8, len(view) - 0.2)
    ax.set_ylim(lo_lim, hi_lim)
    ax.grid(True, axis="y", color=COL["grid"], lw=0.6, alpha=0.7)
    ax.grid(False, axis="x")
    for spine in ax.spines.values():
        spine.set_color(COL["grid"])
        spine.set_linewidth(0.8)
    ax.tick_params(colors=COL["muted"], labelsize=8, length=3, width=0.7)
    ax.yaxis.tick_right()
    ax.yaxis.set_label_position("right")
    ax.yaxis.set_major_formatter(plt.FuncFormatter(lambda v, _: f"{v:,.0f}"))

    n_ticks = 8
    idx_ticks = np.linspace(0, len(view) - 1, n_ticks).round().astype(int)
    labels = []
    seen_day = None
    for i in idx_ticks:
        t = ist(ts[i])
        if t.date() != seen_day:
            labels.append(t.strftime("%m-%d %H:%M"))
            seen_day = t.date()
        else:
            labels.append(t.strftime("%H:%M"))
    ax.set_xticks(idx_ticks)
    ax.set_xticklabels(labels, fontsize=7.6)

    # title
    fig.text(
        0.055,
        0.955,
        f"{title_date} · {tf} · {name} · {direction}/{status}",
        color=COL["text"],
        fontsize=13,
        fontweight="bold",
        va="top",
    )
    fig.text(
        0.945,
        0.955,
        f"MNQ=F · {tf} · IST · detector example",
        color=COL["muted"],
        fontsize=8,
        va="top",
        ha="right",
    )

    # legend row
    handles = [
        Patch(facecolor=COL["span"], alpha=0.25, label="detection span"),
        Line2D([0], [0], color=COL["bo"], lw=1.0, ls=(0, (2, 2)), label="breakout"),
        Line2D([0], [0], color=COL["target"], lw=1.0, ls=(0, (2, 2)), label="target"),
        Line2D([0], [0], color=COL["stop"], lw=1.0, ls=(0, (2, 2)), label="stop"),
    ]
    if tl_handles:
        handles.append(tl_handles[0])
    if piv_hi:
        handles.append(Line2D([0], [0], marker="v", color="none", markerfacecolor=COL["pivot"],
                              markersize=5, label="pivot high"))
    if piv_lo:
        handles.append(Line2D([0], [0], marker="^", color="none", markerfacecolor=COL["pivot"],
                              markersize=5, label="pivot low"))
    fig.legend(
        handles=handles,
        loc="lower left",
        bbox_to_anchor=(0.047, 0.192),
        ncol=len(handles),
        frameon=False,
        fontsize=7,
        handlelength=1.6,
        columnspacing=1.4,
        labelcolor=COL["muted"],
    )

    # caption: one fact per line, all left-aligned, so nothing can collide
    det_name = f"{family}.detect_{pid}"
    o5, o10, o20 = outcome_map.get(5), outcome_map.get(10), outcome_map.get(20)

    def o_fmt(k, o):
        if not o:
            return f"+{k}b n/a"
        return f"+{k}b {o['signed_pct']:+.2f}% (base {o['baseline_pct']:+.2f}%)"

    rr = f"{r['rr']:.2f}" if r.get("rr") is not None else "n/a"
    line1 = (
        f"detector: {det_name} · status: {status} (+{CONFIRM_BARS} bars) · quality: {r['quality']} "
        f"(conf {r['confidence']:.0f}) · span {span} bars · RR {rr}"
    )
    line2 = (
        f"outcome vs direction-matched baseline: {o_fmt(5, o5)} · {o_fmt(10, o10)} · {o_fmt(20, o20)}"
    )
    line3 = (
        f"baseline = all-bar mean same-direction {tf} return · bar horizons include session gaps"
    )
    line4 = "detector example; not evidence of edge"
    fig.text(0.055, 0.145, line1, color=COL["muted"], fontsize=7.2, va="top")
    fig.text(0.055, 0.108, line2, color=COL["muted"], fontsize=7.2, va="top")
    fig.text(0.055, 0.071, line3, color=COL["muted"], fontsize=7.2, va="top")
    fig.text(0.055, 0.034, line4, color="#D29922", fontsize=7.2, va="top")

    prefix = "candle" if family == "candlestick" else "cont"
    fname = fname or f"{prefix}_{pid}_{tf}_{title_date}.png"
    path = OUT_DIR / fname
    fig.savefig(path, facecolor=COL["bg"], dpi=120)
    plt.close(fig)
    return path


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--rescan", action="store_true")
    ap.add_argument("--only", nargs="*", default=None)
    args = ap.parse_args()

    OUT_DIR.mkdir(parents=True, exist_ok=True)
    SCRIPT_DIR.mkdir(parents=True, exist_ok=True)
    cached = scan_all(args.rescan)

    frames = {tf: load_bars(tf) for tf in TFS}
    manifest: list[dict] = []
    unavailable: list[dict] = []
    for pid in ALL_PATTERNS:
        per_tf = cached.get(pid) or {}
        rows = [row for tf in TFS for row in per_tf.get(tf, [])]
        if not rows:
            unavailable.append(
                {
                    "file": None,
                    "pattern": pid,
                    "family": PATTERN_CATALOG[pid][1],
                    "timeframe": None,
                    "time_ist": None,
                    "status": "unavailable",
                    "direction": PATTERN_CATALOG[pid][2],
                    "title": f"{PATTERN_CATALOG[pid][0]} · unavailable on MNQ",
                    "caption": "Detector produced no hit on any cached MNQ timeframe (5m/15m/30m/60m).",
                    "alt": f"No real MNQ example for {PATTERN_CATALOG[pid][0]}.",
                    "outcome": None,
                }
            )
            print(f"[skip] {pid}: no hits", flush=True)
            continue
        best = None
        for tf in TFS:
            for row in per_tf.get(tf, []):
                df = frames[tf]
                cand = pick_exemplar([row], df, len(df))
                if cand is None:
                    continue
                rank = (
                    {"confirmed": 3, "forming": 2, "failed": 1}.get(cand["status"], 0),
                    {"textbook": 3, "strong": 2, "fair": 1, "marginal": 0}.get(cand["quality"], 0),
                    cand["confidence"],
                    TF_PREF.get(tf, 0),
                )
                if best is None or rank > best[0]:
                    best = (rank, cand, tf)
        if best is None:
            print(f"[skip] {pid}: hits exist but none has enough context", flush=True)
            continue
        _, chosen, tf = best
        if args.only and pid not in args.only:
            continue
        df = frames[tf]
        close = df["close"].to_numpy(float)
        oc = outcome(close, chosen["end_pos"], chosen["direction"])
        path = draw(df, chosen, oc)
        name = PATTERN_CATALOG[pid][0]
        end_ist = ist(df.index[chosen["end_pos"]])
        o_fmt = " · ".join(
            f"+{k}b {oc[k]['signed_pct']:+.2f}% vs base {oc[k]['baseline_pct']:+.2f}%"
            for k in (5, 10, 20)
            if oc[k]
        )
        manifest.append(
            {
                "file": f"figures/gallery/{path.name}",
                "pattern": pid,
                "family": PATTERN_CATALOG[pid][1],
                "timeframe": tf,
                "time_ist": end_ist.isoformat(),
                "status": chosen["status"],
                "direction": chosen["direction"],
                "title": f"{end_ist.strftime('%Y-%m-%d')} · {tf} · {name} · "
                         f"{chosen['direction']}/{chosen['status']}",
                "caption": f"{PATTERN_CATALOG[pid][1]}.detect_{pid} · quality {chosen['quality']} "
                           f"(conf {chosen['confidence']:.0f}) · outcome {o_fmt} · "
                           f"detector example; not evidence of edge",
                "alt": f"Dark candlestick chart of MNQ=F {tf} bars around a detected {name} "
                       f"({chosen['direction']}, {chosen['status']}) on {end_ist.strftime('%Y-%m-%d')} IST.",
                "outcome": oc,
            }
        )
        print(f"[plot] {pid:24s} {tf:3s} {path.name}", flush=True)

    MANIFEST.write_text(
        json.dumps(
            {
                "generated_at": datetime.now(timezone.utc).isoformat(),
                "symbol": "MNQ=F",
                "data_source": "reports/MNQ_W_PATTERN/data/MNQ_{5m,15m,30m,60m}_UTC.csv (read-only cached bars)",
                "method": "production detectors run over every bar; one real exemplar per pattern; "
                          "detector geometry drawn as-is",
                "status_method": f"status = detector _status_from_close evaluated {CONFIRM_BARS} bars after the pattern end",
                "outcome_method": "direction-signed close-to-close % at +5/+10/+20 bars vs the all-bar "
                                  "mean of the same signed horizon on the same timeframe",
                "entries": manifest,
                "unavailable": unavailable,
            },
            indent=2,
        )
    )
    print(f"[manifest] {MANIFEST} ({len(manifest)} charts, {len(unavailable)} unavailable)")


if __name__ == "__main__":
    main()
