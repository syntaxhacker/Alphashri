# 52W Range Lab — screenshot evidence

Route: `/screener?view=vis&vis=range52` (QA login `qa@test.com` / `qa123`).
Viewports: 1600×1000 and 390×844. All PNGs are viewport captures (exact dimensions).

## States captured

| State | Covers | Files |
|---|---|---|
| `range-high` | Range mode, High side, default Known touch filter (2,792 with touch) | `range52-range-high-1600.png`, `range52-range-high-390.png` |
| `range-low` | Range mode, Low side (distance/sort/touch dates flip) | `range52-range-low-1600.png`, `range52-range-low-390.png` |
| `quadrant-high` | Quadrant mode, High side (plotted/off-axis/>365d/n-a counts, legend "near high") | `range52-quadrant-high-1600.png`, `range52-quadrant-high-390.png` |
| `quadrant-low` | Quadrant mode, Low side (legend "near low") | `range52-quadrant-low-1600.png`, `range52-quadrant-low-390.png` |
| `range-both10` | Range mode, High side, Both ends >10d touch filter | `range52-range-both10-1600.png`, `range52-range-both10-390.png` |

## Dimensions & hashes

See `manifest.json` for per-file sha256. Every PNG is 1600×1000 or 390×844.

## Verification notes

- Touch count text (`range52-touch`) and last-touch dates (`range52-touch-*`) do not clip; `scrollWidth == clientWidth` at both viewports.
- Rails (`VIZ_GRID`) render; dot is centered on the track (translate-x fix) and remains visible at 0/100%.
- Quadrant excludes rows beyond 20% / 365d from the axes and reports them as off-axis / beyond 365d; missing touch rows reported as n/a.
- Filters (Known / Any / Untouched 10d / Untouched 30d / Both ends >10d) and distance presets verified against counts.
- High/Low switch changes distance text, sort order, touch dates and quadrant color/legend.
- No horizontal document overflow at 390; scroll cues expose off-screen filter chips.
- Failed/empty bulk leaves the list populated (effectiveTouch falls back to Any while bulk is null).

## Tests

`bunx vitest run src/components/market/Range52View.test.tsx src/components/market/range52Metrics.test.ts` → 2 files, 30 tests passed.
`bun run typecheck` → 0 errors.
