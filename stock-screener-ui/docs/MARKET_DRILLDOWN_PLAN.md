# Market drill-down treemap — plan & decision

**Status:** decided, not implemented. This doc is the build brief for lanes L1–L4 (§9).
**Question:** replace today's separate treemaps with the ECharts treemap-drill-down pattern —
`NSE → sector/theme/industry → its stocks` — so a user reaches a stock's chart faster and
more intuitively. Which mechanism, which landing level, which grouping default?

## 0. Decision (TL;DR)

| | |
|---|---|
| **Approach** | **B — custom state machine** in Solid that swaps the existing builders per level (sector/group builder at root, stock builder filtered to the drilled group), with a **DOM breadcrumb**. Native ECharts `drillDown` (A) is rejected (§4). |
| **Landing level** | **Root: NSE → groups**, sized by Σ market cap, coloured by cap-weighted colour-metric. |
| **Grouping default** | **Sector**, switchable `Sector \| Industry \| Theme` in the component toolbar. |
| **Registry** | **ADD** a new Vis option `drilldown` ("Drill-down"); do not replace Heatmap/Sector treemap in v1 (§6). |
| **Clicks to chart** | 2 from drill-down landing (expand group → click stock). ≤2 gate (§9). |

Reference example `treemap-drill-down` was fetched but the editor shell does not render
server-side; all native-mechanism claims below are from the **installed echarts 6.0.0**
source/types in `node_modules/echarts/{types,lib}/src/chart/treemap/`, which is authoritative
for what ships.

---

## 1. Audit — today's three treemaps (file:line)

There are three treemap surfaces in the Market/Sector area, plus a fourth relevant one
(the Themes board) that already solves half the theme problem.

### 1.1 `MarketMapView` — flat stocks ("Heatmap" vis)

- **Shape:** flat list, one tile per stock. `buildStockTreemapOption(rows, metric, metrics, dark, TREEMAP_STYLE, "metric")`
  (`src/components/market/MarketMapView.tsx:827-834`) over `toTreemapRow()`-mapped snapshot rows
  (`src/components/market/marketTreemap.ts:41-69`).
- **Sizing:** tile area = `|selected metric|` (builder `"metric"` mode,
  `src/components/heatmap/stockTreemap.ts:119-143`); null-metric rows are dropped, true zeros get a sliver.
  Panel default size is `market_cap` (`DEFAULT_HEATMAP_SIZE_METRIC`, `marketTreemap.ts:203`), direct renders default to day change (`:201`).
- **Colour:** independent of size — canvas recolours from `colorBy` metric via a 2-element
  `value: [area, colorValue]` + `visualDimension: 1` on level 0 (`MarketMapView.tsx:421-465`),
  viridis ramp over a robust MAD/IQR-clamped domain (`marketTreemap.ts:308-343`).
- **Click:** any tile click → `onSymbolClick(name)` → dock/chart (`MarketMapView.tsx:562-564,574`).
  There is exactly one verb; no grouping verb exists.
- **Labels/logos:** only ~24 labels survive on a full snapshot — `suppressTinyFlatLabels`
  caps at `MAX_FLAT_LABELS = 24` with a conservative short-side gate (`marketTreemap.ts:645-654,713-739`).
  Logos: a **second transparent treemap series** mirroring the main data, top-24 tiles by area,
  size/fit-gated (`MarketMapView.tsx:341-360,467-546`; constants `:202-213`).
- **Perf guards already in place, and load-bearing:** builder output cached by an exact
  content signature so a poll with identical values does not re-run the 3,602-tile sort+passes
  (`MarketMapView.tsx:803-837`); `animationDurationUpdate: 0` because animating relayouts chained
  50–150ms longtasks (`:517-519`); logo reveal deferred to idle (`:283-323`).

### 1.2 `MarketSectorTreemap` — nested sector→stocks, but capped and not drillable ("Sector treemap" vis)

- **Shape:** already a nested tree, built by **wrapping** the shared flat builder:
  `buildSectorTreemapOption` calls `buildStockTreemapOption(..., "metric")` unchanged, groups tiles
  by `sector`, emits `{name: sector, value: Σchildren, sectorParent: true, children: [...]}` sorted size-desc
  (`marketTreemap.ts:777-917`, parents at `:876-887`).
- **The catch:** at most **12 stocks per sector** are shown (`MAX_STOCKS_PER_SECTOR = 12`, `:462`;
  4 when narrow, `:471`), the rest collapse into one non-interactive `Other (n)` / `+n` aggregate
  (`:846-874`). On a ~3,600-stock snapshot the sector view therefore hides the large majority of
  names, and those names are unreachable from this surface. This is the user-visible defect
  drill-down fixes: *every* stock must be reachable by expanding its group.
- **Sizing/colour:** area = Σ of children's `|metric|` areas (`:878`); canvas recolours only stock
  children (parents and `Other` stay neutral, `MarketSectorTreemap.tsx:81-97`).
- **Click:** stock child → dock; **sector parent click does nothing**; `Other` click does nothing
  (`MarketSectorTreemap.tsx:102-108` — `if (tile && !tile.sectorParent && !tile.isOther …)`).
- **Labels:** sector `upperLabel` headers hidden below 480px container width (`marketTreemap.ts:534-535,806,901-909`);
  stock labels gated by √area proxy (`:604-614`); narrow mode prints a ≤6-char symbol (`:493-495`).
