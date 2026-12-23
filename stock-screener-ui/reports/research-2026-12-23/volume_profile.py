#!/usr/bin/env python3
"""MNQ volume by time of day - visualization-first, focused on the non-NY hours.

Reads the local MNQ 5m OHLCV export, assigns every 5m bar to a CME-style
trading session (18:00 ET open), aggregates volume by ET time-of-day,
takes the MEDIAN across sessions and normalizes. NY RTH (09:30-16:00 ET)
is kept only as a baseline; the main visuals cover the rest of the day.

All times are shown in ET and in IST. IST is derived from UTC through
tzdata (Asia/Kolkata) - never by adding a fixed offset to ET.

MGC (Micro Gold) has no local OHLCV data in the checkout, so its section
states that explicitly instead of showing a fabricated profile.
"""
from pathlib import Path

import numpy as np
import pandas as pd

SRC = Path("/workspaces/Alphashri/stock-screener-ui/reports/MNQ_W_PATTERN/data/MNQ_5m_UTC.csv")
OUT = Path("/workspaces/volume-research/mnq-mgc-volume.html")
ET = "America/New_York"
IST = "Asia/Kolkata"
SLOTS = 276  # 18:00 -> 16:55 next day, 5m, excluding the 17:00-17:55 ET halt
FULL_MIN_BARS = 270
REF_DATE = pd.Timestamp("2026-12-17")  # an EST day in the sample: reference for IST clock labels
REG_EDT_DATE = pd.Timestamp("2026-10-15")  # representative EDT day
REG_EST_DATE = pd.Timestamp("2026-12-17")  # representative EST day

# ----------------------------------------------------------------- data
df = pd.read_csv(SRC, parse_dates=["datetime"])
et = df.datetime.dt.tz_convert(ET)
df["et"] = et
df["mins"] = et.dt.hour * 60 + et.dt.minute
df["slot"] = ((df.mins - 18 * 60) % 1440) // 5
df = df[df.slot < SLOTS].copy()  # drops the lone 17:00 bar(s)
df["sdate"] = et.dt.normalize().dt.tz_localize(None)
df.loc[et.dt.hour >= 18, "sdate"] = df.loc[et.dt.hour >= 18, "sdate"] + pd.Timedelta(days=1)

bar_counts = df.groupby("sdate").size()
full_days = bar_counts[bar_counts >= FULL_MIN_BARS].index
sub = df[df.sdate.isin(full_days)]

prof = sub.groupby("slot").Volume.median().reindex(range(SLOTS), fill_value=0)
prof_mean = sub.groupby("slot").Volume.mean().reindex(range(SLOTS), fill_value=0)
slot_n = sub.groupby("slot").Volume.count().reindex(range(SLOTS), fill_value=0)
total = prof.sum()
share = prof / total
share_mean = prof_mean / prof_mean.sum()

data_start = df.datetime.min()
data_end = df.datetime.max()
full_start = pd.Timestamp(full_days.min()).date()
full_end = pd.Timestamp(full_days.max()).date()
n_sessions = len(bar_counts)
n_full = len(full_days)


def clock(s):
    m = (18 * 60 + s * 5) % 1440
    return f"{m // 60:02d}:{m % 60:02d}"


def hhmm(mins):
    return f"{mins // 60:02d}:{mins % 60:02d}"


def rth(s):
    m = (18 * 60 + s * 5) % 1440
    return 570 <= m < 960


RTH_SLOTS = [s for s in range(SLOTS) if rth(s)]
NIGHT_SLOTS = [s for s in range(SLOTS) if not rth(s)]
rth_share = share[RTH_SLOTS].sum()
night_share = share[NIGHT_SLOTS].sum()


# ----------------------------------------------------------------- IST helpers
def _ist_parts(hhmm_s, date=REF_DATE):
    """ET clock time -> IST clock label, via UTC + tzdata (default: EST reference date)."""
    h, m = (int(x) for x in hhmm_s.split(":"))
    ts = pd.Timestamp(date) + pd.Timedelta(hours=h, minutes=m)
    utc = ts.tz_localize(ET).tz_convert("UTC")
    ist = utc.tz_convert(IST)
    plus = ist.date() > utc.tz_convert(ET).date()
    return f"{ist:%H:%M}", plus


def ist_of(hhmm_s, date=REF_DATE):
    s, plus = _ist_parts(hhmm_s, date)
    return s + ("+1" if plus else "")


def span_ist_d(span, date):
    """IST equivalent of an ET clock span, treating it as forward time from its start on `date`."""
    a, b = span.split("\u2013")
    ha, ma = (int(x) for x in a.split(":"))
    hb, mb = (int(x) for x in b.split(":"))
    ts_a = pd.Timestamp(date) + pd.Timedelta(hours=ha, minutes=ma)
    length = ((hb * 60 + mb) - (ha * 60 + ma)) % 1440 or 1440
    ts_b = ts_a + pd.Timedelta(minutes=length)
    ist_a = ts_a.tz_localize(ET).tz_convert("UTC").tz_convert(IST)
    ist_b = ts_b.tz_localize(ET).tz_convert("UTC").tz_convert(IST)
    plus = ist_b.date() > ts_a.date()
    return f"{ist_a:%H:%M}\u2013{ist_b:%H:%M}" + ("+1" if plus else "")


def span_ist(span):
    return span_ist_d(span, REF_DATE) + " IST"


def span_ist_on(span, date):
    return span_ist_d(span, date) + " IST"


def etist(hhmm_s):
    return f"{hhmm_s} ET / {ist_of(hhmm_s)} IST"


def etist_span(a, b):
    return f"{a}\u2013{b} ET / {span_ist(f'{a}\u2013{b}')}"


def etist_instant(ts):
    """Actual ET/IST clock of a real UTC instant (no reference-day mapping)."""
    e, i = ts.tz_convert(ET), ts.tz_convert(IST)
    plus = "+1" if i.date() > e.date() else ""
    return f"{e:%H:%M} ET / {i:%H:%M}{plus} IST"


def et_ist_gap(date):
    ts = pd.Timestamp(date) + pd.Timedelta(hours=12)
    et_off = ts.tz_localize(ET).utcoffset()
    ist_off = ts.tz_localize(ET).tz_convert(IST).utcoffset()
    secs = int((ist_off - et_off).total_seconds())
    return f"{secs // 3600}h{secs % 3600 // 60:02d}m"


n_edt = int((full_days < pd.Timestamp("2026-11-02")).sum())
n_est = n_full - n_edt
GAP_EST, GAP_EDT = et_ist_gap("2026-12-17"), et_ist_gap("2026-10-15")


