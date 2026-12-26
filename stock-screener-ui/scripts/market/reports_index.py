#!/usr/bin/env python3
"""Build a single static index for every HTML artifact under ``reports/``.

The registry below is intentionally explicit: an entry carries the human title,
why the artifact exists, its session and source window, and every page that
belongs to it. Anything found on disk but missing from the registry is still
published (in the "Raw / other" group) so the index can never silently omit a
report. The generated page is a flat list sorted newest first by the date in
the report path (falling back to registered explicit date metadata or file
mtime). ``--check`` re-parses the generated page and proves every href resolves
and every discovered HTML file is linked.

``reports/`` is gitignored: a fresh checkout has the registry but none of the
artifacts. When not one registered target exists and no index was ever
generated, ``--check`` says so and exits 0 instead of naming an arbitrary first
entry; generation refuses to write an index that would drop every card. As
soon as any artifact (or the index) is present the registry is validated
strictly, so a single missing report still fails loudly.

Usage:
    .venv/bin/python scripts/market/reports_index.py
    .venv/bin/python scripts/market/reports_index.py --check
"""

from __future__ import annotations

import argparse
import html
import re
import sys
from datetime import date, datetime
from html.parser import HTMLParser
from pathlib import Path
from zoneinfo import ZoneInfo

ROOT = Path(__file__).resolve().parents[2]
REPORTS = ROOT / "reports"
OUTPUT = REPORTS / "index.html"
IST = ZoneInfo("Asia/Kolkata")

GROUPS = {
    "index": ("Index / expiry research", "Expiry-day books and index-level studies."),
    "stock": ("Single-stock research", "One name at a time — trade reconstructions and per-stock edges."),
    "eda": ("Earnings / EDA / event studies", "Fundamentals, volume, event windows and cross-asset session work."),
    "options": ("Options / flow / scans", "Option research, order-flow scans, wall books and the courses around them."),
    "other": ("Raw / other", "Futures backtests, visual audits and artifacts outside the four buckets."),
}

BADGES = {
    "main": ("MAIN", "Primary assembled report for the artifact"),
    "session": ("SESSION", "Evidence from one recorded session"),
    "research": ("RESEARCH", "Multi-session study, not a single print"),
    "backtest": ("BACKTEST", "Historical simulation — no live fills"),
    "paper": ("PAPER", "Live-simulation / paper-trading replay"),
    "scan": ("SCAN", "Market scan or order-flow measurement"),
    "course": ("COURSE", "Explainer or teaching material"),
    "tool": ("TOOL", "Visual or sizing utility, not a market claim"),
    "partial": ("PARTIAL", "The data window is incomplete — read the limits"),
    "missing": ("MISSING", "A companion artifact or archive named in the plan is absent"),
    "nofut": ("NO FUTURES", "No futures archive exists for this session"),
    "nosensex": ("NO SENSEX", "No SENSEX tape or chain exists for this session"),
    "fragile": ("FRAGILE", "The author flags the result as not robust"),
}


def link(path: str, label: str) -> dict:
    return {"path": path, "label": label}


def card(
    slug: str,
    group: str,
    title: str,
    purpose: str,
    session: str,
    window: str,
    links: list[dict],
    badges: tuple[str, ...] = (),
    note: str = "",
    date: str = "",
) -> dict:
    return {
        "slug": slug,
        "group": group,
        "title": title,
        "purpose": purpose,
        "session": session,
        "window": window,
        "links": links,
        "badges": badges,
        "note": note,
        "date": date,
    }