- **Levels:** `levels[0]=root, [1]=sector parents, [2]=stock leaves` (`:896-912`) — note the flat map uses
  `[0]=root, [1]=leaves`; level indexing is absolute-depth, which matters for §2.

### 1.3 `SectorHeatmapView` — sector page, two modes toggled externally, not by clicking tiles

- **Sector mode:** flat sectors, area = **`stock_count`** (`buildSectorTreemapOption` in
  `src/components/sector/SectorHeatmapView.tsx:193-229`, value at `:213`), colour = average change
  on a signed ramp (`getSignedMetricColor`), `nodeClick: false` (`:277`). **Sector tile click does
  nothing** — the mode switch is an external `viewMode: "sector" | "stock"` prop (`:30-56`); the chart
  click handler is gated to stock mode (`:1020-1025`).
- **Stock mode:** shared `buildStockTreemapOption` (uniform or metric sizing) filtered by the
  sector filter (`:808-817`); this is the only mode where a tile click opens a chart.
- **Labels:** tile-name shortening maps for sector names (`:119-167`), a real-rect post-layout fit
  gate `treemapLabelFits` (≥ `longest×7.6px + 14` wide, ≥30px tall, `:181-191`) applied after render
  (`fitTreemapLabelVisibility`, `:360-415`), plus a legend grid naming every sector (`:1202-1235`)
  and an sr-only data table (`:1236-1258`).
- **Logos:** second silent treemap series with image-or-initials badges and a three-tier
  post-layout placement (Tier 1 stacked over labels, Tier 2 centred logo-only 14–18px, Tier 3 hidden)
  (`buildStockLogoOverlaySeries :597-682`, `stockTileLogoPlacement :493-514`, applied `:695-764`).
  Already handles the "uniform ~28px tiles render blank" case via Tier 2.
- **Keyboard parity exists here and nowhere else:** a bounded DOM symbol rail (top-40 by |change|)
  with real buttons (`:991-1017`), and a sector picker that replaces the canvas on narrow screens
  instead of showing an illegible all-sectors mosaic (`:796-807,1145-1198`).

### 1.4 `ThemeBoard` ("Themes" vis) — adjacent, not a treemap

Diverging-bar board fed by `GET /api/sector/groups?classify=theme`; selecting a theme fetches
`GET /api/sector/themes/{slug}` once and joins constituents to the all-equity snapshot
(`src/components/market/ThemeBoard.tsx:316-377,435-468`). It proves the theme data path works and
sets the precedent that **themes read `overallRows`** (all-equity), because members sit outside the
selected universe (`src/components/market/MarketMapView.tsx:123-133`, `VIS_DATA_SCOPE`).

### 1.5 Registry today

`VIS_OPTIONS` has 11 modes (`MarketMapView.tsx:105-117`); `heatmap` is first and therefore the
default (`DEFAULT_VIS_MODE = VIS_OPTIONS[0]`, `:136`). The panel renders one via
`VIS_RENDERERS`/`Dynamic` (`src/components/market/MarketScreenerPanel.tsx:1791-1801`), `?vis=` is the
persisted vocabulary (`ScreenerPage.tsx:168,357`), and unknown ids fall back to the first option
(`normalizeVis`, `MarketMapView.tsx:143-145`) — the same fallback pattern already used for retired
view ids (`:92-98`), which the migration note in §6 relies on.

---

## 2. Native ECharts drillDown in installed v6 — mechanics verdict

**Verdict (one line): native drill exists and layouts only the drilled subtree, but its view-root
state is reset by every `setOption`, its canvas breadcrumb is keyboard/SR-invisible, and a second
logo-overlay series will not follow the drill — so it fits a static example, not this live,
polled, logo-bearing surface.**

Evidence from `node_modules/echarts/lib/chart/treemap/` (v6.0.0):

- **Nesting:** series data is wrapped in a virtual root and `children` recurse
  (`TreemapSeries.js:65-99`); a parent with no usable value gets Σchildren (`completeTreeValue`,
  `:316-339`; array values use `[0]`). `levels[]` are indexed by **absolute depth**
  (`levelModels[node.depth]`, `:89-96`) — reusing the flat map's `levels[1]=leaves` config under a
  nested tree would silently mis-style parents.
- **Actions:** `treemapZoomToNode | treemapRender | treemapMove | treemapRootToNode` are registered
  (`treemapAction.js:46-75`; payload type `TreemapRootToNodePayload` with `direction: 'rollUp'|'drillDown'`,
  `types/.../treemapAction.d.ts:16-21`). The app already registers `TreemapChart`, which installs
  the action (`install.js:49-54`, `src/utils/echartsRegistration.ts:33,62`) — no bundle change needed either way.
- **Two different click behaviours, easy to confuse:** `nodeClick: 'zoomToNode'` (default) only
  *zooms the camera* — `estimateRootSize` enlarges the root rect by `zoomToNodeRatio` and re-centres
  (`treemapLayout.js:397-431`), the tree context stays. True re-rooting (`treemapRootToNode`, new
  `viewRoot`) happens on click **only for `isLeafRoot` nodes**, which exist only when `leafDepth`
  is set (`TreemapView.js:469-479`; `isLeafRoot` set in `treemapLayout.js:258-263`). The drill-down
  example's pattern therefore *requires* `leafDepth: 1` (groups at depth 1 become leaf-roots).
  Side-effect: without `leafDepth`, the breadcrumb tail is *the node under the canvas centre*
  (`TreemapView.js:486-497`) — nondeterministic; with it, breadcrumb = `getViewRoot()` (`:486-488`).
