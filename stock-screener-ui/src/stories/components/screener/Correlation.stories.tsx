import type { Meta, StoryObj } from "@storybook/html-vite";
import { CorrelationChart } from "@/components/screener/CorrelationChart";
import { CorrelationMatrix } from "@/components/screener/CorrelationMatrix";
import type { CorrelationDataPoint } from "@/api/correlation";
import { solidStory } from "@/stories/solidStory";
import { DemoPanel, DemoStack } from "../app/StoryFrame";

const SNAPSHOT_LABEL = "frozen normalised closes · 2026-11-20 IST · fixture values, no fetch";

const NORMALIZED: Record<string, CorrelationDataPoint[]> = {
  RELIANCE: [
    { timestamp: "2026-11-16", value: 100 },
    { timestamp: "2026-11-17", value: 101.2 },
    { timestamp: "2026-11-18", value: 100.4 },
    { timestamp: "2026-11-19", value: 102.1 },
    { timestamp: "2026-11-20", value: 103.3 },
  ],
  TCS: [
    { timestamp: "2026-11-16", value: 100 },
    { timestamp: "2026-11-17", value: 99.1 },
    { timestamp: "2026-11-18", value: 99.8 },
    { timestamp: "2026-11-19", value: 98.9 },
    { timestamp: "2026-11-20", value: 99.4 },
  ],
  INFY: [
    { timestamp: "2026-11-16", value: 100 },
    { timestamp: "2026-11-17", value: 100.8 },
    { timestamp: "2026-11-18", value: 101.9 },
    { timestamp: "2026-11-19", value: 101.2 },
    { timestamp: "2026-11-20", value: 102.6 },
  ],
};

const MATRIX = [
  [1, 0.42, 0.71],
  [0.42, 1, 0.63],
  [0.71, 0.63, 1],
];
const SYMBOLS = ["RELIANCE", "TCS", "INFY"];

const meta: Meta = {
  title: "App/Screener/Correlation",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "Presentational correlation surfaces from src/components/screener: CorrelationChart " +
          "(normalised-price lines, ECharts loaded from the local bundle) and CorrelationMatrix " +
          "(the CorrelationHeatmap wrapper that formats cells to two decimals). Both take all " +
          "data as props. CorrelationTab is excluded: it reads the global correlation store, " +
          "useSearchParams and fetches on Calculate/deep-link — see Coverage Notes. Charts are " +
          "fed by the frozen fixture above; loading/empty stories never initialise ECharts.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

export const ChartLoaded: Story = {
  name: "CorrelationChart · loaded",
  parameters: {
    docs: {
      description: {
        story:
          "Three normalised series rebased at 100 with direct end labels (RELIANCE/INFY rising, " +
          "TCS falling). This is the same fixture the matrix story pairs with.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={880}>
        <DemoPanel title="Normalised price chart" detail={SNAPSHOT_LABEL} testId="story-correlation-chart-frame">
          <CorrelationChart normalized={NORMALIZED} symbols={SYMBOLS} />
        </DemoPanel>
      </DemoStack>
    )),
};

export const ChartLoading: Story = {
  name: "CorrelationChart · loading",
  parameters: {
    docs: {
      description: {
        story: "isLoading keeps the 300px plot height and centres the loader over the empty plot.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={880}>
        <DemoPanel title="Normalised price chart · loading" testId="story-correlation-chart-loading-frame">
          <CorrelationChart normalized={{}} symbols={[]} isLoading />
        </DemoPanel>
      </DemoStack>
    )),
};

export const ChartEmpty: Story = {
  name: "CorrelationChart · empty",
  parameters: {
    docs: {
      description: {
        story:
          "No symbols collapses to the 36px band with the pointer-events-none 'No chart data " +
          "available' overlay, so toolbar clicks above it are never swallowed.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={880}>
        <DemoPanel title="Normalised price chart · empty" testId="story-correlation-chart-empty-frame">
          <CorrelationChart normalized={{}} symbols={[]} />
        </DemoPanel>
      </DemoStack>
    )),
};

export const MatrixLoaded: Story = {
  name: "CorrelationMatrix · loaded",
  parameters: {
    docs: {
      description: {
        story:
          "Pairwise correlation grid with two-decimal cells from the wrapper's valueFormatter; " +
          "diagonal reads 1.00.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={880}>
        <DemoPanel title="Correlation matrix" detail={SNAPSHOT_LABEL} testId="story-correlation-matrix-frame">
          <CorrelationMatrix matrix={MATRIX} symbols={SYMBOLS} />
        </DemoPanel>
      </DemoStack>
    )),
};

export const MatrixLoading: Story = {
  name: "CorrelationMatrix · loading",
  parameters: {
    docs: {
      description: { story: "Loading takes priority over the empty read when both would apply." },
    },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={880}>
        <DemoPanel title="Correlation matrix · loading" testId="story-correlation-matrix-loading-frame">
          <CorrelationMatrix matrix={[]} symbols={[]} isLoading />
        </DemoPanel>
      </DemoStack>
    )),
};

export const MatrixEmpty: Story = {
  name: "CorrelationMatrix · empty",
  parameters: {
    docs: {
      description: { story: "No symbols yet: the heatmap's empty read, distinct from loading." },
    },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={880}>
        <DemoPanel title="Correlation matrix · empty" testId="story-correlation-matrix-empty-frame">
          <CorrelationMatrix matrix={[]} symbols={[]} />
        </DemoPanel>
      </DemoStack>
    )),
};
