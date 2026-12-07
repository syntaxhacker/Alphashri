# Market main-column UX plan — make the data surface own the viewport

Status: plan only. No source change is authorised by this document.
Scope: Screener → Market (`/screener`, default tab), `data-testid="market-main-column"`
(`src/components/market/MarketScreenerPanel.tsx:1414`).

## 1. Audit + measurements

Method: Playwright (`playwright-core`, script
`/workspaces/test-rag/.agent-artifacts/ictindex-stats/measure-market-ux.mjs` and
`measure-market-ux2.mjs`, JSON output `market-ux-measure.json` / `market-ux-measure2.json`),
app at `http://127.0.0.1:5173`, login `qa@test.com`, viewports 1600×1000, 390×844,
2560×1080, plus 1280×800 for the intermediate-width squeeze, in Table and Vis
(heatmap) modes, rail open and rail collapsed. Rects are `getBoundingClientRect()`
per `docs/UX_PRINCIPLES.md` §9 (measure, then claim). Caveat: the QA account's saved
config restores `view=vis`, and `?view=table` is lossy by design
(`MarketScreenerPanel.tsx:691-696`), so Table numbers were taken after explicitly
clicking the **Table** button in `market-view-toggle`, not from the URL.

### 1.1 Layout anatomy (source)

| Layer | Where | Behaviour |
|---|---|---|
| App shell sidebar | `src/components/layout/AppLayout.tsx:22,33,104-127` | Desktop (≥900px, `:17,25`) permanent rail, `148px` expanded / `48px` collapsed (`navWidth()`), 0.2s width transition. Toggle is global (`SidebarHeader`, `:96,121`), session-only signal (`useDisclosure(false)`, `:22`) — not persisted. Below 900px it becomes a 168px overlay drawer (`:77-102`) plus a sticky 44px mobile nav bar in flow (`:149-183`, `app-mobile-nav-bar`). The `@/ui` `AppShell` primitive (`src/ui/navigation/AppShell.tsx`) is **not** what the real app shell uses; `AppLayout` is. |
| Screener page chrome | `src/components/screener/ScreenerPage.tsx:314-320,348-389` | `p-4` (16px/side) page padding, `screener-controls` tab strip fixed `28px` (`h-[28px]`, `:319`), tabs Screener/F&O/Market/Correlation/Config. `market-tab-panel` is `flex:1 min-w-0` (`:288-293`). |
| Market toolbar | `MarketScreenerPanel.tsx:1134-1290` (`market-toolbar`, measured 46px) | Universe select (120px), search (210px), mode/stale badges, result count, refresh, rail toggle, view segmented control, Reset. |
| Breadth strip | `:1299-1326` → `MarketBreadthStrip.tsx:153` (`market-breadth`) | 36px (measured), full width, hidden in Value/Sections (`showMarketChrome()`, `:603`); USA gets a same-height placeholder (`:1303-1318`) so universe switch does not shift the table. |
| Active-chips row | `:1372-1394` → `FilterStatusRow.tsx:126` (`market-active-chips`) | **Always mounted at fixed 24px** (`h-6`), placeholder "No filters" when empty (`FilterStatusRow.tsx:137-147`); the fixed height is intentional to stop the table shifting on first filter (`:57-63`). |
| Content row | `:1396` (`market-content-row`, `flex gap-2`) | Filter rail + main column (+ chart dock, below). |
| Filter rail (desktop) | `:1397-1412` (`market-rail-panel`, `w-[240px] flex-shrink-0`, `overflow-y-auto`) | Rendered only when `!isNarrow() && !railCollapsed() && showMarketChrome()`. **A collapse toggle already exists**: toolbar `market-rail-toggle` (`:1254-1266`, `aria-pressed`/`aria-expanded`, tooltip "Show/Hide filters", `Indicator` with `activeCount()` at `:1243-1248`) and in-rail collapse button `market-rail-collapse` (`MarketFilterRail.tsx:155-169`). But `railCollapsed` is a bare `createSignal(false)` (`:586`) — **not persisted**, resets open on every mount. |
| Main column | `:1414` (`flex-1 min-w-0 min-h-0 flex flex-col`) | Contains Table / Vis / Deep Value / Sections by `viewMode()`+`sectionsActive()` (`:1415-1605`). |
| Chart dock (wide only) | `:1607-1609` (`ChartDockOutlet`, testid `chart-dock-outlet`) | Rendered when `isWide()` (≥1400px, `:744`) and a symbol is docked: `basis-[38%] min-w-80 max-w-3xl`. Measured 0×0 when no symbol docked; when open it takes 38% of the content row from the main column. Transient, user-opened — out of scope except as a note. |
| Mobile filter drawer | `:1612-1642` (`market-filter-drawer`, `w-72 max-w-[280px]`, `:1627`) | Slide-over at `isNarrow()` = `max-width: 1023px` (`:743`), `role=dialog aria-modal`, backdrop click closes, focus trap + Esc + focus return (`:959-1024`), auto-close on viewport grow / Value / Sections (`:951-957`). Reuses the same `MarketFilterRail` component as desktop (`:1630` vs `:1402`). |
| Group-performance rail | `ScreenerPage.tsx:424-428` | **Not present in the Market layout.** It belongs to the Screener tab only (`screener-group-performance-host`, hidden <900px). Nothing to reclaim here. |
| Vis chrome | `:1507-1592` (`market-vis-toolbar` 36px measured; legend inside each vis, `market-map-legend` 32px measured 1600/2560, 69px wrapped at 390) | Vis registry renders via `Dynamic` (`:1583-1592`); canvas host `market-map-canvas-host` has `p-2` and `min-height:320px` (`MarketMapView.tsx:496`). ECharts resize is `ResizeObserver`-driven (`MarketMapView.tsx:464-471`, same pattern in `MarketSectorTreemap.tsx:123-129`, `RsiAdxScatterView.tsx:337-345`). Table stays mounted under Vis (`hidden`, `:1487-1491`) to preserve sort. |

### 1.2 MarketFilterRail contents (structural scan)

`src/components/market/MarketFilterRail.tsx` — five titled groups plus two gallery
entries, no usage telemetry exists anywhere in the repo for filter frequency, so
"how often each group is used" cannot be answered from evidence; the table below is
structure only:

| Group (line) | Controls |
|---|---|
| Header (`:148-170`) | "Filters" label + collapse button |
| Price & size (`:172-231`) | Price `RangeInput`, Mkt-cap `RangeInput`, cap-tier checkboxes (with counts), Instrument class checkboxes (US/ETF) |
| Momentum (`:235-283`) | Day-change %, RSI, Rel-vol `RangeInput`s |
| Value filters entry (`:289-307`) | Button → `PresetGallery` dialog; active-count `Indicator` stays on the rail |
| Mover presets entry (`:313-331`) | Button → same gallery; active indicator |
| Trend (`:335-359`) | Above SMA 20 / 50 / 200 switches |
| Instrument (`:361-374`) | F&O-only switch (India only) |
| Sector (`:378-390`) | Sector `MultiSelect` |

Rail scroll length (measured): content `scrollHeight` 862px at every desktop width.
At 1600×1000 the panel client height is 796px (66px of overflow — Sector sits just
below the fold); at 1280×800 client 596px (266px overflow); at 2560×1080 it fits
(876/876). These dual `RangeInput` sliders are the reason a horizontal-strip redesign
(Option C) does not fit: they are wide, two-thumb controls, not chips.

### 1.3 Measurements (getBoundingClientRect, % of viewport)

Table mode (rail open = default today; "collapsed" = after one click on
`market-rail-toggle`, which already works):

| Viewport | App nav | Screener tabs | Toolbar | Breadth | Chips row | Filter rail | **Main column** | Grid host |
|---|---|---|---|---|---|---|---|---|
| 1600×1000 open | 148px 9.3% | 28px 2.8%h | 46px 4.6%h | 36px 3.6%h | 24px 2.4%h | 240px **15.0%** | **1172px 73.3%w × 79.8%h** | = main |
| 1600×1000 collapsed | 148px 9.3% | 28px | 46px | 36px | 24px | — | **1420px 88.8%w** × 79.8%h | = main |
| 390×844 (drawer mode) | mobile bar 44px 5.2%h | 28px 3.3%h | 46px 5.5%h | 36px | 24px | — (overlay) | **358px 91.8%w × 70.9%h** | = main |
| 2560×1080 open | 148px 5.8% | 28px 2.6%h | 46px 4.3%h | 36px | 24px | 240px **9.4%** | **2132px 83.3%w** × 81.3%h | = main |
| 2560×1080 collapsed | 148px 5.8% | 28px | 46px | 36px | 24px | — | **2380px 93.0%w** × 81.3%h | = main |
| 1280×800 open | 148px 11.6% | 28px 3.5%h | 46px 5.8%h | 36px | 24px | 240px **18.8%** | **852px 66.6%w** × 74.8%h | = main, table inner width 1175px (h-scroll inside host) |
| 1280×800 collapsed | 148px 11.6% | 28px | 46px | 36px | 24px | — | **1100px 85.9%w** × 74.8%h | = main |

