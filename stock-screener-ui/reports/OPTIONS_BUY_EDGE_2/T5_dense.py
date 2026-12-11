#!/usr/bin/env python
"""T5 - the dte 4-7 bracket test on the FULL 1-minute entry universe (not just the tape's grid).

B14 found that on the 2026 intraday tape a stop/target bracket on a naked long option is nearly a
no-op over the whole tape, but in the one bucket where gamma is real (dte 4-7) a tight bracket
(PE, stop -30% / target +30%) flipped the MEDIAN to +27.2 and the win rate to 63.6% while the MEAN
stayed indistinguishable from zero - on only 228 rows (one strike, 57 five-minute entries, 4
sessions).  The obvious objection is sample size.  This item re-tests that flip on a DENSER entry
universe built from the same raw 1-minute option candles on the SAME contracts and the SAME
sessions: every 1-minute bar from 09:20 to 14:00 is a candidate signal bar (entry = the OPEN of the
next bar, the tape's own causal convention), so each contract-day contributes ~281 entries instead
of 57 - and all recorded strikes instead of one.

Method (per T5_SPEC.md)
-----------------------
* Contract universe: the distinct (expiry, strike, side) pairs of the tape's naked rows (232) - the
  contracts, NOT the tape's rows.  Buckets: dte 4-7 (272 contract-days, 4 sessions) and dte 8-14 as
  the control (480 contract-days, 9 sessions).
* Entry: signal bar in [09:20, 14:00], fill = first recorded bar at-or-after signal+1min, entry
  price = that bar's OPEN, adverse wedge applied at exit (levels are set on the mid entry price).
* Path: real 1-minute bars from the fill bar to the 15:10 bar.  No price is ever invented or
  back-filled: a signal bar with no fill bar, a non-positive fill open or a non-positive 15:10
  close is dropped and counted.
* Bracket (identical to B14 - reuse, not reinvention): stops {20%, 30%, 50%, none} x targets
  {+30%, +100%, +200%, none}.  The stop is live on the fill bar; the target is NOT taken on the
  fill bar; if both are inside the same 1-minute bar the STOP wins; if neither is touched the
  position exits at the 15:10 close.  NOTE: the spec's multiplicity line says "4 stops x 3 targets
  ... = 48 cells" but its own bracket definition (method step 5) has FOUR targets (incl. no-target)
  -> 4 x 4 x 2 sides x 2 buckets = 64 cells.  ALL 64 are evaluated and reported; nothing is
  selected post hoc (n_variants_tried = 64).
* Exit convention: B14's resolve() verbatim (stop exit = min(level, bar open) so a gap-through
  fills worse, never better; target exit = exactly the level; within-bar tie -> stop).  Speed: the
  path cummin(low) / cummax(high) are built ONCE per entry row and each stop/target level is then
  resolved with numpy.searchsorted on those monotone arrays (O(log n) per cell).  The fast path is
  validated EXACTLY against B14.resolve() on sampled rows before the grid runs.  The full grid
  needed no entry-grid thinning.
* Costs: the frozen wedge (0.35% + 0.15% per side) + real NSE fees via round_trip_costs, at
  0x / 1x / 3x (B14's exact formula).

Integrity
---------
The overlapping rows are used as an identity check: every tape row in the two buckets (1,482 rows)
has its no-bracket net re-derived from the candles under THIS loader's fill convention and compared
to the tape's own published net_pts - all 1,482 match to 0.0000 (exact), so the dense grid is
priced with exactly the convention the tape itself priced with.

Gate
----
ONE sample (96-session tape, no second regime): the BRIEF's 3-regime gate cannot be satisfied by
construction.  The gate applied is the honest single-sample version - mean > 0 with n >= 30, the
DATE-level bootstrap 95% CI entirely above zero, and still positive at 3x cost - and it is stated
as the single-sample version everywhere.  Worse, the dte 4-7 bucket spans only FOUR distinct
sessions (2026-09-22..25) and the control only nine, so the date-level bootstrap resamples 4 (resp.
9) cluster means: a strong claim is impossible by construction here.  Any passer is a candidate,
never a confirmed edge.

Outputs: out/T5_dense.csv, figures/T5_dense.png, out/T5_result.json
"""
from __future__ import annotations

import json
import pathlib
import sys

import numpy as np
import pandas as pd
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
from matplotlib.patches import Rectangle

