# Market Money Flow POC

Standalone, single-view, **offline** visualization of India cash-market money flow. It is not part of
the app: no app source, tests, config or `reports/index.html` were touched.

## Open it

From the repo root:

```bash
xdg-open /home/mysyntax/Documents/Alphashri/stock-screener-ui/reports/MARKET_FLOW_POC/index.html
```

Or open `file:///home/mysyntax/Documents/Alphashri/stock-screener-ui/reports/MARKET_FLOW_POC/index.html`
in any browser. The snapshot is embedded, so `file://` renders with no server, token or network.

The main agent can also preview the path directly:
`reports/MARKET_FLOW_POC/index.html`.

## Files

| File | Size | Role |
|---|---:|---|
| `index.html` | 44,076 B | The POC: HTML/CSS + pure-canvas ring and treemap + embedded JSON frame. No external JS/CSS. |
| `build_payload.py` | 6,806 B | Fetches the API snapshot, aggregates it and injects the JSON into `index.html`. |
| `payload.json` | 16,888 B | The injected frame on disk (identical bytes to the embedded payload). |

Embedded payload: **16,888 bytes** (limit was 1.5 MB).

## Embedded data

Fetched live from the running API on 2026-11-28:

- `POST /api/auth/login` (`qa@test.com`) → bearer, then `GET /api/market/snapshot?market=india`
- `as_of`: `2026-11-28T07:53:09.432114+05:30` (Saturday; the API served its cached/stale weekend frame — that is the data the POC shows, not a fabricated live tape)
- 3,602 rows → **21 sectors**, 1,961 advancers / 1,544 decliners
- total turnover **₹1,14,686 cr**, net flow **₹7,644 cr**, 5-minute net flow **−₹6,182 cr**
- treemap: **220 tiles**, top stocks by `value_traded` (122–2,825 cr each)

The brief estimated ~11 sectors; the real snapshot has 21 named sectors (plus a 26-row
`Unclassified` bucket). All 21 are drawn as nodes; only the higher-turnover half get labels so the
ring stays legible.

Per sector: `turnover = Σ value_traded`, `net_flow = Σ value_traded × sign(change)`,
`flow_5m = Σ value_traded × sign(change_5m)`, adv/dec/count, plus turnover-weighted session and
5-minute change for colour. Crore = rupees / 1e7. Totals are unrounded before summing; the embedded
per-sector values are rounded to 2 decimals.

## The view

1. **Sector flow ring** — 21 nodes around a circle, radius ∝ turnover, fill = blended sector change
   (red → neutral → green). Curved rails lead to the MARKET centre; particles travel inward for
   positive flow, outward for negative flow. Count and speed ∝ `|net flow|`. Centre pulses on each
   10-second cycle boundary and on data updates.
2. **Treemap** — squarified layout of the top 220 stocks, area ∝ `value_traded`, fill = blended
   `change`; tiles with `|change_5m| ≥ 1.5%` get an animated outline. Hover/tap shows symbol, sector,
   turnover, session change, 5-minute change and relative volume.
3. **KPIs / tables** — total turnover, net flow, adv/dec with breadth bar, `as_of`, and top-6 inflow
   and outflow sectors in ₹ cr.
4. **Frame animation** — a 10-second cycle blends session `change` → `change_5m` and back
   (`mix = 0.5 − 0.5·cos(2πt/10s)`). The badge shows the blend percentage. Click it to cycle
   **auto → session pinned → last-5m pinned → auto** (also keyboard-accessible).
5. **Responsive** — 1600×1000: three columns. 390×844: ring in the top section, KPIs/table below,
   treemap at the bottom; no page overflow, all sections scroll/clip internally.

## Optional live refresh

Only when served over http(s): every 12 s the page fetches
`/api/market/snapshot?market=india` and animates a pulse while swapping frames. The endpoint is
app-auth protected, so put a QA bearer token in `localStorage.mf_token` first if you want live data;
without it (or on `file://`) the fetch fails quietly and the embedded frame keeps animating.

```bash
cd reports/MARKET_FLOW_POC && python3 -m http.server 8767
# then, in the browser console: localStorage.mf_token = "<qa bearer token>"
```

## Rebuild the frame

```bash
.venv/bin/python reports/MARKET_FLOW_POC/build_payload.py \
  --payload-out reports/MARKET_FLOW_POC/payload.json \
  --inject reports/MARKET_FLOW_POC/index.html
```

`--input <saved-snapshot.json>` rebuilds from a file instead of the API. The helper replaces only
the content of `<script id="mf-payload">`, so the view code stays untouched.

## Verification done

- HTML parses (`html.parser`); embedded JSON parses; 21 sectors / 220 tiles / 3,602 rows printed.
- Zero external `src`/`href` URLs; renders from `file://` with no console or page errors.
- Playwright isolated browser at **1600×1000** and **390×844**: `scrollWidth == clientWidth` and
  `scrollHeight == clientHeight` on both; screenshots read back visually.
- Blend sampled at 0% → 53% over 2.6 s; pinned session → 0%, pinned 5m → 100%; tooltip verified.
- Live path mocked over http with a real snapshot body: status became `LIVE · 12s`, same totals,
  no errors.

Not done: no committed screenshot evidence (POC evidence lives in `/tmp/opencode/market-flow-*.png`,
outside the repo) and no `reports/index.html` entry — deliberately left to the main agent.