- **Layout cost per level (the good part):** `reset()` clears layouts and squarifies **only the
  viewRoot subtree** (`treemapLayout.js:86-114`), and with `leafDepth: 1` the root layout stops at
  group tiles (children areas are assigned, then `viewChildren` cleared, `:234-263`). So native root
  ≈ 20–160 tiles, drilled ≈ one group's stocks. Layout is *not* the problem; JS option-build and
  state survival are.
- **Crushing constraints:**
  1. `optionUpdated()` calls `resetViewRoot()` (`TreemapSeries.js:100-102`). **Every poll-driven
     `setOption` with changed values throws the user back to root.** Staying drilled would need a
     re-dispatch of `treemapRootToNode` by name/id after each update — flicker, animation replay,
     and race with `lazyUpdate`. This alone disqualifies A on a surface that polls every few seconds.
  2. **Logo overlay series desync.** Today's logos are a second treemap series with its own model
     (`MarketMapView.tsx:523-546`). Re-rooting series 0 does not re-root series 1; logos would keep
     painting at root-scale rects over a drilled view unless the overlay series carries the identical
     nested tree *and* every dispatch is replicated to both series with matching node lookup
     (name/id/dataIndex differ across trees in fragile ways; theme duplicates make name lookup wrong).
  3. **`visibleMin` is a no-op without sort** (`filterByThreshold` returns early when no `orderBy`,
     `treemapLayout.js:273-277`); all current builders use `sort: false` for deterministic order.
     `childrenVisibleMin` instead hides children of small parents (`:215-220`) — wrong tool here.
  4. **Canvas breadcrumb** (`Breadcrumb.js`) is polygon text with `onclick` only (`:127-144`): no
     tab stop, no SR name, and at 390px it *deletes text* and shrinks chips to `emptyItemWidth`
     (`:122-126`). It also defaults to bottom-centre (`TreemapSeries.js:223-242`), colliding with the
     legend/status area. We would build a DOM breadcrumb anyway — at which point the native one is
     pure duplication.
  5. **One shared animation duration:** drill/roll-up transitions animate with
     `animationDurationUpdate` (default **900ms**, `TreemapSeries.js:220-222`; applied
     `TreemapView.js:122-124,223-335`). Set it to ~180ms for drill feel and every poll update also
     animates; set it to 0 (today's choice, `MarketMapView.tsx:519`) and drill is an instant cut.
     There is no separate drill duration to tune.
  6. Roll-up affordances are breadcrumb-click only in practice: internal click handling
     (`TreemapView.js:456-481`) has no Esc/back handling, and parent-area click when drilled is not a
     defined roll-up gesture. `drillDownIcon` (`▶`, `:210`) renders only on `isLeafRoot` labels
     (`:813-819`) — a quirk to emulate manually under B.

---

## 3. Data availability per grouping

### Sector — ready now, zero wire changes

`MarketRow.sector: string | null` (`src/types/marketScreener.ts:55`), snapshot mapper emits it
(`api/market_screen/snapshot.py:469`), `COLUMNS` requests it (`api/market_screen/config.py:23`),
grouping already handled incl. the `"—" → Unclassified` bucket (`marketTreemap.ts:497-498,765-769`).

### Industry — one backend column away (TV already has it)

`"industry"` is in TV `TEXT_COLUMNS` and in the screener/value frames
(`api/tv/columns.py:50,90,95`), and `/api/sector/groups?classify=industry` already aggregates 84
industries over even the top-800 frame (live check; full snapshot will have more). But the market
snapshot neither requests nor shapes it: `COLUMNS` (`config.py:19-69`) has `sector` at `:23` and no
`industry`; `_shape_rows` shapes only `sector` (`snapshot.py:469`); `MarketRow` has no field
(`marketScreener.ts:50-124`); `toTreemapRow` doesn't pass one (`marketTreemap.ts:41-69`).
Exact additions are spec'd in §5. Payload cost ≈ +25 chars/row ≈ +90KB raw over 3,602 rows
(columnar `columns-v1` wire hoists keys once, `api/market_screen/wire.py:50-90`, and repeats
compress under gzip) — acceptable for a field three consumers (table filter, treemap, taxonomy) want.

### Theme — membership is many-to-many; needs one bulk map, not a snapshot field

Verified read-only against the local DB: **25 active themes, 286 memberships, 269 distinct symbols;
17 symbols (6.3%) belong to exactly 2 themes; max pairwise overlap is 6** (`drones-space`'s 6 members
are all inside `defence`). Backend already states the contract: *"a stock may belong to several
themes, so a groupby on a frame column cannot be reused"* (`api/sector.py:862-864`), and
`_aggregate_theme_groups` counts shared members in **each** theme (`:880-893`) — the same semantics
`/api/sector/groups?classify=theme` ships today.

Options scored:

| Option | Cost | Verdict |
|---|---|---|
| Per-slug fan-out (25 × `GET /api/sector/themes/{slug}`, `sector.py:1018-1037`) | 25 requests, ~3.3KB total bodies; root aggregates still need all 25 before first paint | Reject as the primary path; fine as a drill-time fallback |
| Per-symbol taxonomy fan-out (`api/symbol_taxonomy.py:563-569`, 269 symbols) | 269 requests | Reject outright |
| Snapshot field `themes: string[]` per row | DB join inside every shaped scan; pollutes the shared snapshot contract for all consumers; ~5KB/poll forever | Reject |
| **New bulk endpoint** inverting the loader that already exists | **1 request, ~3.3KB (`slug→symbols`) / ~8.1KB compact (~2KB gzip) as `symbol→slugs`** | **Choose** (§5) |

**Overlap decision: duplicate tiles across theme subtrees — i.e. no primary-theme assignment.**
Primary assignment would (a) diverge from the already-shipped `/groups?classify=theme` numbers,
(b) hide true membership (a `drones-space` name *is* a `defence` name), and (c) invent an arbitrary
tie-break. Under approach B the duplicates never coexist on screen — only one theme is drilled at a
time — so the native-tree duplicate-id hazard (§2) never arises. Root theme tiles are then
per-theme aggregates whose Σcap knowingly double-counts 17 symbols; the root subtitle says so
("25 themes · 269 symbols · 286 memberships").

---

## 4. Options scored — A native drillDown · B custom FSM · C keep separate + cross-links

Scale 1–5, 5 best. Clicks-to-chart counted from the surface's own landing.

| Criterion | A — native single-series nested drillDown | B — custom FSM swapping builders (recommended) | C — keep 3 surfaces + breadcrumb cross-links |
|---|---|---|---|
| Speed to insight (clicks) | **4** — expand+open = 2, smooth morph | **5** — 2, and drilled tiles are huge so search/click error drops | **2** — heatmap landing = 1, but sector-first path today is: parent click is a **no-op** (`MarketSectorTreemap.tsx:102-108`, `SectorHeatmapView.tsx:1020-1025`), ≤12 stocks/sector visible, then mode-switch + filter ⇒ most stocks unreachable or 3+ actions |
| Perf per level | **4** — layout only viewRoot subtree (`treemapLayout.js:101-114`); root w/ `leafDepth` trivial | **5** — drill click does no 3,602-row work at all: groups precomputed once per data signature, drill = filter one group (~180 tiles) + setOption; see §8 perf | **2** — every mode switch re-lays-out up to 3,602 tiles (the 284–449ms switch longtask) |
| Click-semantics conflict (group=drill vs stock=dock) | **2** — internal zoom/root handling and external chart `click` both fire; must sniff `data.children`, suppress stock zoom-to-node; `nodeClick:false` + manual dispatch to regain control | **5** — level *is* the verb: root tiles drill, stock tiles dock; decided by component state, not datum sniffing. Hover/tooltip text per level: "Click to expand · N stocks" vs "Click to open chart" | **3** — unambiguous but only because sector tiles do nothing |
| Mobile 390 | **2** — canvas breadcrumb sheds text (`Breadcrumb.js:122-126`), industry root ~84+ tiles mostly unlabelled | **4** — reuses proven gates: sector short-names + real-rect fit (`SectorHeatmapView.tsx:165-191`), Tier-2 stock badges (`:493-514`), legend names every group; DOM breadcrumb truncates middle, never vanishes | **3** — today's narrow sector-picker is good, but it's a separate mode users must find |
| Survives live polls while drilled | **1** — `optionUpdated → resetViewRoot` (`TreemapSeries.js:100-102`): kicked to root on every changed poll unless re-dispatch hack | **5** — path is a Solid signal; poll rebuilds only the current level's subset | **4** — stateless modes survive, at the cost of full relayout |
| Logo overlay | **1** — second series won't follow re-root (§2) | **5** — overlay rebuilt per level by existing code (`buildStockLogoOverlaySeries`, top-24 image cap) | **4** — existing behaviour kept |
| Accessibility / keyboard | **1** — canvas-only breadcrumb & tiles; would need the DOM rail anyway | **4** — DOM breadcrumb buttons + Esc/Backspace roll-up + existing rail pattern (`SectorHeatmapView.tsx:991-1017`) for Enter-to-drill/open parity | **3** — rails exist on sector page only |
| Reuse & testability | **3** — new nested builder + state hidden inside ECharts instance; unit tests must drive a mock chart's dispatch | **4** — pure aggregate builder (unit-testable), FSM transitions + setOption args assertable with existing mock patterns; reuses both logo/label systems | **5** — zero new code |
| **Total /40** | **18** | **37** | **26** |

C scores respectably only because it risks nothing; it fails the brief's actual goal (the sector
surface today cannot reach most stocks — §1.2) and keeps three inconsistent encodings (sector area
by `stock_count` vs by Σ|metric| vs flat by |metric|; three label systems).