Vis/heatmap mode (default vis = heatmap treemap):

| Viewport | Vis toolbar | Legend | ECharts canvas (rail open) | Canvas (rail collapsed) |
|---|---|---|---|---|
| 1600×1000 | 36px 3.6%h | 32px | 1156×674 — **72.3%w / 67.4%h** | 1404×674 — **87.8%w** / 67.4%h |
| 390×844 | 67px 7.9%h (wraps 2 rows) | 69px (wraps) | 342×406 — 87.7%w / **48.1%h** | n/a (no inline rail) |
| 2560×1080 | 36px 3.3%h | 32px | 2116×754 — 82.7%w / 69.8%h | 2364×754 — **92.3%w** / 69.8%h |

Deep Value and Sections (chrome mostly hidden by `showMarketChrome()`, `:603`):
main column = full content width at **87.4%h** (1600×1000, 1420×874) and
**79.9%h** at 390×844 — proof the vertical ceiling is reachable when breadth+chips
bands are absent. Page horizontal scroll: none at any measured viewport
(`documentElement.scrollWidth` = viewport width).

Vertical budget at 1600×1000 (Table/Vis): content row starts at y≈186px (18.6% of
height) — 16px page padding + 28px tab strip + 12px gap + 46px toolbar + 8px gap +
36px breadth + 8px gap + 24px chips + 8px gap. Width budget: 148px app nav (9.3%) +
32px page padding (2.0%) + 240px rail + 8px gap is what reduces the main column to
73.3%.

Table min-width risk (source): desktop `minTableWidth={1000}`
(`MarketScreenerPanel.tsx:527`); narrow (<900px, `marketNarrowLayout.ts:5-6`)
primary columns total 354px (`:27-37`). At 1280 with rail open the host is 852px, so
the table scrolls horizontally inside its host (measured inner 1175px) — by design,
but it is the squeeze the brief asks about. At 390 the host (358px) just fits the
354px narrow primary set.

### 1.4 Existing patterns to reuse

- **Persistence (user config, not localStorage):** the panel already autosaves
  universe/filters/view/sizeBy through `useMarketConfig`
  (`src/components/market/useMarketConfig.ts:42,267-341`, scope `market.filters` v1,
  saved-config store in `src/state/savedConfig.ts` — 800ms debounced PUT to the
  user-configs API, `:12,242`), wired at `MarketScreenerPanel.tsx:690-697` (hydrate)
  and `:794-808` (autosave effect). Table sort/columns use the sibling pattern
  `useTablePrefs("market.grid")` (`src/components/common/useTablePrefs.ts:118-171`,
  scope `table.market.grid`). `localStorage` exists in the app only for device prefs
  like density (`src/ui/density.tsx`, `getStoredDensity`) — the market panel's own
  precedent is the user-config scope.
- **Media queries:** rail/drawer split at `max-width:1023px` (`:743`), wide/dock at
  `min-width:1400px` (`:744`), narrow table at 900px (`marketNarrowLayout.ts:5`),
  app-shell desktop at 900px (`AppLayout.tsx:17`), vis-toolbar compact at the
  treemap narrow threshold (`:749`), preset-gallery sheet at 640px
  (`presets/PresetGallery.tsx:43`).
- **Primitives:** `@/ui` has **no Drawer**. Available: `Collapse`
  (`src/ui/layout/Collapse.tsx`, exported `src/ui/index.ts:11`), `Modal`
  (`src/ui/overlay/Modal.tsx`), `Overlay`, `Popover`, `FloatingWindow`. The market
  drawer is hand-rolled in the panel (`:1612-1642`) with its own focus trap — there
  is no shared drawer primitive to adopt; extracting one is out of scope.
- **Keyboard conventions in this panel:** ArrowUp/Down row stepping with
  input/modifier guards (`:1084-1107`); Esc + Tab trap inside the mobile drawer only
  (`:978-1024`). No rail-toggle shortcut exists.

## 2. Goal (first read)

> On opening Market in Table or Vis, `market-main-column` occupies
> **≥85% of viewport width and ≥80% of viewport height**; every piece of chrome is
> one click away and its active-filter count is visible without opening it.

Today (rail open, the every-mount default): 73.3% × 79.8% at 1600×1000 — the width
goal fails by 12 points; collapsing the rail (one click, forgotten on reload) already
reaches 88.8%. Height ≥80% is already met in Table/Vis at 1600/2560 and is the
stretch item at 390 (70.9%).

## 3. Options matrix

Scores use the §1.3 measurements. "Gain" = main-column width vs today-open.

