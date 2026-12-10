# Heatmap design concepts — selection notes

Six directions for the dark screener, rendered from **identical data** so the
comparison is about design only. Pick one (or a mix — the recommendation at the
bottom suggests two surfaces, not one).

Regenerate any time:

```bash
cd stock-screener-ui
.venv/bin/python reports/heatmap_concepts/generate_concepts.py
.venv/bin/python reports/heatmap_concepts/generate_concepts.py --colorblind   # + blue/orange set
```

The script reads every colour from `src/ui/palette.ts` at runtime, so retuning
the palette re-renders these mocks without drift. It also runs a layout audit
(two text boxes overlapping, or any glyph off-canvas, fails the run) and prints
the minimum text/fill contrast across ~960 label/fill pairs.

---

## Palette anchors used

Read from `src/ui/palette.ts`, unchanged:

| token | hex | where it appears |
|---|---|---|
| `BG_COLOR` | `#000000` | page, every figure face |
| `SURFACE_COLOR` | `#13161C` | every tile's base colour before the alpha blend |
| `SURFACE_ALT_COLOR` | `#1F242D` | no-data tiles, raised header row, neutral band |
| `BORDER_COLOR` | `#2C313B` | separators, the header rule, legend ticks |
| `TEXT_COLOR` | `#E8E8E8` | titles, tickers, in-cell values |
| `TEXT_MUTED_COLOR` | `#9B9B9B` | sector labels, legends, footnotes |
| `POSITIVE_COLOR` | `#2FA36B` | every positive tile (blended, never flat) |
| `NEGATIVE_COLOR` | `#D94A55` | every negative tile (blended) |
| `PRIMARY` | `#D9902A` | index number, NET column, the RSI ramp |
| `INFO` | `#4A8FD8` | `--colorblind` positive stand-in |
| `#D9822B` (SCALE_ORANGE) | | `--colorblind` negative stand-in |

No new hex is invented except the deuteranopia orange `#D9822B`, which is
lifted from `SCALE_ORANGE` in the same file rather than made up.

### Two colour decisions worth keeping

**1. No tile is a saturated fill.** Every cell is
`blend(SURFACE, POSITIVE-or-NEGATIVE, α)`, so the darkest and lightest tiles
still sit on the surface ramp instead of on a neon swatch. That is what keeps a
14×12 grid from vibrating on `#000`.

**2. The diverging scales are iso-luminant, not iso-alpha.** Green `#2FA36B`
(luminance 0.28) and red `#D94A55` (0.22) are not equal weight — blending both
at the same alpha makes green always come out brighter, so a +3% tile looked
louder than a −3% tile. `iso_blend()` solves for equal *relative luminance*
and hues the result by sign. Measured: at every magnitude the two directions
are within 0.05 contrast of each other.

**Contrast floor.** Minimum across all figures is **4.52:1** (muted label on the
lightest green tile), against the 4.5 requirement. The top of the diverging ramp
is capped at luminance 0.128 for exactly this reason — a brighter extreme tile
drops the in-cell label to ~4.2:1.

---

## 01 — muted diverging (default candidate)

![](01-muted-diverging.png)

**Cell** 99×45 px · **grid** 14 × 12 · **values in every cell**

Quietest of the six. Continuous green→neutral→red, zero gridlines, 2 px gutters,
a thin gradient strip at the bottom instead of a boxed colorbar.

- **Use for** the general "what moved today" surface, and anywhere the grid is
  the main content rather than a sidebar widget.
- **Trade-off** the most honest magnitude read of the six, but the muted low end
  means a −0.4% and a +0.6% look nearly identical — that is intentional, and it
  is the right call for a screener where ±0.5% is noise.
- **Density** high: 168 numbers, all legible at 9 pt.
- **Mobile** poor as-is; 14 columns cannot reflow. Would need the tile variant.
- **Colourblind** green/red is the house convention and the primary contrast
  cue here is *luminance*, so a deuteranope can still order the grid correctly —
  they lose only the sign at the midpoint. `colorblind/01-…png` is the blue/orange
  build: `#4A8FD8` up / `#D9822B` down, same luminance scale.
- **Replaces** the Market map (per-sector heat block) and the sector×stock
  breakdown. This is the safest drop-in for the existing screener output.

## 02 — banded traffic-light

![](02-banded-traffic-light.png)

**Cell** 93×38 px · **5 flat bands** (≤−5, −5…−1, −1…+1, +1…+5, ≥+5) · numbers only on outliers