CARDS = [
    card(
        "nifty-2026-11-17",
        "index",
        "NIFTY 0-DTE — 2026-11-17",
        "Expiry-day flow, positioning, futures, volatility, replay, 3D surface and the assembled research page.",
        "Tue 2026-11-17 · NSE expiry day",
        "10s chain 09:15:31–14:09:03 · tape 09:15–14:07:49 · futures file to 15:39; every page is clipped at 14:09",
        [
            link("nifty_2026-11-17/07-research.html", "07 · Research — main page"),
            link("nifty_2026-11-17/01-flow.html", "01 · Flow"),
            link("nifty_2026-11-17/02-positioning.html", "02 · Positioning"),
            link("nifty_2026-11-17/03-futures.html", "03 · Futures"),
            link("nifty_2026-11-17/04-volatility.html", "04 · Volatility"),
            link("nifty_2026-11-17/05-replay.html", "05 · Replay"),
            link("nifty_2026-11-17/06-3d.html", "06 · 3D surface"),
            link("nifty_2026-11-17/research/pin_gamma.html", "Pin / gamma"),
            link("nifty_2026-11-17/research/participant_flow.html", "Participant flow"),
            link("nifty_2026-11-17/research/vol_decay.html", "Vol / decay"),
            link("nifty_2026-11-17/research/futures_cross.html", "Futures / cross-market"),
            link("nifty_2026-11-17/research/intraday_anatomy.html", "17-leg anatomy"),
            link("nifty_2026-11-17/research/intraday_anatomy_preview.html", "Anatomy wrapper"),
            link("nifty_2026-11-17/index.html", "Folder index (legacy)"),
        ],
        ("main", "session", "partial"),
        "The chain and tape stop at 14:09:03; later futures prints are not used and no value is extrapolated.",
    ),
    card(
        "nifty-tape-2026-11-18",
        "index",
        "NIFTY tape review — 2026-11-18",
        "Two-layer review of one normal-expiry NIFTY tape: a plain-English read, the exact quant evidence, 2D/3D flow and a data-quality ledger.",
        "Wed 2026-11-18 · NSE session · 23 Nov expiry",
        "Tape 09:15:54–15:39:50 · snapshots 380/385 · 10s chain 3,262 frames · spot frozen from 15:15",
        [
            link("nifty_2026-11-18/07-tape-review.html", "07 · Tape review — main page"),
        ],
        ("main", "session", "partial"),
        "Five full snapshots are missing; the 09:15 tape row is a 30-strike backfill. Official 1-minute bars differ from tape LTP by a few points; both are shown.",
    ),
    card(
        "nifty-2026-10-27",
        "index",
        "NIFTY 0-DTE — 2026-10-27",
        "Expiry-day research with a real closing print: pin, participant flow, vol decay, 24-leg anatomy and quant review.",
        "Tue 2026-10-27 · NSE expiry day",
        "Tape / chain 10:04:12–15:29:59 · recording starts 49 minutes after the open · 12:18–12:37 blackout",
        [
            link("nifty_2026-10-27/07-research.html", "07 · Research — main page"),
            link("nifty_2026-10-27/research/pin_gamma.html", "Pin / gamma"),
            link("nifty_2026-10-27/research/participant_flow.html", "Participant flow"),
            link("nifty_2026-10-27/research/vol_decay.html", "Vol / decay"),
            link("nifty_2026-10-27/research/intraday_anatomy.html", "24-leg anatomy"),
            link("nifty_2026-10-27/research/intraday_anatomy_preview.html", "Anatomy wrapper"),
            link("nifty_2026-10-27/index.html", "Folder index (legacy)"),
        ],
        ("main", "session", "partial", "nofut", "nosensex"),
        "No futures archive and no SENSEX archive — basis, futures OI and cross-market divergence are not measurable.",
    ),
    card(
        "expiry-2026-10-06",
        "index",
        "Nifty weekly expiry EDA — 2026-10-06",
        "Zone-by-zone autopsy of one weekly expiry with 5-second candles, OI and 57 chain snapshots.",
        "Tue 2026-10-06 · NSE NIFTY weekly expiry",
        "09:15–15:30 IST · 5s candles + 57 chain snapshots · 51,498 ticks · settlement 22,776.1",
        [link("EXPIRY_2026-10-06_EDA.html", "Open report")],
        ("session",),
    ),
    card(
        "nifty-today-2026-10-13",
        "index",
        "NIFTY expiry-day EDA — 2026-10-13",
        "Flat open, 09:15 washout, opening-range break and a trend day, reconstructed from price and the OI tape.",
        "Tue 2026-10-13 · NSE expiry day",
        "5m / 1m yfinance + own OI tape 12:04–15:20; there are no morning tape rows",
        [link("NIFTY_TODAY/NIFTY_TODAY_report.html", "Open report")],
        ("session", "partial"),
        "AM positioning is inferred from price because the OI tape starts at 12:04.",
    ),
    card(
        "nifty-entry-eda",
        "index",
        "NIFTY + SENSEX option-entry EDA — 14–15 Oct",
        "Where option entries should have been on two sessions, priced on fixed Fyers contracts with per-bar OI.",
        "Wed–Thu 2026-10-14 / 15",
        "5-minute candles + per-bar OI · 19-Oct weekly expiry · PCR / max pain / walls from the tape",
        [link("NIFTY_ENTRY_EDA/NIFTY_ENTRY_EDA_report.html", "Open report")],
        ("session",),
    ),
    card(
        "nifty-learning",
        "index",
        "Nifty options — the 60-session school",
        "What usually happens to Nifty options, with every claim re-tested on 60 sessions and failures kept visible.",
        "60 sessions through 2026-10-15",
        "5-minute bars + India VIX · original 20-session claims re-run on the full 60",
        [link("NIFTY_LEARNING/NIFTY_LEARNING_report.html", "Open report")],
        ("research",),
    ),
    card(
        "nifty-timing",
        "index",
        "NIFTY option-buying timing EDA",
        "Twenty sessions of intraday entry windows; no 30-minute window shows a real long-ATM edge.",
        "2026-09-10 → 2026-10-12 · 20 sessions",
        "5-minute ^NSEI bars + India VIX · master-recomputed from primary bars",
        [link("NIFTY_TIMING/NIFTY_TIMING_report.html", "Open report")],
        ("research",),
    ),
    card(
        "nifty-breadth",
        "index",
        "Nifty breadth edge",
        "Do the 50 Nifty constituents predict the index? A 5-minute breadth test across 31 sessions.",
        "2026-09-04 → 2026-10-15 · 31 sessions",
        "5-minute breadth across all 50 constituents · 10:30 breadth vs Nifty location",
        [link("NIFTY_BREADTH_EDGE/NIFTY_BREADTH_EDGE_report.html", "Open report")],
        ("research",),
    ),
    card(
        "nifty-hourly-moves",
        "index",
        "NIFTY hourly moves — when do the big moves happen?",
        "Session-aligned 15-minute and 1-hour timing study: opening hour dominance, the close-hour second burst, midday lull and opening-range tempo.",
        "731 sessions · 2024-01-01 → 2026-12-17",
        "NIFTY index 1-minute Upstox V3 · 09:15–15:30 IST · 09:15-aligned hourly buckets · points-only, no index volume",
        [link("NIFTY_HOURLY_MOVES/NIFTY_hourly_moves.html", "Open report")],
        ("research",),
    ),
    card(
        "in-strategies",
        "index",
        "NIFTY strategies — honest showcase",
        "Thirty-six strategy concepts pushed through IS/OOS, placebo and cost gates; zero proven winners survive.",
        "Generated 2026-10-17 · NIFTY 50",
        "Real Indian F&O costs · untouched holdout block · lot size 65",
        [link("IN_STRATEGIES/SHOWCASE.html", "Open showcase")],
        ("backtest",),
    ),

    card(
        "irfc-90ce",
        "stock",
        "IRFC 90 CE — 2026-11-09 trade",
        "The 23-minute trade reconstruction plus a chain-level research note on what the tape proves.",
        "Mon 2026-11-09 · IRFC 90 CE · expiry 2026-11-23",
        "1-minute series from 09:15 IST · trade 14:47 → 15:09 · entry ₹0.47 → exit ₹0.72 (+53.2% gross) · note frozen 2026-11-18",
        [
            link("irfc_2026-11-09_90ce/trade.html", "Trade reconstruction (main)"),
            link("irfc_2026-11-09_90ce/research.html", "Research note — chain context"),
        ],
        ("main", "session"),
    ),
    card(
        "prerange",
        "stock",
        "Pre-range fade — 13 US tickers",
        "Identical pre-market fade rules across thirteen US names, with a cross-ticker ranking and three exit variants.",
        "Generated 2026-10-13 · US sessions",
        "Set A 6mo/1h · Set B 60d/5m · Set C 1y/1h · pre-market range → 12:30 exit · no costs or slippage",
        [
            link("PRERANGE_COMPARE/PRERANGE_COMPARE_report.html", "Cross-ticker ranking (main)"),
            link("PRERANGE_AAPL/AAPL_prerange_report.html", "AAPL"),
            link("PRERANGE_AMD/AMD_prerange_report.html", "AMD"),
            link("PRERANGE_AMZN/AMZN_prerange_report.html", "AMZN"),
            link("PRERANGE_AVGO/AVGO_prerange_report.html", "AVGO"),
            link("PRERANGE_GOOGL/GOOGL_prerange_report.html", "GOOGL"),
            link("PRERANGE_META/META_prerange_report.html", "META"),
            link("PRERANGE_MSFT/MSFT_prerange_report.html", "MSFT"),
            link("PRERANGE_MU/MU_prerange_report.html", "MU"),
            link("PRERANGE_NVDA/NVDA_prerange_report.html", "NVDA"),
            link("PRERANGE_RKLB/RKLB_prerange_report.html", "RKLB"),
            link("PRERANGE_STX/STX_prerange_report.html", "STX"),
            link("PRERANGE_TSLA/TSLA_prerange_report.html", "TSLA"),
            link("PRERANGE_WDC/WDC_prerange_report.html", "WDC"),
        ],
        ("backtest",),
    ),
    card(
        "netweb-timeframe",
        "stock",
        "NETWEB timeframe edge",
        "Monte-Carlo random-entry study of which holding period actually pays on NETWEB.",
        "588 sessions (2025 → Aug 2026)",
        "Overnight vs intraday holding periods · 655 random-entry trades · regime split",
        [link("NETWEB_TIMEFRAME_EDGE/NETWEB_timeframe_edge.html", "Open report")],
        ("research",),
    ),
    card(
        "hal-weekly",
        "stock",
        "HAL weekly review — 10–14 Aug 2026",
        "HAL's week in one page: price, volume, levels and the outlook for the following week.",
        "Week 10–14 Aug 2026 · generated 2026-08-16",
        "Daily / weekly Upstox + Yahoo (HAL.NS) · close ₹5,029.9 · 6th straight positive week",
        [link("HAL_EDA/HAL_weekly_review.html", "Open weekly review")],
        ("research",),
    ),
    card(
        "sndk-strategy",
        "stock",
        "SNDK pre-range fade — gallery + exit study",
        "SNDK fade signals charted on 5-minute bars, including a filtered-out live session and the exit study.",
        "2026-10-15 · SNDK (partial session)",
        "5-minute bars, last 60 days · pre-market 1–5% filter · session still open at 10:35 ET",
        [link("SNDK_STRATEGY/SNDK_STRATEGY_report.html", "Open gallery")],
        ("backtest", "partial"),
    ),

    card("ather-eda", "eda", "ATHERENERG EDA", "Volume, big-player and fundamentals EDA for ATHERENERG.",
         "Daily 2025-05-06 → 2026-08-14 · 319 sessions",
         "Upstox V3 candles + yfinance earnings, ownership and analyst data · 1-minute bars from 2025",
         [link("ATHERENERG_EDA/ATHERENERG_EDA_report.html", "Open EDA")], ("research",)),
    card("cie-eda", "eda", "CIEINDIA EDA", "Volume, big-player and fundamentals EDA for CIEINDIA.",
         "Daily 2020-01-01 → 2026-08-14 · 1,645 sessions",
         "Upstox V3 candles + yfinance · 1-minute bars from 2025",
         [link("CIEINDIA_EDA/CIEINDIA_EDA_report.html", "Open EDA")], ("research",)),
    card("durlax-eda", "eda", "DURLAX EDA", "Volume, big-player and fundamentals EDA for DURLAX.",
         "Daily 2025-06-03 → 2026-08-14 · 287 sessions",
         "Upstox V3 candles + yfinance · 1-minute bars from 2025",
         [link("DURLAX_EDA/DURLAX_EDA_report.html", "Open EDA")], ("research",)),
    card("flysbs-eda", "eda", "FLYSBS EDA", "Volume, big-player and fundamentals EDA for FLYSBS.",
         "Daily 2025-08-08 → 2026-08-14 · 251 sessions",
         "Upstox V3 candles + yfinance · 1-minute bars from 2025",
         [link("FLYSBS_EDA/FLYSBS_EDA_report.html", "Open EDA")], ("research",)),
    card("hal-eda", "eda", "HAL EDA", "Volume, big-player and fundamentals EDA for HAL.",
         "Daily 2020-01-01 → 2026-08-14 · 1,645 sessions",
         "Upstox V3 candles + yfinance · 1-minute bars from 2025",
         [link("HAL_EDA/HAL_EDA_report.html", "Open EDA")], ("research",)),
    card("hindzinc-eda", "eda", "HINDZINC EDA", "Volume, big-player and fundamentals EDA for HINDZINC.",
         "Daily 2020-01-01 → 2026-08-14 · 1,645 sessions",
         "Upstox V3 candles + yfinance · 1-minute bars from 2025",
         [link("HINDZINC_EDA/HINDZINC_EDA_report.html", "Open EDA")], ("research",)),
    card("kennamet-eda", "eda", "KENNAMET EDA", "Volume, big-player and fundamentals EDA for KENNAMET.",
         "Daily 2026-04-20 → 2026-08-14 · 82 sessions",
         "Upstox V3 candles + yfinance · short listing history called out in the report",
         [link("KENNAMET_EDA/KENNAMET_EDA_report.html", "Open EDA")], ("research",)),
    card("netweb-eda", "eda", "NETWEB EDA", "Volume, big-player and fundamentals EDA for NETWEB Technologies.",
         "Daily Jul 2023 → Aug 2026 · 757 sessions",
         "Upstox V3 candles + yfinance · 142,560 one-minute bars / 381 sessions · 11 quarters",
         [link("NETWEB_EDA/NETWEB_EDA_report.html", "Open EDA")], ("research",)),
    card("reltd-eda", "eda", "RELTD EDA", "Volume, big-player and fundamentals EDA for RELTD.",
         "Daily 2024-07-30 → 2026-08-14 · 508 sessions",
         "Upstox V3 candles + yfinance · 1-minute bars from 2025",
         [link("RELTD_EDA/RELTD_EDA_report.html", "Open EDA")], ("research",)),
    card("saatvik-eda", "eda", "SAATVIKGL EDA", "Volume, big-player and fundamentals EDA for SAATVIKGL.",
         "Daily 2025-09-26 → 2026-08-14 · 218 sessions",
         "Upstox V3 candles + yfinance · 1-minute bars from 2025",
         [link("SAATVIKGL_EDA/SAATVIKGL_EDA_report.html", "Open EDA")], ("research",)),
    card("suzlon-eda", "eda", "SUZLON EDA", "Volume, big-player and fundamentals EDA for SUZLON.",
         "Daily 2020-01-01 → 2026-08-14 · 1,645 sessions",
         "Upstox V3 candles + yfinance · 1-minute bars from 2025",
         [link("SUZLON_EDA/SUZLON_EDA_report.html", "Open EDA")], ("research",)),
    card("zaggle-eda", "eda", "ZAGGLE EDA", "Volume, big-player and fundamentals EDA for ZAGGLE.",
         "Daily 2023-09-22 → 2026-08-14 · 718 sessions",
         "Upstox V3 candles + yfinance · 1-minute bars from 2025",
         [link("ZAGGLE_EDA/ZAGGLE_EDA_report.html", "Open EDA")], ("research",)),
    card(
        "preposition-eda",
        "eda",
        "Pre-position EDA — IRFC, POWERGRID",
        "Probabilistic pre-position briefs for two names: trend, cycle legs, option-implied range and target-date buckets.",
        "Data through 2026-11-18 · target close 2026-11-23",
        "Upstox daily + current session · live option chains · yfinance valuation",
        [link("eda_2026-11-23/eda_report.html", "Open EDA")],
        ("research",),
    ),
    card(
        "bulk-deals",
        "eda",
        "NSE bulk deals — forward-move EDA",
        "Forward returns after large institutional bulk and block deals, measured without a tradable-edge claim.",
        "2026-09-17 → 2026-09-30 · 10 sessions",
        "NSE archive API · ₹20 Cr threshold · 866 deduped deals / 46 evaluated events",
        [link("bulk_deals_eda/eda_report.html", "Open EDA")],
        ("research",),
    ),
    card(
        "session-corr",
        "eda",
        "Session correlation — which follows what?",
        "Asia, Europe, NY and overnight session correlations for ES and NQ.",
        "2026-07-01 → 2026-08-29 · 42 trading days",
        "yfinance ES=F / NQ=F 1-hour ET · Pearson and Spearman on session returns",
        [link("SESSION_CORR_EDA/report.html", "Open EDA")],
        ("research",),
    ),
    card(
        "es-nq-eda",
        "eda",
        "ES & NQ futures session EDA",
        "Two-week session EDA for ES and NQ with key levels, weekly performance and a Monday gameplan.",
        "2026-08-17 → 2026-08-29 · CME sessions in ET",
        "yfinance ES=F / NQ=F 1-hour bars · fetched 2026-08-30",
        [
            link("ES_NQ_EDA/es_nq_eda_report.html", "Session EDA (main)"),
            link("ES_NQ_EDA/monday_echarts.html", "Monday levels (ECharts)"),
        ],
        ("session",),
    ),
    # Excluded: "nse-connections" (NSE_CONNECTIONS/index.html). That directory was
    # never tracked (no git history; reports/ is gitignored and the force-added
    # snapshot predates its 2026-12-11 generation), so the unconditional
    # registration made --check fail on every checkout without a locally
    # generated copy. scripts/market/nse_connections.py is unchanged: if it is
    # re-run, tree-scan auto-discovery links the result (Raw / other) until the
    # curated card is re-registered alongside a force-added artifact.

    card(
        "wall-replay",
        "options",
        "NIFTY wall replay — live book + historical validation",
        "Wall-to-wall NIFTY replay across the live October book, a 162-session archive and a premium-selling test.",
        "Live 13–30 Oct 2026 · archive Apr 2025–Mar 2026",
        "1-minute chain · 162 complete-chain sessions · one lot · v3.14 engine",
        [
            link("WALL_REPLAY/report/WALL_REPLAY_report.html", "Wall replay — v3.14 (main)"),
            link("WALL_REPLAY/hist/HISTORICAL_RUN.html", "Historical validation"),
            link("WALL_REPLAY/hist/IMPROVED.html", "Wall fade — IS / OOS"),
            link("WALL_REPLAY/hist/TRADES.html", "21 wall-fade trades"),
            link("WALL_REPLAY/premium/PREMIUM_SELLING.html", "Premium selling"),
            link("WALL_REPLAY/premium/PREMIUM_TRADES.html", "158 premium trades"),
        ],
        ("backtest",),
    ),
    card(
        "greeks-course",
        "options",
        "Options buying course — zero to first paper trade",
        "A beginner course built on real Nifty expiry tape, with a live greeks and theta playground.",
        "Self-paced · real Nifty expiry tape",
        "Foundations, Greeks, spot engine and timing · 6 Oct 2026 examples",
        [link("options_greeks_course.html", "Open course")],
        ("course",),
    ),
    card(
        "course-chapters",
        "options",
        "Options foundations — four chapters",
        "Short-form course chapters: what an option is, the Greeks, spot as the engine, and when buying is right.",
        "Self-paced · NIFTY examples",
        "Four standalone chapters with the 75-lot example and event timing",
        [
            link("course/01-foundations.html", "01 · Foundations"),
            link("course/02-greeks.html", "02 · The Greeks"),
            link("course/03-spot.html", "03 · Spot is the engine"),
            link("course/04-timing.html", "04 · When buying is right"),
        ],
        ("course",),
    ),
    card(
        "buy-edge-2",
        "options",
        "Where is option buying profitable?",
        "Five years of real NSE option rows on where buying pays and what makes premiums too expensive.",
        "2020-04-13 → 2025-04-30 · plus 2026 intraday tape",
        "2,419,767 option rows · 263 expiries · 96 sessions / 35,855 real trades · half-spread and slippage charged",
        [link("OPTIONS_BUY_EDGE_2/BUY_EDGE_RESEARCH.html", "Open research")],
        ("research",),
    ),
    card(
        "paper-sim-aug",
        "options",
        "Options paper simulation — 17–21 Aug 2026",
        "Live-simulation replay of the options paper book: daily P&L, per-strategy equity and expiry payoff.",
        "2026-08-17 → 2026-08-21 · 5 sessions",
        "Intraday exits · expiry payoff is structural, gross of costs",
        [link("OPTIONS_PAPER_SIM/2026-08-17_2026-08-21/index.html", "Open replay")],
        ("paper",),
    ),
    card(
        "paper-sim-sep",
        "options",
        "Options paper simulation — 21–25 Sep 2026",
        "Live-simulation replay of the options paper book: daily P&L, per-strategy equity and expiry payoff.",
        "2026-09-21 → 2026-09-25 · 5 sessions",
        "Intraday exits · expiry payoff is structural, gross of costs",
        [link("OPTIONS_PAPER_SIM/2026-09-21_2026-09-25/index.html", "Open replay")],
        ("paper",),
    ),
    card(
        "real-5y",
        "options",
        "Real NIFTY option premiums — 2020–2025",
        "What actually pays using recorded NSE premiums and published settlements, plus a 1σ short-strangle hold.",
        "2020 → 2025 · 1,246 trading days · 283 expiries",
        "2,419,767 option rows · no Black-Scholes premium · real settlements · costs included",
        [
            link("OPTIONS_REAL_5Y/OPTIONS_REAL_5Y.html", "Premiums study (main)"),
            link("OPTIONS_REAL_5Y/SELL_STRANGLE_TRADES.html", "Short strangle — 2020–2025"),
        ],
        ("research",),
    ),
    card(
        "rr-playbook",
        "options",
        "Options buying sandbox — capital, R:R, charges",
        "Interactive sizing sandbox for NSE index options with Dhan-modelled charges and a monthly planner.",
        "Rates as of Oct 2026 · NSE index options",
        "Broker charges, lot size and R:R arithmetic · no market edge claimed",
        [link("OPTIONS_RR_PLAYBOOK/OPTIONS_RR_PLAYBOOK.html", "Open sandbox")],
        ("tool",),
    ),
    card(
        "tv-relvol",
        "options",
        "NSE relative-volume edge — fade rule & watchlists",
        "What happens after a rel-vol explosion: the short fade, a regime filter, a long hunt and next-day lists.",
        "1,939 spikes · Oct 2025 → Oct 2026",
        "NSE daily bars + 5-minute Upstox timing · OLHC open→close returns · bootstrap CIs",
        [
            link("TV_SCAN_RELVOL/RELVOL_EDGE_report.html", "Rel-vol edge (main)"),
            link("TV_SCAN_RELVOL/REGIME_RULE.html", "Regime filter — v2"),
            link("TV_SCAN_RELVOL/WATCHLIST_TOMORROW.html", "Next-day watchlist"),
            link("TV_SCAN_RELVOL/muse_long_hunt/LONG_HUNT_report.html", "Long hunt"),
            link("TV_SCAN_RELVOL/muse_symbols/SYMBOLS_report.html", "Ten symbols"),
            link("TV_SCAN_RELVOL/muse_timing/TIMING_report.html", "Entry / exit timing"),
        ],
        ("scan", "research"),
    ),
    card(
        "heatmap-concepts",
        "options",
        "Heatmap concepts — pick one",
        "Six heatmap treatments of the same 12-sector × 14-stock grid, with screen and export trade-offs.",
        "Design study · Nov 2026",
        "1600×900 @150 dpi · dark theme · same palette anchors in every variant",
        [link("heatmap_concepts/index.html", "Open concepts")],
        ("tool",),
    ),
    card(
        "heatmap-colormaps",
        "options",
        "Colormap gallery — pick a ramp",
        "Seventeen colormaps applied to the same signed grid, recommended for screen, CVD and export.",
        "Design study · Nov 2026",
        "12-sector × 14-stock grid · 1600×900 @150 dpi · 162-cell label test",
        [link("heatmap_colormaps/index.html", "Open gallery")],
        ("tool",),
    ),
    card(
        "patterns-visual",
        "options",
        "Chart patterns — visual audit",
        "One real detected hit per pattern, drawn on Upstox V3 candles with detector boundaries.",
        "Sample through 2026-10-01",
        "Upstox V3 candles · one hit per pattern · real detector trendlines",
        [link("patterns_visual/index.html", "Open audit")],
        ("tool",),
    ),

    card(
        "mnq-w-pattern-dec-2026",
        "other",
        "MNQ W / Inverse W — December 2026 day-by-day",
        "Every deduplicated confirmed W and Inverse W on MNQ=F across 5m, 15m, 30m and 1h under the stricter geometry contract, grouped by IST day with individual five-point pattern charts (L→B1/T1→P→B2/T2→R), tables and 1:2 bracket-plan outcomes; only compact local structures are charted, uncharted raw events stay in CSV/JSON, charts use adaptive height (fixed 11.5in width, taller for longer spans), and a Daily RR calendar section summarises per-day net R with rr_calendar.csv/rr_by_event.csv exports.",
        "2026-12-01 → 2026-12-19 IST · MNQ=F · 17 IST day sections · 16 charted dates (Dec 19 no data) · Daily RR calendar section",
        "Yahoo MNQ=F intraday 5m/15m/30m/1h · all ordered pivot pairs · neckline from central pivot P with wick tolerance max(0.05% of price, 0.1 ATR) · paired-pivot side ≥0.55 of depth · second-pivot hold · L = local neckline crossing bar with single last-bar fallback (not a distant pivot) · confirmation within max(25, 3×span) bars · causal · min paired span 4 bars (two 2-bar inner legs) · 197 raw confirmed/deduped signals (100 W + 97 IW) · compact gate for both directions: outer leg ≤24 bars, pivot-to-pivot span ≤20 bars, confirmation ≤max(12, span) + 2-bar grace, total ≤48 bars, max_gap_hours ≤4.0 (no weekend/holiday session gap) · post-confirmation hold gate: next bar close must hold beyond the neckline within max(0.05% of neck, 0.1×ATR) · 159 compact passers · 128 charted = 73 W + 55 IW (IW also passes the outer M-symmetry gate: outer price diff ≤0.35%, depth fractions 0.02–1.00) · 69 raw-only in CSV/JSON · observed max span 45 bars / max gap 2h; independent audit of the 128 charted PASSED (max span 45, max gap 2h, 0 bracket mismatches, browser 128/128) · charted quality A+ 6 / A 62 / B 36 / C 1 / D 23 (formula 100×(0.35·side + 0.30·tight + 0.10·compact + 0.10·outer + 0.15·wick), wick_score = 1−min(1, avg_wick/0.50); grades A+ ≥90 / A ≥80 / B ≥65 / C ≥50 / D; wick-dominated forced D with displayed score capped at 49; hold3_pass exported — charted True 100 / False 28, True 35 TP / 49 SL / 16 open, False 3 TP / 23 SL / 2 open; table adds Wick avg/max and Hold 3) · 1:2 bracket plan: entry = breakout close, stop = B2/T2 structural, target = ±2R, same-day stop-first ordering → TP +2R / SL −1R / open 0R = 38 TP / 72 SL / 18 open, net +4.00R · Daily RR calendar <section id='rr-calendar'>: Dec 2026 Mon–Sun grid (31 day cells / 5 week rows + weekly summary column, summary cards, legend), best day +7.00R (Dec 3), weakest −5.00R (Dec 14) · adaptive chart height: fixed width 11.5in, height = min(10.5, 4.7 + 0.05×max(0, plotted_bars−50)) inches (517–1155px at 110dpi), no vertical squeeze on long spans · Dec 12 charted (5m IW D · 49); Dec 19 no data · Dec 7 weekend-bridging W and long multi-day Dec 3 30m W remain raw-only · clear Dec 1 5m W #6 L11:25 (27143.75), Dec 2 15m W #10 + 15m IW #4 L22:45 (27404.25), Dec 9 14:35–18:05 5m W #9, Dec 16 05:10–08:05 5m W #3 retained · Dec 3 5m W #10 textbook 17:35–18:30 charted A+ · 96/100 (L 27,139.00 → B1 27,028.00 → P 27,088.00 → B2 27,012.25 → R 27,143.50, bracket target hit 20:05); Dec 3 5m W #11 21:35 wick-dominated D · 49/100 · Dec 4 compact 5m W L14:35 #10 (span 12)",
        [link("MNQ_W_PATTERN/MNQ_W_PATTERN_report.html", "Open day-by-day report")],
        ("research", "partial"),
    ),
    card(
        "mnq-pattern-research",
        "other",
        "MNQ chart-pattern research — what works (and doesn't)",
        "Ten parallel research lanes testing 49 registered chart-pattern detectors on MNQ=F across 5m/15m/30m/60m and daily, with direction-matched baselines, costs, multiplicity control and episode de-overlap, plus W / Inverse W validation and detector QA. The HTML report embeds a 68-asset visual gallery: 8 overview/QA charts, 10 per-lane analysis charts, 44 real MNQ detector example charts across 7 pattern families and 6 schematic sheets covering all 49 patterns, with manifests/scripts under figures/ and scripts/ (68/68 images verified loaded at 1600px, 0 broken).",
        "MNQ=F · 2026-10-09 → 2026-12-18 UTC · ~70 days / ~61 sessions intraday · extended 2.4y 60m + 2y daily (W/IW) · 5y daily (daily lane) · 10 lanes + 8 follow-up correction reports",
        "Cached 5m/15m/30m/60m bars · ≈24k deduped events across lanes (overlapping, not independent) · causal scans, next-open entries, cooldowns, freshness caps · base round-turn cost 1.25 pts ($2.50) · Bonferroni/BH across dozens–hundreds of cells",
        [link("MNQ_PATTERN_RESEARCH/MNQ_PATTERN_RESEARCH_report.html", "Open unified evidence report")],
        ("research", "partial"),
        "No reliable standalone edge survives the full gate stack. W / Inverse W: 795 confirmed events / 517 clusters, +20-bar edge +0.001%, CI −0.093..+0.092, p=.51. Best leads are watch-list only (5m bullish harami, 15m evening star, daily bullish ABCD, 30m inverse H&S). Detector QA: 8/49 never fire, 7 fire <5 times, 7 repaint by scan-edge anchoring, 29.0% of targets are >5 ATR away, 25.7% of episodes are status failed. Companion LEARNINGS.md and pattern_verdicts.csv sit in the same folder.",
    ),
    card(
        "trendline-fvg",
        "other",
        "Trendline + FVG Break — NIFTY / Gold / MNQ",
        "Trendline break with fair-value-gap confluence, charted per signal with the extended trendline, shaded FVG, entry/SL/TP lines and exit marker; strategy `trendline_fvg` is registered in Backtest.",
        "NIFTY 250 signals · GOLD (GC=F) 106 · MNQ=F 120 · 180 charts verified loading (cap 60 per instrument)",
        "Intraday paths · min_touches 2 · side both · max_trendline_age 180 · max_hold_bars 200 · 1:2 bracket · generated from reports/TRENDLINE_FVG/generate_trendline_fvg_report.py",
        [link("TRENDLINE_FVG/index.html", "Open trendline + FVG reports")],
        ("research", "partial"),
    ),
    card(
        "mnq-ict",
        "other",
        "MNQ ICT setups — sweep → iFVG → LRL",
        "Liquidity-sweep research across versions, October setups and winner/loser showcases.",
        "MNQ RTH 1-min Jan–Apr 2026 · October 2026 setups",
        "1-minute MNQ · sweep → displacement FVG → LRL target · v1–v3 variants",
        [
            link("MNQ_ICT_SETUPS/MNQ_ICT_SETUPS_report.html", "Main report (1–9 min)"),
            link("MNQ_ICT_SETUPS/oct2026/OCT2026.html", "Oct 2026 — all 313 setups"),
            link("MNQ_ICT_SETUPS/oct13like/OCT13LIKE.html", "Oct-13-like — 24 W / 24 L"),
            link("MNQ_ICT_SETUPS/oct13trades/OCT13_TRADES.html", "Oct-13 trades"),
            link("MNQ_ICT_SETUPS/best/BEST_CANDIDATE.html", "Best candidate"),
            link("MNQ_ICT_SETUPS/v1/MNQ_ICT_SETUPS_report_v1.html", "v1 report"),
            link("MNQ_ICT_SETUPS/v2/MNQ_ICT_SETUPS_report_v2.html", "v2 report"),
            link("MNQ_ICT_SETUPS/v2/MNQ_ICT_SETUPS_demo.html", "v2 demo"),
            link("MNQ_ICT_SETUPS/v3/V3_STRATEGY.html", "v3 strategy"),
            link("MNQ_ICT_SETUPS/v3/V3_BREAKOUT_report.html", "v3 breakout — Oct 2026"),
            link("MNQ_ICT_SETUPS/v3/LRL_REFINED_report.html", "LRL refined — 60 days"),
            link("MNQ_ICT_SETUPS/v3/LRL_LAST10D_report.html", "LRL last 10 days"),
            link("MNQ_ICT_SETUPS/v3/STRATEGY_SHOWCASE.html", "Strategy showcase"),
        ],
        ("backtest", "fragile"),
    ),
    card(
        "mnqu6-trade-review",
        "other",
        "MNQU6 trade review — Performance.csv",
        "Baseline review of the 66-trade MNQU6 log with P&L, win rate, profit factor and a yfinance overlay.",
        "2026-08-27 13:53 → 2026-09-02 14:03 ET · 66 trades",
        "Performance.csv · MNQU6 tick $0.25 · NQ=F 5m ET overlay",
        [link("MNQU6_TRADE_REVIEW/report.html", "Open review")],
        ("backtest",),
    ),
    card(
        "mnqu6-deep",
        "other",
        "MNQU6 deep review — every trade",
        "All 66 trades reviewed three to four at a time by sixteen agents, with the halt window checked.",
        "2026-08-27 13:53 → 2026-09-02 14:03 ET · 66 trades",
        "16 parallel agents · yfinance NQ=F 5m ET · 17:00–18:00 halt verified",
        [link("MNQU6_DEEP_REVIEW/report.html", "Open deep review")],
        ("backtest",),
    ),
    card(
        "mnqu6-per-trade",
        "other",
        "MNQU6 — what we did vs what should be done",
        "Side-by-side candle charts for all 66 trades: the actual entry and the ideal handling of the same setup.",
        "2026-08-27 → 2026-09-02 ET · 66 trades",
        "NQ=F 1-minute ET · expanded VW side-by-side · 16 agents",
        [link("MNQU6_PER_TRADE_REVIEW/report.html", "Open per-trade review")],
        ("backtest",),
    ),
    card(
        "mnqu6-ideal",
        "other",
        "MNQU6 ideal backtest — 2pm IST",
        "The ideal bearish-bias handling of 2 Sep 2026 from 2pm IST, compared with the four actual afternoon trades.",
        "2026-09-02 12:00–17:00 IST",
        "NQ=F 1-minute · 5 ideal trades · +$1,224 ideal vs −$134 actual",
        [link("MNQU6_BACKTEST_IDEAL/report.html", "Open ideal backtest")],
        ("backtest",),
    ),
    card(
        "mnqu6-ideal-per-trade",
        "other",
        "MNQU6 ideal — per-trade charts",
        "The eight ideal trades charted one per page, with entries, stops, targets and R multiples.",
        "2026-09-02 12:00–17:00 IST",
        "NQ=F 1-minute · 8 ideal trades · 1.5–11R",
        [link("MNQU6_BACKTEST_IDEAL_PER_TRADE/report.html", "Open charts")],
        ("backtest",),
    ),
    card(
        "gold-range",
        "other",
        "Gold 6–7am ET range sweep",
        "The final 6–7am range-sweep rule, the summary that led to it and the repair notes where it leaks.",
        "2023-02-07 → 2026-10-06 · 125 trades",
        "XAUUSD 1-minute Dukascopy · $0.30/oz round-trip spread · P&L in R",
        [
            link("GOLD_6AM_RANGE/GOLD_6AM_RANGE_report.html", "Summary (main)"),
            link("GOLD_6AM_RANGE/FINAL_STRATEGY.html", "Final strategy"),
            link("GOLD_6AM_RANGE/REPAIR.html", "Repair notes"),
        ],
        ("backtest",),
    ),
    card(
        "smc-1min",
        "other",
        "SMC 1-minute — all candles, 5R hold",
        "Five full 24-hour NQ sessions with every one-minute candle and the SMC 5R-hold trades.",
        "2026-08-26 → 2026-09-01 · 5 sessions",
        "NQ=F 1-minute IST · 1,370 candles per session · range > 60 · 5R hold",
        [link("SMC_1MIN_RANDOM5/report.html", "Open report")],
        ("backtest",),
    ),
    card(
        "backtest-levels",
        "other",
        "ONH / ONL breakout backtest",
        "Overnight-high / overnight-low breakout test on ES and NQ with a 1R target and 16:00 flat.",
        "2026-06-01 → 2026-08-29",
        "yfinance 1-hour ES / NQ · 54 / 51 trades · first NY break · one trade per day",
        [
            link("BACKTEST_LEVELS/report.html", "Backtest (main)"),
            link("BACKTEST_LEVELS/trades_showcase.html", "Trade showcase"),
        ],
        ("backtest",),
    ),
    card(
        "orb-es",
        "other",
        "ES / MNQ opening-range breakout showcase",
        "Opening-range breakout backtests across weekly windows, random baselines and MNQ variants.",
        "Aug–Sep 2026 windows · ES / MNQ",
        "Per-window trade showcases · random-entry baselines · 1-minute futures",
        [
            link("ORB_ES_showcase/orb_es_showcase.html", "ES ORB showcase (main)"),
            link("ORB_ES_showcase/orb_this_week.html", "This week"),
            link("ORB_ES_showcase/orb_last_week.html", "Last week"),
            link("ORB_ES_showcase/orb_week_before.html", "Week before"),
            link("ORB_ES_showcase/orb_august_2026.html", "August 2026"),
            link("ORB_ES_showcase/orb_yesterday_2026-08-25.html", "2026-08-25"),
            link("ORB_ES_showcase/orb_random.html", "Random baseline"),
            link("ORB_ES_showcase/orb_netweb.html", "NETWEB"),
            link("ORB_ES_showcase/orb_netweb_random_baseline.html", "NETWEB random baseline"),
            link("ORB_ES_showcase/orb_netweb_80_random.html", "NETWEB 80 random"),
            link("ORB_ES_showcase/ict_mnq_showcase.html", "ICT/MNQ showcase"),
            link("ORB_ES_showcase/double_bottom_mnq.html", "Double bottom — MNQ"),
        ],
        ("backtest",),
    ),
    card(
        "es-nq-course",
        "other",
        "ES & NQ session-and-edge course",
        "Six-chapter course on how the CME day works, overnight edge, Europe's lean, the NY engine and weekly replay.",
        "Self-paced · ES / NQ 1-hour sessions",
        "Chapters 01–06 with GSAP demos · 2026 session examples",
        [
            link("ES_NQ_GSAP_COURSE/index.html", "Course index (main)"),
            link("ES_NQ_GSAP_COURSE/01-foundations.html", "01 · Foundations"),
            link("ES_NQ_GSAP_COURSE/02-overnight-edge.html", "02 · Overnight edge"),
            link("ES_NQ_GSAP_COURSE/03-europe-lean.html", "03 · Europe's lean"),
            link("ES_NQ_GSAP_COURSE/04-ny-rth-engine.html", "04 · NY RTH engine"),
            link("ES_NQ_GSAP_COURSE/05-correlation-beta.html", "05 · Correlation & beta"),
            link("ES_NQ_GSAP_COURSE/06-weekly-replay.html", "06 · Weekly replay"),
        ],
        ("course",),
    ),
]