### Recommendation detail

- **Approach B.** Component owns `grouping: "sector"|"industry"|"theme"` and
  `path: [] | [groupKey]`. Root level renders group tiles; drilled level renders that group's stock
  tiles through the *same* builders/logic as today (`buildStockTreemapOption` for data,
  `buildStockLogoOverlaySeries` + fit passes for badges, market viridis colour via
  `marketTileColor`/`marketColorDomain` so the Market tab looks like the Market tab).
- **Encodings (fixed, deliberately not the panel Size-by):** root size = **Σ market cap**;
  stock size = **market cap**; colour at both levels = the component's own Colour-by metric
  (default day change), root colour = **cap-weighted mean** of member values (the backend's
  `_aggregate_groups` formula, `api/sector.py:780-784`), domain = the existing global robust domain
  (`marketTreemap.ts:308-343`) so a sector and its stocks are colour-comparable. Rationale: tile
  *geography* must not shapeshift when the colour metric changes (that resize-churn is exactly what
  forced `animationDurationUpdate: 0` + signature caches in §1.1), and Σ|RSI|-sized sectors are
  meaningless. The panel Size-by control therefore does **not** apply to drill-down; the component
  carries its own Colour-by select instead (registry note in §6).
- **Grouping switcher:** segmented control in the component toolbar, visible at **both** levels;
  switching grouping resets path to root (expected, breadcrumb makes it obvious). Persisted in
  component signal for the session; `?group=` URL param is a fast-follow, not v1. Theme item
  disabled with a reason tooltip on the US universe (curated themes are India-only, cf.
  `ThemeBoard.tsx:402-408`).