No gradient at all: five flat fills, 6 px gutters, bold-ish tickers, numbers only
where |Δ| ≥ 5%.

- **Use for** a wall-board or a glance-from-2-metres tile, and for anyone who
  thinks in buckets ("up a lot / up / flat / down / down a lot") rather than
  percentages.
- **Trade-off** loses magnitude inside a band — −1.2% and −4.8% are the same
  colour — so it must always be paired with a number somewhere (hover, tooltip,
  or the outlier labels retained here). Fastest to read, least informative.
- **Density** medium; the 6 px gutters are deliberate, they make the grid scannable
  rather than a solid slab.
- **Mobile** better than 01 — only five colours to hold in memory, and the
  outliers carry their own number.
- **Colourblind** the bands survive on lightness alone (each step is ~2× the
  previous luminance), so this is the most colourblind-robust of the diverging
  set even before the blue/orange variant. `colorblind/02-…png` provided.
- **Replaces** nothing wholesale — best as an optional "banded" display mode on
  the Market map for users who prefer it.

## 03 — annotated correlation

![](03-annotated-correlation.png)

**Cell** 76×46 px · lower triangle only · every ρ labelled to 2 dp · white cluster dividers

Masked upper triangle, rotated column labels, a compact vertical colorbar, and a
white hairline every 4 names to mark the three clusters (banks / IT / auto).

- **Use for** the sector-correlation drill-down and any "how does this book hang
  together" view. It is a *reading* surface, not a monitoring one.
- **Trade-off** the densest and most explicit option; every value is a real
  number, so it needs attention. Colour here is decoration on top of the digits —
  which is correct for correlation, where the interesting threshold (0.7) is
  precise and a gradient cannot express it.
- **Density** 78 labelled cells; masking the triangle halves the ink for the same
  information versus a full square.
- **Mobile** do not ship this to a phone — 12 columns of 76 px is 912 px minimum
  plus labels.
- **Colourblind** fully safe: the numbers carry 100% of the meaning, colour only
  accelerates the read. Blue/orange version is cosmetic here.
- **Replaces** the existing sector-correlation matrix. This is the strongest
  single improvement of the six, because the current matrix asks the user to
  estimate ρ from a colour.

## 04 — sequential metric (RSI)

![](04-sequential-rsi.png)

**Cell** 99×35 px · 0–100 amber ramp `surface → primary` · histogram of the distribution

Deliberately **not** green/red. RSI is non-directional — 85 is not "good", it is
stretched — so a diverging scale would lie. The ramp runs `#13161C` → `#D9902A`,
NaN cells stay on the raised surface, and a histogram of all values sits beside
the legend.

- **Use for** any non-directional metric: RSI, ATR percentile, IV rank, distance
  from 52W high, volume ratio. This is the *pattern* to reuse, not just a look.
- **Trade-off** monochrome sequential scales are harder to compare across two
  rows than diverging ones — brightness differences are subtler than hue
  differences. The histogram compensates by answering "is the market stretched?"
  in one glance, which the grid alone cannot.
- **Ramp cap** the amber stops at a 0.56 blend because a brighter fill drops the
  9 pt label under 4.5:1. The numbers and the histogram carry the precision the
  ramp cannot.
- **Density** high, and the value in every cell is what makes a sequential ramp
  acceptable — without labels, users cannot decode 20 steps of one hue.
- **Mobile** the histogram is the part that survives a narrow viewport; the grid
  would need to become a list.
- **Colourblind** neutral by construction — amber is discriminable in every form
  of CVD, and there is no sign to confuse.
- **Replaces** the RSI column in screener tables and the momentum tile. Also the
  right template for the report grids noted below.

## 05 — compact ticker tiles

![](05-compact-tiles.png)

**Tile** 111×53 px · no axes · 168 tiles sorted descending · 1 px separators

Two lines per tile (`TICKER` / `+2.4%`), sorted strongest→weakest, no axes, no
sector grouping. Near-flat tiles (|Δ| < 0.8%) drop their ticker to muted text.

- **Use for** a phone, a narrow sidebar, or a "top movers" strip. It is a ranked
  list that happens to be a grid — reading order is left-to-right, wrapping.
- **Trade-off** sorting destroys the sector structure, so you cannot ask "is the
  whole of IT green?" from this view. It also repeats tickers (a symbol can appear
  in several sector rows in the underlying data), which looks like a bug until you
  realise it is not deduplicated — for production this would need a per-symbol
  rollup, not a per-cell one.
