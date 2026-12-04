# Logo patterns screenshots

Captured at 1600×1000 and 390×844.

States/files:
- Grid: `patterns-grid-1600x1000.png`, `patterns-grid-390x844.png`
- List: `patterns-list-1600x1000.png`, `patterns-list-390x844.png`
- Matrix: `patterns-matrix-1600x1000.png`, `patterns-matrix-390x844.png`
- Chart header: `patterns-chart-header-1600x1000.png`, `patterns-chart-header-390x844.png`

Verification:
- Local avatars from `/api/logos/symbol/{symbol}.svg` (initials fallback).
- Grid 20px, list 18px, matrix 16px, chart header 16px.
- Lazy loading; no external TradingView requests.

Image request bound: one per visible card/row plus chart header.
Capture base head: `4ac84fa1`.