# ----------------------------------------------------------------- windows
def span_of(s, length_slots):
    """Clock span of a window; end = last bar start + 5 min (never runs into the halt)."""
    last = (s + length_slots - 1) % SLOTS
    end_min = ((18 * 60 + last * 5) % 1440 + 5) % 1440
    return f"{clock(s)}\u2013{hhmm(end_min)}"


def greedy_windows(weights, length_slots, k=3, allowed=None):
    vals = weights.values.astype(float).copy()
    if allowed is not None:
        mask = np.zeros(SLOTS, dtype=bool)
        mask[allowed] = True
        vals = np.where(mask, vals, 0.0)
    ext = np.concatenate([vals, vals])
    csum = np.concatenate([[0.0], np.cumsum(ext)])
    sums = np.array([csum[s + length_slots] - csum[s] for s in range(SLOTS)])
    picked = []
    for s in np.argsort(sums)[::-1]:
        if all(min((s - ps) % SLOTS, (ps - s) % SLOTS) >= length_slots for ps, _, _ in picked):
            picked.append((int(s), float(sums[s]), span_of(s, length_slots)))
        if len(picked) >= k:
            break
    return picked


def concentration(target, weights=None):
    w = share if weights is None else weights
    clock_arr = np.zeros(288)
    for s in range(SLOTS):
        clock_arr[((18 * 60 + s * 5) % 1440) // 5] = w[s]
    tot = clock_arr.sum()
    best = None
    for st in range(288):
        sm = 0.0
        for length in range(1, 289):
            sm += clock_arr[(st + length - 1) % 288]
            if sm >= target * tot:
                if best is None or length < best[0] or (length == best[0] and sm > best[1]):
                    best = (length, sm, st)
                break
    length, sm, st = best
    m0 = st * 5
    m1 = (st + length) * 5 % 1440
    return f"{hhmm(m0)}\u2013{hhmm(m1)}", length * 5, sm / tot


# quietest 60m windows that do not cross the halt
roll60 = np.array([sum(share[(i + k) % SLOTS] for k in range(12)) for i in range(SLOTS)])


def crosses_halt(i):
    cs = [(18 * 60 + ((i + k) % SLOTS) * 5) % 1440 for k in range(12)]
    return any((cs[k + 1] - cs[k]) % 1440 != 5 for k in range(11))


quiet_pick = []
for i in sorted((i for i in range(SLOTS) if not crosses_halt(i)), key=lambda i: roll60[i]):
    if all(min((i - ps) % SLOTS, (ps - i) % SLOTS) >= 12 for ps, _ in quiet_pick):
        quiet_pick.append((i, float(roll60[i])))
    if len(quiet_pick) >= 6:
        break

cum = np.cumsum(share.values)
CROSS = {}
for q in (0.25, 0.5, 0.8, 0.9):
    i = int(np.searchsorted(cum, q))
    CROSS[q] = clock(i)

# weekday split (n per weekday)
wk = sub.groupby("sdate").Volume.sum().reset_index()
wk["wd"] = pd.to_datetime(wk.sdate).dt.day_name().str[:3]
rth_vol = sub[sub.slot.map(rth)].groupby(sub.sdate).Volume.sum()
wk["rthshare"] = wk.sdate.map(rth_vol) / wk.Volume
WD_ORDER = ["Mon", "Tue", "Wed", "Thu", "Fri"]
wd_stats = (wk.groupby("wd").agg(n=("Volume", "size"), med=("Volume", "median"), rth=("rthshare", "median"))
            .reindex(WD_ORDER).dropna(how="all"))

top30 = greedy_windows(share, 6)
top60 = greedy_windows(share, 12)
top30_mean = greedy_windows(share_mean, 6)
conc50 = concentration(0.50)
conc80 = concentration(0.80)

excluded = bar_counts[bar_counts < FULL_MIN_BARS]

# ----------------------------------------------------------------- named sessions
SESSIONS = [
    ("Asia / overnight", 18 * 60, 3 * 60, "#a78bfa"),
    ("London / Europe", 3 * 60, 9 * 60 + 30, "#4dd4ac"),
    ("NY RTH", 9 * 60 + 30, 16 * 60, "#4ea1ff"),
    ("Post-RTH evening", 16 * 60, 18 * 60, "#f2a45c"),
]


def in_window(m, a, b):
    return a <= m < b if a < b else (m >= a or m < b)


def slot_in_session(s, a, b):
    return in_window((18 * 60 + s * 5) % 1440, a, b)


day_vol = sub.groupby("sdate").Volume.sum().reindex(full_days)
sess_stats = []
for name, a, b, col in SESSIONS:
    sl = [s for s in range(SLOTS) if slot_in_session(s, a, b)]
    v = sub[sub.slot.isin(sl)].groupby("sdate").Volume.sum().reindex(full_days, fill_value=0)
    vmed = sub[sub.slot.isin(sl)].groupby("slot").Volume.median().reindex(range(SLOTS), fill_value=0)
    vmed = vmed.where(np.isin(range(SLOTS), sl), 0.0)
    shape = vmed / vmed.max() if vmed.max() > 0 else vmed
    span = f"{hhmm(a)}\u2013{hhmm(b)}"
    sess_stats.append({
        "name": name, "a": a, "b": b, "col": col, "n": len(sl),
        "share": float(share[sl].sum()), "med": float(v.median()),
        "ist_est": span_ist_d(span, REG_EST_DATE), "ist_edt": span_ist_d(span, REG_EDT_DATE),
        "shape": shape.values,
    })
sess_share_sum = sum(r["share"] for r in sess_stats)

# ----------------------------------------------------------------- non-NY analysis
nn_mask = np.array([not rth(s) for s in range(SLOTS)])
nshare = share * nn_mask
nshare = nshare / nshare.sum()  # renormalised within the non-NY 35.6%
top30_nn = greedy_windows(nshare, 6)
conc50_nn = concentration(0.50, nshare)
conc80_nn = concentration(0.80, nshare)

vals = share.values
sums30 = np.array([vals[np.arange(i, i + 6) % SLOTS].sum() for i in range(SLOTS)])
nn_starts = [i for i in range(SLOTS) if all(not rth((i + k) % SLOTS) for k in range(6))]
ranked_nn = []
for i in sorted(nn_starts, key=lambda i: -sums30[i]):
    if all(min((i - ps) % SLOTS, (ps - i) % SLOTS) >= 6 for ps, _ in ranked_nn):
        ranked_nn.append((i, float(sums30[i])))
nn_liquid = [x for x in ranked_nn if x[1] >= 0.01]

cum_nn = np.cumsum(nshare.values)
CROSS_NN = {}
for q in (0.5, 0.8):
    CROSS_NN[q] = clock(int(np.searchsorted(cum_nn, q)))

top_nn_buckets = nshare.sort_values(ascending=False).head(30)

# per-bucket dispersion across sessions (share of session)
bars = sub.pivot_table(index="sdate", columns="slot", values="Volume", aggfunc="sum").reindex(columns=range(SLOTS))
bars_sh = bars.div(day_vol, axis=0)
q25, q50, q75 = (bars_sh.quantile(q) for q in (0.25, 0.5, 0.75))

# per-weekday 5m profiles for the small multiples
wd_prof = {}
for wd in wd_stats.index:
    days = wk[wk.wd == wd].sdate
    g = sub[sub.sdate.isin(days)]
    v = g.groupby("slot").Volume.median().reindex(range(SLOTS), fill_value=0)
    wd_prof[wd] = v / v.sum()

# ----------------------------------------------------------------- matrix
B30 = 48
sub30 = sub.copy()
sub30["b30"] = sub30.slot // 6  # 0..45 over the 23 trading hours
tot_sess = sub30.groupby("sdate").Volume.sum()
vol30 = (sub30.groupby(["sdate", "b30"]).Volume.sum().unstack(fill_value=0)
         .reindex(columns=range(46), fill_value=0))
shares30 = vol30.div(tot_sess, axis=0).reindex(columns=range(B30), fill_value=0.0)
sess_wd = pd.Series(pd.to_datetime(shares30.index).day_name().str[:3], index=shares30.index)
matrix_rows = [(wd, int((sess_wd == wd).sum()), shares30[sess_wd == wd].median().values) for wd in WD_ORDER]
matrix_rows.append(("All", len(shares30), shares30.median().values))
mat_vmax = max(v.max() for _, _, v in matrix_rows)
all_cells = np.concatenate([v for _, _, v in matrix_rows])
order = np.argsort(np.argsort(all_cells))
rank_pct = (order / (len(all_cells) - 1)).reshape(len(matrix_rows), B30)

# ----------------------------------------------------------------- DST regimes
sess_edt = full_days[full_days < pd.Timestamp("2026-11-02")]
sess_est = full_days[full_days >= pd.Timestamp("2026-11-02")]


def regime_profile(days):
    g = sub[sub.sdate.isin(days)]
    v = g.groupby("slot").Volume.median().reindex(range(SLOTS), fill_value=0)
    return v, v / v.sum()


prof_est, sh_est = regime_profile(sess_est)
prof_edt, sh_edt = regime_profile(sess_edt)


def et_utc_offset_min(date):
    ts = pd.Timestamp(date) + pd.Timedelta(hours=12)
    return int(-ts.tz_localize(ET).utcoffset().total_seconds() // 60)


def clock_arr(sh, offset_min):
    a = np.zeros(288)
    for s in range(SLOTS):
        etm = (18 * 60 + s * 5) % 1440
        a[((etm + offset_min) % 1440) // 5] += sh[s]
    return a


a_et_est, a_et_edt = clock_arr(sh_est, 0), clock_arr(sh_edt, 0)
a_utc_est = clock_arr(sh_est, et_utc_offset_min(REG_EST_DATE))
a_utc_edt = clock_arr(sh_edt, et_utc_offset_min(REG_EDT_DATE))


def tvd(a, b):
    return float(0.5 * np.abs(a - b).sum())


def pcorr(a, b):
    return float(np.corrcoef(a, b)[0, 1])


dst_et = {"tvd": tvd(a_et_est, a_et_edt), "r": pcorr(a_et_est, a_et_edt)}
dst_utc = {"tvd": tvd(a_utc_est, a_utc_edt), "r": pcorr(a_utc_est, a_utc_edt)}
reg_peak = int(sh_est.idxmax())
w60_est, w60_est_v = max(((span_of(i, 12), sum(sh_est[(i + k) % SLOTS] for k in range(12))) for i in range(SLOTS)), key=lambda t: t[1])
w60_edt, w60_edt_v = max(((span_of(i, 12), sum(sh_edt[(i + k) % SLOTS] for k in range(12))) for i in range(SLOTS)), key=lambda t: t[1])
reg_med_est, reg_med_edt = prof_est.sum(), prof_edt.sum()

# ----------------------------------------------------------------- svg
BG, PANEL, GRID = "#0b0e14", "#111722", "#24303f"
TXT, MUTED, DIM = "#dbe3ee", "#8b97a8", "#66727f"
BLUE, PURPLE, ORANGE, GREEN = "#4ea1ff", "#a78bfa", "#f2a45c", "#4dd4ac"
RAMP = ["#0d1520", "#123a5c", "#1f6f9e", "#2a9d8f", "#a8c94a", "#f2e34c"]
SVG_H = {}  # figure heights, for the SVG-share summary


def ramp_color(t):
    t = min(max(t, 0.0), 1.0) * (len(RAMP) - 1)
    i = int(t)
    f = t - i
    if i >= len(RAMP) - 1:
        return RAMP[-1]
    c0 = [int(RAMP[i][j:j + 2], 16) for j in (1, 3, 5)]
    c1 = [int(RAMP[i + 1][j:j + 2], 16) for j in (1, 3, 5)]
    return "#" + "".join(f"{round(a + (b - a) * f):02x}" for a, b in zip(c0, c1))


def nice_max(v):
    for step in (0.001, 0.002, 0.0025, 0.005, 0.01, 0.02, 0.025, 0.05):
        if 4 * step >= v:
            return step * 4, step
    return v, v / 4


def axis_pair(x, y, hh, primary="et"):
    """Two-line axis tick: ET hour hh and its IST equivalent (IST derived from UTC)."""
    ist = ist_of(hh)
    if primary == "et":
        l1, l2 = hh, f"{ist} IST"
    else:
        l1, l2 = ist, f"{hh} ET"
    return (f'<text x="{x:.1f}" y="{y}" text-anchor="middle" font-size="11" fill="{MUTED}">{l1}</text>'
            f'<text x="{x:.1f}" y="{y + 13}" text-anchor="middle" font-size="9" fill="{DIM}">{l2}</text>')


def profile_svg(slots_, weights, primary="et", width=1120, height=350, band=True, caption=None):
    ml, mr, mt, mb = 58, 16, 18, 54
    pw, ph = width - ml - mr, height - mt - mb
    vmax, step = nice_max(max(weights.max(), 1e-12) * 1.04)
    dec = 0 if step >= 0.01 else (1 if step >= 0.001 else 2)
    if caption is None:
        caption = "time of day \u2014 " + ("ET (top) / IST (bottom)" if primary == "et" else "IST (top) / ET (bottom)")
    n = len(slots_)
    bw = pw / n
    parts = [f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {width} {height}" role="img" width="100%">',
             f'<rect width="{width}" height="{height}" fill="{BG}"/>']
    if band:
        x0 = ml + slots_.index(186) * bw
        x1 = ml + (slots_.index(263) + 1) * bw
        parts.append(f'<rect x="{x0:.1f}" y="{mt}" width="{x1 - x0:.1f}" height="{ph}" fill="#14202b"/>')
    for g in range(5):
        y = mt + ph - ph * g / 4
        lab = step * g
        lab_s = f"{lab * 100:.{dec}f}%"
        parts.append(f'<line x1="{ml}" y1="{y:.1f}" x2="{width - mr}" y2="{y:.1f}" stroke="{GRID}" stroke-width="1"/>')
        parts.append(f'<text x="{ml - 8}" y="{y + 4:.1f}" text-anchor="end" font-size="11" fill="{MUTED}">{lab_s}</text>')
    for i, s in enumerate(slots_):
        v = weights[i]
        if v <= 0:
            continue
        h = v / vmax * ph
        x = ml + i * bw
        color = BLUE if rth(s) else PURPLE
        parts.append(f'<rect x="{x:.1f}" y="{mt + ph - h:.1f}" width="{max(bw - 0.6, 0.6):.1f}" height="{h:.1f}" fill="{color}"/>')
    for h in [18, 20, 22, 0, 2, 4, 6, 8, 10, 12, 14, 16]:
        s = ((h * 60 - 18 * 60) % 1440) // 5
        if s in slots_:
            x = ml + slots_.index(s) * bw + bw / 2
            parts.append(f'<line x1="{x:.1f}" y1="{mt + ph}" x2="{x:.1f}" y2="{mt + ph + 4}" stroke="{MUTED}"/>')
            parts.append(axis_pair(x, mt + ph + 18, f"{h:02d}:00", primary))
    parts.append(f'<text x="{width - mr}" y="{height - 6}" text-anchor="end" font-size="10" fill="{MUTED}">{caption}</text>')
    parts.append("</svg>")
    return "".join(parts)


def weekday_multiples_svg(width=1120):
    ml, mr, mt, mb = 58, 16, 14, 54
    row_h = 76
    wds = list(wd_stats.index)
    height = mt + len(wds) * row_h + mb
    pw = width - ml - mr
    bw = pw / SLOTS
    vmax, step = nice_max(max(p.max() for p in wd_prof.values()) * 1.05)
    parts = [f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {width} {height}" role="img" width="100%">',
             f'<rect width="{width}" height="{height}" fill="{BG}"/>']
    # shared RTH band
    x0, x1 = ml + 186 * bw, ml + 264 * bw
    parts.append(f'<rect x="{x0:.1f}" y="{mt}" width="{x1 - x0:.1f}" height="{len(wds) * row_h}" fill="#14202b"/>')
    for r, wd in enumerate(wds):
        base = mt + (r + 1) * row_h - 20
        p = wd_prof[wd]
        n = int(wd_stats.loc[wd, "n"])
        for i in range(SLOTS):
            h = p[i] / vmax * (row_h - 30)
            x = ml + i * bw
            parts.append(f'<rect x="{x:.1f}" y="{base - h:.1f}" width="{max(bw - 0.6, 0.6):.1f}" height="{h:.1f}" fill="{BLUE if rth(i) else PURPLE}" opacity="0.9"/>')
        parts.append(f'<text x="{ml - 8}" y="{base - 8:.1f}" text-anchor="end" font-size="11" fill="{TXT}">{wd} <tspan font-size="10" fill="{MUTED}">n={n}</tspan></text>')
        parts.append(f'<line x1="{ml}" y1="{base}" x2="{width - mr}" y2="{base}" stroke="{GRID}"/>')
    for h in [18, 20, 22, 0, 2, 4, 6, 8, 10, 12, 14, 16]:
        s = ((h * 60 - 18 * 60) % 1440) // 5
        x = ml + s * bw + bw / 2
        parts.append(f'<line x1="{x:.1f}" y1="{mt + len(wds) * row_h}" x2="{x:.1f}" y2="{mt + len(wds) * row_h + 4}" stroke="{MUTED}"/>')
        parts.append(axis_pair(x, mt + len(wds) * row_h + 18, f"{h:02d}:00"))
    parts.append(f'<text x="{width - mr}" y="{height - 6}" text-anchor="end" font-size="10" fill="{MUTED}">median 5m share per weekday \u00b7 y-scale shared across rows \u00b7 time of day ET / IST</text>')
    parts.append("</svg>")
    return "".join(parts)


def dispersion_svg(width=1120, height=320):
    ml, mr, mt, mb = 58, 16, 18, 54
    pw, ph = width - ml - mr, height - mt - mb
    vmax, step = nice_max(float(q75.max()) * 1.05)
    bw = pw / SLOTS
    parts = [f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {width} {height}" role="img" width="100%">',
             f'<rect width="{width}" height="{height}" fill="{BG}"/>',
             f'<rect x="{ml + 186 * bw:.1f}" y="{mt}" width="{78 * bw:.1f}" height="{ph}" fill="#14202b"/>']
    for g in range(5):
        y = mt + ph - ph * g / 4
        lab = step * g
        lab_s = f"{lab * 100:.2f}%" if lab < 0.01 else f"{lab * 100:.1f}%"
        parts.append(f'<line x1="{ml}" y1="{y:.1f}" x2="{width - mr}" y2="{y:.1f}" stroke="{GRID}"/>')
        parts.append(f'<text x="{ml - 8}" y="{y + 4:.1f}" text-anchor="end" font-size="11" fill="{MUTED}">{lab_s}</text>')
    for i in range(SLOTS):
        x = ml + i * bw + bw / 2
        y25 = mt + ph - q25[i] / vmax * ph
        y75 = mt + ph - q75[i] / vmax * ph
        y50 = mt + ph - q50[i] / vmax * ph
        col = BLUE if rth(i) else PURPLE
        parts.append(f'<line x1="{x:.1f}" y1="{y25:.1f}" x2="{x:.1f}" y2="{y75:.1f}" stroke="{col}" stroke-width="1.1" opacity="0.55"/>')
        parts.append(f'<circle cx="{x:.1f}" cy="{y50:.1f}" r="1.1" fill="{col}"/>')
    for h in [18, 20, 22, 0, 2, 4, 6, 8, 10, 12, 14, 16]:
        s = ((h * 60 - 18 * 60) % 1440) // 5
        x = ml + s * bw + bw / 2
        parts.append(f'<line x1="{x:.1f}" y1="{mt + ph}" x2="{x:.1f}" y2="{mt + ph + 4}" stroke="{MUTED}"/>')
        parts.append(axis_pair(x, mt + ph + 18, f"{h:02d}:00"))
    parts.append(f'<text x="{width - mr}" y="{height - 6}" text-anchor="end" font-size="10" fill="{MUTED}">IQR whisker + median dot per 5m bucket across {n_full} sessions</text>')
    parts.append("</svg>")
    return "".join(parts)


def session_panel_svg(width=1120, height=450):
    ml, mr = 58, 16
    pw = width - ml - mr
    bar_x, bar_max = 170, 620
    parts = [f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {width} {height}" role="img" width="100%">',
             f'<rect width="{width}" height="{height}" fill="{BG}"/>']
    for k, r in enumerate(sess_stats):
        y = 16 + k * 26
        parts.append(f'<text x="0" y="{y + 12}" font-size="11" fill="{TXT}">{r["name"]}</text>')
        parts.append(f'<rect x="{bar_x}" y="{y}" width="{r["share"] * bar_max:.1f}" height="16" fill="{r["col"]}" opacity="0.85"/>')
        parts.append(f'<text x="{bar_x + r["share"] * bar_max + 8:.1f}" y="{y + 12}" font-size="11" fill="{MUTED}">{r["share"] * 100:.1f}% \u00b7 {r["med"] / 1e6:.2f}M/day</text>')
    top = 150
    ph = height - top - 60
    bw = pw / SLOTS
    vmax = max(r["shape"].max() for r in sess_stats) * 1.05
    for g in range(3):
        y = top + ph - ph * g / 2
        parts.append(f'<line x1="{ml}" y1="{y:.1f}" x2="{width - mr}" y2="{y:.1f}" stroke="{GRID}"/>')
        parts.append(f'<text x="{ml - 8}" y="{y + 4:.1f}" text-anchor="end" font-size="10" fill="{MUTED}">{(1.0 * g / 2):.0%}</text>')
    for r in sess_stats:
        d = ""
        on = False
        for i in range(SLOTS):
            if r["shape"][i] > 0:
                x = ml + i * bw + bw / 2
                y = top + ph - r["shape"][i] / vmax * ph
                d += ("M" if not on else "L") + f"{x:.1f},{y:.1f} "
                on = True
            else:
                on = False
        parts.append(f'<path d="{d}" fill="none" stroke="{r["col"]}" stroke-width="1.6"/>')
    for h in [18, 20, 22, 0, 2, 4, 6, 8, 10, 12, 14, 16]:
        s = ((h * 60 - 18 * 60) % 1440) // 5
        x = ml + s * bw + bw / 2
        parts.append(f'<line x1="{x:.1f}" y1="{top + ph}" x2="{x:.1f}" y2="{top + ph + 4}" stroke="{MUTED}"/>')
        parts.append(axis_pair(x, top + ph + 18, f"{h:02d}:00"))
    parts.append(f'<text x="{mr}" y="{top - 8}" font-size="10" fill="{DIM}">profile of each session, normalised to its own peak (shape only)</text>')
    parts.append("</svg>")
    return "".join(parts)


def hbar_log_svg(items, width=1120, row_h=18):
    """items: list of (et_label, ist_label, value) sorted descending; log x-axis."""
    ml, mr, mt, mb = 8, 70, 30, 40
    label_w = 190
    x0 = ml + label_w
    pw = width - x0 - mr
    height = mt + len(items) * row_h + mb
    vals = np.array([v for _, _, v in items])
    vmin, vmax = vals.min() * 0.9, vals.max() * 1.1
    lmin, lmax = np.log10(vmin), np.log10(vmax)

    def xpos(v):
        return x0 + (np.log10(v) - lmin) / (lmax - lmin) * pw

    parts = [f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {width} {height}" role="img" width="100%">',
             f'<rect width="{width}" height="{height}" fill="{BG}"/>']
    raw = (vmax - vmin) / 5
    mag = 10 ** np.floor(np.log10(raw))
    tstep = next(m * mag for m in (1, 2, 2.5, 5, 10) if m * mag >= raw)
    ticks = np.arange(np.ceil(vmin / tstep) * tstep, vmax, tstep)
    for t in ticks:
        x = xpos(t)
        parts.append(f'<line x1="{x:.1f}" y1="{mt - 6}" x2="{x:.1f}" y2="{mt + len(items) * row_h}" stroke="{GRID}"/>')
        parts.append(f'<text x="{x:.1f}" y="{mt + len(items) * row_h + 16}" text-anchor="middle" font-size="10" fill="{MUTED}">{t / 1000:g}k</text>')
    parts.append(f'<text x="{x0 + pw}" y="{mt + len(items) * row_h + 32}" text-anchor="end" font-size="10" fill="{DIM}">median contracts per 5m bucket (log scale)</text>')
    for k, (et_lab, ist_lab, v) in enumerate(items):
        y = mt + k * row_h
        parts.append(f'<text x="{ml}" y="{y + 12}" font-size="9.5" fill="{MUTED}">{et_lab} ET \u00b7 {ist_lab} IST</text>')
        parts.append(f'<rect x="{x0}" y="{y + 2}" width="{xpos(v) - x0:.1f}" height="{row_h - 5}" fill="{PURPLE}"/>')
        parts.append(f'<text x="{xpos(v) + 4:.1f}" y="{y + 12}" font-size="9" fill="{MUTED}">{v / 1000:.1f}k</text>')
    parts.append("</svg>")
    return "".join(parts)


def cumulative_svg(weights, primary="et", width=1120, height=330):
    c = np.cumsum(weights.values)
    ml, mr, mt, mb = 58, 54, 18, 54
    pw, ph = width - ml - mr, height - mt - mb
    pts = [(ml + i / (SLOTS - 1) * pw, mt + ph - c[i] * ph) for i in range(SLOTS)]
    path = "M" + " L".join(f"{x:.1f},{y:.1f}" for x, y in pts)
    area = path + f" L{ml + pw:.1f},{mt + ph} L{ml},{mt + ph} Z"
    parts = [f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {width} {height}" role="img" width="100%">',
             f'<rect width="{width}" height="{height}" fill="{BG}"/>']
    for q in (0, 0.25, 0.5, 0.75, 1.0):
        y = mt + ph - q * ph
        parts.append(f'<line x1="{ml}" y1="{y:.1f}" x2="{ml + pw}" y2="{y:.1f}" stroke="{GRID}"/>')
        parts.append(f'<text x="{ml - 8}" y="{y + 4:.1f}" text-anchor="end" font-size="11" fill="{MUTED}">{q * 100:.0f}%</text>')
    parts.append(f'<path d="{area}" fill="{GREEN}" opacity="0.12"/>')
    parts.append(f'<path d="{path}" fill="none" stroke="{GREEN}" stroke-width="1.8"/>')
    for q in (0.5, 0.8):
        i = int(np.searchsorted(c, q))
        x, y = pts[i]
        parts.append(f'<line x1="{ml}" y1="{y:.1f}" x2="{x:.1f}" y2="{y:.1f}" stroke="{ORANGE}" stroke-dasharray="4 3" stroke-width="1"/>')
        parts.append(f'<circle cx="{x:.1f}" cy="{y:.1f}" r="3" fill="{ORANGE}"/>')
        lab = ist_of(clock(i)) if primary == "ist" else f"{clock(i)} ET"
        parts.append(f'<text x="{x + 6:.1f}" y="{y - 6:.1f}" font-size="11" fill="{ORANGE}">{q * 100:.0f}% by {lab}{" IST" if primary == "ist" else ""}</text>')
    for h in (18, 21, 0, 3, 6, 9, 12, 15):
        s = ((h * 60 - 18 * 60) % 1440) // 5
        x = ml + s / (SLOTS - 1) * pw
        parts.append(f'<line x1="{x:.1f}" y1="{mt + ph}" x2="{x:.1f}" y2="{mt + ph + 4}" stroke="{MUTED}"/>')
        parts.append(axis_pair(x, mt + ph + 18, f"{h:02d}:00", primary))
    parts.append("</svg>")
    return "".join(parts)


def matrix_svg(rows, cols, vmax, legend_label, rank_mode=False, rth_lines=True, width=1120, rowh=34):
    ml, mr, mt = 78, 16, 52
    nrow = len(rows)
    ph = nrow * rowh
    height = mt + ph + 78
    cw = (width - ml - mr) / len(cols)
    parts = [f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {width} {height}" role="img" width="100%">',
             f'<rect width="{width}" height="{height}" fill="{BG}"/>']
    for j, ci in enumerate(cols):
        m = (18 * 60 + ci * 30) % 1440
        if m % 120 == 0:
            x = ml + j * cw + cw / 2
            parts.append(f'<line x1="{x:.1f}" y1="{mt - 4}" x2="{x:.1f}" y2="{mt}" stroke="{MUTED}"/>')
            parts.append(f'<text x="{x:.1f}" y="{mt - 30}" text-anchor="middle" font-size="10" fill="{MUTED}">{hhmm(m)}</text>')
            parts.append(f'<text x="{x:.1f}" y="{mt - 17}" text-anchor="middle" font-size="8.5" fill="{DIM}">{ist_of(hhmm(m))}</text>')
    parts.append(f'<text x="{ml}" y="{mt - 40}" font-size="10" fill="{DIM}">column labels: ET (top) / IST (bottom)</text>')
    for r, (wd, n, vals_) in enumerate(rows):
        y = mt + r * rowh
        parts.append(f'<text x="{ml - 8}" y="{y + rowh / 2 + 4:.1f}" text-anchor="end" font-size="11" fill="{TXT}">{wd} <tspan font-size="10" fill="{MUTED}">n={n}</tspan></text>')
        for j, ci in enumerate(cols):
            v = vals_[ci]
            x = ml + j * cw
            a = hhmm((18 * 60 + ci * 30) % 1440)
            b = hhmm((18 * 60 + ci * 30 + 30) % 1440)
            span = f"{a}\u2013{b}"
            t = rank_pct[r, ci] if rank_mode else v / vmax
            extra = f" (rank {rank_pct[r, ci] * 100:.0f})" if rank_mode else ""
            parts.append(
                f'<rect x="{x:.1f}" y="{y}" width="{cw - 0.5:.1f}" height="{rowh - 0.5}" fill="{ramp_color(t)}" stroke="#0b0e14" stroke-width="0.5">'
                f'<title>{wd} {span} ET / {span_ist(span)}: {v * 100:.2f}%{extra}</title></rect>')
        if r == nrow - 2:
            parts.append(f'<line x1="{ml}" y1="{y + rowh}" x2="{width - mr}" y2="{y + rowh}" stroke="{GRID}"/>')
    if rth_lines:
        for bx in (31, 44):
            x = ml + cols.index(bx) * cw
            parts.append(f'<line x1="{x:.1f}" y1="{mt}" x2="{x:.1f}" y2="{mt + ph}" stroke="{ORANGE}" stroke-dasharray="3 3" stroke-width="1"/>')
    ly = mt + ph + 26
    lx = ml
    nsw = 30
    sw = 12
    for i in range(nsw):
        t = i / (nsw - 1)
        parts.append(f'<rect x="{lx + i * sw}" y="{ly}" width="{sw}" height="10" fill="{ramp_color(t)}"/>')
    labels = ["0", "25", "50", "75", "100"] if rank_mode else [f"{vmax * q * 100:.2f}%" for q in (0, 0.25, 0.5, 0.75, 1.0)]
    for q, lab in zip((0, 0.25, 0.5, 0.75, 1.0), labels):
        x = lx + q * (nsw - 1) * sw + sw / 2
        parts.append(f'<text x="{x:.1f}" y="{ly + 24}" text-anchor="middle" font-size="10" fill="{MUTED}">{lab}</text>')
    parts.append(f'<text x="{lx + nsw * sw + 18}" y="{ly + 9}" font-size="10" fill="{MUTED}">{legend_label}</text>')
    parts.append("</svg>")
    return "".join(parts)


def align_svg(a_est, a_edt, start_hour, mode, width=1120, height=300):
    """Two-regime profile lines on a 24h clock: mode 'et' or 'utc'."""
    ml, mr, mt, mb = 58, 16, 18, 54
    pw, ph = width - ml - mr, height - mt - mb
    order = [((start_hour * 60 + i * 5) % 1440) // 5 for i in range(288)]
    ve, vd = a_est[order], a_edt[order]
    vmax, step = nice_max(max(ve.max(), vd.max()) * 1.08)

    def path(vals_):
        pts = [(ml + i / 287 * pw, mt + ph - vals_[i] / vmax * ph) for i in range(288)]
        return "M" + " L".join(f"{x:.1f},{y:.1f}" for x, y in pts)

    parts = [f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {width} {height}" role="img" width="100%">',
             f'<rect width="{width}" height="{height}" fill="{BG}"/>']
    if mode == "et":
        idx = [i for i in range(288) if 570 <= ((start_hour * 60 + i * 5) % 1440) < 960]
        x0, x1 = ml + min(idx) / 287 * pw, ml + (max(idx) + 1) / 287 * pw
        parts.append(f'<rect x="{x0:.1f}" y="{mt}" width="{x1 - x0:.1f}" height="{ph}" fill="#14202b"/>')
    for g in range(5):
        y = mt + ph - ph * g / 4
        lab = step * g
        lab_s = f"{lab * 100:.1f}%" if lab < 0.01 else f"{lab * 100:.0f}%"
        parts.append(f'<line x1="{ml}" y1="{y:.1f}" x2="{width - mr}" y2="{y:.1f}" stroke="{GRID}"/>')
        parts.append(f'<text x="{ml - 8}" y="{y + 4:.1f}" text-anchor="end" font-size="11" fill="{MUTED}">{lab_s}</text>')
    for h in range(0, 24, 2):
        minute = (start_hour * 60 + h * 60) % 1440
        i = h * 12
        x = ml + i / 287 * pw
        parts.append(f'<line x1="{x:.1f}" y1="{mt + ph}" x2="{x:.1f}" y2="{mt + ph + 4}" stroke="{MUTED}"/>')
        if mode == "et":
            et_lab = hhmm(minute)
            parts.append(f'<text x="{x:.1f}" y="{mt + ph + 18}" text-anchor="middle" font-size="11" fill="{MUTED}">{et_lab}</text>')
            parts.append(f'<text x="{x:.1f}" y="{mt + ph + 31}" text-anchor="middle" font-size="9" fill="{DIM}">{ist_of(et_lab)} IST</text>')
        else:
            utc_lab = hhmm(minute)
            ist_lab = hhmm((minute + 330) % 1440)
            parts.append(f'<text x="{x:.1f}" y="{mt + ph + 18}" text-anchor="middle" font-size="11" fill="{MUTED}">{utc_lab}</text>')
            parts.append(f'<text x="{x:.1f}" y="{mt + ph + 31}" text-anchor="middle" font-size="9" fill="{DIM}">{ist_lab} IST</text>')
    parts.append(f'<path d="{path(vd)}" fill="none" stroke="{ORANGE}" stroke-width="1.6"/>')
    parts.append(f'<path d="{path(ve)}" fill="none" stroke="{BLUE}" stroke-width="1.6"/>')
    parts.append(f'<text x="{width - mr}" y="{height - 6}" text-anchor="end" font-size="10" fill="{MUTED}">'
                 + ("time of day \u2014 ET (top) / IST (bottom)" if mode == "et" else "time of day \u2014 UTC (top) / IST (bottom)") + "</text>")
    parts.append("</svg>")
    return "".join(parts)


def quiet_svg(width=1120, height=300):
    ml, mr, mt = 8, 100, 26
    label_w = 330
    x0 = ml + label_w
    pw = width - x0 - mr
    row_h = 28
    height = mt + len(quiet_pick) * row_h + 44
    vmax = max(v for _, v in quiet_pick) * 1.05
    parts = [f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {width} {height}" role="img" width="100%">',
             f'<rect width="{width}" height="{height}" fill="{BG}"/>']
    for g in range(5):
        x = x0 + pw * g / 4
        parts.append(f'<line x1="{x:.1f}" y1="{mt - 6}" x2="{x:.1f}" y2="{mt + len(quiet_pick) * row_h}" stroke="{GRID}"/>')
        parts.append(f'<text x="{x:.1f}" y="{mt + len(quiet_pick) * row_h + 16}" text-anchor="middle" font-size="10" fill="{MUTED}">{vmax * g / 4 * 100:.2f}%</text>')
    parts.append(f'<text x="{x0 + pw}" y="{mt + len(quiet_pick) * row_h + 32}" text-anchor="end" font-size="10" fill="{DIM}">median share of the day in the 60 minutes</text>')
    for k, (i, v) in enumerate(quiet_pick):
        y = mt + k * row_h
        span = span_of(i, 12)
        parts.append(f'<text x="{ml}" y="{y + 13}" font-size="10" fill="{MUTED}">{span} ET \u00b7 {span_ist(span)}</text>')
        parts.append(f'<rect x="{x0}" y="{y + 3}" width="{v / vmax * pw:.1f}" height="{row_h - 8}" fill="{GREEN}" opacity="0.55"/>')
        parts.append(f'<text x="{x0 + v / vmax * pw + 6:.1f}" y="{y + 13}" font-size="9.5" fill="{MUTED}">{v * 100:.2f}%</text>')
    parts.append("</svg>")
    return "".join(parts)


# ----------------------------------------------------------------- figures
all_slots = list(range(SLOTS))
weekday_multiples = weekday_multiples_svg()
dispersion_chart = dispersion_svg()
session_panel = session_panel_svg()
nn_profile_chart = profile_svg(all_slots, nshare.values, primary="et")
nn_cum_chart = cumulative_svg(nshare, primary="ist")
top_nn_items = [(clock(s), ist_of(clock(s)), float(prof[s])) for s in top_nn_buckets.index]
hbar_chart = hbar_log_svg(top_nn_items)
mat_chart = matrix_svg(matrix_rows, list(range(B30)), mat_vmax,
                       "median share of the day \u00b7 dashed lines = NYSE RTH (" + etist_span("09:30", "16:00") + ")")
mat_rank_chart = matrix_svg(matrix_rows, list(range(B30)), 1.0,
                            "percentile rank across all cells (magnitude hidden, ordering kept)", rank_mode=True, rth_lines=True)
align_et_chart = align_svg(a_et_est, a_et_edt, 18, "et")
align_utc_chart = align_svg(a_utc_est, a_utc_edt, 0, "utc")
quiet_chart = quiet_svg()
profile_chart = profile_svg(all_slots, share.values, primary="ist")

# ----------------------------------------------------------------- html
def table(headers, rows, note=None):
    head = "".join(f"<th>{h}</th>" for h in headers)
    body = "".join("<tr>" + "".join(f"<td>{c}</td>" for c in r) + "</tr>" for r in rows)
    n = f'<p class="note">{note}</p>' if note else ""
    return f'<table><thead><tr>{head}</tr></thead><tbody>{body}</tbody></table>{n}'


def pct(x, d=1):
    return f"{x * 100:.{d}f}%"


html = f"""<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>MNQ volume by time of day \u2014 the non-NY hours</title>
<style>
  :root {{ color-scheme: dark; }}
  body {{ margin: 0; background: {BG}; color: {TXT}; font: 14px/1.5 -apple-system, "Segoe UI", Roboto, Helvetica, Arial, sans-serif; }}
  .wrap {{ max-width: 1180px; margin: 0 auto; padding: 22px 20px 8px; }}
  h1 {{ font-size: 25px; margin: 0 0 4px; }}
  h2 {{ font-size: 17px; margin: 16px 0 6px; border-bottom: 1px solid {GRID}; padding-bottom: 5px; }}
  p {{ margin: 6px 0; }}
  .sub, .note, .cap {{ color: {MUTED}; font-size: 12px; }}
  .cap {{ margin: 2px 0 2px; }}
  .chart {{ background: {PANEL}; border: 1px solid {GRID}; border-radius: 6px; padding: 6px; margin: 6px 0 2px; }}
  .warn {{ border-left: 3px solid {ORANGE}; background: {PANEL}; padding: 9px 13px; border-radius: 0 6px 6px 0; margin: 10px 0; font-size: 13px; }}
  .tz {{ border-left: 3px solid {BLUE}; background: {PANEL}; padding: 8px 13px; border-radius: 0 6px 6px 0; margin: 12px 0; font-size: 12.5px; }}
  code {{ background: #1a2432; padding: 1px 5px; border-radius: 4px; font-size: 12px; }}
  footer {{ margin-top: 22px; border-top: 1px solid {GRID}; padding-top: 8px; color: {MUTED}; font-size: 12px; }}
  footer li {{ margin: 3px 0; }}
  ul {{ padding-left: 20px; margin: 4px 0; }}
</style>
</head>
<body><div class="wrap">

<h1>MNQ volume by time of day \u2014 the non-NY hours</h1>
<p class="sub">5m MNQ \u00b7 {n_full} full CME sessions (of {n_sessions}) \u00b7 {full_start} \u2192 {full_end} \u00b7 median across sessions \u00b7 ET and IST on every axis \u00b7 generated 2026-12-23</p>

<div class="tz"><strong>Timezones.</strong> ET = America/New_York (DST: UTC\u22125 EST / UTC\u22124 EDT); IST = Asia/Kolkata (UTC+5:30, no DST), always derived from UTC via tzdata. ET\u2192IST gap {GAP_EST} (EST) / {GAP_EDT} (EDT). Sample crosses 2026-11-01; IST labels use the EST mapping unless noted. <code>+1</code> = next IST day.</div>

<h2>1. The full day</h2>
<div class="chart">{profile_chart}</div>
<p class="cap">Median 5m volume, 24h CME day from 18:00 ET (IST axis first). Band = NYSE RTH {etist_span('09:30', '16:00')}.</p>

<div class="chart">{weekday_multiples}</div>
<p class="cap">Same profile split by weekday (n in each row), shared y-scale.</p>

<div class="chart">{dispersion_chart}</div>
<p class="cap">Per-bucket dispersion across days: IQR whisker + median dot \u2014 only the open is wide.</p>

<h2>2. Named sessions</h2>
<div class="chart">{session_panel}</div>
<p class="cap">Share bars + each session's shape (normalised to its own peak). Asia = {pct(sess_stats[0]['share'])} \u00b7 London/Europe = {pct(sess_stats[1]['share'])} \u00b7 NY RTH = {pct(sess_stats[2]['share'])} (baseline) \u00b7 post-RTH = {pct(sess_stats[3]['share'])} of the day.</p>

<h2>3. Outside NY RTH</h2>
<div class="chart">{nn_profile_chart}</div>
<p class="cap">The {pct(night_share)} outside RTH renormalised to 100%; busiest 30m = {top30_nn[0][2]} ET / {span_ist_on(top30_nn[0][2], REG_EST_DATE)}.</p>

<div class="chart">{hbar_chart}</div>
<p class="cap">Top 30 non-NY 5m buckets by median contracts, log x-axis, ET \u00b7 IST.</p>

<div class="chart">{nn_cum_chart}</div>
<p class="cap">Cumulative non-NY share (IST axis): 50% by {ist_of(CROSS_NN[0.5])} IST, 80% by {ist_of(CROSS_NN[0.8])} IST.</p>

<div class="chart">{quiet_chart}</div>
<p class="cap">Six quietest disjoint 60m windows (windows crossing the 17:00\u201318:00 halt excluded).</p>

<h2>4. Weekday matrix</h2>
<div class="chart">{mat_chart}</div>
<p class="cap">Weekday \u00d7 30-min matrix, full day, median share \u2014 the NY open dominates.</p>
<div class="chart">{mat_rank_chart}</div>
<p class="cap">Same matrix, percentile-rank colour: ordering without magnitude.</p>

<h2>5. EST vs EDT</h2>
<div class="chart">{align_et_chart}</div>
<p class="cap">EST (n={n_est}) vs EDT (n={n_edt}) on one ET axis: TVD {pct(dst_et['tvd'])}, r = {dst_et['r']:.3f}. IST axis = EST mapping; EDT reads 1h earlier (19:00 vs 20:00 IST at 09:30).</p>
<div class="chart">{align_utc_chart}</div>
<p class="cap">Same data on UTC: EDT leads by 1h (TVD {pct(dst_utc['tvd'])}, r = {dst_utc['r']:.3f}) \u2014 the pattern follows ET; IST (no DST) sees the 1h shift.</p>

<div class="warn"><strong>MGC (Micro Gold): no local OHLCV data \u2014 no profile, matrix, session split or IST timing is shown, and nothing is fabricated.</strong> Only gold report output exists in the checkout (<code>TRENDLINE_FVG/GOLD/GC=F_trendline_fvg_report.html</code>, <code>GOLD_6AM_RANGE/GOLD_6AM_RANGE_report.html</code> \u2014 Dukascopy cache absent \u2014 <code>GOLD_ARB_STUDY.md</code>); no bars.</div>

<footer><ul>
  <li><strong>Data &amp; limits:</strong> <code>MNQ_W_PATTERN/data/MNQ_5m_UTC.csv</code>, {n_full} full sessions (of {n_sessions}), {full_start} \u2192 {full_end}. Full checkout search (reports/, experiments/data/, db/, historical_sector_cycles/): no longer MNQ/MGC history \u2014 1\u20132 years impossible with real data. Excluded: {', '.join(str(pd.Timestamp(d).date()) for d in excluded.index)}.</li>
  <li><strong>Method:</strong> CME day from 18:00 ET; median per 5m bucket; non-NY shares renormalised over the {pct(night_share)} outside RTH; matrix = weekday medians (rank = percentile across cells).</li>
  <li><strong>IST:</strong> from UTC via tzdata (UTC+5:30, no DST), EST reference day {REF_DATE.date()}; ET has DST, IST does not.</li>
</ul></footer>

</div></body></html>
"""

OUT.write_text(html)
print(f"wrote {OUT} ({len(html.encode()):,} bytes)")
print("sessions:", [(r["name"], round(r["share"] * 100, 1), r["ist_est"], r["ist_edt"]) for r in sess_stats], "sum", round(sess_share_sum * 100, 2))
print("non-NY top30:", [(w, span_ist_on(w, REG_EST_DATE), round(v * 100, 1)) for _, v, w in top30_nn])
print("non-NY conc50:", conc50_nn, "conc80:", conc80_nn)
print("liquid non-NY (>=1%) disjoint 30m windows:", len(nn_liquid))
print("DST ET:", dst_et, "UTC:", dst_utc)
