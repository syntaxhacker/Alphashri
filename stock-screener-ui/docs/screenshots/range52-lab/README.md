# Range52 Lab screenshots

Captured at 1600×1000 and 390×844.

States/files:
- Range/High: `range52-range-high-1600x1000.png`, `range52-range-high-390x844.png`
- Range/Low: `range52-range-low-1600x1000.png`, `range52-range-low-390x844.png`
- Both-ends: `range52-both-ends-1600x1000.png`, `range52-both-ends-390x844.png`
- Quadrant/High: `range52-quadrant-high-1600x1000.png`, `range52-quadrant-high-390x844.png`

Design:
- Capsule track with Low/High labels, filled low→current segment, vertical marker.
- The row carries a `Latest H 5d` / `Latest L 22d` chip; the full `H / L last touch` line stays on wide screens.
- Touch filters include `Latest high`, `Latest low`, `Touched 10d` and `Touched 30d`, alongside the untouched filters.
- Quadrant caps tile logos at the top 40 by market cap; the legend says so and the tooltip loads any hovered logo.
- Compact at 390; no new image requests beyond the top-40 quadrant cap.

Capture base head: `26135b6e`.