- **Dimming** 52 near-flat tiles use `#9B9B9B` on their fill *only where that still
  clears 4.5:1*; the script checks each one and falls back to `#E8E8E8` otherwise.
  That conditional is the whole trick — naive dimming is where these designs
  usually break accessibility.
- **Density** lowest information per pixel of the six, highest legibility.
- **Mobile** the best of the six by a wide margin.
- **Colourblind** the ticker + number pair carries everything; colour is redundant.
- **Replaces** the "movers" widget and any symbol-tile grid. Not a replacement for
  a sector matrix.

## 06 — hybrid financial grid

![](06-hybrid-grid.png)

**Cell** 82×47 px · diverging tiles + a 190 px NET bar column · raised header row · column averages

The screener-table reading of the same data: sector names on the left, a raised
`#1F242D` header row, a zero-centred NET bar per row (scaled to the largest row),
and a COLUMN AVG footer.

- **Use for** the main screener table — it is the only variant that answers "and
  what is the row's verdict?" without the user doing mental arithmetic.
- **Trade-off** the NET bar is an aggregate of a *stock* column across sectors,
  which is arithmetically meaningless (HDFCBK and INFY are not comparable units
  across sector rows). In production this column should be the row's sector return
  (a real index number), and the footer should be the day's breadth — the layout
  is right, the aggregation semantics need to be wired to real data.
- **Density** high and structured; closest to how a desk actually reads a screen.
- **Mobile** the NET column is the part worth keeping when the grid collapses.
- **Colourblind** the NET bar can carry blue/orange on its own without touching
  the tiles' luminance scale.
- **Replaces** the screener result table. This is the recommended *table* surface
  if only one variant ships.

---

## Recommendation

These are two different jobs, and one image cannot do both:

1. **Screener table → 06 hybrid grid.** Server-side sortable columns, a row
   verdict on the right, totals underneath. It is the only variant that carries
   both magnitude and an aggregate.
2. **Market map / sector overview → 01 muted diverging** as the default, with
   **02 banded** as a per-user display mode. Both are the same data; 01 for
   analysis, 02 for monitoring.
3. **Sector correlation → 03 annotated.** Highest-value single change, because it
   replaces "guess the ρ from a colour" with the number.
4. **Any non-directional metric (RSI, ATR%, IV rank) → 04 sequential.** Do not
   paint these green/red; that is the one genuinely wrong answer available here.
5. **Narrow viewport / phone → 05 tiles**, with a per-symbol rollup before it
   ships.

## Colourblind summary

Green/red is the house convention (`#2FA36B` / `#D94A55`) and stays the default.
Three points on top of that:

- **01, 02, 05, 06** encode magnitude in *luminance* as well as hue, so a
  deuteranope can still rank the grid — they lose sign discrimination at the
  midpoint only. Measured: every positive/negative pair is within 0.05 contrast.
- **03 and 04** are safe without any change (numbers carry 03; 04 has no sign).
- **The fallback is built and rendered**, not just described: run
  `--colorblind` and `colorblind/01,02,06.png` appear with `#4A8FD8` /
  `#D9822B` at matched luminance. A theme toggle could ship these as a
  user preference with no other change to the components.

## Files

| file | size | notes |
|---|---|---|
| `01-muted-diverging.png` | 1600×900 | default candidate |
| `02-banded-traffic-light.png` | 1600×900 | 5 flat bands |
| `03-annotated-correlation.png` | 1600×900 | lower triangle, all ρ |
| `04-sequential-rsi.png` | 1600×900 | amber ramp + histogram |
| `05-compact-tiles.png` | 1600×900 | axis-free, ranked |
| `06-hybrid-grid.png` | 1600×900 | table + NET column |
| `00-contact-sheet.png` | 1720×1701 | 2×3 overview with names |
| `colorblind/01,02,06.png` | 1600×900 | blue/orange builds |
| `generate_concepts.py` | — | generator + layout/contrast audit |

All figures: `dpi=150`, `facecolor=#000000`, `bbox_inches="tight"`,
`pad_inches=0` — so the grid is exactly 1600×900 with no white or grey margin.

## What could not be rendered

Nothing is missing from the six briefs. Two notes on fidelity:

- **Fonts** are DejaVu Sans (matplotlib's bundled family). The product uses a
  system sans stack; DejaVu is slightly wider, so the ticker gutters here are
  pessimistic — real rendering will have a little more room, never less.
- **The NET column in 06 and the repeated tickers in 05** are layout
  demonstrations over synthetic data. Both need a real aggregation (sector index
  return / per-symbol rollup) before production; the visual treatment is correct,
  the arithmetic in the mock is illustrative.
