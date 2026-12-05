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
