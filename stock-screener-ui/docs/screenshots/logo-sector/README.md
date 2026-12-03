# Logo sector screenshots

Captured at 1600×1000 and 390×844 for stored-local-logo wiring.

States/files:
- Sector table: `sector-table-1600x1000.png`, `sector-table-390x844.png`
- Sector page top stocks: `sector-page-top-stocks-1600x1000.png`, `sector-page-top-stocks-390x844.png`
- Sector heatmap: `sector-heatmap-1600x1000.png`, `sector-heatmap-390x844.png`
- Detail/alerts: `sector-detail-alerts-1600x1000.png`, `sector-detail-alerts-390x844.png`

Verification:
- Local logos from `/api/logos/symbol/{symbol}.svg` with initials fallback.
- 16px table/list avatars, 18px top-stock avatars.
- Heatmap tooltip logos for stock tiles; shared top-24 body image bound.
- No external TradingView requests.

Image request bound: max 24 heatmap body images per view; table/list lazy.
Capture base head: `4ac84fa1`.
