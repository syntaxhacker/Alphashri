# Money-flow visualization — plan

**Surface:** Market → Vis → "Money flow" (`flow`), `src/components/market/MarketFlowView.tsx`, registered in `src/components/market/MarketMapView.tsx` (`VIS_OPTIONS` :101-113, `flow` at :105; `VIS_RENDERERS` :161-173, `flow` at :165).
**Status:** plan only — no source change in this lane. Registration id `flow` does not change.
**Adjacent surfaces (reference/boundary only, not redesigned):** Index Report flow windows are options-flow reads — SESSION/15m/5m CE/PE OI legs and a FLIP badge (`src/pages/report/NiftyFlowWindows.tsx:73-80`, `showSessionValue` NIFTY-only unit caveat :85-87; leg classification in `src/pages/report/niftyFlowRead.ts:40-76`). The orderflow page is tick/footprint data per underlying (`src/pages/orderflow/OrderFlowPage.tsx:47-56` feeds and footprint modes). Neither is sector turnover; this plan must not borrow their "flow" language unlabelled (see Risks).

---

## 1. Audit — current state

Every claim below is verified against the current tree (`file:line`).

### 1.1 What the component renders today

- `MarketFlowView` (`src/components/market/MarketFlowView.tsx:148-288`) receives `VisRenderProps` (`MarketMapView.tsx:143-159`) but uses only `rows` and `currency` (:149-150, defaulting currency to `"INR"`). It ignores `onSymbolClick`, `sizeBy`, `colorBy`, `overallRows` — there is no stock drill-down and no click behaviour at all.
- Toolbar (:184-192): literal "Money flow", sector/stock counts. No as-of, no stale/cached indicator, no scope label ("current filter" vs universe), no units statement in the component itself (the panel owns staleness UI elsewhere).
- Summary stat cards (:205-222): total signed turnover (proxy), inflow-sector count, outflow-sector count, sector coverage. Counts are sector counts, not money shares.
- Diverging DOM bars (:224-258): one row per sector, CSS in :122-146. Positive fill `.mf-bar-pos` left-anchored at 50% (:135), negative `.mf-bar-neg` right-anchored (:136), 1px centre line (:137). Width = `|signed| / maxAbsSigned * 50%` of the half-track (:227, :244, :247), where `maxAbsSigned = Math.max(1, …)` (:158-160). **There is no axis**: no tick labels, no 0 label, no max-scale label anywhere in :224-258.
- Bar meta (:251-253) does carry a direct signed text label: `signed amount · median change % · members`. So sign is not colour-only for the amount — but the words inflow/outflow, share-of-total, and turnover gross are absent from the row; "proxy" appears only in the first stat card (:207) and the tooltip (:174).
- Top-5 inflow/outflow lists (:260-283) repeat exactly the bar ranking and numbers (:166-171) — same sectors, same signed amount, median %, member count. No stocks are named anywhere.
- Empty state (:194-202): "No sector data in the current filter." via `VIS_EMPTY_CLASS` (`src/components/market/vis/VisFrame.tsx:49`). This single message also fires when rows exist but every row has a null `change` (see 1.2), conflating "no rows" with "rows but unusable".

### 1.2 The proxy computation (in the UI today)

- Grouping (:42-51): rows with non-finite `change` are **dropped before grouping** (:45). Remaining rows group by trimmed `sector`, empty → `"Unclassified"` (:46-47, :21).
- Traded value per row (:63-69): `valueTraded` if finite, else `volume * close` derived in the component (:64-66); if neither, `missingTurnover` increments (:70-71).
- Signed turnover (:69): `signedTurnover += traded * Math.sign(change)`. Magnitude of `change` is discarded — a stock up +0.1% contributes its full turnover as "inflow", identically to +99% (the test fixture does exactly this: `MarketFlowView.test.tsx:65-67`). A flat (0%) stock adds turnover but 0 signed.
- Per sector (:77-86): turnover sum, signed sum, **median** of member day changes (`medianFinite` :35-40, applied :82), advances/declines counted on `change > 0 / < 0` (:73-74), missing-turnover count.
- Sorting is two-stage: aggregation returns turnover-descending (:89), then bars re-sort signed-descending (:162-164) and top lists take ±5 by absolute signed (:166-171). Bar length and list rank are therefore absolute-₹ measures: large sectors dominate by construction; there is no share-of-total anywhere (no share computation in the file).
- Missing turnover is only visible inside the native `title` tooltip (:173-174) and the exported-but-unused `flowSentence` (:111-120). Exported helpers `flowExtent` (:92-98) and `flowSentence` (:111-120) have no callers in `src/` (grep: definitions only) — dead surface area.
- Currency formatting (:100-109): `Intl.NumberFormat` compact + descriptor symbol/grouping (`src/config/currency.ts:111-137`), bypassing the descriptor's own compact ladders (INR Cr/L/K :64-68, USD B/M/K :70-74). It formats whatever single `props.currency` the panel passed; row-level `currency` is never read.

