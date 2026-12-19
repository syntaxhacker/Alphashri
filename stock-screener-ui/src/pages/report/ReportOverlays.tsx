import { For, Show, Suspense, createMemo, lazy } from "solid-js";
import type { ComponentProps, JSX } from "solid-js";
import { Box, Button, Text } from "@/ui";
import type { DeskOverlayKey } from "./niftyReportStore.types";
import * as palette from "@/ui/palette";
import { hexToRgba } from "@/utils/color";
import { formatNumberIN } from "@/utils/ui-helpers";
import { PanelModal } from "@/components/common/PanelModal";
import { useNiftyReport } from "./ReportContext";
import { REPORT_FONT } from "./reportTokens";
import { NiftyDeskPlan } from "./NiftyDeskPlan";
import { NiftyGammaStrip } from "./NiftyGammaStrip";
import { NiftyGexProfile } from "./NiftyGexProfile";
import { NiftyDeltaPositioning } from "./NiftyDeltaPositioning";
import { IndexMoversModal } from "./IndexMoversModal";
import { buildFlowSeries } from "./niftyFlowSeries";
import { NiftyOiChain, getNiftyOiColumns } from "./reportCells";
import type { NiftyStrike } from "@/types/niftyReport";

// Overlay bodies mount only when their drawer opens (PanelModal renders
// nothing while closed), so their modules load on demand instead of with the
// always-mounted overlays chunk.
const NiftyDoiHeatmap = lazy(() =>
  import("./NiftyDoiHeatmap").then((m) => ({ default: m.NiftyDoiHeatmap })),
);
const NiftyIvSkew = lazy(() =>
  import("./NiftyIvSkew").then((m) => ({ default: m.NiftyIvSkew })),
);
const NiftyPressureLane = lazy(() =>
  import("./NiftyPressureLane").then((m) => ({ default: m.NiftyPressureLane })),
);
const NiftyFlowStrip = lazy(() =>
  import("./NiftyFlowStrip").then((m) => ({ default: m.NiftyFlowStrip })),
);
const NiftyFlowChart = lazy(() =>
  import("./NiftyFlowChart").then((m) => ({ default: m.NiftyFlowChart })),
);
const NiftyFuturesPanel = lazy(() =>
  import("./NiftyFuturesPanel").then((m) => ({ default: m.NiftyFuturesPanel })),
);
const NiftyItmPeFlowPanel = lazy(() =>
  import("./NiftyItmPeFlow").then((m) => ({ default: m.NiftyItmPeFlowPanel })),
);
// The fullscreen chart reuses the monitor's chart module; it is already in
// memory whenever a report has rendered, so the overlay can defer it too.
const NiftyChartPanel = lazy(() =>
  import("./NiftyChartPanel").then((m) => ({ default: m.NiftyChartPanel })),
);

const TF_OPTIONS = ["1m", "5m", "15m"] as const;

// The V shortcut opens these real panels directly; no "coming soon" surface.
const VISUAL_SHORTCUTS: { key: DeskOverlayKey; label: string; reads: string }[] = [
  { key: "chart", label: "Chart", reads: "Price and S/R levels" },
  { key: "heat", label: "ΔOI heatmap", reads: "Net ΔOI by strike over time" },
  { key: "flowChart", label: "Flow + gamma", reads: "Cumulative OI and gamma" },
  { key: "pressure", label: "Volume pressure", reads: "Minutes ≥2× median" },
  { key: "gex", label: "GEX profile", reads: "Dealer gamma by strike" },
  { key: "iv", label: "IV skew", reads: "Implied vol across strikes" },
];