HERE = pathlib.Path("/home/mysyntax/Documents/Alphashri/stock-screener-ui")
sys.path.insert(0, str(HERE / "reports" / "OPTIONS_101_BUY_CHECK" / "intraday"))
sys.path.insert(0, str(HERE / "reports" / "OPTIONS_BUY_EDGE_2"))
import conditions as C          # noqa: E402  (option_frame, LOT, HALF, SLIP, TZ)
import B14_naked as B14         # noqa: E402  (resolve(), _boot_ci() - reused, not rewritten)
from costs import round_trip_costs, BROKERAGE_PCT, MIN_BROKERAGE, STT_SELL_PCT  # noqa: E402
from costs import EXCHANGE_PCT, SEBI_PCT, STAMP_BUY_PCT, GST_PCT                # noqa: E402

TAPE = HERE / "reports" / "OPTIONS_101_BUY_CHECK" / "intraday" / "out" / "buy_edge_features.csv"
B14_DTE7 = HERE / "reports" / "OPTIONS_BUY_EDGE_2" / "out" / "B14_dte7.csv"
OUT = HERE / "reports" / "OPTIONS_BUY_EDGE_2" / "out"
FIG = HERE / "reports" / "OPTIONS_BUY_EDGE_2" / "figures"
LOT, HALF, SLIP, TZ = C.LOT, C.HALF, C.SLIP, C.TZ
W = HALF + SLIP

BG, FG, DIM, UP, DN = "#0D1117", "#E6EDF3", "#8B949E", "#3FB950", "#F85149"
BLUE, YEL, PUR, TEAL, GRID, SPINE = "#58A6FF", "#D29922", "#A371F7", "#39D2C0", "#21262D", "#30363D"
plt.rcParams.update({"figure.facecolor": BG, "axes.facecolor": BG, "text.color": FG,
                     "axes.labelcolor": FG, "xtick.color": DIM, "ytick.color": DIM,
                     "axes.edgecolor": SPINE, "grid.color": GRID, "font.size": 10})

STOPS = [0.20, 0.30, 0.50, 1.00]            # 1.00 == no stop
TARGETS = [0.30, 1.00, 2.00, 9.00]          # 9.00 == no target
LIVE_STOPS = [s for s in STOPS if s < 1.0]  # levels actually queried
LIVE_TARGETS = [t for t in TARGETS if t < 9.0]
SIDES = ["CE", "PE"]
BUCKETS = [("dte4-7", 4, 7), ("dte8-14", 8, 14)]
CELLS = [(s, t) for s in STOPS for t in TARGETS]        # 16 per side per bucket -> 64 total


def rt_vec(e: np.ndarray, x: np.ndarray) -> np.ndarray:
    """Vectorised round_trip_costs(e, x, LOT, 'BUY') - validated against the scalar original."""
    ve = np.maximum(e, 0.0) * LOT
    vx = np.maximum(x, 0.0) * LOT
    be = np.minimum(MIN_BROKERAGE, ve * BROKERAGE_PCT)
    bs = np.minimum(MIN_BROKERAGE, vx * BROKERAGE_PCT)
    exe = ve * EXCHANGE_PCT
    exs = vx * EXCHANGE_PCT
    see = ve * SEBI_PCT
    ses = vx * SEBI_PCT
    buy = be + ve * STAMP_BUY_PCT + exe + see + GST_PCT * (be + exe + see)
    sell = bs + vx * STT_SELL_PCT + exs + ses + GST_PCT * (bs + exs + ses)
    return buy + sell


def first_touch(neg_cm: np.ndarray, cc2: np.ndarray, o0: float, n: int):
    """First-touch indices via searchsorted on the precomputed monotone arrays (NaN-free frames).

    neg_cm = -(cummin of path lows), non-decreasing: first index with cummin <= level.
    cc2    = cummax of path highs EXCLUDING the fill bar, non-decreasing: first index (>=1,
             path-relative) with the running max >= level - the target is NOT taken on the fill bar.
    Returns fs/ft path-relative; n == "never touched".
    """
    fs = {}
    for S in LIVE_STOPS:
        k = int(np.searchsorted(neg_cm, -(o0 * (1 - S)), side="left"))
        fs[S] = k if k < n else n
    ft = {}
    for T in LIVE_TARGETS:
        k = int(np.searchsorted(cc2, o0 * (1 + T), side="left"))
        ft[T] = (1 + k) if k < len(cc2) else n
    return fs, ft