def display_path(path: Path) -> str:
    try:
        return path.relative_to(ROOT).as_posix()
    except ValueError:
        return str(path)


def discover_html(reports: Path | None = None) -> list[Path]:
    reports = reports or REPORTS
    return sorted(
        p for p in reports.rglob("*.html")
        if p.is_file() and p.resolve() != OUTPUT.resolve()
    )


def registered_paths(cards: list[dict], reports: Path | None = None) -> list[Path]:
    reports = reports or REPORTS
    return [(reports / entry["path"]).resolve() for item in cards for entry in item["links"]]


def registry_errors(cards: list[dict], reports: Path | None = None) -> list[str]:
    """Every registry problem, not just the first, so one run shows the real state."""
    reports = reports or REPORTS
    errors: list[str] = []
    for item in cards:
        if not item["links"]:
            errors.append(f"card {item['slug']} has no links")
            continue
        for entry in item["links"]:
            path = (reports / entry["path"]).resolve()
            if not path.is_file():
                errors.append(f"registered target missing: {entry['path']}")
            elif path.suffix != ".html":
                errors.append(f"registered target is not HTML: {entry['path']}")
    return errors


def archive_is_absent(cards: list[dict], reports: Path | None = None,
                      output: Path | None = None) -> bool:
    """True only for an unpopulated local archive: nothing registered, no HTML, no index.

    A partially deleted archive must keep failing, so any surviving artifact or a
    generated index makes this False.
    """
    reports = reports or REPORTS
    output = output or OUTPUT
    if output.is_file() or discover_html(reports):
        return False
    return not any(path.is_file() for path in registered_paths(cards, reports))