### 1.3 Tooltip, aria, keyboard

- Each bar row (:230-237): `role="listitem"`, `tabindex="0"`, `aria-label` and native `title` both set to the same tooltip string (:173-174) — signed proxy amount, median change, advances/declines, missing count.
- There is **no key handler, no focus/hover handler, no selection state** in the component. Focus shows nothing extra; Enter/Space do nothing (the test fires `keyDown Enter` and asserts nothing after it, `MarketFlowView.test.tsx:114-121`). The title tooltip is pointer-only and slow; on touch (390px) it never appears.
- No in-flow detail surface: hover/focus/click all stay on the same row with no consequence — pointer-only dead end, against `docs/UX_PRINCIPLES.md` §4 keyboard parity (:21-24) and §5 hover-peek/click-pin (:26-28).

### 1.4 Layout / type audit

- Summary grid: 1 col → 2 col ≥480px → 4 col ≥640px (:124-126). Top lists: 1 col → 2 col ≥900px (:139-140).
- Bar row grid (:131-132): name `minmax(90px,1.1fr)` (84px/1fr under 640px), track `minmax(0,2fr)` (1.6fr narrow), meta `auto`. Sector name ellipsises (:133); meta is `white-space: nowrap` (:138) in the auto column, so at 390px the meta (`-₹1.2Cr · -1.23% · 412`) squeezes the track. No stacked alternative.
- **Type floor breach**: private CSS sets 11px at :128 (stat label), :138 (bar meta), :143 (list item), against the 12px floor (`src/ui/typography.ts:9-14`, `micro` = 12px) and the private-font-size guard (`src/test/design-scale.test.ts:139-140`). Stat value is a private 14px (:129) instead of a `text-ui-*` role.

### 1.5 Data source (where `rows` come from)

- Panel: `MarketScreenerPanel.tsx` fetches the snapshot per universe (`useMarketSnapshotSolid`, :798), derives `filteredRows` client-side (:869-881), `currency` from the universe descriptor (:907), and mounts the renderer via `<Dynamic component={VIS_RENDERERS[visMode()]} rows={filteredRows()} currency={currency()} …>` (:1667-1671). `VIS_DATA_SCOPE` gives `flow` the `"universe"` scope (`MarketMapView.tsx:124-129`) — i.e. the current filtered rows, same as heatmap/sector.
- Client API: `GET /api/market/snapshot` (`src/api/marketScreener.ts:15`, URL builder :129-137, fetch :442-469). Row mapper validation boundary at :256-328: `value_traded → valueTraded` (:321), `sector` (:276), `change` (:279), `currency` via explicit-USD-else-INR (:252-254, :287).
- Row type: `src/types/marketScreener.ts` — `sector: string | null` (:55), day `change` % (:59-60), `volume` (:109), `valueTraded` "in the quote currency (TradingView `Value.Traded`)" (:116-117), optional `currency: "INR" | "USD"` (:71-72), snapshot envelope `asOf/stale/ageSec/cached` (:126-137).
- Backend: route `GET /snapshot` (`api/market_screen/router.py:130-137`, `response_model=None` :134). One TradingView scan per universe; columns include `sector` and `Value.Traded` (`api/market_screen/config.py:23,67`); universes carry `currency` INR (India specs :155-163) or USD (`us` spec :164-176). Row shaping emits `sector` (`api/market_screen/snapshot.py:469`), `change` (:472), `value_traded` from `Value.Traded` (:498), `currency: spec.currency` (:521); envelope carries `as_of` from the scan (:884-892) with memory/disk stale serving (:799-805).
- **Signed turnover is computed in the UI today** (1.2), plus the `volume * close` turnover fallback (:64-66) and the per-sector median (:82). `UI_RULES.md` §6 (:78-82) assigns computation to the backend ("If a value is missing, add it to the API response — never compute it in the UI"), allowing only memoized O(n) resample/formatting in the UI. The current component is a §6 violation in three places: sign product, traded-value derivation, median.