- **Keyboard:** breadcrumb crumbs are buttons; `Esc`/`Backspace` (when the component host has
  focus) rolls up one level; a DOM rail mirroring `SectorHeatmapView`'s symbol rail lists top
  groups at root / top-40 stocks by |change| when drilled, Enter = drill/open. Canvas keeps
  `role="img"` + sr-only description pattern (`SectorHeatmapView.tsx:884-898,1199-1201`).
- **Animation:** transition `setOption` (and only that one) gets `animationDurationUpdate: 180`
  with `notMerge: true` (node sets are disjoint; merge-diffing by id buys nothing and risks
  cross-level element reuse); poll updates go through the existing `animationDurationUpdate: 0`
  path. `prefers-reduced-motion` ⇒ duration 0 always. No shared-element morph from sector rect —
  accepted loss vs A; fade/scale of the new level reads clearly at 180ms.

---

## 5. Data additions spec (exact wire changes)

### Sector — none.

### Industry (lane L1a)

| # | File | Change |
|---|---|---|
| 1 | `api/market_screen/config.py:23` | Add `"industry"` to `COLUMNS` (after `"sector"`). `US_COLUMNS` inherits via spread (`:72`); all universes share `COLUMNS`. |
| 2 | `api/market_screen/snapshot.py:469` (in `_shape_rows`) | Add `"industry": _text(raw.get("industry")),` beside `sector`. `"industry"` is already a TV text column (`api/tv/columns.py:50`) so no coercion change. |
| 3 | `src/types/marketScreener.ts:55` | Add `industry: string \| null;` after `sector`. |
| 4 | `src/api/heatmap.ts:3-6` (`HeatmapStock`) | Add `industry?: string \| null;` (optional — other builders ignore it). |
| 5 | `src/components/market/marketTreemap.ts:22-30,41-69` | Add `industry` to `MarketTreemapRow`; in `toTreemapRow` pass through with the same non-string→`"—"` discipline as `sector` (`:48`), and let the grouper normalise `"—"`/blank→`Unclassified` exactly as `sectorOf` does (`:765-769`). |

Notes: stale disk snapshots served on cold start (`snapshot.py:15-17`) lack the field ⇒ rows arrive
`industry: null`; the component must treat ">90% null industry" as *industry unavailable in this
snapshot* (honest empty state), not as one giant Unclassified tile (§9 risks). No OpenAPI change
expected (snapshot payload is not a strict response model) — lane verifies with the export check.

### Theme (lane L1b) — one new endpoint, no snapshot change

`GET /api/sector/theme-map` in `api/sector.py`, reusing the existing loader
`_load_theme_membership` (`:807-851`, single DB query, fail-soft):

```json
{ "themes": [{"slug":"defence","name":"Defence","category":"…","member_count":13}],
  "memberships": { "defence": ["ASTRAMICRO", …] } }
```

- Response model alongside `ThemeSummary` (`:971-976`); tag/summary per repo API rules; in-process
  ~60s monotonic cache mirroring `_group_cache` (`:660-661`) — memberships are seeded data, they do
  not churn per poll. Payload ≈3.3KB today (§3).
- Frontend: `fetchThemeMap()` in `src/api/rotation.ts` beside `fetchThemeDetail` (`:37`), called
  **once when Theme grouping is first selected** (AbortController, cached in a signal for the
  session). Root aggregates and drilled tiles are then computed client-side from
  `overallRows` joined to memberships — which is why drill-down registers `VIS_DATA_SCOPE =
  "overall"` (§6): sector/industry levels read `rows`, theme level reads
  `overallRows` with the `ThemeBoard` fallback (`ThemeBoard.tsx:403-408`). Members with no quote in
  the snapshot are listed as a no-quote line under the canvas (precedent `:853-863`), never phantom tiles.
- No change to `MarketRow`, no per-symbol calls, no fan-out.

---

## 6. Registry decision & migration

**ADD, don't replace (v1).** Append `{ value: "drilldown", label: "Drill-down" }` to `VIS_OPTIONS`
(`MarketMapView.tsx:105-117`) after `sector`, add `VIS_RENDERERS.drilldown`, set
`VIS_DATA_SCOPE.drilldown = "overall"` (theme join; panel only fetches the all-equity snapshot when
scope is `overall`, `MarketScreenerPanel.tsx:805-813`, and it is the same shared snapshot store).

- **Not in `SIZE_BY_VIS_MODES`** — drill-down owns its Colour-by control internally (§4 encodings),
  so the panel Size-by band stays hidden for this mode and no mislabelled control ships.
- **Default vis unchanged:** `heatmap` stays `VIS_OPTIONS[0]` ⇒ `DEFAULT_VIS_MODE` unchanged; nobody's
  landing changes by upgrading. Making drill-down the default is a separate, measured decision later.