def file_title(path: Path) -> str:
    text = path.read_text(encoding="utf-8", errors="replace")
    for pattern in (r"<title[^>]*>(.*?)</title>", r"<h1[^>]*>(.*?)</h1>"):
        match = re.search(pattern, text, re.S | re.I)
        if match:
            value = re.sub(r"<[^>]+>", "", match.group(1))
            value = re.sub(r"\s+", " ", html.unescape(value)).strip()
            if value:
                return value[:120]
    return path.stem.replace("_", " ").replace("-", " ").title()


def auto_cards(registered: set[Path]) -> list[dict]:
    cards = []
    for path in discover_html():
        if path in registered:
            continue
        rel = path.relative_to(REPORTS).as_posix()
        written = datetime.fromtimestamp(path.stat().st_mtime, IST).strftime("%Y-%m-%d")
        cards.append(
            card(
                "auto-" + re.sub(r"[^a-z0-9]+", "-", rel.lower()).strip("-"),
                "other",
                file_title(path),
                "Artifact captured by the tree scan; its own page carries the scope and caveats.",
                f"File written {written}",
                f"File written {written} · no declared data window in the index registry",
                [link(rel, "Open artifact")],
                ("research",),
            )
        )
    return cards


PATH_DATE = re.compile(r"(?<!\d)(20\d{2}-\d{2}-\d{2})(?!\d)")


