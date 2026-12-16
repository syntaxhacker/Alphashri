# Index Report stories — inventory

Grouped by panel/workflow (not one story per internal subfile), rewritten to the
proper layout standard: deliberate frames at real sizes (desk surfaces at the
1600px full-width specimen, primitives at genuine panel widths), a visible
section head (the real `SectionHeader`) above every surface, populated fixtures
copied in shape from the component specs, and loaded + empty/loading/error
states wherever the component supports them. Frames/headings live in
`ReportFrame.tsx` (`DeskFrame` / `DeskSection` / `DeskStage`); data lives in
`reportStoryFixtures.ts`. No story imports a vitest helper, mocks `@/ui`, or
calls a production endpoint; the only seams are the components' own props
(plus `NiftyIntelStrip`'s documented `fetcher` seam, the `NiftyChartPanel`
offline-source localStorage preset, and `ReportWindowDesk`'s empty canvas).

## Stories

| File | Stories | Surfaces shown directly |
|---|---|---|
| `ReportChrome.stories.tsx` | Loaded, EmptyAndPartial | `ReportKpiHero`, `NiftyVerdictStrip` (full + context), `BreadthStrip`, `NiftyFlowStrip`, `Nifty10sStrip`, `SetupRadarStrip` |
| `ReportDesk.stories.tsx` | ReplayTapeAndVolume, PnlPositionsAndIntel, DockGuidePlanAndWindows, MoversStatusRow | `NiftyReplayBar`, `NiftyTapeTable`, `NiftyVolumeProfile`, `NiftyPnlAttribution`, `NiftyPositionsDrawer`, `NiftyIntelStrip` (loaded/partial/loading/error), `DeskDock` (real DELTA/GEX/IV/futures/ITM panels, DELTA open), `NiftyDeskGuide`, `NiftyDeskPlan`, `ReportWindowDesk` (empty canvas), `IndexMoversStrip` (live-only) + `UnavailableBandsStrip`/`AvailableBands` |
| `ReportCharts.stories.tsx` | DoiHeatmap, FlowAndPressureLanes, DeltaProfile, DepthAndWallsMaps | `NiftyDoiHeatmap` (d5 + since + empty), `NiftyFlowChart`, `NiftyPressureLane`, `DeltaProfileChart`, `NiftyDepthMap` (+ hidden), `WallsMapChart` |
| `ReportWalls.stories.tsx` | WallsCardLoaded, WallsCardEmpty, WallsExpandedModal, ErosionMigrationAndLevels | `NiftyWallsCard` (full/compact + replay/no-data/load-failed), `NiftyWallsExpanded` (MAP/DATA), `NiftyWallErosionBoard`, `NiftyWallMigration`, `LevelsInPlayContent` |
| `ReportGammaIv.stories.tsx` | GammaPanels, PressureDeskModal, IvPanels, DeltaPositioningAndCoil | `NiftyGammaStrip`, `NiftyGexProfile`, `NiftyGammaTime`, `NiftyPressureDesk`, `NiftyIvSkew` (17 strikes), `NiftyIvStraddle`, `NiftyDeltaPositioning`, `NiftyCoilGauge` |
| `ReportFlowPanels.stories.tsx` | ParticipantItmAndFutures, StructureUnusualAndSqueeze | `NiftyParticipantFlow`, `NiftyItmPeFlowPanel`, `NiftyFuturesPanel`, `NiftyStructureShifts`, `NiftyUnusualVolume` (17 strikes), `NiftySqueezeRadar` |
| `containers/ChartPanel.stories.tsx` | OfflineReplayChart | `NiftyChartPanel` offline seam, 75 bars clipped to the 10:15 playhead |
| `containers/FlowWindowsAndFreshness.stories.tsx` | FlowWindows, DataFreshness | `NiftyFlowWindows` (flip/aligned/generic/empty), `NiftyDataFreshness` (closed/stale/none) |
| `containers/ReportBits.stories.tsx` | PanelsAndStats, Disclosure | `LocalCompactPanel`, `LocalCompactStat`, `LocalEmptyState`, `LiveTapeDisclosure` |
| `containers/ReportCells.stories.tsx` | DecisionCells, OiChainPanel | `ReportPanelTitle`, `DecisionCell`, `ContextCell`, `DecisionChip`, `NiftySpotValue`, `NiftyOiChain` (17 strikes) |
| `containers/WindowContents.stories.tsx` | NoStoreNotices | all six window contents in their no-store degradation |

Loaded + empty/partial variants sit in the same specimen wherever the fixture
supports both. Modals/drawers (`NiftyWallsExpanded`, `NiftyPressureDesk`,
`DeskDock` drawer, positions drawer) open from live signals/buttons.

## Indirect coverage (composed inside a shown panel, or by its existing spec)

- Walls subparts (`*.read`, `*.stats`, `*.table`, `*.history`, `*.skeleton`
  empty branch), expanded subparts (`header`/`readout`/`statStrip`/
  `sequences`/`eventTable`), pressure-desk subparts
  (`details`/`flow`/`ladder`/`table`/`legend`), GEX subparts
  (`legend`/`rows`): rendered inside the panels above; no separate story.
- Decision-strip subparts (`hero`/`groups`/`moreStats`/`tail`): composed by
  `ReportDecisionStrip` and covered by its specs (see exclusions).
- Chart subparts (`body`/`controls`/`overlayLegend`): composed by
  `NiftyChartPanel`, covered by `NiftyChartPanel.*.test.*`.
- `IndexMoversModal` loaded table: fetches `fetchIndexMovers` on open with no
  injectable seam; covered by `IndexMoversModal.test.tsx`, which mocks that
  api at the boundary. Same for the loaded `IndexMoversStrip` data view.

## Excluded direct stories — reason

| Surface | Reason |
|---|---|
| `ReportToolbar`, `ReportStrips`, `ReportDecisionStrip`, `ReportWorkspace`, `ReportOverlays`, `ReportAlertPanel`, `ReportAnalytics`, `NiftyReportShell` | Call `useNiftyReport()` unguarded: they throw outside `<ReportProvider>`, and the provider (`createNiftyReportStore` + `startNiftyReportEffects`) starts live polling/WebSocket effects. A deterministic story would need that store mocked at the context boundary, which Storybook cannot do without forking the module. Their specs already mock the store/children (`ReportToolbar.test.tsx`, `ReportWorkspace.test.tsx`, `ReportOverlays.test.tsx`, `ReportAlertPanel.test.tsx`, `ReportDecisionStrip.*.test.tsx`). Note `ReportKpiHero`/`LevelsInPlayContent` are the guarded exceptions and are shown directly. |
| `ReportContext` / `niftyReportStore.*` | Context provider + store/effects plumbing, not a visual surface; mounting it starts network/WS effects. |
| `DepthChart` | Caller-driven ECharts wrapper: it never applies its own `option`, so alone it paints nothing meaningful. `NiftyDepthMap` (its real caller) is shown instead. |
| Internal helpers: `*.format`, `*.geometry`, `*.derive`, `*.levels`, `*.overlay`, `*.legend`, `*.rows`, `*.header`, `*.readout`, `*.statStrip`, `*.sequences`, `*.eventTable`, `*.details`, `*.flow`, `*.ladder`, `*.table`, `*.read`, `*.stats`, `*.history`, `*.skeleton`, `*.empty`, `*.bars/header/option/interactions` submodules; pure modules (`niftyChartData`, `niftyFlowRead`, `niftyGex`, `doiHeatmap` builder, `pressureDesk`, `reportCells`, `reportBits`, `tapeFormat`, `wallErosion`, …) | Non-visual or already composed inside a shown panel; each keeps its unit/pure specs. |
| `LocalPanelModal`, `reportWindow*` config/preset/panel registries | Modal shell / configuration plumbing, exercised through the panels that use them. |
| `ReportWindowDesk` (loaded windows) | Loaded windows mount store-dependent panels through the context bag; only its empty-canvas state is prop-only and is shown. |

## Validation

See `STORY_REWRITE_REPORT_SECTOR.md` in the lane artifact dir for the exact
build-storybook / typecheck / oxlint / catalog commands, counts, and the
per-story screenshot read-back.
