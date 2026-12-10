# Colormap gallery — which ramp for the signed sector grid?

Seventeen colour maps over **identical data and cell geometry**, so the only
variable is the colour. Same 12-sector × 14-stock grid, same ±9% scale, same
9 pt type, same 2 px gutters, same 1600×900 canvas as the concepts work.

Regenerate:

```bash
cd stock-screener-ui
.venv/bin/python reports/heatmap_colormaps/gallery.py
```

The generator reads every colour from `src/ui/palette.ts` at runtime, measures
each ramp (uniformity, pole separation under a deuteranopia projection, contrast
against a `#000` page), and **exits non-zero** if any drawn label falls under
4.5:1, if two text boxes overlap, if a glyph leaves the canvas, or if
`index.html` points at a file that is not there.

## How each column is measured

| column | measurement |
|---|---|
| **type** | *diverging* = `TwoSlopeNorm(vcenter=0)`; *sequential* = plain `Normalize(-9, 9)` |
| **perceptually uniform** | sequential: lightness must be monotone with `max step / mean step ≤ 1.6`. diverging: the two poles must be lightness-symmetric (`abs(ΔL*) ≤ 4`) so +3% and −3% are equally loud |
| **CVD-safe** | CIE76 ΔE between the ±3, ±5, ±7, ±9 poles after a Brettel-style deuteranopia projection. ≥ 40 safe · 20–40 weak · < 20 fails |
| **dark-theme fit** | share of the ramp with ≥ 1.5:1 contrast against `#000` (a cell that does not clear this is invisible), plus the share at `L* > 85` (glare) |
| **labels** | cells that can carry a value at 4.5:1 with off-white **or** near-black ink; the rest get no glyph by design |

## The table