- **Migration:** all existing ids/testids (`market-map-*`, `market-sector-map-*`, `?vis=heatmap|sector`)
  keep working byte-for-byte; saved configs and shared links are untouched. New testids are namespaced
  `market-drilldown-*` (view, breadcrumb, crumb-root, crumb-group, grouping-*, colour-by, canvas,
  legend, empty, rail). Deprecation path for the old Sector treemap (whose capped view drill-down
  supersedes) is a follow-up decision after drill-down ships — explicitly *not* bundled into v1.
- Guard tests that enumerate `VIS_OPTIONS`/`VIS_RENDERERS`/`VIS_DATA_SCOPE` keys
  (`MarketMapView.test.tsx:674-747`) must be extended for the new mode in the same lane.

---

## 7. Wireframes & px budgets

Frame budget (existing Market chrome, measured in code): floating pill band **44px**
(`TREEMAP_TOP_INSET_PX = 44`, `MarketMapView.tsx:188` — the pill overlays the canvas top, canvas
stays full-height) + command/toolbars **40px** (`h-10`, e.g. `vis/VisFrame.tsx:39`,
`MarketMapView.tsx:881`) + status bar **26px** (`MarketScreenerPanel.tsx:1824-1826`) =
**110px of chrome**. Drill-down adds one in-flow row inside the component, so it comes out of
canvas height, not chrome: breadcrumb row **28px** (`h-7`, fixed at both levels — breadcrumb is
*always* rendered, root shows the single `NSE` crumb disabled). Series `top` inset stays 44 for
the pill; root tiles therefore start below pill+breadcrumb with no overlap by construction.

Label budgets (existing gates, reused not reinvented): two-line label needs tile short side
≥ ~44px wide × ≥30px tall at the 12px type floor (`marketTreemap.ts:645-648`; sector path:
`width ≥ longest×7.6 + 14`, `height ≥ 30`, `SectorHeatmapView.tsx:170-191`). Anything smaller:
no text (never truncated stubs), name lives in tooltip + legend + rail.

### Root — 1600 (Sector grouping, default)

```
┌ command bar 40 ─────────────────────────────────────────────────────────┐
│ [Table|Vis|Deep Value]  [Heatmap|Sector|Drill-down|Themes|…]  Colour▾  │  ← panel pill (44 band)
├ breadcrumb 28 ──────────────────────────────────────────────────────────┤
│ NSE  ›  20 sectors · 3,602 stocks · sized by Σcap · colour: Day Change   │
├ toolbar 28 (component) ─────────────────────────────────────────────────┤
│ Group: ( Sector | Industry | Theme )        3602 stocks · 20 groups      │
├ canvas (flex-1) ────────────────────────────────────────────────────────┤
│ ┌────────────── Finance +0.41% 101 ▸ ──┐ ┌── Producer Mfg. −1.08% ──┐   │
│ │  (Σcap-sized, cap-weighted colour;   │ │                          │   │
│ │   "▸" only where label fits)         │ ├──── Technology Svc ────┤   │
│ └──────────────────────────────────────┘ │  Health Tech   Energy …  │   │
│ ┌─ Non-Energy Minerals ─┐ ┌─ Cons.N-D ─┐└──────────────────────────┘   │
│ │                       │ │            │  small sectors: colour only,  │   │
│ └───────────────────────┘ └────────────┘  named in legend below        │   │
├ legend (status-bar slot, 26) ───────────────────────────────────────────┤
│ Day Change  ≤−2% ▓▓▓▓▓▓▓ ≥+2%   size: Σcap · Click a sector to expand    │
└─────────────────────────────────────────────────────────────────────────┘
```

### Drilled — 1600 (crumb: NSE › Finance; stock tiles reuse heatmap builder + logos)

```
│ ‹ NSE › Finance  +0.41% cap-wtd · 612 stocks · Esc to go back            │
│ Group: ( Sector | Industry | Theme )   Colour: Day Change ▾   612 shown │
│ ┌─────────────┐ ┌──────────┐ ┌─────┐ ┌───┐┌─┐┌────┐                    │
│ │ [logo]HDFC  │ │ SBIN     │ │ICICI│ │…  │·│… │    │  tiles = mcap,     │
│ │  +1.2%      │ │ −0.4%    │ │+0.8%│ │   │ │  │    │  colour = metric;  │
│ └─────────────┘ └──────────┘ └─────┘ └───┘└─┘└────┘  tiny: Tier-2 badge │
│ 612/612 stocks (no cap, no "Other") · click a stock to open its chart   │
```

Differences from today's sector treemap, deliberate: **no 12-cap, no `Other (n)` tile** — the whole
group is on screen because it gets the full canvas. If a group is huge (Finance), the smallest
tiles go badge-only via Tier 2, exactly as the sector page already handles ~500-tile views.

### Root — Theme grouping variant (only the header/legend differ)

```
│ NSE › Themes · 25 themes · 269 symbols · 286 memberships (17 in 2 themes) │
│ ┌─ Defence +2.1% (13) ─┐ ┌─ Capital Markets ─┐ ┌─ Private Banks ─┐ …    │
│ │  all 6 Drones names  │ │                   │ └─────────────────┘      │
│ │  also appear here    │ └───────────────────┘   4-member themes get    │
└────────────────────────┴─────────────────────┘   oversized tiles — fine │
```

### 390 — root and drilled

