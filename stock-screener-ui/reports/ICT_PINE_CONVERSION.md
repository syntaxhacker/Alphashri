# Pine → Python conversion: LuxAlgo `ict.pine` (ICT Concepts)

**Date:** 2026-11-27 · **Scope:** read-only conversion of the root `ict.pine` (LuxAlgo "ICT Concepts", 1,144 lines, Pine v5) into a pure-Python package at `scripts/research/ict_pine/`.
**Verdict:** the signal logic is verified against two independent implementations — the 6-file test suite and a separate 8-test verifier — on synthetic and real NQ 1m data. This is **not** verified against TradingView's on-chart plot (see [Deviations / limits](#deviations--limits)).

---

## What was converted

The full Pine indicator was ported module-by-module into `scripts/research/ict_pine/`, with a single assembly entry point `compute_ict(df, *, swing_length=5, ob_length=10, strict_fvg=True)`. The port is pure computation: it takes an OHLC `pandas.DataFrame`, does not mutate it, and returns a JSON-friendly dict of plain lists/dicts and scalars. Nothing is published before the bar that confirms it — forward-looking Pine state (the `active` FVG flag, a mutable zigzag, a box's later `count`) is either omitted or frozen as a snapshot emitted at the confirming bar.

Line numbers below refer to the read-only root `ict.pine` (CC BY-NC-SA 4.0).

Three details of the original mattered and were preserved:

- **Per-feature lookbacks, not one global length.** Market Structures uses `len=5` (`ict.pine:25`, `draw(len)` line 527); Order Blocks uses `length=10` (`ict.pine:47`, `swings(length)` line 859). The FVG strict gate uses `perc_Body=0.36` with `meanBody=sma(body,5)` (`ict.pine:564-566`). `compute_ict` exposes these as `swing_length`, `ob_length` and `strict_fvg` respectively.
- **Pine's same-bar evaluation order.** `if ph` (line 353) is processed **before** `if pl` (line 409), so same-bar pivots must enter the zigzag high-first. Reversing them changes MSS/BOS breaks.
- **Killzones are Pine's, not the NYSE open.** NY 07:00–09:00 ET (`ict.pine:538`), London 07:00–10:00 and 15:00–17:00 Europe/London, Asia 10:00–14:00 Asia/Tokyo. Each window is evaluated in its own IANA zone; naive timestamps are treated as UTC.

---

## Module map

| File | Owns |
|---|---|
| `core.py` | ATR / body / true range, the `swings` os-state machine, `pivots`, and the `SwingPoint` type. |
| `killzones.py` | The four Pine session windows, per-zone mask and counts, each in its own time zone. |
| `structure.py` | Displacement bodies and the `aZZ` zigzag that yields MSS / BOS breaks. |
| `imbalance.py` | FVG with the strict gate, volume imbalance, BPR, FVG breaks, and new-week/new-day opening gaps (NWOG/NDOG). |
| `liquidity.py` | Equal-price buy-side / sell-side bands. |
| `orderblocks.py` | Bullish / bearish order blocks from swing legs and body geometry. |
| `fibonacci.py` | Retracement levels for adjacent opposite swings. |
| `__init__.py` | Input normalization, dependency-ordered calls to the submodules, JSON-friendly output, and `compute_ict`. |

The return shape is documented at the top of `__init__.py` and enumerated in `RESULT_KEYS` (13 keys): `meta`, `swings`, `displacement`, `structure`, `fvg`, `fvg_breaks`, `volume_imbalance`, `bpr`, `opening_gaps`, `liquidity`, `order_blocks`, `killzones`, `fibonacci`.

---

## API

```python
compute_ict(
    df,                 # OHLC DataFrame: lowercase, Capitalised, or o/h/l/c columns
    *,
    swing_length=5,     # Pine Market Structures len (ict.pine:25); pivots/liquidity lookback
    ob_length=10,       # Pine Order Blocks length (ict.pine:47)
    strict_fvg=True,    # require the middle FVG candle to be a displacement body
) -> dict
```

`swing_length` and `ob_length` must be positive integers; invalid values raise `ValueError`. A non-DataFrame input raises `TypeError`, and a missing OHLC column raises `ValueError`. `strict_fvg=False` keeps only the bare three-bar imbalance instead of applying Pine's body gate. `meta.params` echoes the three chosen values so a result is self-describing.

---

## Verification evidence

**Unit / integration suite — 69 passed across 6 files, 4.26 s.**

| Test file | Area |
|---|---|
| `tests/test_ict_pine_core.py` | ATR / body / TR, `swings` state machine, `pivots`, `SwingPoint`. |
| `tests/test_ict_pine_structure.py` | Displacement and `aZZ` MSS / BOS. |
| `tests/test_ict_pine_imbalance.py` | FVG gate, volume imbalance, BPR, breaks, gaps. |
| `tests/test_ict_pine_zones.py` | Killzones, liquidity, order blocks, fibonacci. |
| `tests/test_ict_pine_integration.py` | `compute_ict` assembly and output contract. |
| `tests/test_ict_pine_verify.py` | Independent verifier (see below). |

**Independent verifier — `tests/test_ict_pine_verify.py`, 8 tests.** It reproduces FVG, MSS/BOS and order blocks **exactly**, from a separate implementation of the Pine arithmetic, on:

- a seeded 400-bar synthetic series; and
- the last 5,000 real NQ 1m bars.

A no-lookahead check also passes: dropping the last 40 bars leaves every earlier event unchanged.

**Real-data smoke — last 20,000 rows of `experiments/data/duka_cache/usatechidxusd_1m.parquet`.** Deterministic, ~1.4–1.5 s per call. Counts:

| Feature | Count |
|---|---:|
| Swings | 2,486 |
| FVG | 2,515 |
| FVG breaks | 2,490 |
| Order blocks | 278 bull / 272 bear |
| Structure | 530 MSS / 458 BOS |
| Liquidity | 1,932 buy-side / 1,897 sell-side |
| Volume imbalance | 420 |
| Opening gaps | 4 |
| Fibonacci | 2,485 |

Zero inverted FVG zones and zero inverted order-block zones.

---

## Deviations / limits

These are deliberate non-matches of Pine's **rendering / mutable state**, not of signal logic:

- FVG box-extension merge (`ict.pine:607-609`) — a drawing-level merge of overlapping boxes.
- `per` last-500-bars draw window (`ict.pine:122-123`) — a visual lookback, not a computation input.
- Order-block removal after a breaker (`ict.pine:884-885`) — later-bar state; blocks carry only their creation geometry.
- IFVG mode — not ported.

`bpr`, `killzones` and displacement counts are **frame-level summaries**, not streams of point-in-time events; they describe the frame as a whole and will change when the frame changes.

**Principal limit:** verification is against two independent implementations of the Pine arithmetic, not against TradingView's on-chart plot. Exact agreement with the on-chart rendering is not claimed.

---

## How to run

```bash
.venv/bin/python -m pytest tests/test_ict_pine_*.py -q
```

A minimal call from the repo root:

```python
import pandas as pd
from scripts.research.ict_pine import compute_ict

df = pd.read_parquet(
    "experiments/data/duka_cache/usatechidxusd_1m.parquet"
).tail(20_000)

result = compute_ict(df)  # swing_length=5, ob_length=10, strict_fvg=True
print(len(result["swings"]), len(result["fvg"]), len(result["structure"]["mss"]))
```

---

## File ownership

One line per file, naming the lane that produced it:

- `core.py`, `killzones.py` — lane A.
- `structure.py` — lane B.
- `imbalance.py` — lane C.
- `liquidity.py`, `orderblocks.py`, `fibonacci.py` — lane D.
- `__init__.py` and `tests/test_ict_pine_integration.py` — lane E.
- `tests/test_ict_pine_verify.py` — lane F.