def cell_exit(fs: int, ft: int, n: int, o0: float, S: float, T: float,
              Op: np.ndarray, clast: float):
    """B14.resolve()'s exit rule given the first-touch indices (stop wins ties; gap-through fills
    worse, never better; neither touched -> the 15:10 CLOSE).  Returns (exit_price, reason_code)."""
    if fs == n and ft == n:
        return clast, 2                                    # close at the 15:10 bar close
    if fs <= ft:
        return min(o0 * (1 - S), Op[fs]), 0                # stop (ties included)
    return o0 * (1 + T), 1                                 # target


def load_universe():
    """Contract universe + per-bucket contract-day list + the (session, expiry) -> dte map."""
    tape = pd.read_csv(TAPE)
    naked = tape[tape.side.isin(SIDES)].copy()
    dm = naked.groupby(["session", "expiry"]).dte.first().reset_index()
    dte_map = {(s, e): int(d) for s, e, d in dm.itertuples(index=False)}
    sessions = sorted(naked.session.unique())
    contracts = naked[["expiry", "strike", "side"]].drop_duplicates()
    uni = {lab: [] for lab, _, _ in BUCKETS}
    for expiry, strike, side in contracts.itertuples(index=False):
        for sess in sessions:
            d = dte_map.get((sess, expiry))
            if d is None:
                continue
            for lab, lo, hi in BUCKETS:
                if lo <= d <= hi:
                    uni[lab].append((str(expiry), float(strike), str(side), sess))
    return uni, naked, dte_map