def valid_date(value: str) -> date | None:
    try:
        return date.fromisoformat(value)
    except ValueError:
        return None


def entry_date(item: dict, reports: Path | None = None) -> tuple[date, str]:
    """Newest date in the entry's paths, else registered date metadata, else mtime."""
    reports = reports or REPORTS
    candidates = []
    for entry in item["links"]:
        for match in PATH_DATE.findall(entry["path"]):
            parsed = valid_date(match)
            if parsed:
                candidates.append(parsed)
    if candidates:
        return max(candidates), "path"

    explicit = valid_date(item.get("date", ""))
    if explicit:
        return explicit, "metadata"

    mtimes = [
        datetime.fromtimestamp((reports / entry["path"]).stat().st_mtime, IST).date()
        for entry in item["links"]
        if (reports / entry["path"]).is_file()
    ]
    if mtimes:
        return max(mtimes), "mtime"
    return date.min, "unknown"


def sorted_cards(cards: list[dict], reports: Path | None = None) -> list[tuple[date, str, dict]]:
    """Flat newest-first ordering with a deterministic path tie-break."""
    rows = [(entry_date(item, reports)[0], item["links"][0]["path"], item) for item in cards]
    return sorted(rows, key=lambda row: (-row[0].toordinal(), row[1]))


CSS = """
:root{
  --bg:#000000;--surface:#13161C;--raised:#1F242D;--border:#2C313B;
  --text:#E8E8E8;--muted:#9B9B9B;--amber:#D9902A;--blue:#4A8FD8;
  --green:#2FA36B;--red:#E5606A;--violet:#8E80B8;--teal:#3B93AD;
  --yellow:#C9912F;
  --mono:ui-monospace,SFMono-Regular,"SF Mono",Menlo,Consolas,monospace;
}
*{box-sizing:border-box}
html{background:var(--bg);color-scheme:dark}
body{
  margin:0;background:var(--bg);color:var(--text);
  font:14px/1.55 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;
  -webkit-font-smoothing:antialiased;text-rendering:optimizeLegibility;
}
a{color:var(--blue);text-decoration:none}
a:hover{color:var(--amber);text-decoration:underline;text-underline-offset:2px}
.wrap{width:100%;max-width:1600px;margin:0 auto;padding:clamp(14px,2.4vw,32px)}
.eyebrow{
  margin:0 0 6px;color:var(--amber);font:600 10px/1.4 var(--mono);
  letter-spacing:.16em;text-transform:uppercase;
}
header.masthead{border-top:2px solid var(--amber);padding-top:18px}
h1{margin:0;font-size:clamp(26px,3.2vw,42px);line-height:1.05;letter-spacing:-.02em}
.lede{max-width:78ch;margin:10px 0 0;color:var(--muted);font-size:15px}
.stamp{
  margin-top:14px;display:flex;flex-wrap:wrap;gap:8px 18px;align-items:center;
  font:11px/1.5 var(--mono);color:var(--muted);
}
.stamp b{color:var(--text);font-weight:600}
.stats{
  display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));
  gap:1px;margin:22px 0 0;background:var(--border);border:1px solid var(--border);
}
.stat{background:var(--surface);padding:12px 14px;min-width:0}
.stat span{display:block;color:var(--muted);font:600 9px/1.4 var(--mono);letter-spacing:.12em;text-transform:uppercase}
.stat strong{display:block;margin-top:3px;font:600 20px/1.1 var(--mono);color:var(--text)}
.groups{display:flex;flex-wrap:wrap;gap:8px;margin:18px 0 0}
.groups span{
  display:inline-flex;align-items:center;gap:8px;max-width:100%;
  border:1px solid var(--border);background:var(--surface);border-radius:4px;
  padding:5px 10px;color:var(--text);font-size:12px;line-height:1.3;
}
.groups .count{color:var(--muted);font:10px var(--mono)}
.legend{
  margin:20px 0 0;border:1px solid var(--border);background:var(--surface);
  padding:14px 16px;border-radius:6px;
}
.legend h2{margin:0 0 10px;font-size:13px;letter-spacing:.02em}
.legend-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:8px 18px}
.legend-item{display:flex;gap:8px;align-items:flex-start;min-width:0;color:var(--muted);font-size:12px}
.legend-item .badge{flex:0 0 auto;margin-top:1px}
.list-wrap{margin:24px 0 0;border:1px solid var(--border);background:var(--surface);border-radius:6px;overflow-x:auto}
.list-head{
  display:flex;flex-wrap:wrap;gap:8px 16px;align-items:baseline;justify-content:space-between;
  padding:12px 14px;border-bottom:1px solid var(--border);
}
.list-head h2{margin:0;font-size:16px;letter-spacing:-.01em}
.list-head p{margin:0;color:var(--muted);font-size:12px}
table.list{width:100%;border-collapse:collapse;table-layout:fixed}
.list th{
  text-align:left;padding:8px 12px;border-bottom:1px solid var(--border);
  color:var(--muted);font:600 9px/1.4 var(--mono);letter-spacing:.12em;text-transform:uppercase;
  white-space:nowrap;
}
.list td{
  vertical-align:top;padding:8px 12px;border-bottom:1px solid var(--border);
  font-size:12px;line-height:1.45;min-width:0;overflow-wrap:anywhere;
}
.list tr:last-child td{border-bottom:0}
.list tbody tr:hover{background:rgba(31,36,45,.65)}
.list col.c-date{width:118px}
.list col.c-title{width:26%}
.list col.c-group{width:170px}
.cell-date{white-space:nowrap;font:600 12px/1.45 var(--mono)}
.cell-date time{color:var(--text)}
.cell-date .src{display:block;color:var(--muted);font:9px/1.3 var(--mono);letter-spacing:.06em;text-transform:uppercase}
.cell-title .title-link{color:var(--text);font-size:13px;font-weight:600}
.cell-title .title-link:hover{color:var(--amber)}
.cell-group{color:var(--muted);font-size:11.5px}
.badges{display:flex;flex-wrap:wrap;gap:4px;margin-top:4px}
.badge{
  display:inline-block;border:1px solid var(--border);border-radius:3px;
  padding:1px 5px;font:600 9px/1.6 var(--mono);letter-spacing:.08em;
  color:var(--muted);white-space:nowrap;
}
.b-main{color:var(--amber);border-color:rgba(217,144,42,.45);background:rgba(217,144,42,.12)}
.b-session{color:var(--blue);border-color:rgba(74,143,216,.45);background:rgba(74,143,216,.10)}
.b-research{color:var(--teal);border-color:rgba(59,147,173,.45);background:rgba(59,147,173,.10)}
.b-backtest{color:var(--violet);border-color:rgba(142,128,184,.45);background:rgba(142,128,184,.10)}
.b-paper{color:var(--blue);border-color:rgba(74,143,216,.45);background:rgba(74,143,216,.10)}
.b-scan{color:var(--green);border-color:rgba(47,163,107,.45);background:rgba(47,163,107,.10)}
.b-course{color:var(--yellow);border-color:rgba(201,145,47,.45);background:rgba(201,145,47,.10)}
.b-tool{color:var(--muted);border-color:var(--border);background:var(--raised)}
.b-partial,.b-missing,.b-fragile,.b-nofut,.b-nosensex{color:var(--red);border-color:rgba(229,96,106,.45);background:rgba(229,96,106,.08)}
.b-missing{border-style:dashed}
.links{display:flex;flex-wrap:wrap;gap:4px}
.links a{
  display:inline-block;max-width:100%;border:1px solid var(--border);border-radius:3px;
  background:var(--raised);padding:1px 6px;color:#C6D4E4;
  font:10.5px/1.55 var(--mono);overflow-wrap:anywhere;
}
.links a:first-child{border-color:rgba(217,144,42,.5);color:var(--amber)}
.links a:hover{border-color:var(--amber);color:var(--amber);text-decoration:none}
footer{margin:30px 0 8px;padding-top:16px;border-top:1px solid var(--border);color:var(--muted);font-size:11.5px}
footer code{color:var(--text);font-family:var(--mono);font-size:11px}
@media (max-width:560px){
  .wrap{padding:12px}
  .list col.c-date{width:96px}
  .list col.c-title{width:34%}
  .list col.c-group{width:110px}
  .list th,.list td{padding:7px 8px}
  .stats{grid-template-columns:repeat(2,minmax(0,1fr))}
}
@media print{
  body{background:#fff;color:#111}
  .list-wrap,.legend,.stat{background:#fff;border-color:#bbb}
  a{color:#0645ad}
}
"""


