# Agri-Commodity Mandi Prices

Wholesale mandi (APMC) price tracking for Indian agri commodities — rice, wheat, and the main dals/pulses — with a daily scalp collector, a backend API, and a frontend page at `/agri`.

## What it does

- **Collects** today's mandi prices from the Government of India Agmarknet API (data.gov.in) and appends them to `reports/agri/daily_prices.csv` — building a daily ("scalp") time series one day at a time.
- **Serves** the data via `GET /api/agri/prices` (snapshot + per-commodity time series) and `GET /api/agri/commodities`.
- **Displays** it on a React page at `/agri`: commodity selector, stat strip (latest price + 1w/1m/6m change), an all-commodities table, and an ECharts line chart of modal price over time.
- **EDA**: `scripts/market/agri_eda.py` produces a full statistical report + charts from a historical CSV.

## Files

| File | Purpose |
|---|---|
| `scripts/market/agri_collect.py` | Daily scalp collector (Agmarknet API → CSV) |
| `scripts/market/agri_eda.py` | Full EDA over a historical mandi-price CSV |
| `api/agri/router.py` | Backend FastAPI router (`/api/agri/*`) |
| `api/agri/__init__.py` | Package marker |
| `src/api/agri.ts` | Frontend API client |
| `src/types/agri.ts` | TypeScript types |
| `src/pages/agri/AgriPage.tsx` | Presentational page |
| `src/pages/agri/AgriContainer.tsx` | Route container |
| `reports/agri/daily_prices.csv` | Collected daily price data (gitignored) |

Route `/agri` is registered in `src/App.tsx`; the router is registered in `api_server_fastapi.py`.

## Data source

**Agmarknet** — "Current Daily Price of Various Commodities from Various Markets (Mandi)"
- Publisher: Directorate of Marketing & Inspection (DMI), Ministry of Agriculture & Farmers Welfare, via data.gov.in
- Resource ID: `9ef84268-d588-465a-a308-a864a43d0070`
- Endpoint: `https://api.data.gov.in/resource/9ef84268-d588-465a-a308-a864a43d0070`
- Fields: `state, district, market, commodity, variety, grade, arrival_date, min_price, max_price, modal_price`
- **Granularity: daily, current day only.** The free endpoint does not expose historical bulk download, so history is built by running the collector once per day.

## Tracked commodities

Rice, Wheat, Arhar (Tur) Dal, Urad Dal, Moong Dal, Masoor Dal, Chana / Gram Dal, Soyabean, Onion, Potato, Tomato.

## How to run

### 1. Collect today's prices (build history)

```bash
.venv/bin/python scripts/market/agri_collect.py
```

Options:
- `--commodity Rice,Wheat` — subset of commodities
- `--date 01/11/2026` — specific arrival date (DD/MM/YYYY)
- `--dry-run` — preview without writing

Each run appends only new dates (no duplicates). Schedule it daily (cron / `start.sh`) to grow a 6-month+ series.

### 2. Start the API

```bash
./start.sh   # or: uvicorn api_server_fastapi:app --host 127.0.0.1 --port 8765
```

The agri router is auto-loaded (`/api/agri`).

### 3. Open the frontend page

```bash
bun run dev   # Vite dev server on :5173, proxies /api → :8765
```

Then open `http://localhost:5173/agri` (login: `qa@test.com` / `qa123`).

### 4. Run the EDA (needs a historical CSV)

```bash
.venv/bin/python scripts/market/agri_eda.py --eda reports/agri/daily_prices.csv --outdir reports/agri/eda
```

Produces `reports/agri/eda/eda_report.txt`, `price_trends.png`, and `volatility.png`. Requires ~6 months of rows for meaningful output.

## API

### `GET /api/agri/commodities`
List of tracked commodities.

```json
{ "ok": true, "commodities": [ { "key": "rice", "label": "Rice" }, ... ] }
```

### `GET /api/agri/prices?commodity=rice`
Latest snapshot (all commodities) + daily time series for one commodity.

```json
{
  "ok": true,
  "source": "reports/agri/daily_prices.csv",
  "rows_loaded": 1252,
  "snapshot": [
    { "key": "rice", "label": "Rice", "date": "01/11/2026", "modal": 4100.0, "min": 3570.0, "max": 5500.0, "markets": 7 },
    ...
  ],
  "selected": { "key": "rice", "label": "Rice" },
  "series": [ { "date": "2026-11-01", "arrival": "01/11/2026", "modal": 4100.0 }, ... ]
}
```

Prices are median modal ₹/quintal across reporting mandis on the latest date.

## CSV schema (`reports/agri/daily_prices.csv`)

| Column | Description |
|---|---|
| `collection_date` | ISO timestamp when collected |
| `arrival_date` | Mandi report date (DD/MM/YYYY) |
| `state` | State |
| `district` | District |
| `market` | APMC market name |
| `commodity` | Agmarknet commodity name |
| `variety` | Variety |
| `grade` | Grade |
| `min_price` | Min price ₹/q |
| `max_price` | Max price ₹/q |
| `modal_price` | Modal price ₹/q |

## Limitations

- **Current-day only:** The free Agmarknet API returns today's prices. No unauthenticated 6-month bulk history exists, so the chart is empty until you've collected several days.
- **Sparse reporting:** Some commodities (e.g., Urad, Masoor) report on only some days; missing days show no data point.
- **Median, not index:** Prices are the median across reporting mandis; the set of reporting mandis can change day to day, so it's not a fixed-market index.

## Verification

Run before committing:

```bash
bun run lint          # 0 errors
bun run build         # production build
npx tsc --noEmit      # type check (new files clean)
npx vitest run src/test/ui-guard.test.ts src/ui/inputs/inputs.w-h.test.tsx
```

Manual browser check: open `http://localhost:5173/agri`, confirm the stat strip shows a price, the table lists commodities, and switching commodities updates the chart.