```
ROOT 390                                    DRILLED 390
┌──────────────────────────────┐            ┌──────────────────────────────┐
│ NSE › (1 crumb, truncated)   │            │ ‹ NSE › Finance… (truncate)  │
│ [Sector|Industry|Theme]      │            │ [Sector|Industry|Theme]      │
│ ┌──── Finance ────┐┌─ Tech ─┐│            │ ┌── HDFC ──┐┌─ SBIN ─┐┌ICICI┐│
│ │ +0.4% ▸         ││ +1.8%  ││            │ │  +1.2%   ││ −0.4%  ││+0.8% ││
│ └─────────────────┘└────────┘│            │ └──────────┘└────────┘└──────┘
│ ┌─ Mfg ─┐┌─ Health ┐ colour │            │ ┌B┐┌B┐┌B┐ Tier-2 initial      │
│ │       │└─────────┘ only   │            │ └─┘└─┘└─┘ badges, no text     │
│ legend: 2-col grid names    │            │ Symbols rail (scroll-x)      │
│ EVERY sector (existing      │            │ 40 buttons — keyboard parity │
│ SectorHeatmapView legend)   │            │                              │
└──────────────────────────────┘            └──────────────────────────────┘
```

390 budgets: canvas ≈358px wide after page padding. Sector root: largest tiles carry short names
(`Fin`, `Tech` compact map precedent, `SectorHeatmapView.tsx:142-163`); tiles <44×30px paint colour
only — the 2-column legend grid below the canvas names all ~20 sectors (industry: same grid,
scrollable; ~84+ names is long but colour+tooltip+rail remain). Drilled: tiles ≥44×30 get
SYMBOL+% two-liners; below that Tier-2 centred badges 14–18px (`:466-478`), below that nothing.
No font <12px anywhere; no ellipsis stubs (`marketTreemap.ts:667-695` philosophy).

---

## 8. Performance analysis

Baseline facts: full-snapshot switch longtask **284–449ms** (measured on this surface; corroborated
in code: builder sort+passes over 3,602 rows `MarketMapView.tsx:803-806`, metric-switch relayout
chains of 50–150ms longtasks `:517-519`). The flat layout+render of 3,602 tiles dominates; nothing
in drill-down may re-run it on a click.

| Operation | Tiles laid out | Est. cost | Why |
|---|---|---|---|
| First paint at root (sector) | ~20 group tiles | layout <5ms; one O(N) aggregate pass over rows, **only when the data signature changes** (cached like `MarketMapView.tsx:807-837`) | N=3,602 simple sums, no per-tile option build for stocks |
| Industry root | ~84–160 groups | same, trivial layout | legend/rail DOM is the bigger cost; cap legend rows |
| Theme root | 25 groups | trivial + one 3.3KB fetch, session-cached | §5 |
| **Drill click** | one group, avg ~180 (3,602/20; Finance larger, several hundred) | **filter precomputed group + setOption ≈187 tiles**; squarify O(n log n) ≪10ms; budget: ≤200ms longtask incl. paint (§9) | No row re-scan (groups precomputed), no 3,602 layout |
| Roll-up (crumb/Esc) | ~20–160 | re-render cached root option | root option memoised per data signature |
| Poll while drilled | current group only (~180) | rebuild subset option if signature changed; canvas re-layouts subset only | path signal unchanged ⇒ state survives (§4, the anti-A property) |
| Grouping switch | new root aggregates | O(N) aggregate pass (cached per grouping+signature) | same builder |

Memory/DOM: one canvas, one or two series (main + logo overlay) — same as today. No per-tile DOM
except the bounded rail (≤40 buttons) and breadcrumb (≤3).

---

## 9. Implementation lanes, acceptance, risks

### Lanes

| Lane | Owns | Deliverable |
|---|---|---|
| **L1a** Industry wire | `api/market_screen/config.py`, `snapshot.py`, `src/types/marketScreener.ts`, `src/api/heatmap.ts`, `marketTreemap.ts` (row mapper only) | Fields per §5 table; backend test: shaped row carries `industry` (null → `None`); frontend test: `toTreemapRow` passthrough |
| **L1b** Theme map endpoint | `api/sector.py` (+ OpenAPI export if schema surface changes), `src/api/rotation.ts` | `GET /api/sector/theme-map` per §5; tests: inversion of `_load_theme_membership`, counts match `/themes`, fail-soft empty on DB error |
| **L2** Pure builder | new `src/components/market/drilldownTreemap.ts` + tests | `groupRows(rows, grouping, ctx)` → ordered groups `{key,name,capΣ,weightedColour,count,adv,dec,stocks[]}` (sector/industry partition; theme many-to-many); `buildGroupLevelOption` (root tiles, short-name+tooltip+"Click to expand · N stocks"), stock level via existing `buildStockTreemapOption` + overlay series. Tests: partition sums (sector/industry Σ = universe Σcap; theme Σ = membership Σ ≠ universe), weighted-colour NaN exclusion, 17 dual-theme symbols present in both groups, Unclassified bucketing, deterministic order (size-desc, name tie-break) |
| **L3** Component + registry | new `MarketDrilldownView.tsx`; `MarketMapView.tsx` registry entries; panel `SIZE_BY_VIS_MODES` exclusion check | FSM (`grouping`, `path`), DOM breadcrumb (28px, always rendered), segmented grouping, Colour-by select, canvas lifecycle reusing the existing canvas/overlay patterns, keyboard rail + Esc/Backspace, testids per §6; extend registry guard tests |
| **L4** States, perf, evidence | L3 component (states), docs/screenshots | Loading (theme-map skeleton; root paints from rows immediately, theme tiles fill in), empty per level, error+Retry for theme-map, vanished-group auto-roll-up (§risks), reduced-motion, longtask measurement on preview, 1600+390 screenshots root/drilled/theme + read-back, poll-while-drilled test |