def badge_html(keys: tuple[str, ...]) -> str:
    out = []
    for key in keys:
        label, title = BADGES[key]
        out.append(f'<span class="badge b-{key}" title="{html.escape(title, quote=True)}">{label}</span>')
    return "".join(out)


DATE_SOURCE_LABELS = {
    "path": ("path", "Date extracted from the report path"),
    "metadata": ("registered", "Explicit date registered in reports_index.py"),
    "mtime": ("mtime", "No date in path; derived from file mtime"),
    "unknown": ("unknown", "No date available"),
}


def row_html(item: dict) -> str:
    day, source = entry_date(item)
    short, hint = DATE_SOURCE_LABELS[source]
    shown_date = day.isoformat() if source != "unknown" else "—"
    links = item["links"]
    primary = links[0]["path"]
    title = html.escape(item["title"])
    group_name, group_desc = GROUPS[item["group"]]
    chips = "".join(
        f'<a href="{html.escape(entry["path"], quote=True)}" '
        f'title="{html.escape(entry["label"], quote=True)}">{html.escape(entry["path"])}</a>'
        for entry in links
    )
    detail = " · ".join(dict.fromkeys(
        part for part in (item["purpose"], item["session"], item["window"], item["note"]) if part
    ))
    return f"""
<tr id="row-{html.escape(item['slug'], quote=True)}">
  <td class="cell-date"><time datetime="{shown_date}">{shown_date}</time><span class="src" title="{hint}">{short}</span></td>
  <td class="cell-title">
    <a class="title-link" href="{html.escape(primary, quote=True)}" title="{html.escape(detail, quote=True)}">{title}</a>
    <span class="badges">{badge_html(item['badges'])}</span>
  </td>
  <td class="cell-group" title="{html.escape(group_desc, quote=True)}">{html.escape(group_name)}</td>
  <td class="cell-links"><nav class="links" aria-label="Pages in {title}">{chips}</nav></td>
</tr>"""