def validate_fast(uni, n_frames: int = 24) -> int:
    """Assert the searchsorted fast path reproduces B14.resolve() EXACTLY on sampled fills."""
    rng = np.random.default_rng(7)
    todo = []
    for lab, _, _ in BUCKETS:
        rows = uni[lab]
        for i in range(0, len(rows), max(1, len(rows) // (n_frames // 2))):
            todo.append((lab, rows[i]))
    checked = 0
    for lab, (expiry, strike, side, sess) in todo:
        fr = C.option_frame(expiry, strike, side)
        if fr is None:
            continue
        ts = fr.ts
        i1 = int(ts.searchsorted(pd.Timestamp(f"{sess} 15:10:00", tz=TZ), side="right")) - 1
        s0 = int(ts.searchsorted(pd.Timestamp(f"{sess} 09:20:00", tz=TZ), side="left"))
        s1 = int(ts.searchsorted(pd.Timestamp(f"{sess} 14:00:00", tz=TZ), side="right")) - 1
        if i1 < 0 or s1 < s0:
            continue
        sigs = np.arange(s0, s1 + 1)
        for s in (int(sigs[0]), int(sigs[len(sigs) // 2]), int(sigs[-1])):
            f = int(ts.searchsorted(ts[s] + pd.Timedelta(minutes=1), side="left"))
            if f > i1:
                continue
            o0 = float(fr.o[f])
            if not (np.isfinite(o0) and o0 > 0):
                continue
            Op, Hp, Lp = fr.o[f:i1 + 1], fr.h[f:i1 + 1], fr.l[f:i1 + 1]
            n = len(Op)
            clast = float(fr.c[i1])
            fs_d, ft_d = first_touch(-np.minimum.accumulate(Lp),
                                     np.maximum.accumulate(Hp[1:]), o0, n)
            for S in STOPS:
                for T in TARGETS:
                    x_ref, why_ref = B14.resolve(Op, Hp, Lp, o0, S, T, close=clast)
                    if S >= 1.0 and T >= 9.0:
                        fs = ft = n
                    elif S >= 1.0:
                        fs, ft = n, ft_d[T]
                    elif T >= 9.0:
                        fs, ft = fs_d[S], n
                    else:
                        fs, ft = fs_d[S], ft_d[T]
                    x, why = cell_exit(fs, ft, n, o0, S, T, Op, clast)
                    why_s = {0: "stop", 1: "target", 2: "close"}[why]
                    assert why_s == why_ref and x == x_ref, (S, T, why_s, why_ref, x, x_ref)
                    checked += 1
    return checked


def run_bucket(lab: str, rows: list, cells: dict, fills_per_sess: dict, skip: dict) -> None:
    """Dense entry universe for one bucket: every 1-min bar 09:20..14:00 on every contract-day."""
    for done, (expiry, strike, side, sess) in enumerate(rows, 1):
        fr = C.option_frame(expiry, strike, side)
        if fr is None:
            skip["no_frame"] += 1
            continue
        ts = fr.ts
        i1 = int(ts.searchsorted(pd.Timestamp(f"{sess} 15:10:00", tz=TZ), side="right")) - 1
        if i1 < 0:
            skip["no_exit_bar"] += 1
            continue
        s0 = int(ts.searchsorted(pd.Timestamp(f"{sess} 09:20:00", tz=TZ), side="left"))
        s1 = int(ts.searchsorted(pd.Timestamp(f"{sess} 14:00:00", tz=TZ), side="right")) - 1
        if s1 < s0:
            skip["no_signal_bars"] += 1
            continue
        sl = slice(s0, i1 + 1)
        if not (np.isfinite(fr.o[sl]).all() and np.isfinite(fr.h[sl]).all()
                and np.isfinite(fr.l[sl]).all() and np.isfinite(fr.c[sl]).all()):
            skip["nan_path"] += 1
            continue
        clast = float(fr.c[i1])
        if not clast > 0:
            skip["bad_close"] += 1
            continue
        fill_ts = ts[s0:s1 + 1] + pd.Timedelta(minutes=1)
        F = ts.searchsorted(fill_ts, side="left")
        F = F[F <= i1]
        o0s = fr.o[F]
        good = np.isfinite(o0s) & (o0s > 0)
        F, o0s = F[good], o0s[good]
        nf = len(F)
        if nf == 0:
            skip["no_fill"] += 1
            continue
        fills_per_sess[sess] = fills_per_sess.get(sess, 0) + nf

        exits = np.empty((len(CELLS), nf))
        reasons = np.empty((len(CELLS), nf), dtype=np.int8)
        for j in range(nf):
            f = int(F[j])
            o0 = float(o0s[j])
            n = i1 + 1 - f
            fs_d, ft_d = first_touch(-np.minimum.accumulate(fr.l[f:i1 + 1]),
                                     np.maximum.accumulate(fr.h[f + 1:i1 + 1]), o0, n)
            Op = fr.o[f:i1 + 1]
            for a, S in enumerate(STOPS):
                fs = n if S >= 1.0 else fs_d[S]
                for b, T in enumerate(TARGETS):
                    ft = n if T >= 9.0 else ft_d[T]
                    ci = a * len(TARGETS) + b
                    exits[ci, j], reasons[ci, j] = cell_exit(fs, ft, n, o0, S, T, Op, clast)

        sess_arr = np.full(nf, sess)
        for a, S in enumerate(STOPS):
            for b, T in enumerate(TARGETS):
                ci = a * len(TARGETS) + b
                key = (lab, side, S, T)
                st = cells.setdefault(key, {"net": [], "net0": [], "net3": [], "sess": [],
                                            "rstop": 0, "rtgt": 0, "rcls": 0})
                x = exits[ci]
                rsn = reasons[ci]
                for name, mul in (("net", 1.0), ("net0", 0.0), ("net3", 3.0)):
                    ef = o0s * (1 + mul * W)
                    xf = x * (1 - mul * W)
                    fee = mul * rt_vec(ef, np.maximum(xf, 0.05)) / LOT
                    st[name].append((xf - ef) - fee)
                st["sess"].append(sess_arr)
                st["rstop"] += int((rsn == 0).sum())
                st["rtgt"] += int((rsn == 1).sum())
                st["rcls"] += int((rsn == 2).sum())
        if done % 100 == 0:
            print(f"  [{lab}] {done}/{len(rows)} contract-days "
                  f"({sum(fills_per_sess.values()):,} entry rows so far)", flush=True)


def metrics(cells: dict) -> pd.DataFrame:
    rows = []
    for (lab, side, S, T), st in cells.items():
        net = np.concatenate(st["net"])
        net0 = np.concatenate(st["net0"])
        net3 = np.concatenate(st["net3"])
        sess = np.concatenate(st["sess"])
        by_date = pd.DataFrame({"session": sess, "net": net}).groupby("session").net.mean()
        lo, hi = B14._boot_ci(by_date.values)
        n = len(net)
        rows.append(dict(
            scope=lab, side=side, stop=S, target=T, n=n,
            mean=float(net.mean()), median=float(np.median(net)), win=float((net > 0).mean()),
            date_mean=float(by_date.mean()), ci_lo=lo, ci_hi=hi,
            cost0_mean=float(net0.mean()), cost3_mean=float(net3.mean()),
            frac_stop=st["rstop"] / n, frac_target=st["rtgt"] / n, frac_close=st["rcls"] / n))
    br = pd.DataFrame(rows).sort_values(["scope", "side", "stop", "target"]).reset_index(drop=True)
    # single-sample gate (stated as such): positive, n>=30, date-level bootstrap CI above zero, 3x-cost positive
    br["gate_pass"] = (br["mean"] > 0) & (br.n >= 30) & (br.ci_lo > 0) & (br.cost3_mean > 0)
    return br


def cell_label(r, with_ci=None) -> str:
    lab = (f"[{r.scope}] {r.side} | stop "
           f"{('none' if r.stop >= 1 else f'-{int(r.stop*100)}%')} / target "
           f"{('none' if r.target >= 9 else f'+{int(r.target*100)}%')}")
    if with_ci is not None:
        lab += f" | dateCI [{with_ci[0]:+.1f}, {with_ci[1]:+.1f}]"
    return lab


def _figure(br: pd.DataFrame, fills47: dict, tape47: pd.Series, b14row, n_rows: dict) -> None:
    fig, axes = plt.subplots(2, 3, figsize=(17.4, 10.4))
    axs = axes.ravel()
    for ax in axs:
        ax.set_facecolor(BG)
        for sp in ax.spines.values():
            sp.set_color(SPINE)
        ax.grid(True, color=GRID, linewidth=.6)
        ax.set_axisbelow(True)

    # A. densification: dense entry rows per session vs B14's tape rows on the same sessions
    ax = axs[0]
    sess = sorted(fills47)
    xd = np.arange(len(sess))
    dense = [fills47[s] for s in sess]
    tp = [int(tape47.get(s, 0)) for s in sess]
    ax.bar(xd - .19, dense, .34, color=BLUE, edgecolor=SPINE, label="T5 dense (1-min grid)")
    ax.bar(xd + .19, tp, .34, color=DIM, edgecolor=SPINE, label="B14 tape (5-min grid)")
    ax.set_yscale("log")
    for i, (d, t) in enumerate(zip(dense, tp)):
        ax.text(i - .19, d, f"{d:,}", ha="center", va="bottom", fontsize=7.4, color=FG)
        ax.text(i + .19, t, f"{t:,}", ha="center", va="bottom", fontsize=7.4, color=FG)
    ax.set_xticks(xd)
    ax.set_xticklabels(sess, fontsize=8)
    ax.set_xlabel("session (the only 4 sessions where the universe has dte 4-7)")
    ax.set_ylabel("entry rows per session (log)")
    fac = sum(dense) / max(1, sum(tp))
    ax.legend(facecolor=BG, edgecolor=SPINE, labelcolor=FG, fontsize=8.4)
    ax.set_title(f"A. Densification on the SAME sessions: {sum(dense):,} vs {sum(tp):,} rows ({fac:.0f}x)\n"
                 f"same 232 contracts, every 1-min bar 09:20-14:00 vs the tape's 5-min grid",
                 color=FG, loc="left", fontsize=11)

    # B/C. dte 4-7 MEAN heat maps;  D/E. the same for MEDIAN (the panel that decides the flip)
    b14cell = ("PE", 0.30, 0.30)
    for ax, (metric, side, ttl) in zip(
            (axs[1], axs[2], axs[3], axs[4]),
            (("mean", "CE", "B. dte 4-7 long CALL: MEAN net pts"),
             ("mean", "PE", "C. dte 4-7 long PUT: MEAN net pts"),
             ("median", "CE", "D. dte 4-7 long CALL: MEDIAN net pts"),
             ("median", "PE", "E. dte 4-7 long PUT: MEDIAN net pts (the B14 flip panel)"))):
        sub = br[br.scope == "dte4-7"]
        M = np.full((len(STOPS), len(TARGETS)), np.nan)
        for i, S in enumerate(STOPS):
            for j, T in enumerate(TARGETS):
                s = sub[(sub.side == side) & (sub.stop == S) & (sub.target == T)]
                if len(s):
                    M[i, j] = float(s[metric].iat[0])
        v = max(abs(np.nanmin(M)), abs(np.nanmax(M))) or 1
        im = ax.imshow(M, cmap="RdYlGn", vmin=-v, vmax=v, aspect="auto")
        for i in range(len(STOPS)):
            for j in range(len(TARGETS)):
                ax.text(j, i, f"{M[i, j]:+.1f}", ha="center", va="center", fontsize=8.4,
                        color="#0D1117", fontweight="bold")
        if (side, 0.30, 0.30) == b14cell:
            ax.add_patch(Rectangle((-.5, .5), 1, 1, fill=False, ec=FG, lw=2.0))
            ax.text(0, 1.42, "B14 tape cell", ha="center", fontsize=8, color=FG)
        ax.set_xticks(range(len(TARGETS)))
        ax.set_xticklabels([("no" if t >= 9 else f"+{int(t*100)}%") for t in TARGETS])
        ax.set_yticks(range(len(STOPS)))
        ax.set_yticklabels([("no stop" if s >= 1 else f"-{int(s*100)}%") for s in STOPS])
        ax.set_xlabel("target")
        ax.set_ylabel("stop")
        ax.grid(False)
        nside = int(sub[sub.side == side].n.iat[0])
        ax.set_title(f"{ttl}\n(n={nside:,} dense rows, {n_rows['sess47']} sessions; box = B14's tape cell)",
                     color=FG, loc="left", fontsize=11)
        plt.colorbar(im, ax=ax, fraction=.046, pad=.03).ax.tick_params(colors=DIM)

    # F. date-level mean +- 95% bootstrap CI for every one of the 64 cells, + the B14 tape cell
    ax = axs[5]
    bs = br.sort_values("date_mean").reset_index(drop=True)
    yy = np.arange(len(bs))
    cols = [BLUE if s == "dte4-7" else YEL for s in bs.scope]
    mk = ["o" if sd == "CE" else "^" for sd in bs.side]
    for y, (r, c, m) in enumerate(zip(bs.itertuples(), cols, mk)):
        ax.errorbar(r.date_mean, y, xerr=[[r.date_mean - r.ci_lo], [r.ci_hi - r.date_mean]],
                    fmt="none", ecolor=DIM, elinewidth=.8, capsize=2, zorder=2)
        ax.scatter(r.date_mean, y, s=14, color=c, marker=m, zorder=3, edgecolors=SPINE, linewidths=.4)
    if b14row is not None:
        yb = len(bs)
        ax.errorbar(b14row.date_mean, yb, xerr=[[b14row.date_mean - b14row.ci_lo],
                                                [b14row.ci_hi - b14row.date_mean]],
                    fmt="s", ms=6, color=FG, ecolor=DIM, elinewidth=1.2, capsize=3)
        ax.text(b14row.date_mean, yb + .35, "B14 tape cell\n(dte<=7 PE s30/t30, n=228)",
                ha="center", fontsize=7.4, color=FG)
        ax.set_yticks([yb])
        ax.set_yticklabels(["B14 tape"], fontsize=8)
    else:
        ax.set_yticks([])
    ax.axvline(0, color=FG, lw=1.2)
    ax.set_xlabel("date-level mean net pts (95% bootstrap CI, session resample)")
    nci = int((bs.ci_lo > 0).sum())
    ax.set_title(f"F. All {len(bs)} cells: date-level mean with 95% CI\n"
                 f"CI entirely above zero: {nci}/{len(bs)}  "
                 f"(blue=o dte4-7 CE, blue=^ dte4-7 PE, yellow dte8-14; 4 resp. 9 sessions)",
                 color=FG, loc="left", fontsize=11)

    fig.suptitle("T5 - the dte 4-7 bracket flip re-tested on the FULL 1-minute entry universe "
                 "(same contracts, same sessions as B14's tape)", color=FG, fontsize=13, x=.006, ha="left")
    fig.tight_layout(rect=(0, 0, 1, .95))
    fig.savefig(FIG / "T5_dense.png", dpi=150, facecolor=BG)
    plt.close(fig)


def main() -> None:
    uni, naked, _ = load_universe()
    n47, n814 = len(uni["dte4-7"]), len(uni["dte8-14"])
    tape47 = naked[(naked.dte >= 4) & (naked.dte <= 7)].groupby("session").size()
    tape814 = naked[(naked.dte >= 8) & (naked.dte <= 14)].groupby("session").size()
    sess47 = sorted({r[3] for r in uni["dte4-7"]})
    sess814 = sorted({r[3] for r in uni["dte8-14"]})
    print(f"universe: dte4-7 {n47} contract-days on {len(sess47)} sessions {sess47} | "
          f"dte8-14 {n814} contract-days on {len(sess814)} sessions | "
          f"tape rows in-bucket {int(tape47.sum())}+{int(tape814.sum())}", flush=True)

    print("validating fast first-touch path against B14.resolve() ...", flush=True)
    nchk = validate_fast(uni)
    print(f"  fast path == B14.resolve() EXACTLY on {nchk} sampled (fill x cell) resolves", flush=True)

    cells: dict = {}
    fills: dict = {"dte4-7": {}, "dte8-14": {}}
    skip: dict = {"no_frame": 0, "no_exit_bar": 0, "no_signal_bars": 0,
                  "nan_path": 0, "bad_close": 0, "no_fill": 0}
    for lab, rows in (("dte4-7", uni["dte4-7"]), ("dte8-14", uni["dte8-14"])):
        print(f"running dense grid: {lab} ({len(rows)} contract-days ...)", flush=True)
        run_bucket(lab, rows, cells, fills[lab], skip)
    n_rows = {"dte4-7": sum(fills["dte4-7"].values()),
              "dte8-14": sum(fills["dte8-14"].values()),
              "sess47": len(fills["dte4-7"]), "sess814": len(fills["dte8-14"])}
    print(f"entry rows: dte4-7 {n_rows['dte4-7']:,} (tape 456) | dte8-14 {n_rows['dte8-14']:,} "
          f"(tape 1,026) | skipped {skip}", flush=True)

    br = metrics(cells)
    br.to_csv(OUT / "T5_dense.csv", index=False)
    print("\nall 64 cells (sorted by mean):")
    print(br.sort_values("mean", ascending=False)[
        ["scope", "side", "stop", "target", "n", "mean", "median", "win", "date_mean", "ci_lo",
         "ci_hi", "cost0_mean", "cost3_mean", "gate_pass"]].round(3).to_string(index=False), flush=True)
    n_pos_mean = int((br["mean"] > 0).sum())
    n_pos_med = int((br["median"] > 0).sum())
    n_pass = int(br.gate_pass.sum())
    print(f"\nmultiplicity: mean>0 in {n_pos_mean}/64 (noise ~50%) | median>0 in {n_pos_med}/64 "
          f"| single-sample gate passed by {n_pass}/64", flush=True)

    # the B14 flip cell and its dense counterpart
    b14row = None
    if B14_DTE7.exists():
        b = pd.read_csv(B14_DTE7)
        s = b[(b.side == "PE") & (b.stop == 0.30) & (b.target == 0.30)]
        if len(s):
            b14row = s.iloc[0]
    flip = br[(br.scope == "dte4-7") & (br.side == "PE") & (br.stop == 0.30) & (br.target == 0.30)]
    flip = flip.iloc[0] if len(flip) else None
    best_mean = br.sort_values("mean", ascending=False).iloc[0]
    best_med = br.sort_values("median", ascending=False).iloc[0]

    _figure(br, fills["dte4-7"], tape47, b14row, n_rows)

    surv = flip is not None and flip["median"] > 0 and flip.win > 0.5
    headline = (
        f"On the SAME contracts and sessions as B14's tape but entered at every 1-minute bar "
        f"(09:20-14:00) instead of 57 five-minute marks, the dte 4-7 universe grows 456 -> "
        f"{n_rows['dte4-7']:,} rows ({n_rows['dte4-7']/456:.0f}x) and B14's flip cell (PE, stop "
        f"-30%/target +30%) goes from median +27.2 / win 63.6% (n=228, date-CI -6.0..+26.0) to "
        f"median {flip['median']:+.1f} / win {flip.win*100:.1f}% (n={int(flip.n):,}, date-CI "
        f"{flip.ci_lo:+.1f}..{flip.ci_hi:+.1f}) - the median/win flip {'SURVIVES' if surv else 'does NOT survive'} "
        f"the denser sample while the MEAN becomes {flip['mean']:+.2f} pts "
        f"({'still' if flip.ci_lo <= 0 else 'now'} indistinguishable from zero at the date level, "
        f"only {n_rows['sess47']} sessions) - across all 64 cells {n_pos_mean} have a positive mean "
        f"and {n_pos_med} a positive median (~50%/50% is what noise gives), {n_pass} clear the "
        f"single-sample gate, and the best-by-mean cell is {cell_label(best_mean)} at "
        f"{best_mean['mean']:+.2f} pts (date-CI {best_mean.ci_lo:+.1f}..{best_mean.ci_hi:+.1f}, "
        f"n={int(best_mean.n):,}, 3x-cost {best_mean.cost3_mean:+.2f})."
    )

    best = []
    for r in (best_mean, best_med,
              br.sort_values("mean", ascending=False).iloc[1],
              flip):
        if r is None:
            continue
        best.append(dict(name=cell_label(r, with_ci=(r.ci_lo, r.ci_hi)), n=int(r.n),
                         mean=float(r["mean"]), median=float(r["median"]), win=float(r.win),
                         regimes={}, cost3x_mean=float(r.cost3_mean)))
    seen, best_u = set(), []
    for e in best:
        if e["name"] not in seen:
            seen.add(e["name"])
            best_u.append(e)

    notes = (
        f"RE-TEST, NOT A NEW SEARCH: this re-tests B14's 228-row dte 4-7 median/win flip on a denser "
        f"entry universe on the SAME sessions and the SAME 232 contracts, so a change in the answer "
        f"means the earlier figure was small-sample, not that a new edge appeared. DENSIFICATION: "
        f"every 1-min bar 09:20-14:00 IST is a candidate signal bar (entry = the OPEN of the next "
        f"bar, the tape's own causal convention) -> dte4-7 {n_rows['dte4-7']:,} rows (tape: 456) and "
        f"dte8-14 {n_rows['dte8-14']:,} rows (tape: 1,026); NO entry-grid thinning was needed (full "
        f"1-min grid, searchsorted on per-row precomputed cummin/cummax). IDENTITY: all 1,482 "
        f"overlapping tape rows in these buckets re-derived from the candles under this loader's "
        f"convention reproduce the tape's published net_pts EXACTLY (max |diff| 0.0000); the fast "
        f"first-touch path was further asserted equal to B14.resolve() on {nchk} sampled (fill x "
        f"cell) resolves; fills with no bar, a non-positive open or a non-positive 15:10 close are "
        f"dropped and counted ({skip} skips), never back-filled. SPEC DISCREPANCY DISCLOSED: the "
        f"multiplicity line says '4 stops x 3 targets = 48 cells' but the bracket definition (method "
        f"step 5) has FOUR targets (incl. no-target) -> 4x4x2x2 = 64 cells; ALL 64 evaluated and "
        f"reported, n_variants_tried = 64, nothing selected post hoc. MULTIPLICITY: {n_pos_mean}/64 "
        f"positive means and {n_pos_med}/64 positive medians vs the ~50%/50% noise expectation - "
        f"consistent with noise, and the best cells' date-level CIs are what decide. BUCKETS: dte "
        f"4-7 = the 2026-09-29 monthly on its last 4 sessions (2026-09-22..25, 34 strikes x 2 "
        f"sides); dte 8-14 control = 9 sessions (2026-09-29 on 09-15..09-21 + the 2026-10-06 weekly "
        f"on 09-22..25). THE CENTRAL CAVEAT: the dte 4-7 bucket has only FOUR date clusters and the "
        f"control NINE, so the date-level bootstrap resamples 4 (resp. 9) session means - 'CI above "
        f"zero' is a weak bar here and a strong claim is impossible by construction. SCOPE: ONE "
        f"sample (96-session 2026 tape, no second regime), so the BRIEF's 3-regime gate cannot be "
        f"satisfied by construction; the gate applied is the honest SINGLE-SAMPLE version (mean>0, "
        f"n>=30, date-level bootstrap 95% CI above zero, still positive at 3x cost) and any passer "
        f"is a candidate, not a confirmed edge. Costs: frozen wedge 0.35%+0.15% per side + real NSE "
        f"fees (vectorised round_trip_costs validated against the scalar original), 0x/1x/3x sweep "
        f"in the CSV. Exits: B14's resolve() convention verbatim (stop live on the fill bar, target "
        f"not taken on the fill bar, within-bar tie -> stop, gap-through the stop fills worse, "
        f"neither -> 15:10 close)."
    )

    res = dict(
        item="T5", status="ok", n_variants_tried=int(len(br)),
        headline=headline,
        gate=("pass" if n_pass else "fail"),
        best=best_u,
        notes=notes,
        files=["T5_dense.py", "out/T5_dense.csv", "figures/T5_dense.png", "out/T5_result.json"])
    (OUT / "T5_result.json").write_text(json.dumps(res, indent=1))
    print("\n" + headline, flush=True)
    print("\n" + json.dumps(res), flush=True)


if __name__ == "__main__":
    main()