export function ReportOverlays() {
  const store = useNiftyReport();
  const ui = store.ui;

  const oiColumns = () => {
    const scale = store.data.oiScale();
    return getNiftyOiColumns(store.data.atmStrike(), {
      maxCeOiChange: scale.maxCeOiChange,
      maxPeOiChange: scale.maxPeOiChange,
      spot: store.data.report()?.spot,
      walls: store.data.oiWalls(),
      showLegChange: !ui.isDesk(),
    });
  };

  const getOiRowStyle = (row: NiftyStrike): JSX.CSSProperties | undefined => {
    const atm = store.data.atmStrike();
    return atm !== null && row.strike === atm
      ? { background: hexToRgba(palette.TERM_FLIP, 0.08) }
      : undefined;
  };

  const getOiRowTestId = (row: NiftyStrike): string | undefined => {
    const atm = store.data.atmStrike();
    return atm !== null && row.strike === atm ? "nifty-strike-atm" : `nifty-strike-row-${row.strike}`;
  };

  const pressureRange = () => store.data.pressure();
  const flowSeries = createMemo(() => buildFlowSeries(store.data.tapeRows()));
  const heatRows = () =>
    store.data.tapeRows() as unknown as ComponentProps<typeof NiftyDoiHeatmap>["rows"];

  return (
    <>
      {/* The movers strip's EXPAND button sets `moversOpen`, but nothing was
          rendering this modal, so the button silently did nothing. Mounting it
          here (with the shell's other overlays) closes that dead end. */}
      <IndexMoversModal
        open={ui.moversOpen()}
        onClose={() => ui.setMoversOpen(false)}
        index={store.selection.symbol() === "SENSEX" ? "SENSEX" : "NIFTY"}
      />

      <PanelModal
        open={ui.planOpen()}
        title="Desk plan — reasons"
        onClose={() => ui.setPlanOpen(false)}
        variant="drawer"
      >
        <Box data-testid="nifty-plan-modal">
          <Show when={store.data.report()}>
            {(current) => <NiftyDeskPlan report={current()} />}
          </Show>
        </Box>
      </PanelModal>

      <PanelModal
        open={ui.gammaOpen()}
        title="Dealer gamma & positioning"
        onClose={() => ui.setGammaOpen(false)}
        variant="drawer"
      >
        <Box
          data-testid="nifty-gamma-cell"
          style={{
            "--desk-border": palette.TERM_BORDER,
            "--desk-header": palette.TERM_HEADER,
            "--desk-muted": palette.TEXT_MUTED,
          }}
        >
          <Show when={store.data.report()}>
            {(current) => (
              <>
                <NiftyGammaStrip
                  gex={current().gex}
                  positioning={current().positioning}
                  spot={current().spot}
                />
                <NiftyGexProfile gex={current().gex} spot={current().spot} />
                <NiftyDeltaPositioning positioning={current().positioning} spot={current().spot} />
              </>
            )}
          </Show>
        </Box>
      </PanelModal>

      <PanelModal
        open={ui.chartFull()}
        title={
          <Box
            data-testid="nifty-chart-fullscreen-titlebar"
            className="flex items-center gap-1 w-full min-w-0"
          >
            <span
              style={{
                flex: 1,
                "min-width": "0px",
                "font-size": `${REPORT_FONT.micro}px`,
                "font-weight": 700,
                "letter-spacing": "0.08em",
                color: palette.TEXT_MUTED,
                "white-space": "nowrap",
                overflow: "hidden",
                "text-overflow": "ellipsis",
              }}
            >
              {store.selection.symbol()} CHART — FULLSCREEN
            </span>
            <For each={TF_OPTIONS}>
              {(tf) => (
                <Button
                  data-testid={`nifty-chart-fullscreen-tf-${tf}`}
                  size="sm"
                  variant={ui.chartTf() === tf ? "filled" : "subtle"}
                  aria-pressed={ui.chartTf() === tf}
                  onClick={() => ui.handleChartTf(tf)}
                  style={{
                    "min-width": "34px",
                    "padding-left": "6px",
                    "padding-right": "6px",
                    "padding-top": "0px",
                    "padding-bottom": "0px",
                    "font-size": `${REPORT_FONT.micro}px`,
                    "line-height": 1.6,
                  }}
                >
                  {tf}
                </Button>
              )}
            </For>
          </Box>
        }
        onClose={() => ui.setChartFull(false)}
      >
        <Box
          data-testid="nifty-chart-fullscreen-body"
          className="flex flex-col gap-1 min-h-0 h-full"
        >
          <Box
            data-testid="nifty-chart-fullscreen-chart"
            className="flex-auto min-h-0 min-w-0 w-full flex [&>*]:flex-1 [&>*]:min-w-0 [&>*]:min-h-0"
          >
            <Show when={store.data.report()}>
              {(current) => (
                <Suspense fallback={null}>
                  <NiftyChartPanel
                    report={current()}
                    bursts={store.data.effectiveBursts()}
                    tape={store.data.tape()}
                    spotPoints={store.data.oiPoints()}
                    flipAt={store.data.flipAt()}
                    wallsSource={store.walls.data()}
                    mode={store.selection.mode()}
                    view={ui.view()}
                    symbol={store.selection.symbol()}
                    asOf={store.replay.frameT() ?? undefined}
                    timeframe={ui.chartTf()}
                    onTimeframeChange={(tf) => ui.handleChartTf(tf)}
                    fillContainer
                  />
                </Suspense>
              )}
            </Show>
          </Box>
        </Box>
      </PanelModal>

      {/* The two ~190px analytics panels moved out of the chart flow into the
          dock. Their full view reuses the same drawer engine as every other
          desk panel — the KPI hero and the dock tab open these drawers. */}
      <PanelModal
        open={ui.overlayOpen?.("futures") ?? false}
        title="Futures basis — expanded"
        onClose={() => ui.setOverlayOpen?.("futures", false)}
        variant="drawer"
      >
        <Box data-testid="nifty-futures-drawer" className="w-full min-w-0">
          <Show when={store.data.report()?.futures}>
            {(futures) => (
              <Suspense fallback={null}>
                <NiftyFuturesPanel futures={futures()} />
              </Suspense>
            )}
          </Show>
        </Box>
      </PanelModal>

      <PanelModal
        open={ui.overlayOpen?.("itm") ?? false}
        title="ITM PE flow — expanded"
        onClose={() => ui.setOverlayOpen?.("itm", false)}
        variant="drawer"
      >
        <Box data-testid="nifty-itm-pe-drawer" className="w-full min-w-0">
          <Show when={store.data.report()?.itm_pe_flow}>
            {(itm) => (
              <Suspense fallback={null}>
                <NiftyItmPeFlowPanel flow={itm()} spot={store.data.report()?.spot ?? 0} />
              </Suspense>
            )}
          </Show>
        </Box>
      </PanelModal>

      <PanelModal
        open={ui.oiExpand()}
        variant="drawer"
        title="Option chain — expanded"
        onClose={() => ui.setOiExpand(false)}
      >
        <Box data-testid="nifty-oi-expanded-body" className="h-[78vh] flex min-h-0">
          <NiftyOiChain
            strikes={store.data.visibleStrikes()}
            columns={oiColumns()}
            getRowStyle={getOiRowStyle}
            getRowTestId={getOiRowTestId}
            panelTestId="nifty-oi-expanded"
            tableTestId="nifty-oi-expanded-table"
            wrapTestId="nifty-oi-expanded-wrap"
          />
        </Box>
      </PanelModal>

      <PanelModal
        open={ui.heatExpand()}
        variant="drawer"
        title="ΔOI heatmap — expanded"
        onClose={() => ui.setHeatExpand(false)}
      >
        <Box data-testid="nifty-heatmap-expanded-body" className="h-[78vh] flex min-h-0">
          <Suspense fallback={null}>
            <NiftyDoiHeatmap
              rows={heatRows()}
              mode={ui.heatMode()}
              onModeChange={ui.setHeatMode}
              playheadT={store.replay.frameT()}
              startTime={store.data.intradayStart()}
              widthPts={(store.data.metrics()?.strikeStep ?? 50) * 20}
            />
          </Suspense>
        </Box>
      </PanelModal>

      <PanelModal
        open={ui.flowExpand()}
        variant="drawer"
        title="Flow strip — expanded"
        onClose={() => ui.setFlowExpand(false)}
        autoHeight
      >
        <Box data-testid="nifty-flow-expanded-body" className="w-full min-w-0">
          <Suspense fallback={null}>
            <NiftyFlowStrip rows={store.data.tapeRows()} />
          </Suspense>
        </Box>
      </PanelModal>

      <PanelModal
        open={ui.pressureExpand()}
        variant="drawer"
        title="Option volume pressure — expanded"
        onClose={() => ui.setPressureExpand(false)}
        autoHeight
      >
        <Box data-testid="nifty-pressure-expanded-body" className="flex flex-col gap-2 min-h-0">
          <Box
            data-testid="nifty-pressure-expanded-stats"
            className="flex gap-2 flex-wrap text-ui-micro text-fin-text-muted"
          >
            <span>median {formatNumberIN(Math.round(pressureRange().median))}</span>
            <span>peak {pressureRange().maxRatio.toFixed(1)}×</span>
            <span>{pressureRange().bursts} minutes ≥2×</span>
            <span>last {pressureRange().lastRatio.toFixed(1)}×</span>
            <span>last 3-min {pressureRange().last3Ratio.toFixed(1)}×</span>
          </Box>
          <Box className="flex-1 min-h-0 flex items-stretch">
            <Suspense fallback={null}>
              <NiftyPressureLane series={pressureRange()} height={420} showAxis />
            </Suspense>
          </Box>
        </Box>
      </PanelModal>

      <PanelModal
        open={ui.flowChartExpand()}
        variant="drawer"
        title="Cumulative flow + gamma — expanded"
        onClose={() => ui.setFlowChartExpand(false)}
        autoHeight
      >
        <Box data-testid="nifty-flowchart-expanded-body" className="flex flex-col gap-2 min-w-0">
          <Box
            data-testid="nifty-flowchart-expanded-stats"
            className="flex gap-2 flex-wrap text-ui-micro text-fin-text-muted"
          >
            <span>
              flow{" "}
              {flowSeries().points.length
                ? `${(flowSeries().points[flowSeries().points.length - 1].net / 1e6).toFixed(1)}M`
                : "—"}
            </span>
            <span>{flowSeries().flips.length} regime flips</span>
            <span>{Math.round(flowSeries().shortShare * 100)}% short book Γ</span>
            <span>{flowSeries().points.length} buckets</span>
          </Box>
          <Suspense fallback={null}>
            <NiftyFlowChart series={flowSeries()} height={420} showAxis />
          </Suspense>
        </Box>
      </PanelModal>

      <PanelModal
        open={ui.ivOpen()}
        title="IV skew — expanded"
        onClose={() => ui.setIvOpen(false)}
      >
        <Box data-testid="nifty-ivskew-modal">
          <Show when={store.data.report()}>
            {(current) => (
              <Suspense fallback={null}>
                <NiftyIvSkew
                  strikes={current().strikes}
                  spot={current().spot}
                  ivSurface={current().iv_surface}
                  premiumEdge={current().premium_edge}
                />
              </Suspense>
            )}
          </Show>
        </Box>
      </PanelModal>

      <PanelModal
        open={ui.gexOpen()}
        title="GEX profile — expanded"
        onClose={() => ui.setGexOpen(false)}
      >
        <Box data-testid="nifty-gex-modal">
          <Show when={store.data.report()}>
            {(current) => <NiftyGexProfile gex={current().gex} spot={current().spot} />}
          </Show>
        </Box>
      </PanelModal>

      <PanelModal
        open={ui.visualsOpen()}
        title="Visuals"
        onClose={() => ui.setVisualsOpen(false)}
        autoHeight
        maxWidth={760}
      >
        <Box
          data-testid="nifty-visuals-stub"
          className="grid grid-cols-1 gap-1 min-[700px]:grid-cols-2"
        >
          <For each={VISUAL_SHORTCUTS}>
            {(shortcut) => (
              <Button
                data-testid={`nifty-visuals-${shortcut.key}`}
                size="sm"
                variant="outline"
                className="h-auto min-h-[32px] justify-start py-1"
                onClick={() => {
                  ui.setVisualsOpen(false);
                  ui.setOverlayOpen?.(shortcut.key, true);
                }}
              >
                <Box className="flex min-w-0 flex-col items-start">
                  <Text size="xs" fw={700}>{shortcut.label}</Text>
                  <Text size="xs" c="dimmed">{shortcut.reads}</Text>
                </Box>
              </Button>
            )}
          </For>
        </Box>
      </PanelModal>
    </>
  );
}