### 1.6 Storybook story vs the real component

- `src/stories/components/charts/MarketFlowView.stories.tsx` renders the real `MarketFlowView` (:68) inside a `DemoPanel` titled **"Money flow · sector ring"** (:62), with docs copy describing "one annular sector per market sector: fill is the median session change, outer radius is turnover and the dashed rail … is the signed-turnover proxy" (:20-24), and variant notes about "inflow rails"/"outflow rails" (:78-86).
- The real component draws **none of that** — it is flat diverging DOM bars (1.1). The story's prose, panel title and meta notes describe a ring chart that does not exist; a reviewer trusting Storybook would approve a geometry the app does not ship. Scenarios themselves are real: inflow/outflow/mixed/empty over frozen fixtures (`market.fixtures.ts:5` snapshot label, `MARKET_ROWS` :78-187, `INFLOW_ROWS`/`OUTFLOW_ROWS` :198-206).

### 1.7 Tests today

`src/components/market/MarketFlowView.test.tsx` — 6 tests in 2 describes:

- Aggregation (:81-93): sector grouping + turnover-desc sort, Alpha/Beta/Unclassified values incl. signed sums (:82-87); empty/null input → no groups (:89-92).
- Render (:95-131): summary/bars/top-lists presence and total-signed text (:96-107); empty state text (:109-112); bar `tabindex`/`role`/`title` + a no-assertion Enter keydown (:114-121); tooltip substrings (:123-131).

Coverage gaps (verified by absence): no `volume * close` fallback case, no missing-turnover render assertion (tooltip substring only), no zero-change case, no null-change exclusion case, no USD currency case, no share/axis assertion (nothing to assert), no pinned/hover detail behaviour, no 390 layout assertion.

### 1.8 Weakness register (verified)

| # | Weakness | Evidence |
|---|---|---|
| W1 | Snapshot-only: no sense of flow building/flipping intraday; one poll = whole story | rows are one snapshot (`marketScreener.ts` snapshot envelope); component has no time input (:148-150) |
| W2 | `sign(change)` proxy: +0.1% counts full turnover as inflow; change magnitude discarded | `MarketFlowView.tsx:69` |
| W3 | Absolute-₹ bar lengths/top-5: big sectors win by size; no share-of-total read | :158-160, :166-171; no share field/computation in file |
| W4 | No stock-level explanation: which names drive a sector bar is invisible | component ignores `onSymbolClick` (:148-150); no contributor data rendered |
| W5 | No scale read: bars have no axis/ticks; only end-point numbers in meta | :224-258, :251-253 |
| W6 | Colour + signed text carry direction, but no inflow/outflow words on rows and "proxy" only in stat card/tooltip | :207, :251-253 vs §7 first-read (`UI_RULES.md:116,125-126`) |
| W7 | Missing turnover hidden in native title only; touch users never see it | :173-174, :70-71 |
| W8 | Keyboard-focusable rows with no action (focus/Enter inert) | :230-237; test :114-121 |
| W9 | 390px: nowrap meta squeezes track; name truncates; tooltip unreachable | :132-133, :138 |
| W10 | 11px private type under the 12px floor | :128, :138, :143; `typography.ts:9-14` |
| W11 | UI-side market computation (sign product, `volume*close`, median) vs §6 | :63-69, :82; `UI_RULES.md:78-82` |
| W12 | Empty message conflates no-rows with all-null-change | :45 + :194-202 |
| W13 | Storybook describes a non-existent ring chart | story :20-24, :62 vs component 1.1 |
| W14 | Dead exported helpers (`flowExtent`, `flowSentence`) | :92-98, :111-120; no other callers |
| W15 | Top-5 lists duplicate the bar ranking verbatim (second surface, same data) | :166-171 vs :260-283; `UX_PRINCIPLES.md` §2 (:11-14) |

---

## 2. Trader questions (first-read targets)

Per `UI_RULES.md` §7.3 (:116) each chart needs a one-sentence "How to read" a first-time reader gets in ~5 seconds without legend/hover. The redesigned surface must answer, in order:

1. **Where did the money proxy net go today?** — "Bars ranked by net signed turnover (proxy) per sector: right of zero = advancers' turnover outweighs decliners'; left of zero = the opposite; the end label is the net amount and its share of all signed turnover."
2. **Is it broad or one name?** — advances/declines + the pinned sector's top contributors by |signed proxy| under the bar ("these names explain this bar").
3. **How much does it matter vs the whole market?** — share-of-total on every row; a dramatic bar with 0.4% share reads as noise without hovering.