| | A. Collapsible rail, persisted (enhance what exists) | B. Filters-as-drawer on desktop too | C. Horizontal filter strip, rail deleted | D. App-shell icon mode on Market |
|---|---|---|---|---|
| Design | Keep `:1397-1412` rail; persist `railCollapsed`; auto-collapse <1400px; toggle stays in toolbar (`:1254-1266`) | Rail removed ≥1024px; toolbar toggle opens 288–320px overlay from left (like `:1612` but wider) | 5 groups + 2 gallery entries become 2–3 compact toolbar rows above main; rail unmounted | `AppLayout` nav forced 148→48px while on Market (`AppLayout.tsx:33`) |
| Viewport gain | **+15.5pp at 1600** (73.3→88.8%), +19.3pp at 1280, +9.7pp at 2560. Measured, not estimated — the toggle already does this today. | Same +15.5pp when closed. | Width +15.5pp, but vertical −72…110px (2–3 strip rows vs 0 today) ≈ −7…11%h at 1600; height goal fails. | +100px: +6.3pp at 1600 (→95.0% with rail collapsed), +3.9pp at 2560. |
| Discoverability cost | Low: toolbar toggle + active-count `Indicator` (`:1243-1248`) + chips row (`:1373`) already communicate hidden filters. First visit stays open. | Medium: same toggle, but filtering hides the results it is changing (see below). | High: dual-thumb `RangeInput`s (`MarketFilterRail.tsx:172-282`) do not compress into a strip; galleries become popovers — a second surface per concept (UX §2). | Low on Market, confusing globally: nav labels vanish on one route only. |
| Table min-width risk | None new. Collapsed is strictly wider. Open-at-1280 squeeze (852px host < 1000px min, `:527`) is today's behaviour; auto-collapse <1400 removes it by default. | Drawer **overlays** the left ~300px of the table including SYMBOL while `RangeInput`s commit on release (`commitOnRelease`, `MarketFilterRail.tsx:182,195,250,267,280`) — user cannot see results narrow while dragging. Violates the spirit of UX §1 (in-flow over overlay for content worked in) and §3 (no dead end: hidden results). | Strip rows push table down; no width risk. | None. |
| Vis resize churn | One `ResizeObserver` resize per toggle (existing mechanism, `MarketMapView.tsx:464-471`); measured canvas follows rail state exactly (1156↔1404px). Acceptable if one-shot. | Same one-shot cost only if drawer overlays (no resize at all — canvas doesn't move). Actually zero churn. | One resize on mount only. | One resize per Market-page entry/exit (route change), plus dock alignment var `--app-nav-width` (`AppLayout.tsx:37-38`) must flip — churn on every navigation. |
| Mobile parity | Unchanged: <1024px drawer (`:1612`) untouched. | Best parity story: one drawer everywhere. | Strip at 390 wraps to many rows — worst case. | No effect <900px (already drawer). |
| Blast radius | 2 files (`useMarketConfig.ts`, panel). | 1 file, but redefines desktop filtering UX; focus trap must be ported to ≥1024 (`:959-1024` exists but is narrow-gated). | Rewrite of `MarketFilterRail` layout; breaks `MarketFilterRail.value.test.tsx` viewport-fit/collapse tests (`:199,260`). | **Global shell** (`AppLayout.tsx` shared by all 21 routes): per-route forcing fights the user's own global toggle (`:22,96,121`), affects `--app-nav-width` consumers (chart dock). Phase-2 at best, user-initiated only. |

## 4. Recommendation

**Adopt Option A as phase 1, with a persisted preference and a responsive
auto-collapse default. Reject B and C. Defer D to phase 2 as a user-initiated global
shell toggle only (it already exists — do not auto-flip it per route).**

Rationale in one line: the measured gain is already sitting in the codebase
(`railCollapsed`, `:586`); the defect is that it resets every mount and defaults open
even where open demonstrably squeezes the table (1280px: 852px host vs 1000px table
minimum). B trades live filter feedback for no additional gain over A, and C spends
the height budget the goal needs.

### 4.1 Layout per viewport (pixel budgets from §1.3)

- **1600×1000:** nav 148px (9.3%) + padding 32px unchanged. Rail open: 240px rail,
  main 1172px (73.3%). Rail collapsed (persisted preference or auto <1400px n/a here —
  explicit user toggle): main **1420px (88.8%)**, canvas 1404×674 (87.8%w). Phase 2
  (user collapses shell nav to 48px): main 1520px (**95.0%**).
- **390×844:** unchanged. Mobile nav bar 44px, tabs 28px, toolbar 46px, breadth 36px,
  chips 24px; main 358px (91.8%w) × 598px (70.9%h) Table; Vis canvas 342×406
  (48.1%h) after 67px vis toolbar + 69px wrapped legend. The drawer (`w-72`, `:1627`)
  overlays on demand exactly as today. Phase-2 vertical candidate (separate decision,
  not in phase 1): the always-mounted 24px empty chips row (`FilterStatusRow.tsx:126`)
  — hiding it when empty reclaims 32px incl. gap but reintroduces the table shift it
  was built to prevent (`:57-63`); needs its own A/B evidence before touching.
- **2560×1080:** rail open main 2132px (83.3%); collapsed main **2380px (93.0%)**,
  canvas 2364×754 (92.3%w). Rail content fits without scroll here (876/876 measured).
- **1280×800 (intermediate):** auto-collapse default ⇒ main 1100px (85.9%) instead of
  852px (66.6%); user can pin open, accepting the internal table h-scroll that exists
  today.

### 4.2 States

| State | When | Chrome visible | Communicates active filters via |
|---|---|---|---|
| `rail-open` | pref `false`, or pref unset ∧ ≥1400px | 240px rail (`market-rail-panel`) + toggle `aria-expanded=true` | rail itself + chips |
| `rail-collapsed` | pref `true`, or pref unset ∧ 1024–1399px | no rail; main `flex-1`; toggle `aria-expanded=false`, tooltip "Show filters" (`:1252`) | toolbar `Indicator` count (`:1243-1248`, already implemented — keep) + chips row (`market-active-chips`) + Reset button. No dead end (UX §3). |
| `drawer` (<1024px) | unchanged mobile slide-over (`:1612-1642`) | overlay 280px, focus-trapped | same Indicator + chips |

No icon-rail intermediate: at 48px it could only duplicate the toolbar toggle — the
rail's controls are sliders/checkboxes/multi-select (`MarketFilterRail.tsx`), none of
which render at icon width. Binary open/collapsed, **click-pin only**: no hover-peek
reveal (hover would fire ECharts resizes and fight the focus trap; UX §5's
hover-preview is for previews into the *same* surface, and toggling layout on hover
is not a preview). Toggle is instant (no animation/hand-off beyond the shell's
existing 0.2s nav transition precedent, `AppLayout.tsx:114` — the rail itself today
has no transition; keep it instant to avoid mid-resize canvas thrash).

Value/Sections views already hide the rail entirely (`showMarketChrome()`, `:603`,
`:1397`) and gain the full width — unchanged by this plan.

### 4.3 Persistence

Add `railCollapsed` to the existing `market.filters` saved-config scope — the
panel's established pattern — **not** a new localStorage key:

- `MarketConfigValue` gains `railCollapsed?: boolean` (`useMarketConfig.ts:45-62`);
  `parseMarketConfig` accepts only literal `true` (absent ⇒ `undefined` ⇒ auto
  default, §4.2), `serializeMarketConfig` writes it only when defined (`:210-265`),
  `defaultMarketConfig` leaves it undefined (`:134-149`).
- Panel: initialise the signal from the hydrated value in `applySavedConfig`
  (`MarketScreenerPanel.tsx:666-689`, alongside `setViewMode(value.view)`), and add
  `railCollapsed()` to the existing autosave effect payload (`:794-808`) so the
  800ms-debounced PUT (`savedConfig.ts:242`) persists it — cross-device sync included.
- The drawer state (`drawerOpen`, `:587`) stays session-only, as today.
- Toggle handler `handleToggleRail` (`:938-945`) keeps its narrow/desktop split;
  desktop branch now also writes the persisted signal (the autosave effect picks it
  up — do not call `savedConfig.save` directly from the click).

Sync caveat (accepted, documented): scope is per-account, so collapsing on one device
collapses on others ≥1400px too. The auto-default <1400px is viewport-derived, not
persisted, so small windows always start collapsed regardless of the account pref.

### 4.4 A11y

- Toggle already exposes `aria-pressed` + `aria-expanded` + dynamic `aria-label`
  (`:1258-1261`) — keep, and assert values in tests per state.
- Collapsed rail is **unmounted**, not `display:none` (UX §10 remount discipline;
  same precedent as the table/vis keep-mounted comment at `:1478-1491` — the table
  itself must stay mounted across rail toggles so sort/scroll survive; only the rail
  panel unmounts).
- Desktop open/collapsed is in-flow content, **no focus trap** (UX §1); the mobile
  drawer keeps its existing trap/Esc/focus-return (`:959-1024`).
- Focus after collapse: leave focus on the toggle (it stays mounted in the toolbar);
  after in-rail collapse click (`market-rail-collapse`, `MarketFilterRail.tsx:161`),
  return focus to `market-rail-toggle` (mirror the drawer's focus-return at `:974`).
- Table scroll position: toggle must not reset TanStack scroll/sort — acceptance
  metric M6 below.

### 4.5 Mobile drawer

Keep separate render paths, share the component — as today (`MarketFilterRail` at
`:1402` desktop and `:1630` drawer). Do **not** unify desktop into the drawer
component (that is Option B, rejected). If a future lane extracts a shared drawer
shell from `:1612-1642`, it should serve only the <1024px case.

## 5. Acceptance metrics (implementer must record numbers, UX §9)

| # | Metric | Target | How to verify |
|---|---|---|---|
| M1 | Main width, 1600×1000, rail collapsed (persisted) | ≥1400px (≥87.5% VW); measured today 1420px | Shift+`getBoundingClientRect` on `[data-testid="market-main-column"]` |
| M2 | Main width, 1600×1000, rail open (regression) | 1172px ±8px (73.3%); rail panel 240px | same + `[data-testid="market-rail-panel"]` |
| M3 | Main width 390×844 | 358px (91.8%); `documentElement.scrollWidth === 390` (no page h-scroll) | rect + scrollWidth |
| M4 | Main width 2560×1080 collapsed | ≥2360px (≥92.2%); canvas ≥2350px wide | `[data-testid="market-main-column"]`, `canvas` in `[data-testid="market-map-canvas"]` host |
| M5 | Vis canvas = main rect − vis toolbar − legend − padding | At 1600 collapsed: canvas 1404×674 vs main 1420 wide (16px = `p-2` host padding, `MarketMapView.tsx:496`); settles ≤500ms after toggle, **one** resize, no rAF loop | poll canvas rect after toggle click; record settle time |
| M6 | Toggle preserves table state | Sort order + first visible row identical before/after open↔collapsed; `market-grid-host` rect = main rect in both states | read first row testid + sort header before/after |
| M7 | Persistence | Toggle collapsed → reload → `market-rail-panel` absent, toggle `aria-expanded="false"`; clear saved config → open again at ≥1400px (auto default) | Playwright reload cycle |
| M8 | Auto-collapse | Fresh config at 1280×800: main ≥1000px (no forced open) | rect at 1280 with cleared config |
| M9 | Active-filter communication while collapsed | `market-filter-count` Indicator shows count >0 and chips row non-empty with a filter set; clicking toggle reveals the rail with that filter set | set a filter, collapse, assert both |
| M10 | No page h-scroll at any viewport/state | `scrollWidth ≤ innerWidth` at 1600/390/2560/1280 | evaluate per state |

Shift+measure recipe (recording hook for the verifier): in DevTools console or a
Playwright `page.evaluate`, for each of `market-main-column`, `market-content-row`,
`market-rail-panel`, `market-grid-host`, `market-toolbar`, `market-vis-toolbar`,
`market-map-canvas`, `app-navbar`/`app-mobile-nav-bar`: log
`{w,h,w/innerWidth,h/innerHeight}` from `getBoundingClientRect()`, plus
`document.documentElement.scrollWidth`. Compare against M1–M10.

Preserved testids (do not rename/remove): `market-main-column`,
`market-content-row`, `market-grid-host` (`:494`), `market-view-toggle` (`:1273`),
`market-toolbar` (`:1136`), plus existing `market-rail-toggle` (`:1261`),
`market-rail-panel` (`:1399`), `market-rail-collapse`
(`MarketFilterRail.tsx:163`), `market-filter-drawer` (`:1619`).
New testids/attrs needed: `data-rail-state="open|collapsed|drawer"` on
`market-content-row` (`:1396`) so tests can assert state without rect maths;
no new element testids required (drawer close reuses `market-rail-collapse` —
it is never mounted simultaneously with the desktop rail).

## 6. Implementation lanes (ordered, one owner per file set)

| Lane | Owns | Work | Acceptance |
|---|---|---|---|
| L1 — persistence wiring | `src/components/market/useMarketConfig.ts`, `src/components/market/useMarketConfig.test.ts` | `railCollapsed?` on `MarketConfigValue`; parse (literal-`true` only), serialize (omit when undefined), defaults unchanged | Unit: round-trip with/without field; hostile payload (`"true"` string) ⇒ auto. Existing 17-filter parse tests still pass |
| L2 — panel state + responsive default | `src/components/market/MarketScreenerPanel.tsx` only | Seed signal in `applySavedConfig` (`:666`); add to autosave payload (`:796`); effective-collapsed = `pref ?? vw<1400` for ≥1024px (drawer path untouched); `data-rail-state` on content row; focus return from in-rail collapse to toolbar toggle | M1, M2, M6, M7, M8, M9 measured in-browser; unit tests for toggle states (`aria-expanded` both ways) |
| L3 — tests | `src/components/market/*.test.tsx` (panel + `useMarketConfig`), `tests/e2e/` market spec if present | Hydration-applies-collapsed test; auto-collapse at 1280 test (matchMedia stub pattern already used at `MarketScreenerPanel.test.tsx:462`); drawer keyboard-parity regression (`:460` suite) untouched | Targeted vitest files green; no testid renames |
| L4 — verifier evidence | screenshots + rect JSON (artifact dir, then `docs/screenshots/` per UI_RULES §7) | Fresh-context captures at 1600/390/2560 (+1280) × {Table, Vis} × {open, collapsed}; M1–M10 table filled with measured numbers | Independent verifier grades PNGs + rects vs §5; A+ before ship |

No lane touches `AppLayout.tsx` (Option D) or `MarketFilterRail.tsx` layout in
phase 1. Phase 2 (separate brief, only if the vertical budget is revisited):
empty-chips-row reclaim (§4.1) and/or user-initiated shell icon mode.

## 7. Risks / open decisions

1. **Discoverability for new users.** The toggle is a 28px icon button
   (`:1254-1264`) — mitigated today by tooltip (`:1250-1253`), count `Indicator`
   (`:1243-1248`) and the chips row; first-visit default stays open ≥1400px.
   Open decision: should the toggle gain a text label ("Filters") when collapsed
   with active filters? Prototype only with M9 evidence.
2. **ECharts resize cost.** Each toggle resizes the canvas once via the existing
   `ResizeObserver` (`MarketMapView.tsx:464-471`); measured canvas tracks within one
   poll. Budget: settle ≤500ms, no per-frame resize (M5). If a future vis renderer
   lacks an observer, it must add one before this ships for that mode.
3. **Table squeeze at intermediate widths.** 1024–1399px with user-pinned-open rail:
   main ≈ vw−420px (852px at 1280) < 1000px `minTableWidth` (`:527`) ⇒ internal
   h-scroll, as today. Auto-collapse default (M8) removes it by default; pinned-open
   is the user's explicit choice.
4. **Preference sync across devices.** Per-account scope (§4.3): collapse on desktop
   follows the account to a second desktop. Accepted trade-off, consistent with
   view/filters already syncing the same way (`:794-808`); viewport auto-default
   bounds the surprise on smaller windows.
5. **Shell-nav change blast radius (Option D).** `AppLayout` is shared by all routes;
   forcing icon mode on Market would fight the user's global toggle and flip
   `--app-nav-width` (`AppLayout.tsx:37-38`, chart-dock alignment) on every route
   change. Deferred; the manual 48px toggle already exists for users who want it.
6. **No keyboard shortcut (open decision).** No rail shortcut convention exists in
   the panel (only arrows/Esc/trap, §1.4). Phase 1 adds none — the toggle is
   tabbable with correct ARIA. Revisit only if a global shortcut scheme emerges.
7. **QA-account contamination in evidence.** Saved `view=vis` + lossy `?view=table`
   (`:691-696`) means naive URL-driven captures lie; L4 must click the
   `market-view-toggle` buttons and/or clear the QA config first (§1 method note).

## 8. Full-viewport main section — command/status frame (supersedes the merged-rows direction)

**Direction change (user feedback, 2026-12-05): the merged-rows design considered for this
section is rejected.** Folding breadth/chips/tabs into stacked toolbar rows only compresses
chrome: it still spends horizontal bands, crushes the toolbar at 1280px, and makes breadth
a stream of inline text nobody reads. This section instead builds a proper terminal-style
frame (Direction A below) in which the main section is the *only* thing between two fixed
bars. Everything in §1–6 stands except: the §4.1 mobile "empty-chips reclaim candidate" and
the §6 phase-2 note ("empty-chips-row reclaim … and/or shell icon mode") are superseded by
§8.3–8.8; §5 metrics M1–M10 remain valid and §8.7 adds M11–M20. Width/rail behaviour
(§4: persisted collapse, auto-collapse <1400px, in-flow 240px rail) is **not** re-planned
here — this section is the vertical frame around it.

### 8.1 Vertical chrome audit (measured, 2026-12-05)

Method: fresh Playwright capture (`/workspaces/test-rag/.agent-artifacts/ictindex-stats/measure-vertical.mjs`,
pattern after `measure-maincol.mjs`, output `vertical-measure.json`), app `:5173`,
login `qa@test.com`, viewports 1600×1000 / 1280×800 / 390×844, Table and Vis (heatmap)
clicked explicitly (QA config cleared first; mode badge read `Closed` in every capture,
as-of 21:17). Rail was **collapsed** in all desktop captures (persisted/auto default from
the §4 lane, landed `1b4a48c3` plus its in-flight default-collapsed amendment); band
heights above the content row are identical open or collapsed — only main width changes
(§1.3). Line numbers are current-source (the panel grew ~40 lines since §1 was written).

| Band (top → bottom) | @1600×1000 | @1280×800 | Owner (file:line) | Essential / disposable |
|---|---|---|---|---|
| Page top padding | 16px (tabs y=16) | 16px | `ScreenerPage.tsx:314` (`p-4`) | Keep (page gutter token) |
| Screener tabs strip | 28px | 28px | `ScreenerPage.tsx:316-320` (`h-[28px]` `:319`) | **Essential** — switches Screener/F&O/Market/Correlation/Config; not Market chrome, stays |
| Stack gap | 12px | 12px | `ScreenerPage.tsx:315` (`gap={12}`) | Keep |
| Market toolbar (universe 120px, search 210px, mode badge, stale badge, result count, refresh, filter toggle, view segmented, Reset) | **46px** | 46px | `MarketScreenerPanel.tsx:1171-1327` (`py-2` `:1174` over 28px controls) | Contents essential; 46px height compressible to a 40px bar |
| Flex gap | 8px | 8px | `MarketScreenerPanel.tsx:1169` (`gap-2`) | Keep token |
| Warming hint / error banner | 0px (not shown) | 0px | `:1365-1385` / `:1387-1407` | Essential when present; already hide-until-needed — the pattern §8 generalises |
| **Breadth strip** (label + 9 two-line stats + Rows + as-of; internal `overflow-x-auto` scroller, scroll cue only <900px) | **36px** | 36px | Mount `:1336-1363` (USA same-height placeholder `:1340-1355`); `MarketBreadthStrip.tsx:150-157` Paper, stats `:179-258`, scroller `:171-175` | **Disposable as a band.** No collapse behaviour exists today — no toggle, no hide; it is present in every Table/Vis render, hidden only in Value/Sections via `showMarketChrome()` (`:1337`) |
| Flex gap | 8px | 8px | `:1169` | Keep token |
| Active-filter chips row ("No filters" placeholder or chips, always mounted) | **24px** | 24px | Mount `:1409-1431`; `FilterStatusRow.tsx:14,126` (`h-6`), placeholder `:137-147`, fixed-height rationale `:57-63` | **Disposable as a band** — empty state spends 24px saying nothing; chips themselves are essential |
| Flex gap → content row starts | y=186 (both viewports) | y=186 | `:1433-1437` (`market-content-row`) | — |
| Rail panel (open only) | 240px wide, full main height | 240px wide | `:1438-1453` (`w-[240px] overflow-y-auto` `:1441`) | Essential when open (decided §4); 0px wide when collapsed |
| Main column | **798px = 79.8%h** (1420px = 88.8%w collapsed) | **598px = 74.8%h** (1100px = 85.9%w) | `:1455` | The surface this section maximises |
| — inside main, Vis: panel vis toolbar (variant segmented + Size by) | 36px | 36px | `:1549-1617` (`min-h-9` `:1555`) | **Disposable** — second selector row (see pill, §8.3) |
| — inside main, Vis: renderer's own toolbar row (heatmap: only "N stocks" count, Size control suppressed by panel at `:1632`) | **40px** | 40px | `MarketMapView.tsx:711-734` (`h-10`); same `h-10` pattern in `MarketSectorTreemap.tsx:367-371`, `ThemeBoard.tsx:876-880`, `MarketFlowView.tsx:184`, `Sector52BreadthView.tsx:99` via `vis/VisFrame.tsx:34-46`, `RsiAdxScatterView.tsx:472`, `TrendAlignmentView.tsx:152-155`, `RelVolView.tsx:128-132`, `SectorPeriodView.tsx:191-195`, `CorrelationMatrixView.tsx:265-268`, `Range52View.tsx:256+` | **Disposable as a band** — counts move to the status bar; real controls move to the floating pill (§8.3) |
| — inside main, Vis: canvas host padding | 16px vertical (8px `p-2` ×2) | 16px | `MarketMapView.tsx:496` | Keep (breathing room token) |
| — inside main, Vis: legend footer | 32px | 32px | `MarketMapView.tsx:519-525` (`min-h-8`); siblings: `MarketSectorTreemap.tsx:183`, `ThemeBoard.tsx:684-703` (wide `h-8`)/`:655-681` (narrow stack), `RsiAdxScatterView.tsx:572-589`, `TrendAlignmentView.tsx:323`, `RelVolView.tsx:263-288`, `SectorPeriodView.tsx:325,348`, `CorrelationMatrixView.tsx:452,482`. `Range52View.tsx:472` quadrant legend is an in-canvas side panel, not a footer band — stays | **Disposable as a band** — moves to the status bar (§8.3) |
| — inside main, Table: column-controls row / h-scroll hint / window footer | 26px / 16px (only when table overflows width, e.g. 1280px) / 22px | same | `TanStackTable.tsx:189-204` / `:205-213` / `:288-307` | **Keep** — inside the table surface itself, not page chrome; counted in the table's own budget, not reclaimed here |
| Page bottom padding | 16px (main ends y=984 @1600) | 16px | `ScreenerPage.tsx:314` | Keep |

Measured totals @1600×1000 (rail collapsed): chrome above main = 16+28+12+46+8+36+8+24+8 =
**186px (18.6%h)**; main 798px. Vis (heatmap) canvas is further reduced *inside* main by
36+40+32+16 = 124px → **1404×674 (87.8%w × 67.4%h)**; @1280×800 canvas 1084×474 (59.3%h).
At 390×844 the same stack is worse: mobile bar 44 + toolbar 46 + breadth 36 + chips 24 puts
main at y=230 (598px, 70.9%h), and Vis wraps the vis toolbar to 67px and the legend to 69px,
leaving a 342×406 canvas (**48.1%h**).

**Which element scrolls today** (measured `scrollHeight`/`clientHeight` + computed overflow):

| Mode | Page/body | App shell | Main column | Actual scroller |
|---|---|---|---|---|
| Table | never (`scrollHeight == vh`, all captures) | never (`h-screen overflow-hidden`, `AppLayout.tsx:64-74`; `app-main` hidden `:131`) | never (flex `min-h-0` chain, `:1455`) | `.paper-tanstack-scroll` inside `market-grid-host` (`overflow:auto`, `TanStackTable.tsx:214-226`; measured inner 1699px tall vs 748px client @1600 — vertical *and* horizontal). Rail panel scrolls itself when open (`overflow-y-auto`). Breadth scroller is `overflow-x-auto` only (`MarketBreadthStrip.tsx:173`; overflow measured only @390: 752 > 308) |
| Vis | never (same shell) | never | never | **Nothing scrolls** — canvas is fixed-fit, sized by `ResizeObserver` (`MarketMapView.tsx:464-475`). This is the mode where lost chrome height is pure waste: every band above the canvas is dead space |

Two facts the design relies on. (1) Zero page scroll is already true in every state —
§8 must *preserve* it (M12), not create it. (2) The view tabs (`Table|Vis|Deep Value` +
`Sections`, `MarketMapView.tsx:74-79`, `:110-113`) already live **inside** the 46px toolbar
(`MarketScreenerPanel.tsx:1305-1314`) — so today Vis mode stacks *three* selector rows
(toolbar view-toggle y=66, panel vis-toolbar y=186, renderer toolbar y=222). The merged-rows
idea would have kept that stack and squeezed it; §8.3 removes two of the three rows from
layout entirely.

### 8.2 Directions considered

| | A. Command bar + status bar frame (+ floating pill) | B. Full-bleed canvas + floating HUD | C. Split-pane terminal grid |
|---|---|---|---|
| Shape | One 40px command bar (controls + breadth cluster + chips), main fills 100% between bars, one 26px status bar (context left, legend right); view/vis switching as a floating pill inside main | Canvas edge-to-edge under everything; breadth card, view pill, legend all float over the chart; filters slide over | Persistent side/bottom panels: breadth becomes a bottom strip panel above a status line, rail left, main centre |
| Gain @1600 Vis | Canvas **830px tall** (+156 vs today, +23%); main 84.6%h. Zero layout height for pill/legend | Canvas ~872px (+198) — the max, by ~42px over A | Main height ≈ today +0–12px: the breadth panel is a band by another name |
| Cost | New 26px status bar (already netted in the +156); pill occludes one chart corner (mitigated §8.4); per-vis toolbars must fold into pill/status (§8.8 L2) | Breadth card + legend occlude data on *every* mode, not one corner; discoverability depends on HUD chrome users must learn per mode; 11 vis renderers each need a HUD slot contract or the card covers axes | More chrome, not less — contradicts the brief ("main section displayed entirely"); at 1280 the rail + bottom panel squeeze main width *and* height simultaneously |
| Verdict | **Adopt** | Reject as the frame; adopt only its floating pill (top-left, solid panel bg) | Reject |

### 8.3 Recommendation — Direction A, with B's pill only

> **Frame:** app nav (148px; 48px icon mode is the existing user toggle, phase-2 optional)
> + page padding 16px + Screener tabs 28px, then a **40px command bar**, then the main
> section at **100% of the remaining height**, then a **26px status bar**. Between the two
> bars there are **no other horizontal bands in any mode** — that sentence is the design.
> Rail open/closed and the <1024px drawer behave exactly as §4 decided.

**Command bar (40px, replaces today's 46px toolbar + breadth band + chips band).**
Left→right: universe select (120px) · search (flex, 210px target) · market-state badge
(`Closed`/`Live`/`Delayed` + stale, `MarketScreenerPanel.tsx:1071-1087,1201-1223`) ·
spacer · result count · **breadth cluster** (right-aligned, see forms below) · chips slot ·
filter toggle with count `Indicator` · refresh · Reset. Truncation ladder when width runs
out (first → last): result count (it duplicates status-bar context) → breadth cluster
drops to ultra-short `1,321▲ 1,812▼` → search shrinks (`min-w-0`, never wraps) → Reset
icon-only → breadth cluster hides entirely (status bar left still carries the full string
at ≥1024px). At 1280×800 the content width is 1100px, which fits the short form alongside
all controls; at 1600 (1420px) the full short form fits. USA universe: the cluster renders
dimmed `Breadth —` text; the same-height placeholder **band** (`:1340-1355`) is deleted
because there is no band whose height needs protecting.

**Breadth without a row — exact forms** (values are the measured capture):
full detail stays one surface away — the cluster's `title` carries the complete sentence
(Unch, Avg, Up/Down vol, Rows, ETF exclusion, coverage note — the data already in
`MarketBreadthStrip.tsx:138-148,238-271`), and the status bar left carries the full
one-line string at ≥1024px. **No new popover** (one surface per concept, UX §5).

| Width | Command-bar cluster | Status bar left (context) |
|---|---|---|
| ≥1400px | `Adv 1,321 · Dec 1,812 · NewH 14 · NewL 17 · Med −0.24% · 21:17` | `Heatmap · 3,321 stocks · as of 21:17` + full breadth on hover/title |
| 1024–1399px | `1,321▲ 1,812▼ · NH 14 · NL 17 · 21:17` | same context string |
| <1024px / 390px | *(cluster hidden — no room; state badge + filters remain)* | `1,321▲ 1,812▼ · NH 14 · NL 17 · 3,602 rows · 21:17` (fits 358px at 12px tabular, ~34 chars; legend gradient hidden, §8.5) |

**Chips when the rail is closed** live in the command bar, immediately left of the filter
toggle: `[Price ≤ 500 ×] [+2 more]` — first active chip with its × remove, then an overflow
chip whose click opens the rail (desktop) / drawer (<1024px). The count `Indicator` on the
toggle stays. Empty state renders **nothing (0px)** — the fixed-24px "No filters" band
(`FilterStatusRow.tsx:57-63,137-147`) is deleted in Market; its anti-shift purpose is
moot because the command bar height never changes (the slot is inside the fixed 40px).
Chips stay in the command bar whether the rail is open or closed — one surface, no
duplication between rail header and toolbar.

**Floating pill (the only borrowed B element).** Inside main, absolute top-left (8px inset,
inside the canvas-host padding zone): one solid pill — `bg-fin-surface`, 1px border,
`shadow-sm`, radius-md, height ~32px — containing the view segmented control
(`Table|Vis|Deep Value|Sections`, preserving `market-view-toggle`) and, in Vis mode, a
divider + the vis-variant segmented control (preserving `market-vis-toolbar` testid on its
wrapper, `market-vis-selector` inside, scrollable per the existing `SegmentedControl`
pattern `:1586-1589`). It takes **zero layout height**: canvas resize count on pill mount
must be 0 (M20). Per-vis renderer toolbars fold as follows: counts → status bar left;
metric/period selects → a second compact floating cluster anchored top-right inside main
(`market-vis-pill-controls`, same pill styling, only mounted when the mode has controls);
the heatmap's internal row (`MarketMapView.tsx:711-734`, count-only under the panel) is
deleted outright. Collapsible pill: **not in v1** — revisit only if §8.4 evidence shows
real occlusion complaints; a chevron that hides the only view switch is a discoverability
cost bought with speculation.

**Status bar (26px, new).** Left: context — view/mode name, visible/total counts, as-of
(with cached/stale marker). Right: the active vis legend gradient with tick labels
(min/max + clamp note, the exact content of today's footer legends), or in Table mode the
table info (`80 of 3,602 shown · scroll` — duplicating the window footer text is *not*
allowed; in Table mode the right side shows sort/filter summary instead, e.g.
`Sorted by Day % ↓ · 2 filters`). Mechanism: vis components register their legend node into
a panel-owned slot (`VisRenderProps.onLegend` → status-bar signal) instead of rendering a
footer band; testids (`market-map-legend`, `theme-board-legend`, `rsi-adx-legend`, …) are
preserved on the moved nodes. Components with footer legends to migrate (L2): `MarketMapView`,
`MarketSectorTreemap`, `ThemeBoard`, `RsiAdxScatterView`, `TrendAlignmentView`,
`RelVolView`, `SectorPeriodView`, `CorrelationMatrixView`. `Range52View`'s quadrant side
panel, `MarketFlowView` and `Sector52BreadthView` (no footer legend band) are untouched by
the legend migration.

**390×844.** Drawer pattern unchanged (§4.5). Command bar becomes **two rows inside one
80px band** (row 1: universe + state + filter toggle; row 2: search full-width + refresh +
Reset icon) — still one band, no other chrome. Pill is `max-width: calc(100% − 16px)` and
horizontally scrollable. Status bar keeps context + breadth string, hides legend ticks.
Main = full width under the merged header stack (wireframe §8.5).

### 8.4 Occlusion analysis (floating pill)

Honest assessment: the pill covers the top-left ~[pill width × 32px] of the chart. What
sits there depends on the mode:

- **Treemaps (heatmap, sector)** — tiles are ranked biggest-first (`MarketMapView.tsx:183`),
  so the covered corner is not marginal data: it is part of the largest tile row, and the
  top-left tile's label corner passes under the pill. The tile remains visible to the right
  and below the pill and clickable on its exposed area; only its top-left label corner is
  hidden. **Mitigation (adopted for the two treemaps):** the canvas host gets a top inset
  of pill-height + 8px (44px) in treemap modes, so the first tile row starts *below* the
  pill zone. The ECharts canvas rect itself stays full-height (main − host padding);
  drawable tile area @1600 becomes ≈770px (830 − 8 top pad − 44 inset − 8 bottom pad),
  still +96px over today's 674px canvas. Cost: a 44px dead strip inside the canvas in two
  modes — accepted, and it is *inside* the chart surface, not a page band.
- **Scatter / matrix / bar modes (RSI×ADX, Correlation, Themes, Flow, Range52, Sector52,
  Trend, RelVol, Sector×period)** — ECharts grids already inset their plot area from the
  canvas edges by default axis/grid offsets, and no mode encodes meaning in the extreme
  top-left corner pixels. The pill overlays canvas margin, not data. Accepted as-is; the
  verifier evidence (§8.8 L4) must include one screenshot per vis mode at 1600 and 390 so
  occlusion is judged on pixels, not on this paragraph.
- **Table mode** — the pill floats over the table's top-left: the column-controls row
  (Opener column right-aligned, so the left end is empty space by design,
  `TanStackTable.tsx:189-204`) and the first header cells' left edge. The SYMBOL header
  corner sits under the pill's left end at some widths. Mitigation: the table surface
  already has a 26px control row at exactly pill height; the pill's top inset (8px) puts
  it over that row's empty left portion. If evidence shows SYMBOL header occlusion, the
  fallback is the same 44px top inset on the grid host in Table mode (costs 18px of the
  +48px gain) — decide from L4 screenshots, not now.

Why overlaying a *control* is acceptable where overlaying *data* (Direction B's breadth
card + legend) was not: the pill is small (one row, ~32px), anchored to a corner that in
8 of 11 modes is axis margin, solid-backed (never translucent-over-data ambiguity), and
its content is chrome the user already operates — the same trade every terminal/Bloomberg-
style frame makes. The centre of the chart — where comparisons happen — is never covered
(M14 asserts this geometrically). If a future mode's data genuinely lives top-left, that
mode opts into the treemap inset.

### 8.5 Wireframes (recommended design; px from §8.1 measurements / §8.3 targets)

**W1 — 1600×1000, Vis (heatmap), rail collapsed.** Nav 148px (phase-2 optional: 48px icon
mode → main 1520px/95.0%w, canvas 1504×830).

```text
1600×1000  VIS / HEATMAP  (rail collapsed)                         y=0
┌────────┬──────────────────────────────────────────────────────────────────┐
│ nav    │ pad 16 ── Screener│F&O│Market│Correlation│Config ────── 28px tabs │ y16-44
│ 148px  ├──────────────────────────────────────────────────────────────────┤
│ icons+ │ [India ▾][ Search symbol or name…        ][Closed][1 of 3,602]  │ command
│ labels │  Adv 1,321 · Dec 1,812 · NewH 14 · NewL 17 · Med −0.24% · 21:17 │ bar 40px
│        │ [chip ×][+2] [Filters●2][⟳][Reset]                              │ y56-96
│        ├──────────────────────────────────────────────────────────────────┤ y104
│        │ ┌ pill: Table│Vis│Deep Value│Sections │ Heatmap│Sector│… ──┐   │
│        │ │ (overlay, 0 layout height; treemap tiles start below it) │   │
│        │ │▓▓▓▓▓▓▓▓▓▓▓▓▓▓ ECHARTS CANVAS 1404×830 (tiles ≈770h) ▓▓▓▓▓▓▓▓│   │ main
│        │ │▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓│   │ 846px
│        │ │▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓│   │ 84.6%h
│        │ └────────────────────────────────────────────────────────────────┘ │
│        ├──────────────────────────────────────────────────────────────────┤
│        │ Heatmap · 3,321 stocks · as of 21:17        [gradient −3%▓▓+3%] │ status 26px
└────────┴──────────────────────────────────────────────────────────────────┘ y1000 (pad16 bottom)
```
Rail open variant: main 1172px (73.3%w) × 846px; canvas 1156×830.

**W2 — 1600×1000, Table, rail collapsed.**

```text
1600×1000  TABLE  (rail collapsed)                                 y=0
┌────────┬──────────────────────────────────────────────────────────────────┐
│ nav    │ pad 16 ── Screener│F&O│Market│Correlation│Config ────── 28px tabs │ y16-44
│ 148px  ├──────────────────────────────────────────────────────────────────┤
│        │ [India ▾][ Search… ][Closed][1,321 / 3,602]                     │ command
│        │  Adv 1,321 · Dec 1,812 · NewH 14 · NewL 17 · Med −0.24% · 21:17 │ bar 40px
│        │ [chip ×][+2] [Filters●2][⟳][Reset]                              │ y56-96
│        ├──────────────────────────────────────────────────────────────────┤ y104
│        │ ┌ pill: Table│Vis│Deep Value│Sections ──────────────────────┐   │
│        │ │ [Columns ▾]                        (26px table control row)│   │
│        │ ├────────────────────────────────────────────────────────────┤   │
│        │ │ SYMBOL NAME   LTP    %DAY   … sticky header                │   │ main
│        │ │ RELIANCE      …      …      … 80-row window, inner scroll  │   │ 846px
│        │ │ …                                                          │   │ 84.6%h
│        │ ├────────────────────────────────────────────────────────────┤   │
│        │ │ showing 80 of 3,602 · 3,522 not rendered      [Load more]  │   │ 22px
│        │ └────────────────────────────────────────────────────────────────┘ │
│        ├──────────────────────────────────────────────────────────────────┤
│        │ Table · 3,602 rows · as of 21:17      Sorted by Day % ↓ · 2 filters│ status 26px
└────────┴──────────────────────────────────────────────────────────────────┘ y1000
```

**W3 — 1280×800, Vis (heatmap), rail collapsed by auto-default (§4).**

```text
1280×800  VIS / HEATMAP  (rail collapsed; open ⇒ main 852px, same height)  y=0
┌────────┬────────────────────────────────────────────────────────────────┐
│ nav    │ pad16 ─ Screener│F&O│Market│Correlation│Config ──── 28px tabs  │ y16-44
│ 148px  ├────────────────────────────────────────────────────────────────┤
│        │ [India ▾][Search…      ][Closed]  1,321▲ 1,812▼ · NH14 NL17  │ command
│        │ · 21:17 [chip×][+n][Filters●2][⟳][Reset]  (count dropped 1st)│ 40px y56-96
│        ├────────────────────────────────────────────────────────────────┤ y104
│        │ ┌ pill Table│Vis│Deep Value│Sections│Heatmap│Sector│Themes…┐ │
│        │ │ ECHARTS CANVAS 1084×630 (tiles ≈570h after pill inset)    │ │ main
│        │ │▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓│ │ 646px
│        │ └──────────────────────────────────────────────────────────────┘ │ 80.8%h
│        ├────────────────────────────────────────────────────────────────┤
│        │ Heatmap · 3,321 stocks · as of 21:17      [gradient −3%▓▓+3%] │ status 26px
└────────┴────────────────────────────────────────────────────────────────┘ y800
```

**W4 — 390×844, Vis (heatmap), drawer pattern (§4.5, unchanged).**

```text
390×844  VIS / HEATMAP  (drawer mode; <1024px)                    y=0
┌──────────────────────────────────────────────────────────────────┐
│ [≡] app-mobile-nav-bar 44px                                      │ y0-44
├── pad16 ─ Screener│F&O│Market│Correlation│Config ── 28px tabs ───┤ y60-88
├── COMMAND BAR 80px (2 rows, one band) ───────────────────────────┤
│ [India ▾] [Closed]            [Filters●2][⟳]                     │ y100-180
│ [ Search symbol or name………………… ][Reset×]                        │
├── main y188 ─────────────────────────────────────────────────────┤
│ ┌ pill (scrollable ↔): Table│Vis│Deep Value│Sections│Heatmap… ┐ │
│ │ ECHARTS CANVAS 342×590 (tiles ≈526h after pill inset)        │ │ main
│ │▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓▓│ │ 606px
│ └────────────────────────────────────────────────────────────────┘ │ 71.8%h
├── status 26px: 1,321▲ 1,812▼·NH14 NL17·3,602 rows·21:17 (no ticks)┤ y802-828
└── pad16 ─────────────────────────────────────────────────────────┘ y844
   filters: slide-over drawer w-72 (unchanged); breadth cluster hidden (§8.3)
```
Table @390: identical frame; main 606px (vs 598 today), table keeps its 26px control row
and 22px window footer inside main.

### 8.6 Projected budgets (current measured → target, rail collapsed unless stated)

Target chrome @≥1024px: pad 16 + tabs 28 + gap 12 + command 40 + gap 8 + main + gap 8 +
status 26 + pad 16 = 154px, so main height = vh − 154 and main always starts at y=104.
Widths are unchanged from §4 (nav 148 + pad 32 + rail 248 when open).

| Viewport / mode (rail) | Main %w × %h today | Main %w × %h target | Canvas today | Canvas target (gain) |
|---|---|---|---|---|
| 1600×1000 Table (collapsed) | 88.8% × 79.8% (1420×798) | **88.8% × 84.6%** (1420×846) | — (table scrollport 748px) | — (scrollport 798px, +50) |
| 1600×1000 Vis heatmap (collapsed) | 88.8% × 79.8% | **88.8% × 84.6%** | 1404×674 (87.8% × 67.4%) | **1404×830 (87.8% × 83.0%)**, tiles ≈770h (+156 canvas / +96 tiles) |
| 1600×1000 Vis (open) | 73.3% × 79.8% (1172×798) | **73.3% × 84.6%** | 1156×674 (§1.3) | 1156×830 (+156) |
| 1280×800 Table (collapsed, auto) | 85.9% × 74.8% (1100×598) | **85.9% × 80.8%** (1100×646) | — (scrollport 532px) | — (580px, +48) |
| 1280×800 Vis heatmap (collapsed) | 85.9% × 74.8% | **85.9% × 80.8%** | 1084×474 (84.7% × 59.3%) | **1084×630 (84.7% × 78.8%)**, tiles ≈570h (+156 / +96) |
| 1280×800 Vis (pinned open) | 66.6% × 74.8% (852×598) | **66.6% × 80.8%** | 836×474 (§1.3-derived) | 836×630 (+156) |
| 390×844 Table (drawer) | 91.8% × 70.9% (358×598) | **91.8% × 71.8%** (358×606) | — (scrollport 532px) | — (540px, +8) |
| 390×844 Vis heatmap (drawer) | 91.8% × 70.9% | **91.8% × 71.8%** | 342×406 (87.7% × 48.1%) | **342×590 (87.7% × 69.9%)**, tiles ≈526h (+184 / +120) |

Phase-2 optional (user-collapsed 48px nav, §3 Option D — not in this design's primary
numbers): @1600 main 1520px (**95.0%w**) × 846px, canvas 1504×830. The +156px Vis canvas
gain decomposes exactly: +82 above main today (toolbar 46→40 saves 6; breadth 36+gap 8
and chips 24+gap 8 removed saves 76) − 34 for the new status bar and its gap = **+48 net
main height**, +36 panel vis-toolbar +40 renderer toolbar +32 legend. No other source is
claimed.

### 8.7 Acceptance metrics (add M11–M20 to §5)

| # | Metric | Target | How to verify |
|---|---|---|---|
| M11 | Main = 100% of frame between bars @≥1024px | main rect height = vh−154 ±2px and main y = 100±8px (pad+tabs+gap+command+gap) at 1600×1000 and 1280×800, Table and Vis, rail open and collapsed | rects on `market-main-column`, `market-command-bar`, `market-status-bar` |
| M12 | No page scroll (preserved) | `documentElement.scrollHeight == innerHeight` and `scrollWidth == innerWidth` at 1600/1280/390 in Table and Vis | evaluate per state (true today, §8.1) |
| M13 | Canvas = main − host padding | ECharts canvas rect = main rect − 16px (8px `p-2` ×2) each axis in treemap modes (tile drawable = canvas − 44px top inset); in non-treemap modes canvas = main − 16px | canvas rect vs main rect, per vis mode |
| M14 | Pill never covers chart centre | Pill rect does not contain the main-rect centre point; pill height ≤36px; in treemap modes no tile pixels in the top 44px inset zone | rect intersection test + L4 screenshots for all 11 vis modes |
| M15 | Breadth readable without its row | ≥1400px: full short form (§8.3) visible in command cluster; 1280px: `Adv▲/Dec▼` counts + time visible; ≥1024px: status/caption carries full counts; cluster `title` contains Unch/Avg/placement/NewH/NewL/Rows | text asserts at 1600/1280 on `market-breadth-cluster` + status context testid |
| M16 | Chips reachable with rail closed | With ≥2 filters set and rail collapsed: first chip (with ×) and `+n` overflow visible in command bar; clicking `+n` opens rail (`data-rail-state="open"`, toggle `aria-expanded="true"`); × removes that filter without opening | Playwright flow at 1600 |
| M17 | Command bar fully reachable @390 | No page h-scroll; universe, search (row 2), state, filter toggle, refresh, Reset all visible/clickable without horizontal page scroll; drawer opens from toggle | rects + click flow at 390 |
| M18 | Resize settle | Canvas rect stable ≤500ms after rail toggle and after route entry; exactly one settled size (no rAF loop) — same budget as M5 | poll canvas rect (pattern: `measure-maincol.mjs` vis-settle) |
| M19 | Zero chrome bands between the bars | Between command-bar bottom and main top, and main bottom and status-bar top, no element with height >0 (gaps 8px only); `market-breadth` band, chips band, `market-vis-toolbar` band, renderer `h-10` rows, legend footers all absent from flow | DOM walk over `market-screener` children rects per mode |
| M20 | Pill mount is layout-free | Main rect and canvas rect identical (±1px) immediately before/after switching Table↔Vis (pill mount/unmount changes no layout size) | rects across view switch |

Preserved testids (do not rename/remove): `market-main-column`, `market-content-row`,
`market-grid-host`, `market-view-toggle`, `market-rail-toggle`, `market-rail-panel`,
`market-rail-collapse`, `market-filter-drawer`, `market-filter-count`,
`market-active-chips` (+ `-empty`/`-scroll-affordance` suffixes), all `market-breadth-*`
stat testids, `market-vis-selector`, `market-vis-scroll`, `market-map-canvas`,
`market-map-canvas-host`, and every legend testid (`market-map-legend`,
`market-sector-map-legend`, `theme-board-legend`, `rsi-adx-legend`, `trend-legend`,
`relvol-legend`, `sector-period-legend`, `correlation-legend`, `range52-quadrant-legend`).
`market-toolbar` is preserved by keeping it on the command bar's Paper element, wrapped by
`market-command-bar` (one element cannot carry two `data-testid` values; the wrapper also
gives M11/M19 a clean rect owner). `market-vis-toolbar` moves from the deleted panel band
to the pill's vis-variant segment wrapper (same testid, new parent — tests asserting its
*contents* keep working; tests asserting its band height must be updated to the pill
contract, M19).
New testids: `market-command-bar` (wrapper), `market-status-bar`, `market-status-context`
(left segment), `market-status-legend` (right segment host), `market-view-pill` (floating
pill root), `market-vis-pill-controls` (per-vis floating controls cluster), and
`market-chips-overflow` (the `+n` chip). No new testid is needed for the breadth cluster:
its root keeps `market-breadth` (role=`region`, label unchanged) — M15 reads it there.

### 8.8 Implementation lanes (ordered, one owner per file set)

**Sequencing dependency (explicit):** the §4 rail lane has landed (`1b4a48c3`); its
default-collapsed amendment is still in flight in the same working tree
(`MarketScreenerPanel.tsx`, `useMarketConfig.ts` modified, uncommitted at plan time).
L1 below rewrites the same panel header region — **L1 starts only after that amendment
lands**, and `MarketScreenerPanel.tsx` is owned serially by L1 → L2 → L3 (never two lanes
at once).

| Lane | Owns | Work | Acceptance |
|---|---|---|---|
| L1 — command/status frame | `src/components/market/MarketScreenerPanel.tsx` only | 40px command bar (existing toolbar contents re-homed; `market-toolbar` Paper kept, wrapped in `market-command-bar`); delete breadth band + USA placeholder + chips band from flow (breadth/chips *rendering* moves in L3 — L1 mounts the cluster slot and the inline `FilterStatusRow` in the bar); 26px status bar with context segment + empty legend slot; delete panel vis-toolbar band; pill mount point inside main (empty until L2) | M11, M12, M19 (partly: bands gone), M17; existing panel tests green except band-height asserts knowingly updated |
| L2 — floating pill + legend migration | `MarketScreenerPanel.tsx` (pill), `src/components/market/vis/VisFrame.tsx` (legend-slot + pill-controls helpers), `MarketMapView.tsx`, `MarketSectorTreemap.tsx`, `ThemeBoard.tsx`, `RsiAdxScatterView.tsx`, `TrendAlignmentView.tsx`, `RelVolView.tsx`, `SectorPeriodView.tsx`, `CorrelationMatrixView.tsx`; secondary pass: `Range52View.tsx`, `Sector52BreadthView.tsx`, `MarketFlowView.tsx` (their `h-10` control rows → `market-vis-pill-controls`, no legend change) | Pill = view-toggle + vis-variant segment (testids per §8.7); delete each renderer's `h-10` row (counts → status context via existing count signals); move each footer legend into the status legend slot (testids preserved); treemap top inset 44px in `MarketMapView`/`MarketSectorTreemap` canvas hosts; Range52View quadrant side panel explicitly untouched | M13, M14, M19 (complete), M20; per-component legend tests updated to assert slot placement, not absence |
| L3 — breadth cluster + chips inline | `src/components/market/MarketBreadthStrip.tsx`, `src/components/market/MarketScreenerPanel.tsx` (cluster/chips mount points from L1), `src/components/common/FilterStatusRow.tsx` (only if the inline variant needs it) | `MarketBreadthStrip` gains a compact cluster variant (short forms §8.3, truncation ladder, `title` = full sentence, no internal scroller/cue in cluster form); USA renders dimmed `Breadth —` text, placeholder band code deleted; chips inline in command bar (first chip + `market-chips-overflow`, click opens rail/drawer); delete the standalone band mounts | M15, M16; `MarketBreadthStrip.test.tsx` extended for short forms at breakpoints |
| L4 — tests + verifier evidence | `src/components/market/*.test.tsx` (panel, breadth, vis legends), e2e market specs, artifact-dir captures then `docs/screenshots/` | Unit/component: M11/M13/M15/M16/M19/M20 asserts; Playwright rect script (extends `measure-vertical.mjs`) recorded at 1600/1280/390 × {Table, Vis} × {rail open, collapsed}; screenshots for **all 11 vis modes** at 1600 + 390 (occlusion judgement, §8.4) | Independent verifier grades PNGs + rect JSON vs M11–M20; A+ before ship; no testid renames (one band→pill relocation, §8.7) |

### 8.9 Risks

1. **Pill occlusion (top risk).** Treemap top-left tiles lose their label corner without
   the 44px inset; with it, tile area gives back 44px of the canvas gain in 2 modes.
   Table-mode SYMBOL header is the second candidate (fallback inset costs 18px of gain).
   Both are decided from L4 screenshots, not preference — budget the lane for one
   evidence-driven reversal.
2. **Filter discoverability when chips fold into the bar.** Mitigated by first-chip +
   count `Indicator` + `+n` opener (M16), but a collapsed rail with filters is now
   communicated in one 40px row that also carries breadth. If M16 evidence shows users
   missing it, the escalation is a text label on the toggle ("Filters · 2"), not a band.
3. **Breadth short-form truncation at intermediate widths.** At 1024–1280 with the
   truncation ladder engaged, NewH/NewL can drop from the cluster; the status context
   string is the backstop (M15 asserts it at ≥1024px). At 390 they exist only in the
   status string — accepted, flagged here so it is a decision, not an accident.
4. **Per-vis control fold (L2 blast radius).** 11 renderers, 8 legend migrations, 11
   `h-10` rows. A mode whose controls don't fit the top-right pill cluster (e.g.
   Range52View's multi-row toolbars, `Range52View.tsx:256-386`) may need its controls
   split between pill cluster and status context — L2 owns that judgement per mode, with
   M14 screenshots as the gate.
5. **ECharts resize churn — actually improved, verify anyway.** The frame (40px/26px) is
   constant-height and the pill is layout-free (M20), so canvas resizes happen only on
   rail toggle, route entry, and viewport resize — strictly fewer than today's
   band-mounting. M18 (≤500ms settle, one size) still applies per mode; any renderer
   without a `ResizeObserver` must gain one before its pill fold ships (§7 risk 2).
6. **Table window is count-based, not height-based (verified, contrary to the original
   risk note).** `rowWindowSize={80}` (`MarketScreenerPanel.tsx:524`) seeds a *count*
   slice in `src/components/common/table/windowing.ts:183-210` — container height plays
   no part, so a taller scrollport cannot off-by-one the window. The real check is
   different: 80 rows ≈ 1,699px of content (measured) still overflows the taller 798px
   scrollport, so no blank-tail regression; M6/M12 re-verify sort/scroll preservation.
7. **390 regression risk.** Two-row command bar (80px) is *taller* than today's 46px
   toolbar, bought back by deleting breadth+chips bands (+16px net main height, and
   +120px tile height in Vis). Drawer focus trap/Esc (§4.5) untouched; M17 gates the
   reachable-without-scroll requirement. The <1024px auto-close behaviours
   (`MarketScreenerPanel.tsx:951-957` lineage) must be re-tested against the new
   command-bar toggle button.
