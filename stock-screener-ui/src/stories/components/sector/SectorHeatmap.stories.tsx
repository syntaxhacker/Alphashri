import type { Meta, StoryObj } from "@storybook/html-vite";
import { createSignal } from "solid-js";
import { Text } from "@/ui";
import { SectorHeatmapView, type ViewMode } from "@/components/sector/SectorHeatmapView";
import { SectorHeatmapControls } from "@/components/sector/SectorHeatmapContext";
import { SectorTreemap } from "@/components/sector/SectorHelpers";
import { solidStory } from "@/stories/solidStory";
import { DemoPanel, DemoStack } from "../app/StoryFrame";
import { ChartStage } from "../charts/ChartStage";
import {
  HEATMAP_STOCKS,
  SECTOR_FILTER_OPTIONS,
  SECTOR_ITEMS,
  SECTOR_SNAPSHOT_LABEL,
} from "./fixtures";

const meta: Meta = {
  title: "App/Sector/SectorHeatmap",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "Sector page heatmap surfaces from src/components/sector: SectorHeatmapView (sector and " +
          "stock layers, ECharts treemap with a text legend and sr-only data table), its page-band " +
          "controls SectorHeatmapControls, and the legacy DOM SectorTreemap in SectorHelpers. Stock " +
          "tiles load lazily through the shared ECharts loader; every story is frozen fixture data " +
          "with no poll and no request. SectorTreemap has no production caller today (tests only) " +
          "and renders a bare grid when given no sectors.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

export const ViewSectors: Story = {
  name: "SectorHeatmapView · sectors",
  parameters: {
    docs: {
      description: {
        story:
          "Sector layer: tile area is stock count, fill is average change, and the legend plus " +
          "sr-only table carry the same values as text.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={1024}>
        <DemoPanel
          title="Sector heatmap · sectors"
          detail={SECTOR_SNAPSHOT_LABEL}
          meta="6 sectors · area = stocks · fill = avg change"
          testId="story-sector-heatmap-sectors-frame"
        >
          <ChartStage height={420}>
            <SectorHeatmapView
              viewMode="sector"
              sectors={SECTOR_ITEMS}
              stocks={[]}
              metric="change_pct"
            />
          </ChartStage>
        </DemoPanel>
      </DemoStack>
    )),
};

export const ViewStocksSelectedSector: Story = {
  name: "SectorHeatmapView · stocks, Finance selected",
  parameters: {
    docs: {
      description: {
        story:
          "Stock layer filtered to Finance by the controlled sectorFilter prop. The symbol rail " +
          "above the tiles is the keyboard path; clicking a rail chip reports the symbol below.",
      },
    },
  },
  render: () =>
    solidStory(() => {
      const [last, setLast] = createSignal("—");
      return (
        <DemoStack width={1024}>
          <DemoPanel
            title="Sector heatmap · stocks"
            detail={SECTOR_SNAPSHOT_LABEL}
            meta="Finance filter · coloured by change_pct"
            testId="story-sector-heatmap-stocks-frame"
          >
            <ChartStage height={420}>
              <SectorHeatmapView
                viewMode="stock"
                sectors={SECTOR_ITEMS}
                stocks={HEATMAP_STOCKS}
                metric="change_pct"
                sectorFilter="Finance"
                onSymbolClick={(symbol) => setLast(symbol)}
              />
            </ChartStage>
            <Text size="xs" c="dimmed" data-testid="story-sector-heatmap-last-symbol">
              Last symbol: {last()}
            </Text>
          </DemoPanel>
        </DemoStack>
      );
    }),
};

export const ViewStocksLoading: Story = {
  name: "SectorHeatmapView · stocks loading",
  parameters: {
    docs: {
      description: {
        story:
          "Stock-layer loading state covers the chart body; the sector layer stays available in the app.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={1024}>
        <DemoPanel
          title="Sector heatmap · loading"
          detail={SECTOR_SNAPSHOT_LABEL}
          testId="story-sector-heatmap-loading-frame"
        >
          <ChartStage height={420}>
            <SectorHeatmapView
              viewMode="stock"
              sectors={SECTOR_ITEMS}
              stocks={[]}
              metric="change_pct"
              loading
            />
          </ChartStage>
        </DemoPanel>
      </DemoStack>
    )),
};

export const ViewStocksError: Story = {
  name: "SectorHeatmapView · stocks error",
  parameters: {
    docs: {
      description: {
        story: "A failed stock-layer fetch reads as unavailable, never as an empty mosaic.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={1024}>
        <DemoPanel
          title="Sector heatmap · error"
          detail={SECTOR_SNAPSHOT_LABEL}
          testId="story-sector-heatmap-error-frame"
        >
          <ChartStage height={420}>
            <SectorHeatmapView
              viewMode="stock"
              sectors={SECTOR_ITEMS}
              stocks={[]}
              metric="change_pct"
              error="heatmap request failed"
            />
          </ChartStage>
        </DemoPanel>
      </DemoStack>
    )),
};

export const ViewStocksEmpty: Story = {
  name: "SectorHeatmapView · stocks empty",
  parameters: {
    docs: {
      description: {
        story:
          "No stocks for the active filter renders the explicit empty message over the canvas.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={1024}>
        <DemoPanel
          title="Sector heatmap · empty"
          detail={SECTOR_SNAPSHOT_LABEL}
          testId="story-sector-heatmap-empty-frame"
        >
          <ChartStage height={420}>
            <SectorHeatmapView
              viewMode="stock"
              sectors={SECTOR_ITEMS}
              stocks={[]}
              metric="change_pct"
              sectorFilter="Finance"
            />
          </ChartStage>
        </DemoPanel>
      </DemoStack>
    )),
};

export const ControlsSectorMode: Story = {
  name: "SectorHeatmapControls · sector mode",
  parameters: {
    docs: {
      description: {
        story:
          "Page-band controls in sector mode: only the layer toggle shows; metric and sector " +
          "selects belong to the stock layer and stay hidden.",
      },
    },
  },
  render: () =>
    solidStory(() => {
      const [mode, setMode] = createSignal<ViewMode>("sector");
      const [metric, setMetric] = createSignal("change_pct");
      const [filter, setFilter] = createSignal<string | null>(null);
      return (
        <DemoStack width={880}>
          <DemoPanel
            title="Heatmap controls · sector mode"
            testId="story-sector-controls-sector-frame"
          >
            <SectorHeatmapControls
              viewMode={mode()}
              onViewModeChange={setMode}
              metric={metric()}
              onMetricChange={setMetric}
              sectorFilter={filter()}
              sectorOptions={SECTOR_FILTER_OPTIONS}
              onSectorFilterChange={setFilter}
            />
          </DemoPanel>
        </DemoStack>
      );
    }),
};

export const ControlsStockModeSelectedSector: Story = {
  name: "SectorHeatmapControls · stocks, Finance selected",
  parameters: {
    docs: {
      description: {
        story:
          "Live controls: switching layer reveals the metric and sector selects, and choosing a " +
          "sector keeps the select value instead of snapping back to All sectors.",
      },
    },
  },
  render: () =>
    solidStory(() => {
      const [mode, setMode] = createSignal<ViewMode>("stock");
      const [metric, setMetric] = createSignal("change_pct");
      const [filter, setFilter] = createSignal<string | null>("Finance");
      return (
        <DemoStack width={880}>
          <DemoPanel
            title="Heatmap controls · stock mode"
            testId="story-sector-controls-stock-frame"
          >
            <SectorHeatmapControls
              viewMode={mode()}
              onViewModeChange={setMode}
              metric={metric()}
              onMetricChange={setMetric}
              sectorFilter={filter()}
              sectorOptions={SECTOR_FILTER_OPTIONS}
              onSectorFilterChange={setFilter}
            />
          </DemoPanel>
        </DemoStack>
      );
    }),
};

export const ControlsStockModeLoading: Story = {
  name: "SectorHeatmapControls · sector options loading",
  parameters: {
    docs: {
      description: {
        story: "While sector options load, the band shows the Sectors… status beside the selects.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={880}>
        <DemoPanel title="Heatmap controls · loading" testId="story-sector-controls-loading-frame">
          <SectorHeatmapControls
            viewMode="stock"
            onViewModeChange={() => undefined}
            metric="change_pct"
            onMetricChange={() => undefined}
            sectorFilter={null}
            sectorOptions={[]}
            onSectorFilterChange={() => undefined}
            loading
          />
        </DemoPanel>
      </DemoStack>
    )),
};

export const ControlsStockModeOptionStates: Story = {
  name: "SectorHeatmapControls · options error and empty",
  parameters: {
    docs: {
      description: {
        story:
          "The two select-adjacent failure reads: a failed sector fetch keeps the selector usable " +
          "and says Sectors unavailable; no options yet says No sectors yet.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={880}>
        <DemoPanel title="Heatmap controls · error" testId="story-sector-controls-error-frame">
          <SectorHeatmapControls
            viewMode="stock"
            onViewModeChange={() => undefined}
            metric="change_pct"
            onMetricChange={() => undefined}
            sectorFilter={null}
            sectorOptions={[]}
            onSectorFilterChange={() => undefined}
            error="sector list request failed"
          />
        </DemoPanel>
        <DemoPanel
          title="Heatmap controls · empty options"
          testId="story-sector-controls-empty-frame"
        >
          <SectorHeatmapControls
            viewMode="stock"
            onViewModeChange={() => undefined}
            metric="change_pct"
            onMetricChange={() => undefined}
            sectorFilter={null}
            sectorOptions={[]}
            onSectorFilterChange={() => undefined}
          />
        </DemoPanel>
      </DemoStack>
    )),
};

export const SectorTreemapLegacy: Story = {
  name: "SectorTreemap (SectorHelpers) · loaded",
  parameters: {
    docs: {
      description: {
        story:
          "Legacy DOM CSS-grid treemap from SectorHelpers: the lead tile spans two cells and " +
          "carries the #1 rank badge; colours step at ±0.25/±1.25/±2.5% average change.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={880}>
        <DemoPanel
          title="Sector treemap · legacy DOM grid"
          detail={SECTOR_SNAPSHOT_LABEL}
          testId="story-sector-treemap-frame"
        >
          <SectorTreemap sectors={SECTOR_ITEMS} />
        </DemoPanel>
      </DemoStack>
    )),
};