Required first-read sentences (must hold at 1600 and 390, no colour legend):

- Bars: *"Each row is a sector, ranked by net signed turnover (proxy): right = advancers outweigh, left = decliners outweigh; end label = net ₹ and % share of all signed turnover."*
- Detail: *"Pinned sector: top stocks by signed turnover (proxy) — the names behind that bar, widest first."*
- Intraday (fast-follow only): *"Each small chart is one sector's cumulative signed turnover (proxy) through the session; right-edge label = current net."*

---

## 3. Candidates and recommendation

References consulted (fetched/confirmed this lane): D3 gallery diverging bars — Observable `@d3/diverging-bar-chart` and `@d3/gallery` (direct fetch returned HTTP 429; confirmed via the Observable gallery index and fetched the vanilla-JS mirror `takanori-fujiwara.github.io/d3-gallery-javascript/bars/diverging-bar-chart/`); Apache ECharts examples index (`echarts.apache.org/examples/en/index.html`) and source pages `bar-y-category.ts`, `bar-y-category-stack.ts`, `bar-waterfall.ts`, `treemap-simple.ts`, `area-stack.ts` under `echarts.apache.org/examples/examples/ts/` (fetched). D3/ECharts consultation is required by `AGENTS.md` "Visualisation work".

### Candidate A — Improved ranked diverging bars (PRIMARY, recommended)

- **Form:** horizontal diverging bars, ranked by net signed turnover (proxy), zero line labelled, end labels = signed amount + share-of-total %, gross track (§3, D) behind the net bar, pinned-sector contributor strip in the same surface. References: D3 diverging bar chart (zero-centred ranked bars); ECharts `bar-y-category` (category axis with value axis) as the canvas equivalent if DOM is rejected.
- **Data:** available from today's snapshot rows **once the backend owns the values** (§4): per-sector net/gross signed turnover, shares, A/D, top contributors. No new fetch, no recorder.
- **Why primary:** directly answers Q1–Q3 in the current Vis slot at both widths; single-series categorical ranking is the one form where DOM bars are demonstrably better (§5 chart-choice justification); builds on the existing component instead of importing a canvas lifecycle for ~30 rows.

### Candidate B — Intraday cumulative signed-flow area per sector (FAST-FOLLOW, gated)

- **Form:** per-sector cumulative signed-turnover (proxy) area/line over session buckets, small multiples with direct right-edge labels (one highlighted + muted context, never 15 equal lines — `UI_RULES.md:126,139` caps >6 unhierarchied series at max C). References: ECharts `area-stack` (stacked area form — **rejected as stacked**: cumulative sector nets must not stack into a fake total; use separate small multiples), D3 gallery line/area forms.
- **Data:** **not available.** The snapshot holds only the current frame (latest disk-stale only, `snapshot.py:799-805`); intraday buckets require a backend recorder polling shaped frames during the session (§4.3). This is a backend lane, not a chart swap.
- **Disposition:** fast-follow after the recorder decision; ships as small multiples in the same `flow` renderer (no new Vis id), only if the recorder payload budget in §4.3 is met.

### Candidate C — Turnover treemap with signed colour (REJECTED as money-flow form)

- **Form:** sector/stock tiles sized by turnover, coloured by signed direction. Reference: ECharts `treemap-simple.ts`; in-app precedent is the existing heatmap/sector treemap modes (`MarketMapView.tsx:102-103`).
- **Rejection:** duplicates two existing Vis modes (second surface for the same rows, `UX_PRINCIPLES.md` §2); sign/magnitude need a colour legend + hover to decode, failing §7 first-read (`UI_RULES.md:116,141`); at 390px tile labels clip (the treemap label-suppression machinery exists precisely because of this). Turnover-size is already answerable in Heatmap/Sector treemap.

### Candidate D — Dumbbell inflow-vs-outflow per sector (REJECTED standalone; gross data merged into A)

- **Form:** per sector, one dot for gross advancer turnover, one for gross decliner turnover, connected, zero line between. Reference: ECharts `bar-waterfall.ts`/`bar-y-category-stack.ts` give the stacked/waterfall mechanics for positive-vs-negative parts.
- **Rejection as the primary form:** two positions + a connector per sector × ~30 sectors is a two-variable read that does not land in 5 seconds at 390px. **Merged instead:** its underlying gross up/down turnover becomes (i) a faint full-length gross track behind each net bar in A (churn at a glance) and (ii) explicit gross numbers in the pinned detail. Net-only bars hide a sector where ₹900Cr advanced and ₹880Cr declined behind a tiny +₹20Cr bar; the gross track exposes that honestly.