### Acceptance metrics

1. **Clicks-to-chart ≤ 2** from drill-down landing (expand → open), verified in E2E; =1 from Table (unchanged path).
2. **Drill transition ≤200ms longtask** on `vite preview` (PerformanceObserver), median of 5 drills incl. largest sector; no 3,602-tile layout on any drill/roll-up (assertable: option data length ≤ group size).
3. **Breadcrumb always visible** at both levels, 1600 and 390, fixed 28px (testid present; screenshot).
4. **No occlusion:** labels only where the §7 gates pass (screenshot read-back); zero truncated/stub labels.
5. **Poll survival:** while drilled, a snapshot tick with changed values keeps `path` and updates the group's tiles (component test with mocked chart capturing setOption).
6. **Every stock reachable:** drilled level shows the group's full member list; for sector/industry Σ tiles = filtered row count (builder test); theme no-quote members listed, not hidden.
7. Registry guards green; `?vis=heatmap`/`?vis=sector` behaviour and testids unchanged.

### Risks (top first)

1. **Poll-while-drilled-deep (the A-killer, still B's main edge case).** If a poll/filter change empties
   the drilled group, B must auto-roll-up with a status note ("Finance no longer in filter — back to
   NSE") rather than paint an empty canvas or yank silently. Colour-metric domain also shifts per
   poll (existing robust domain) — legend in the status slot communicates it, as today.
2. **Industry backfill gap.** Cold-start/stale snapshots lack `industry` (§5) ⇒ nearly all rows
   Unclassified. Mitigation: >90% null ⇒ honest "Industry unavailable in this snapshot — refresh"
   state for that grouping only; sector/theme unaffected.
3. **Transition feel.** B has no shared-element morph (sector rect → full canvas); 180ms fade/scale on
   a `notMerge` swap is the mitigation, reduced-motion ⇒ instant. If screenshot review finds the cut
   jarring, fallback is lengthening to ~220ms — still inside the 200ms *longtask* budget (animation
   frames are not a longtask) — not switching to A.
4. **Logo request bound in big drilled groups.** Keep the top-24-by-area image cap
   (`MarketMapView.tsx:341-360`); everyone else gets Tier-1/Tier-2 initials per existing gates.
   Never one request per tile.
5. **Theme double-count confusion.** Root Σcap over themes exceeds universe cap by the 17 dual
   memberships. Subtitle + tooltip wording (§3) is the fix; builder test pins counts to the backend
   contract so UI and `/groups?classify=theme` cannot drift apart silently.
6. **[`verified` negative] Native-drill quirks are documented, not hypothetical** — `optionUpdated`
   reset, logo-series desync, zoom-vs-root click split, canvas breadcrumb text-shedding (§2, with
   file:line). Listed here so a future "just use native drillDown" proposal has to answer them.

---

## Appendix — evidence index

- Current flat map: `MarketMapView.tsx:105-117,136,341-360,421-465,517-519,562-564,803-837`;
  builder `stockTreemap.ts:107-168,265-306`; rows/gates `marketTreemap.ts:41-69,308-343,462-471,497-498,645-654,713-739,765-769,777-917`.
- Nested sector map: `MarketSectorTreemap.tsx:81-108`; wrapper `marketTreemap.ts:777-917`.
- Sector page: `SectorHeatmapView.tsx:119-229,360-415,466-514,597-682,695-764,796-817,991-1017,1020-1025,1202-1258`.
- Themes: `ThemeBoard.tsx:316-377,402-468,853-863`; backend `api/sector.py:652-657,757-797,807-968,971-1037,1040-1095`.
- Industry column: `api/tv/columns.py:44-56,89-95`; snapshot request `api/market_screen/config.py:19-72`; mapper `api/market_screen/snapshot.py:465-469`; wire `api/market_screen/wire.py:50-90`.
- Native drill (installed v6.0.0): `node_modules/echarts/lib/chart/treemap/{TreemapSeries.js:65-102,195-310,316-339; TreemapView.js:98-126,223-335,454-508,813-819; treemapLayout.js:72-134,215-263,273-277,397-431; treemapAction.js:46-75; Breadcrumb.js:60-87,108-155; install.js:49-54}`, types `types/src/chart/treemap/{treemapAction.d.ts:5-21, TreemapSeries.d.ts:44-128, Breadcrumb.d.ts:22-39}`.
- Frame chrome: pill inset `MarketMapView.tsx:188`; toolbar `h-10` `MarketMapView.tsx:881`, `vis/VisFrame.tsx:39`; status bar 26px `MarketScreenerPanel.tsx:1824-1826`; registry/panel `MarketMapView.tsx:105-179`, `MarketScreenerPanel.tsx:616,805-813,1652-1666,1791-1801`, `ScreenerPage.tsx:168,357`.
- Theme overlap (read-only DB count, local `db/alphashri.db`): 25 themes / 286 memberships / 269 symbols / 17 symbols in 2 themes / max pair overlap 6 (`defence`∩`drones-space`); `slug→symbols` 3,349B compact, `symbol→slugs` 8,068B (~2KB gzip).
