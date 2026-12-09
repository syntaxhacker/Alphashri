import type { Meta, StoryObj } from "@storybook/html-vite";
import { Stack, Text } from "@/ui";
import { CorrelationChart } from "@/components/screener/CorrelationChart";
import { CorrelationMatrix } from "@/components/screener/CorrelationMatrix";
import type { CorrelationDataPoint, CorrelationResponse } from "@/api/correlation";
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

// Typed fixtures mirror the CorrelationResponse contract: `symbols` is the
// authoritative axis for matrix/normalised (a dropped requested symbol must
// not shift labels), matrix cells are coefficients or null, and pair_counts
// counts overlapping observations per pair. The staged components only take
// the matrix/symbols/normalised slices, so the rest is surfaced as annotations.
const LOADED_RESPONSE: CorrelationResponse = {
  symbols: ["RELIANCE", "TCS", "INFY"],
  dropped_symbols: [],
  matrix: [
    [1, 0.42, 0.71],
    [0.42, 1, 0.63],
    [0.71, 0.63, 1],
  ],
  pair_counts: [
    [5, 5, 5],
    [5, 5, 5],
    [5, 5, 5],
  ],
  method: "log-returns",
  cached: false,
  warning: null,
  normalized: NORMALIZED,
  meta: { start_date: "2026-11-16", end_date: "2026-11-20", data_points: 5, timeframe: "daily" },
};

// FLAT never moves, so its log-returns have zero variance: every FLAT pair
// (including FLAT×FLAT) is a null cell, never 0.
const CONSTANT_RESPONSE: CorrelationResponse = {
  symbols: ["RELIANCE", "TCS", "FLAT"],
  dropped_symbols: [],
  matrix: [
    [1, 0.42, null],
    [0.42, 1, null],
    [null, null, null],
  ],
  pair_counts: LOADED_RESPONSE.pair_counts,
  method: "log-returns",
  cached: false,
  warning: null,
  normalized: {
    RELIANCE: NORMALIZED.RELIANCE,
    TCS: NORMALIZED.TCS,
    FLAT: [
      { timestamp: "2026-11-16", value: 100 },
      { timestamp: "2026-11-17", value: 100 },
      { timestamp: "2026-11-18", value: 100 },
      { timestamp: "2026-11-19", value: 100 },
      { timestamp: "2026-11-20", value: 100 },
    ],
  },
  meta: LOADED_RESPONSE.meta,
};

// Requested 3, valid 2: TCS is dropped, so the 2×2 axis is RELIANCE/INFY and
// the surviving RELIANCE×INFY coefficient (0.71) keeps its own pair, unshifted.
const DROPPED_REQUESTED = ["RELIANCE", "TCS", "INFY"];
const DROPPED_RESPONSE: CorrelationResponse = {
  symbols: ["RELIANCE", "INFY"],
  dropped_symbols: ["TCS"],
  matrix: [
    [1, 0.71],
    [0.71, 1],
  ],
  pair_counts: [
    [5, 5],
    [5, 5],
  ],
  method: "log-returns",
  cached: false,
  warning: "TCS dropped: insufficient overlapping data",
  normalized: {
    RELIANCE: NORMALIZED.RELIANCE,
    INFY: NORMALIZED.INFY,
  },
  meta: LOADED_RESPONSE.meta,
};

const MATRIX = LOADED_RESPONSE.matrix;
const SYMBOLS = LOADED_RESPONSE.symbols;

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
          "data as props ({normalized, symbols, isLoading?} / {matrix, symbols, isLoading?}, " +
          "matrix cells number|null). Fixtures are typed CorrelationResponse objects mirroring " +
          "the backend contract — symbols is the authoritative axis, dropped_symbols/pair_counts/" +
          "method:'log-returns'/cached/warning/meta travel with it: null cells (undefined " +
          "coefficient, e.g. a constant series) render as transparent cells labelled N/A and the " +
          "tooltip shows the coefficient, never a percent. CorrelationTab is excluded: it reads " +
          "the global correlation store, useSearchParams and fetches on Calculate/deep-link (it " +
          "is the surface that alerts dropped_symbols/warning) — see Coverage Notes. Charts are " +
          "fed by the frozen fixtures above; loading/empty stories never initialise ECharts.",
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
          "Pairwise correlation grid with two-decimal coefficient cells from the wrapper's " +
          "valueFormatter (tooltip: 'Correlation: 0.71', never a percent); diagonal reads 1.00. " +
          "Underlying typed fixture: pair_counts [[5,5,5],[5,5,5],[5,5,5]], method log-returns.",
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

export const MatrixNullCells: Story = {
  name: "CorrelationMatrix · null cells (constant series)",
  parameters: {
    docs: {
      description: {
        story:
          "FLAT is constant at 100 on every session, so its log-returns have zero variance and " +
          "every FLAT pair — including FLAT×FLAT — is a null coefficient: a transparent cell " +
          "labelled N/A, never 0.00. The RELIANCE×TCS pair still reads 0.42. pair_counts counts " +
          "overlapping observations (5 per pair here), so it stays populated where the " +
          "coefficient itself is undefined.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={880}>
        <DemoPanel title="Correlation matrix · null cells" detail={SNAPSHOT_LABEL} testId="story-correlation-matrix-null-frame">
          <Stack gap="sm">
            <CorrelationMatrix matrix={CONSTANT_RESPONSE.matrix} symbols={CONSTANT_RESPONSE.symbols} />
            <Text size="xs" c="dimmed">
              FLAT constant at 100 → zero-variance log-returns → every FLAT pair is null (transparent cell, N/A label, tooltip
              "Correlation: N/A"). pair_counts {JSON.stringify(CONSTANT_RESPONSE.pair_counts)} counts overlapping observations ·
              method: {CONSTANT_RESPONSE.method}
            </Text>
          </Stack>
        </DemoPanel>
      </DemoStack>
    )),
};

export const MatrixDroppedSymbol: Story = {
  name: "CorrelationMatrix · dropped symbol (requested 3, valid 2)",
  parameters: {
    docs: {
      description: {
        story:
          "Requested RELIANCE/TCS/INFY, but the response axis is the authoritative RELIANCE/INFY " +
          "2×2 (dropped_symbols: [TCS]) — labels never shift onto the wrong pair, so RELIANCE×INFY " +
          "still reads 0.71. The dropped_symbols/warning alerts themselves are CorrelationTab/" +
          "store surfaces (excluded here); this story stages only the resulting matrix axis.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={880}>
        <DemoPanel title="Correlation matrix · dropped symbol" detail={SNAPSHOT_LABEL} testId="story-correlation-matrix-dropped-frame">
          <Stack gap="sm">
            <CorrelationMatrix matrix={DROPPED_RESPONSE.matrix} symbols={DROPPED_RESPONSE.symbols} />
            <Text size="xs" c="dimmed">
              Requested {DROPPED_REQUESTED.join(", ")} → response symbols {DROPPED_RESPONSE.symbols.join(", ")} (authoritative
              axis) · dropped_symbols: {DROPPED_RESPONSE.dropped_symbols.join(", ")} · warning: {DROPPED_RESPONSE.warning ?? ""} ·
              pair_counts {JSON.stringify(DROPPED_RESPONSE.pair_counts)} · method: {DROPPED_RESPONSE.method}
            </Text>
          </Stack>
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
