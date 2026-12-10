# Index Report stories — inventory

Grouped by panel/workflow (not one story per internal subfile). All data is
frozen in `reportStoryFixtures.ts`, copied in shape from the existing specs
under `src/pages/report/*.test.*` / `*fixtures*`. No story imports a vitest
helper, mocks `@/ui`, or calls a production endpoint; the only seams used are
the components' own props (plus `NiftyIntelStrip`'s documented `fetcher` seam
and `NiftyWallsCard`'s own empty-state props).

## New grouped stories

| File | Stories | Surfaces shown directly |
|---|---|---|
| `ReportChrome.stories.tsx` | LoadedStrips, EmptyAndPartialStrips | `BreadthStrip`, `NiftyFlowStrip`, `Nifty10sStrip`, `SetupRadarStrip`, `ReportKpiHero`, `NiftyVerdictStrip` (full + context) |
| `ReportCharts.stories.tsx` | DoiHeatmap, DoiHeatmapSince, DoiHeatmapEmpty, FlowAndPressureLanes, DeltaProfile, DepthAndWallsMaps | `NiftyDoiHeatmap`, `NiftyFlowChart`, `NiftyPressureLane`, `DeltaProfileChart`, `NiftyDepthMap`, `WallsMapChart` |
| `ReportWalls.stories.tsx` | WallsCardLoaded, WallsCardEmpty, WallsExpandedModal, ErosionMigrationAndLevels | `NiftyWallsCard`, `NiftyWallsExpanded`, `NiftyWallErosionBoard`, `NiftyWallMigration`, `LevelsInPlayContent` |
| `ReportGammaIv.stories.tsx` | GammaPanels, PressureDeskModal, IvPanels, DeltaPositioningAndCoil | `NiftyGammaStrip`, `NiftyGexProfile`, `NiftyGammaTime`, `NiftyPressureDesk`, `NiftyIvSkew`, `NiftyIvStraddle`, `NiftyDeltaPositioning`, `NiftyCoilGauge` |
| `ReportFlowPanels.stories.tsx` | ParticipantItmAndFutures, StructureUnusualAndSqueeze | `NiftyParticipantFlow`, `NiftyItmPeFlowPanel`, `NiftyFuturesPanel`, `NiftyStructureShifts`, `NiftyUnusualVolume`, `NiftySqueezeRadar` |
| `ReportDesk.stories.tsx` | ReplayTapeAndVolume, PnlPositionsAndIntel, DockGuidePlanAndWindows, MoversStatusRow | `NiftyReplayBar`, `NiftyTapeTable`, `NiftyVolumeProfile`, `NiftyPnlAttribution`, `NiftyPositionsDrawer`, `NiftyIntelStrip`, `DeskDock`, `NiftyDeskGuide`, `NiftyDeskPlan`, `ReportWindowDesk` (empty canvas), `IndexMoversStrip` (live-only) + `UnavailableBandsStrip`/`AvailableBands` |

Loaded + empty/partial variants are shown in the same specimen wherever the
fixture supports both. Modals (`NiftyWallsExpanded`, `NiftyPressureDesk`,
`NiftyDeskGuide`, positions drawer) are opened from live signals.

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
| `NiftyChartPanel` (+ `controls`/`body`/`overlayLegend`) | Embeds `TradingViewChart` and the Fyers tick stream (`useFyersTickStream`). Showing it deterministically needs those chart/network boundaries mocked in the Storybook bundle; instead the pure-prop chart panels it contains are shown in `ReportCharts`. |
| `DepthChart` | Caller-driven ECharts wrapper: it never applies its own `option`, so alone it paints nothing meaningful. `NiftyDepthMap` (its real caller) is shown instead. |
| Internal helpers: `*.format`, `*.geometry`, `*.derive`, `*.levels`, `*.overlay`, `*.legend`, `*.rows`, `*.header`, `*.readout`, `*.statStrip`, `*.sequences`, `*.eventTable`, `*.details`, `*.flow`, `*.ladder`, `*.table`, `*.read`, `*.stats`, `*.history`, `*.skeleton`, `*.empty`, `*.bars/header/option/interactions` submodules; pure modules (`niftyChartData`, `niftyFlowRead`, `niftyGex`, `doiHeatmap` builder, `pressureDesk`, `reportCells`, `reportBits`, `tapeFormat`, `wallErosion`, …) | Non-visual or already composed inside a shown panel; each keeps its unit/pure specs. |
| `LocalPanelModal`, `reportWindow*` config/preset/panel registries | Modal shell / configuration plumbing, exercised through the panels that use them. |
| `ReportWindowDesk` (loaded windows) | Loaded windows mount store-dependent panels through the context bag; only its empty-canvas state is prop-only and is shown. |

## Validation

oxlint on this directory + the targeted report specs for every touched
subject (see the lane report for exact commands/counts). Storybook itself was
not built in this lane (no-build rule); the static catalog guard picks these
files up on the next `build-storybook`.