def render(cards: list[dict], generated: str, page_count: int, linked_count: int) -> str:
    group_stats = []
    for key, (name, desc) in GROUPS.items():
        members = [c for c in cards if c["group"] == key]
        pages = sum(len(c["links"]) for c in members)
        group_stats.append((key, name, desc, members, pages))

    group_strip = "".join(
        f'<span>{html.escape(name)} <span class="count">{len(members)} entries · {pages} pages</span></span>'
        for _key, name, _desc, members, pages in group_stats
    )
    rows = "".join(row_html(item) for _day, _path, item in sorted_cards(cards))

    legend = "".join(
        f'<div class="legend-item"><span class="badge b-{key}">{label}</span><span>{html.escape(title)}</span></div>'
        for key, (label, title) in BADGES.items()
    )

    return f"""<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="dark">
<title>Reports index — every artifact under reports/</title>
<style>{CSS}</style>
</head>
<body>
<div class="wrap">
<header class="masthead">
  <p class="eyebrow">Alphashri · research archive</p>
  <h1>Reports index</h1>
  <p class="lede">Every standalone research artifact under <code>reports/</code> in a flat,
  newest-first list. Dates come from the report path, registered metadata or file mtime;
  only files that actually exist are linked, and incomplete data windows are labelled rather
  than smoothed over.</p>
  <div class="stamp">
    <span>Last generated <b>{html.escape(generated)}</b></span>
    <span><b>{len(cards)}</b> entries</span>
    <span><b>{page_count}</b> HTML pages</span>
    <span><b>{linked_count}</b> links verified</span>
  </div>
  <div class="stats">
    <div class="stat"><span>Artifacts</span><strong>{len(cards)}</strong></div>
    <div class="stat"><span>Pages</span><strong>{page_count}</strong></div>
    <div class="stat"><span>Groups</span><strong>{len(GROUPS)}</strong></div>
    <div class="stat"><span>Dead links</span><strong>0</strong></div>
  </div>
  <div class="groups" aria-label="Group counts">{group_strip}</div>
</header>

<section class="legend" aria-labelledby="legend-h">
  <h2 id="legend-h">Badge legend</h2>
  <div class="legend-grid">{legend}</div>
</section>

<main>
<div class="list-wrap">
  <div class="list-head">
    <h2 id="list-h">All reports — newest first</h2>
    <p>Date · Title · Group · Path / linked pages</p>
  </div>
  <table class="list" aria-labelledby="list-h">
    <colgroup><col class="c-date"><col class="c-title"><col class="c-group"><col></colgroup>
    <thead><tr><th scope="col">Date</th><th scope="col">Report</th><th scope="col">Group</th><th scope="col">Path / pages</th></tr></thead>
    <tbody>{rows}</tbody>
  </table>
</div>
</main>

<footer>
  Generated by <code>scripts/market/reports_index.py</code>. Every href was resolved against the
  filesystem at build time; the page uses inline CSS only, with no external fonts, scripts or requests.
</footer>
</div>
</body>
</html>
"""