| # | map | type | perceptually uniform? | CVD-safe? | dark-theme verdict | best use on this site |
|---|---|---|---|---|---|---|
| 01 | `site green / red` | diverging | yes (ΔL* 0.1, symmetric) | fails (ΔE 12, min 10) | good (96% seen, 0% glare) | Default for the Market map and every sector x stock grid — it is the only ramp that matches the tickers and deltas around it. |
| 02 | `blue / orange (CVD)` | diverging | yes (ΔL* 0.2, symmetric) | safe (ΔE 64, min 52) | good (96% seen, 0% glare) | Accessibility toggle for the same grids; drop-in for a user preference. |
| 03 | `coolwarm` | diverging | yes (ΔL* 0.0, symmetric) | safe (ΔE 87, min 57) | partial (100% seen, 17% glare) | Printed/light-background exports of the same data; not the on-screen default. |
| 04 | `RdBu_r` | diverging | yes (ΔL* 0.1, symmetric) | safe (ΔE 62, min 43) | partial (100% seen, 26% glare) | Report figures and screenshots; invert the attention hierarchy away from flat names. |
| 05 | `RdYlGn_r` | diverging | yes (ΔL* 3.9, symmetric) | fails (ΔE 16, min 5) | partial (100% seen, 30% glare) | Familiar to traders coming from spreadsheets — offer only as a legacy option. |
| 06 | `PiYG` | diverging | partial (poles ΔL* 6.8) | safe (ΔE 44, min 31) | partial (100% seen, 36% glare) | Categorical sector-relative views where nothing is good or bad; not P&L. |
| 07 | `BrBG` | diverging | yes (ΔL* 2.0, symmetric) | safe (ΔE 44, min 31) | partial (100% seen, 30% glare) | Correlation or spread panels, where 'warm' must not read as 'bad'. |
| 08 | `seismic` | diverging | no (poles ΔL* 20.6) | safe (ΔE 127, min 86) | partial (88% seen, 10% glare) | Single-chart anomalies (one heat strip), never a full screener grid. |
| 09 | `viridis` | sequential | yes (1.2× L* step) | safe (ΔE 102, min 54) | good (96% seen, 9% glare) | Non-directional metrics only: RSI, ATR percentile, IV rank, volume ratio. |
| 10 | `magma` | sequential | yes (1.3× L* step) | safe (ΔE 97, min 79) | partial (80% seen, 11% glare) | Depth/intensity panels on a panel background (#13161C), not on the page. |
| 11 | `inferno` | sequential | yes (1.2× L* step) | safe (ΔE 113, min 90) | partial (79% seen, 11% glare) | Density surfaces (OI, volume footprints) where labels are not needed. |
| 12 | `plasma` | sequential | yes (1.3× L* step) | safe (ΔE 134, min 86) | good (96% seen, 10% glare) | A sequential ramp that still needs inline values. |
| 13 | `cividis` | sequential | yes (1.3× L* step) | safe (ΔE 92, min 42) | good (96% seen, 8% glare) | Default sequential when the audience is unknown or colour-blind. |
| 14 | `turbo` | sequential | no (L loops, 2.4×) | safe (ΔE 91, min 58) | partial (98% seen, 23% glare) | Not recommended for magnitude here; keep for aesthetic-only graphics. |
| 15 | `cubehelix` | sequential | yes (1.6× L* step) | safe (ΔE 71, min 47) | partial (84% seen, 18% glare) | Print/greyscale fallback of a sequential metric. |
| 16 | `gnuplot2` | sequential | partial (1.7× uneven) | safe (ΔE 143, min 100) | partial (84% seen, 18% glare) | Legacy parity with gnuplot output; otherwise skip. |
| 17 | `thermal_r` | sequential | partial (1.7× uneven) | safe (ΔE 86, min 54) | partial (90% seen, 18% glare) | Sequential intensity where low values are meant to disappear (activity, flow). Not for signed data. |

Every cell figure is 1600×900. The contact sheet is
`00-colormap-contact-sheet.png` (1760×1624) —
4 wide rather than 4×4, because 17 maps exceed the 16 slots of a 4×4 grid.

## Recommendation, in order

1. **`site green / red`** — the house pair, and the only ramp whose luminance
   ladder is solved rather than inherited. Magnitude reads as lightness inside
   each half, the mid-tone is the panel surface so flat names recede instead of
   glowing, and no cell is neon. Measured: poles ΔL* 0.1, symmetric,
   162/162 cells labelable — the only diverging map here
   that labels **every** cell without dimming one. Keep it as the default, with
   the caveat the table states plainly: fails under
   deuteranopia (ΔE 12, min 10) means sign is lost and only
   lightness ordering survives, so the blue/orange ramp is the accessibility
   switch, not an optional extra.
2. **`RdBu_r`** for anything exported (PNG/PDF/report). It is the one diverging
   map here with a genuinely dark blue/red pair plus near-white centre: it reads
   correctly on a light page *and* in a dark figure, which a report needs.
   `coolwarm` is the softer alternative — ΔL* 0.0, symmetric, and
   100% seen, 17% glare versus RdBu's 100% seen, 26% glare.
3. **`cividis`** for every *non-directional* metric (RSI, ATR percentile, IV rank,
   volume ratio). 1.3× L* step, safe under
   deuteranopia (ΔE 92, min 42), and the only sequential ramp that
   never asks the reader to decode a hue. `viridis` is the acceptable second if
   the team prefers the familiar one — it labels 103/162 cells
   against cividis 96/162: both are value-and-colour ramps, not
   value-and-label ramps.

Rejected for this grid: `turbo` (L loops, 2.4× — two values can
share a brightness), `seismic` (poles ΔL* 20.6), `RdYlGn_r`
(ΔE 16, min 5 and ΔE 12, min 10: sign
collapses under deuteranopia — the blue/orange build is
ΔE 64, min 52, about the ceiling for a two-hue ramp held at
equal lightness), `gnuplot2` (1.7× uneven,
84% seen, 18% glare), and every sequential map applied to signed
returns — see `90-signed-data-misuse.png`.

## thermal reversed — what was actually rendered

`colorcet` is **not installed** in this environment (checked at runtime; nothing
was pip-installed). `thermal_r` here is therefore an explicit 8-stop
**approximation** of colorcet's control points — white `#FBFAF7` → pale yellow
`#FBE38A` → orange `#F8A63A` → deep orange `#EE6A24` → red `#D6251C` → magenta
`#9E1A66` → purple `#5E1278` → near-black `#140820` — interpolated linearly over
256 stops. The shape is right (monotone, dark end at the bottom); the exact hue
trajectory is not byte-identical to colorcet's.

## Files

| file | notes |
|---|---|
| `00-colormap-contact-sheet.png` | all maps, 4 wide × 5 tall |
| `01`–`17-*.png` | one map per figure, 1600×900 |
| `90-signed-data-misuse.png` | viridis + thermal_r vs the site ramp on ±values (zero anchor) |
| `gallery.py` | generator + layout/contrast/inventory audit |
| `index.html` | dark gallery page, no external CSS/JS |
