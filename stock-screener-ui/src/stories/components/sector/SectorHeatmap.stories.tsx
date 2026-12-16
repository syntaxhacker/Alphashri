import type { Meta, StoryObj } from "@storybook/html-vite";
import { createSignal } from "solid-js";
import { Text } from "@/ui";
import { SectorHeatmapView, type ViewMode } from "@/components/sector/SectorHeatmapView";
import { SectorHeatmapControls } from "@/components/sector/SectorHeatmapContext";
import { SectorTreemap } from "@/components/sector/SectorHelpers";
import { solidStory } from "@/stories/solidStory";
import { ChartStage } from "../charts/ChartStage";
import { SectorFrame, SectorSection } from "./SectorFrame";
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
    layout: "fullscreen",
    docs: {
      description: {
        component:
          "Sector page heatmap surfaces from src/components/sector at full page width (1600px " +
          "specimen, 480px chart stage): SectorHeatmapView (sector and stock layers, ECharts " +
          "treemap with a text legend and sr-only data table), its page-band controls " +
          "SectorHeatmapControls, and the legacy DOM SectorTreemap in SectorHelpers. Stock tiles " +
          "load lazily through the shared ECharts loader; every story is frozen fixture data with " +
          "no poll and no request. SectorTreemap has no production caller today (tests only) and " +
          "renders a bare grid when given no sectors.",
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
      <SectorFrame testId="story-sector-heatmap-sectors-frame">
        <SectorSection title="Sector heatmap · sectors" detail={`${SECTOR_SNAPSHOT_LABEL} · area = stocks · fill = avg change`} testId="story-sector-heatmap-sectors-section">
          <ChartStage height={480}>
            <SectorHeatmapView viewMode="sector" sectors={SECTOR_ITEMS} stocks={[]} metric="change_pct" />
          </ChartStage>
        </SectorSection>
      </SectorFrame>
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
        <SectorFrame testId="story-sector-heatmap-stocks-frame">
          <SectorSection title="Sector heatmap · stocks" detail={`${SECTOR_SNAPSHOT_LABEL} · Finance filter · coloured by change_pct`} testId="story-sector-heatmap-stocks-section">
            <ChartStage height={480}>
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
          </SectorSection>
        </SectorFrame>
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
      <SectorFrame testId="story-sector-heatmap-loading-frame">
        <SectorSection title="Sector heatmap · stocks" detail="loading · chart body covered" testId="story-sector-heatmap-loading-section">
          <ChartStage height={480}>
            <SectorHeatmapView viewMode="stock" sectors={SECTOR_ITEMS} stocks={[]} metric="change_pct" loading />
          </ChartStage>
        </SectorSection>
      </SectorFrame>
    )),
};

export const ViewStocksError: Story = {
  name: "SectorHeatmapView · stocks error",
  parameters: {
    docs: {
      description: { story: "A failed stock-layer fetch reads as unavailable, never as an empty mosaic." },
    },
  },
  render: () =>
    solidStory(() => (
      <SectorFrame testId="story-sector-heatmap-error-frame">
        <SectorSection title="Sector heatmap · stocks" detail="error · unavailable, not empty" testId="story-sector-heatmap-error-section">
          <ChartStage height={480}>
            <SectorHeatmapView viewMode="stock" sectors={SECTOR_ITEMS} stocks={[]} metric="change_pct" error="heatmap request failed" />
          </ChartStage>
        </SectorSection>
      </SectorFrame>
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
      <SectorFrame testId="story-sector-heatmap-empty-frame">
        <SectorSection title="Sector heatmap · stocks" detail="empty · no stocks for the Finance filter" testId="story-sector-heatmap-empty-section">
          <ChartStage height={480}>
            <SectorHeatmapView viewMode="stock" sectors={SECTOR_ITEMS} stocks={[]} metric="change_pct" sectorFilter="Finance" />
          </ChartStage>
        </SectorSection>
      </SectorFrame>
    )),
};

export const ControlsSectorMode: Story = {
  name: "SectorHeatmapControls · sector mode",
  parameters: {
    docs: {
      description: {
        story:
          "Page-band controls at full width in sector mode: only the layer toggle shows; metric and " +
          "sector selects belong to the stock layer and stay hidden.",
      },
    },
  },
  render: () =>
    solidStory(() => {
      const [mode, setMode] = createSignal<ViewMode>("sector");
      const [metric, setMetric] = createSignal("change_pct");
      const [filter, setFilter] = createSignal<string | null>(null);
      return (
        <SectorFrame testId="story-sector-controls-sector-frame">
          <SectorSection title="Heatmap controls" detail="sector mode · layer toggle only" testId="story-sector-controls-sector-section">
            <SectorHeatmapControls
              viewMode={mode()}
              onViewModeChange={setMode}
              metric={metric()}
              onMetricChange={setMetric}
              sectorFilter={filter()}
              sectorOptions={SECTOR_FILTER_OPTIONS}
              onSectorFilterChange={setFilter}
            />
          </SectorSection>
        </SectorFrame>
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
        <SectorFrame testId="story-sector-controls-stock-frame">
          <SectorSection title="Heatmap controls" detail="stock mode · Finance selected · live signals" testId="story-sector-controls-stock-section">
            <SectorHeatmapControls
              viewMode={mode()}
              onViewModeChange={setMode}
              metric={metric()}
              onMetricChange={setMetric}
              sectorFilter={filter()}
              sectorOptions={SECTOR_FILTER_OPTIONS}
              onSectorFilterChange={setFilter}
            />
            <Text size="xs" c="dimmed" data-testid="story-sector-controls-stock-readout">
              Layer: {mode()} · metric: {metric()} · sector: {filter() ?? "All sectors"}
            </Text>
          </SectorSection>
        </SectorFrame>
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
      <SectorFrame testId="story-sector-controls-loading-frame">
        <SectorSection title="Heatmap controls" detail="sector options loading" testId="story-sector-controls-loading-section">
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
        </SectorSection>
      </SectorFrame>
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
      <SectorFrame testId="story-sector-controls-error-frame">
        <SectorSection title="Heatmap controls" detail="options error · Sectors unavailable" testId="story-sector-controls-error-section">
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
        </SectorSection>
        <SectorSection title="Heatmap controls" detail="empty options · No sectors yet" testId="story-sector-controls-empty-section">
          <SectorHeatmapControls
            viewMode="stock"
            onViewModeChange={() => undefined}
            metric="change_pct"
            onMetricChange={() => undefined}
            sectorFilter={null}
            sectorOptions={[]}
            onSectorFilterChange={() => undefined}
          />
        </SectorSection>
      </SectorFrame>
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
      <SectorFrame testId="story-sector-treemap-frame">
        <SectorSection title="Sector treemap · legacy DOM grid" detail={SECTOR_SNAPSHOT_LABEL} testId="story-sector-treemap-section">
          <SectorTreemap sectors={SECTOR_ITEMS} />
        </SectorSection>
      </SectorFrame>
    )),
};