class PageParser(HTMLParser):
    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.hrefs: list[str] = []
        self.ids: set[str] = set()
        self.text: list[str] = []
        self.scripts = 0

    def handle_starttag(self, tag, attrs):
        values = dict(attrs)
        if tag == "a" and values.get("href"):
            self.hrefs.append(values["href"])
        if values.get("id"):
            self.ids.add(values["id"])
        if tag == "script":
            self.scripts += 1

    def handle_data(self, data):
        self.text.append(data)


def validate(page_count: int, expected_hrefs: int) -> tuple[list[str], dict]:
    errors: list[str] = []
    if not OUTPUT.is_file():
        return [f"{OUTPUT} does not exist"], {}
    parser = PageParser()
    parser.feed(OUTPUT.read_text(encoding="utf-8"))
    text = re.sub(r"\s+", " ", " ".join(parser.text)).strip()
    lowered = text.lower()
    for token in ("todo", "tbd", "fixme", "lorem ipsum", "placeholder"):
        if token in lowered:
            errors.append(f"placeholder token found: {token}")

    resolved: set[Path] = set()
    for href in parser.hrefs:
        if href.startswith("#"):
            if href[1:] not in parser.ids:
                errors.append(f"anchor target missing: {href}")
            continue
        if "://" in href or href.startswith("javascript:") or href.startswith("mailto:"):
            errors.append(f"non-local href: {href}")
            continue
        target = (REPORTS / href.split("#", 1)[0]).resolve()
        try:
            target.relative_to(REPORTS.resolve())
        except ValueError:
            errors.append(f"href escapes reports/: {href}")
            continue
        if not target.is_file():
            errors.append(f"dead href: {href}")
            continue
        if target.suffix != ".html":
            errors.append(f"non-HTML target: {href}")
            continue
        resolved.add(target)

    discovered = {p.resolve() for p in discover_html()}
    missing = sorted(p.relative_to(REPORTS).as_posix() for p in discovered - resolved)
    for path in missing:
        errors.append(f"HTML file not linked: {path}")

    if parser.scripts:
        errors.append(f"{parser.scripts} script tag(s) present; the index must stay script-free")
    if "http://" in OUTPUT.read_text(encoding="utf-8") or "https://" in OUTPUT.read_text(encoding="utf-8"):
        errors.append("external URL present; index must be self-contained")
    if len(parser.hrefs) != expected_hrefs:
        errors.append(f"link count changed: rendered {len(parser.hrefs)} vs expected {expected_hrefs}")
    if len(resolved) != page_count:
        errors.append(f"resolved {len(resolved)} pages, expected {page_count}")

    stats = {
        "hrefs": len(parser.hrefs),
        "pages": len(resolved),
        "discovered": len(discovered),
        "scripts": parser.scripts,
    }
    return errors, stats


def skipped_non_html_dirs(reports: Path | None = None) -> list[Path]:
    reports = reports or REPORTS
    if not reports.is_dir():
        return []
    result = []
    for directory in sorted(p for p in reports.iterdir() if p.is_dir()):
        if not any(directory.rglob("*.html")):
            result.append(directory)
    return result


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="validate the existing index without writing")
    args = parser.parse_args()

    if archive_is_absent(CARDS):
        detail = (
            f"local reports archive is absent: 0 of {len(registered_paths(CARDS))} "
            f"registered artifacts exist under {display_path(REPORTS)} and "
            f"{display_path(OUTPUT)} was never generated"
        )
        if args.check:
            print(f"nothing to check: {detail}")
            return 0
        print(
            f"error: {detail}; refusing to write an index that would drop all "
            f"{len(CARDS)} registered cards",
            file=sys.stderr,
        )
        return 1

    errors = registry_errors(CARDS)
    if errors:
        for error in errors:
            print(f"error: {error}", file=sys.stderr)
        return 1

    registered = set(registered_paths(CARDS))
    extras = auto_cards(registered)
    cards = CARDS + extras
    discovered = discover_html()
    linked = sum(len(c["links"]) for c in cards)
    generated = datetime.now(IST).strftime("%d %b %Y · %H:%M IST")

    if not args.check:
        OUTPUT.write_text(render(cards, generated, len(discovered), linked), encoding="utf-8")

    errors, stats = validate(len(discovered), linked + len(cards))
    if errors:
        print("validation failed:", file=sys.stderr)
        for error in errors:
            print(f"  - {error}", file=sys.stderr)
        return 1

    group_counts = {key: sum(1 for c in cards if c["group"] == key) for key in GROUPS}
    print(f"index:        {display_path(OUTPUT)}")
    print(f"generated:    {generated}")
    print(f"cards:        {len(cards)} ({len(extras)} auto-discovered)")
    print(f"groups:       {len(GROUPS)}  " + " · ".join(f"{k}={v}" for k, v in group_counts.items()))
    print(f"html pages:   {stats['pages']} linked / {stats['discovered']} discovered")
    print(f"hrefs:        {stats['hrefs']} verified · scripts={stats['scripts']}")
    non_html = skipped_non_html_dirs()
    print(f"skipped:      {len(non_html)} directories with no HTML (data/CSV/MD only)")
    for directory in non_html:
        print(f"  - {directory.relative_to(ROOT)}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
