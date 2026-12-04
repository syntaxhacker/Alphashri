# Logo market screenshots

Captured at 1600×1000 and 390×844 for the stored-local-logo wiring.

States/files:
- Movers card rows: `movers-1600x1000.png`, `movers-390x844.png`
- Market table symbol column: `market-table-1600x1000.png`, `market-table-390x844.png`
- Range Lab Range/High list: `range-lab-range-high-1600x1000.png`, `range-lab-range-high-390x844.png`
- Range Lab Quadrant/High: `range-lab-quadrant-high-1600x1000.png`, `range-lab-quadrant-high-390x844.png`
- RSI×ADX quadrant: `rsi-adx-quadrant-1600x1000.png`, `rsi-adx-quadrant-390x844.png`

Verification:
- Local logos render from `/api/logos/{logoid}.svg` (200 responses).
- Avatars are circular and not stretched; no name/price overlap.
- Quadrant image symbols are limited to the top 40 by market cap per view.
- Missing logoids fall back to initials/circles.

Image request bound: max 40 quadrant images per view; table/list use lazy loading.
Capture base head: `4ac84fa1`.
See manifest.json for sha256 and dimensions.