**Recommendation:** ship **A (with D's gross data)** as the primary; **B** as a gated fast-follow in the same renderer. C and standalone-D rejected for the reasons above.

---

## 4. Data contract

Backend owns computation; the UI renders/formats only (`UI_RULES.md:78-82`). Grouping server-computed row/sector values for display (sum of server values, formatting) is rendering; deriving sign products, traded-value fallbacks, medians or shares in the UI ends.

### 4.1 Required for the primary (Candidate A)

Add to the existing snapshot path — same single TV scan, no new upstream fetch:

1. **Per-row fields** on every shaped row (`api/market_screen/snapshot.py` `_shape_rows`, alongside `value_traded` :498):
   - `turnover` — resolved traded value in quote currency: `Value.Traded` if finite, else `volume * close` if both finite, else `null`. (Moves today's UI fallback at `MarketFlowView.tsx:64-66` server-side.)
   - `signed_turnover_proxy` — `turnover * sign(change)` when both are present, else `null`. Explicitly a proxy (see Risks); the name carries the caveat.
   - Wire through both layouts: JSON envelope and `columns-v1` (`api/market_screen/wire.py`); client mapper in `src/api/marketScreener.ts` (next to :321) and type in `src/types/marketScreener.ts` (next to :116-117). No OpenAPI change expected (`response_model=None`, `router.py:134`) but the export/drift check still runs.
2. **Envelope aggregate** `sector_flow` on the snapshot response, computed in `build_snapshot` from the same shaped frame and cached with it (entry at `snapshot.py:884-892`; no extra scan):
   ```jsonc
   "sector_flow": {
     "scope": "snapshot-universe",            // vs UI-derived "current-filter" (see decision below)
     "currency": "INR",                        // or "USD" per universe spec (config.py:155-176)
     "as_of": "2026-…+05:30", "stale": false, "age_sec": 12, "cached": true,
     "total_turnover": 123456789012.0,          // quote-currency raw units (₹ or $)
     "total_signed_abs": 45678901234.0,         // Σ|sector signed| — share denominator
     "sectors": [{
       "sector": "Finance",
       "members": 412, "rows_with_change": 410,
       "turnover": 1.23e11,                     // raw quote units
       "gross_up_turnover": 8.0e10, "gross_down_turnover": 4.3e10,
       "signed_turnover_proxy": 3.7e10,
       "share_of_turnover_pct": 12.4,          // turnover / total_turnover
       "share_of_signed_abs_pct": 18.9,        // signed / total_signed_abs (never net denominator)
       "median_change_pct": 0.84, "advances": 240, "declines": 150,
       "missing_turnover_count": 2, "missing_change_count": 2,
       "top_contributors": [                   // ≤3 by |signed_turnover_proxy| in sector
         {"symbol": "…", "name": "…", "signed_turnover_proxy": …, "turnover": …, "change_pct": …}
       ]
     }]
   }
   ```
   - Units: raw quote-currency amounts (₹ rupees for INR universes — TV `Value.Traded` is quote-currency raw, `snapshot.py:498`; `$` for `us`). The UI formats via the currency descriptor compact ladders (`currency.ts:64-74`), not raw Intl compact.
   - Missing policy: `turnover == null` rows excluded from sums and counted in `missing_turnover_count`; `change == null` rows count in `members` but in neither advances/declines nor signed sums (`missing_change_count`). No zero-filling anywhere (AGENTS failure-modes rule).
   - Empty sector name → backend `"Unclassified"` (moves `MarketFlowView.tsx:21,47` server-side; grouping key stays the TV `sector` string, `snapshot.py:469`).

3. **Scope decision (open, recommendation first):** `sector_flow` is computed on the full snapshot frame, while today's bars reflect panel-filtered rows (§1.5). Recommended primary behaviour: the flow renderer reads `sector_flow` as the universe view and labels scope + as-of in its toolbar; when panel filters/search are active, bars are grouped **by the UI from server row values only** (`turnover`, `signed_turnover_proxy`, `change`) and labelled "current filter" — grouping server values is display aggregation, derivation is not. The contributors strip uses backend `top_contributors` in universe scope and the top server-valued rows in filter scope. (Alternative — filter-aware backend endpoint — deferred; it would need the full filter contract server-side and is not required to remove UI derivation.)

### 4.2 Explicitly not in the UI after this change

Sign products, `volume * close`, medians, share denominators, contributor ranking by derived values, `Intl`-compact amount formatting bypassing the currency descriptor. Deleted from `MarketFlowView.tsx`: :63-69 derivation, :82 median, :35-40 `medianFinite` (or relocation of `medianFinite` if a pure-display use remains — verify by grep at implementation time), :100-109 `formatAmount` replaced by descriptor formatting.

### 4.3 Fast-follow only (Candidate B) — intraday series

- New endpoint `GET /api/market/sector-flow/intraday?universe=<id>&bucket_min=15`, envelope:
  ```jsonc
  {"universe":"nifty500","currency":"INR","bucket_min":15,
   "session_date":"2026-…", "as_of":"…", "stale":false,
   "sectors":[{"sector":"Finance",
     "points":[{"t":"09:15","cum_signed_turnover_proxy":0.0}, …]}]}
  ```
- Backend recorder: poll the shaped snapshot frame on the existing cache cadence during session hours only, bucket by **session-local** time from the universe descriptor (IST 09:15–15:30 for India; exchange-local for `us` — never hardcode IST for America), cumulative-sum the server `signed_turnover_proxy` per sector per bucket. No stored history beyond today in v1; closed-market = last completed session's buckets or explicit empty (never fabricated pre-open points).
- Payload budget: ≤ ~40 sectors × 26 buckets (375 min / 15) ≈ 1,040 points, target < 50 KB gzip; measured before UI work starts. If the recorder cannot run within the existing cache cadence, B stays deferred — no UI-side polling derivation as a substitute.

---

## 5. Layout, states, interaction

### 5.1 1600×1000

- Toolbar (existing `h-10` pattern, `MarketFlowView.tsx:184`): "Money flow" · scope ("Universe" / "Current filter") · as-of + stale/cached inherited from the envelope · proxy label adjacent to the title (the word "proxy" must be visible without hover). Counts right-aligned.
- Summary strip: keep today's four stats (net signed proxy, inflow sectors, outflow sectors, coverage) — now server-valued; add share context to the net ("net = Σ signed; Σ|signed| = X").
- Main split (one surface, no second panel): left = ranked diverging bars (net bar over faint gross track, zero line labelled "0 net", axis end ticks labelled with max |net| in descriptor-compact units, end label per row = signed amount + share %); right = pinned-sector detail (sector name, gross up/down, median %, advances/declines, missing counts, top-3 contributors with symbol click-through via existing `onSymbolClick`, `MarketMapView.tsx:153`).
- Top-5 lists are removed (W15 duplication); the ranking itself is the list.

### 5.2 390×844

- Single column: toolbar wraps to two lines (title+proxy / scope+as-of), summary 2×2, bars full-width with **stacked meta** (sector name line, then bar, then signed+share label under — no nowrap squeeze, no ellipsis dependency), detail section below the bars for the pinned sector.
- All labels ≥12px (`typography.ts:14`); no hover-dependent information (tap = pin).

### 5.3 States matrix

| State | Rendering |
|---|---|
| Loaded | bars + detail (default pin = top |net| sector) |
| Loading (first paint) | Panel-owned skeleton replaces the Vis region today (`MarketScreenerPanel.tsx:1682`); component must not invent a second loader. If rows/sector_flow are present during refresh, keep showing them (UX §11, `docs/UX_PRINCIPLES.md:56-61`). |
| Error | Panel-owned error banner/skeleton path (whole-region, as today); component receives no partial invented state. |
| Empty (no sectors in scope) | Centred message naming the scope: "No sector data in the current filter/universe." |
| Zero-flow (sectors exist, all signed = 0 or turnover null) | Distinct from empty: bars render as gross tracks with "net ₹0" labels; detail states "no signed turnover in scope — gross turnover shown". Never a blank plot. |
| Missing turnover in a sector | Track renders empty with "turnover n/a · N missing" as a direct label (not tooltip-only, fixes W7). |

### 5.4 Interaction (UX §4/§5)

- Hover/focus = peek: detail panel previews that sector; leave/blur reverts to pinned (`docs/UX_PRINCIPLES.md:26-28`). Click or Enter/Space = pin (`aria-current`/`aria-pressed`). ↑/↓ moves peek between rows and repoints detail, ignoring events from inputs (`docs/UX_PRINCIPLES.md:21-24`). Esc clears peek to pinned. No modal/second surface (UX §2 :11-14). Contributors are real buttons → `onSymbolClick(symbol)`.

---

## 6. Constraints checklist

- [ ] **Palette tokens only:** `VIZ_UP`/`VIZ_DOWN` for direction (`src/ui/palette.ts:530-531`), `VIZ_BG/PANEL/TEXT/MUTED/GRID` (:525-529); `VIZ_SCALE_PNL` (:564-574) only if median-change colouring is kept — default is UP/DOWN + text, one colour meaning. No hex outside `palette.ts` (theme-single-source guard).
- [ ] **Contrast registration (both gate files):** every new fill/tint/text pair registered in `src/test/contrast.test.ts` (VIZ cases precedent :184-197; text ≥4.5:1, graphics ≥3:1) and — if any new token/tint is added in `palette.ts` — checked in `src/components/sector/history/visuals/paletteFeature.test.tsx` per the `palette.ts:162` contract. Run `bun run contrast`.
- [ ] **12px floor:** all labels via `text-ui-*`/`typeSize()` (`typography.ts:9-14`); the three 11px private rules (`MarketFlowView.tsx:128,138,143`) are removed, not grandfathered.
- [ ] **Chart-choice justification (§7 caps):** primary is DOM bars — single-series categorical ranking (one net measure per sector, ≤ ~40 rows), where HTML direct labels + list semantics are the documented material advantage over canvas; the §7.4 multi-series ECharts cap (`UI_RULES.md:139`) does not trigger for a single series. Precedent: `Sector52BreadthView.tsx:11-13` (CSS ranked bars). The fast-follow intraday form is multi-series time data and **must** use ECharts with direct end labels if shipped.
- [ ] **Perf (proportionate, `docs/CHART_PERFORMANCE.md:14-28,130-143`):** DOM bars are not the candle-chart harness surface — proportionate measurement = row/aggregate payload sizes (raw+gzip for new fields on a 4,000-row snapshot; `sector_flow` ≤ ~40 sectors) + render timing/DOM-node count at 1600/390, recorded with median/p95 over 3+ runs. Full `perf:chart` matrix is not required for a DOM bar list; if ECharts lands (fast-follow), the full protocol applies.
- [ ] **Registration unchanged:** `flow` id, `VIS_OPTIONS`/`VIS_RENDERERS` entries and `"universe"` scope stay (`MarketMapView.tsx:105,124-129,165`); no new tab/branch. `VisRenderProps` gains `sectorFlow` (optional) — additive only.
- [ ] **Evidence:** 1600×1000 + 390×844 for loaded/loading/error/empty/zero-flow/pinned at final HEAD under `docs/screenshots/money-flow-viz/` with `manifest.json`, per `docs/SCREENSHOT_EVIDENCE.md:8-16,29-67`; `bun run audit:evidence` passes; independent verifier A+ before commit (`UI_RULES.md` §7). (Existing `docs/screenshots/money-flow-redesign/` holds loaded-only frames from an earlier pass — supersede, don't reuse.)

---

## 7. Implementation lanes (ordered, one owner per file set)

| Lane | Owns (sole) | Work | Acceptance |
|---|---|---|---|
| **L0 Backend contract** | `api/market_screen/snapshot.py`, `api/market_screen/wire.py`, backend tests under `tests/` | Row `turnover`/`signed_turnover_proxy`; envelope `sector_flow` (gross, shares, median, A/D, missing counts, top contributors) computed from the shaped frame; both wire layouts; scope/as-of fields per §4.1 | Backend tests: INR + USD universes, missing turnover/change rows, zero-change, share denominators, contributors order; targeted pytest counts reported; no extra TV scan (cache-hit test) |
| **L1 Palette/contrast foundation** | `src/ui/palette.ts` (only if a tint is needed), `src/test/contrast.test.ts`, `paletteFeature.test.tsx` (only if token added) | Register VIZ_UP/DOWN bar + gross-track tint pairs on `VIZ_BG`/`VIZ_PANEL` | `bun run contrast` green; no hex outside palette |
| **L2 Component + types** | `src/components/market/MarketFlowView.tsx`, `src/types/marketScreener.ts`, `src/api/marketScreener.ts`, `src/components/market/MarketMapView.tsx` (`VisRenderProps.sectorFlow` only) | Render §5 layout from server values; delete UI derivation (:63-69, :82, :100-109); descriptor formatting; peek/pin/keyboard; stacked 390 meta; gross track; remove top-5 duplication and dead helpers | Unit tests (L3) green; `bun run build` + `bun run lint` green; grep shows no `Math.sign` derivation or private px in the component |
| **L3 Tests + story** | `src/components/market/MarketFlowView.test.tsx`, `src/stories/components/charts/MarketFlowView.stories.tsx` (+ fixtures if needed) | Cover: server-valued grouping (universe + filter scope), shares, gross track data, missing-turnover direct label, zero-flow state, USD labels, peek/pin/↑↓/Esc, contributor click; **fix story prose/title to describe bars, not a ring** (W13) | Failing-first for the ring-prose and derivation-removal cases; targeted vitest count reported; storybook catalog guard unaffected |
| **L4 Verifier evidence** | `docs/screenshots/money-flow-viz/**` only | Capture matrix §5.3 at 1600/390 from the running app at final HEAD; read back every PNG; manifest + `audit:evidence`; independent verdict | Verdict record per `UI_RULES.md` §7.5 with How-to-read sentences (§2), screenshot paths/viewports, rubric per dimension; only A+ proceeds to commit/PR (main agent is sole git actor) |

Dependency order: L0 → L1 (parallel-safe with L0) → L2 → L3 → L4. No lane edits another lane's files; cross-lane type changes (`sectorFlow` prop) land in L2's `MarketMapView.tsx` edit only.

**Screenshot/verdict deliverables (exact):** `docs/screenshots/money-flow-viz/manifest.json` indexing `<feature>-<state>-<viewport>.png` files for loaded, loading, error, empty, zero-flow, pinned-detail at 1600 and 390 (naming per `SCREENSHOT_EVIDENCE.md:29-34`), plus the §7.5 verdict block in the PR body with raw URLs pinned to the final SHA.

---

## 8. Risks and open decisions

1. **Proxy honesty (highest risk).** `signed = turnover × sign(day change)` is not observed buying/selling. It must be labelled "signed turnover (proxy)" wherever the number appears — title adjacency, stat card, axis, detail — never bare "money flow"/"inflow" as fact. `UI_RULES.md:69` already warns: "no invented sector-level money flow. Call it rotation/participation" (that rule governs the rotation surface; the same honesty applies here). Backend ownership (§4) does not fix semantics — W2 crudeness survives; mitigations shipped in this design are the gross track (churn visibility), share labels, and contributor transparency, not a better formula. Do **not** silently upgrade the formula to change-weighted signed turnover in this work — that is a product decision needing its own label/validation.
2. **Name collision with adjacent "flow" surfaces.** Index Report flow = options OI/premium legs (`NiftyFlowWindows.tsx:73-80`); orderflow page = tick footprint (`OrderFlowPage.tsx:47-56`). UI copy must distinguish "sector signed turnover (proxy)" from both; no cross-links implying equivalence.
3. **America universe.** USD rows (`config.py:164-176`), en-US grouping and B/M compact (`currency.ts:70-74`), US session hours for any intraday follow-up. The component must never format USD rows with ₹ (today's single-currency prop default at `MarketFlowView.tsx:149` is a latent trap the L2 rewrite removes by reading envelope/row currency).
4. **Filter scope.** `sector_flow` is universe-frame; filtered view groups server row values client-side (§4.1 decision). Risk: users comparing Heatmap (filtered tiles) vs Money flow (universe bars) misread scope — mitigated by the scope label in the toolbar, verified in L4 captures with a filter active.
5. **TV coverage/delay.** `Value.Traded` and `change` come from one TV scan with its own update mode/delay (envelope `update_mode`, `marketScreener.ts` snapshot type :126-137); missing values are normal (market-dependent coverage is documented elsewhere in this codebase) — hence null-not-zero policy in §4.1 and the missing-count direct labels.
6. **Intraday bucketing (fast-follow).** IST session 09:15–15:30 vs US exchange-local hours; pre-open/after-hours points must be absent, not zero-filled; recorder cadence inherits snapshot TTLs. Gate B on the §4.3 payload budget + recorder decision; do not simulate intraday from repeated UI polls.
7. **Median-change read.** Median % is unweighted (one stock = one vote) next to turnover-weighted bars — the detail panel must label it "median change" (as today :252) and never imply it is the bar's driver; contributors carry the driver story.
8. **Story/evidence drift.** W13 shows docs describing unshipped geometry; L3 fixes the story, L4 captures the real app (never Storybook) — `SCREENSHOT_EVIDENCE.md:13`.
