import type { Meta, StoryObj } from "@storybook/html-vite";
import { Stack, Text } from "@/ui";
import { CorrelationChart } from "@/components/screener/CorrelationChart";
import { CorrelationMatrix } from "@/components/screener/CorrelationMatrix";
import type { CorrelationDataPoint, CorrelationResponse } from "@/api/correlation";
import { solidStory } from "@/stories/solidStory";
import { DemoPanel, DemoStack } from "../app/StoryFrame";

const SNAPSHOT_LABEL = "frozen normalised closes · 2026-11-20 IST · fixture values, no fetch";

/** Chart surfaces sit in the Correlation tab's content region. */
const CHART_WIDTH = 1024;

// Wider 5-session moves than a ±1% drift: the chart axis starts at 0%, so
// ±1% normalised closes would crush all three lines onto the 100% gridline
// (read back from the first screenshot pass).
const NORMALIZED: Record<string, CorrelationDataPoint[]> = {
  RELIANCE: [
    { timestamp: "2026-11-16", value: 100 },
    { timestamp: "2026-11-17", value: 104.2 },
    { timestamp: "2026-11-18", value: 102.4 },
    { timestamp: "2026-11-19", value: 108.1 },
    { timestamp: "2026-11-20", value: 112.3 },
  ],
  TCS: [
    { timestamp: "2026-11-16", value: 100 },
    { timestamp: "2026-11-17", value: 97.1 },
    { timestamp: "2026-11-18", value: 98.8 },
    { timestamp: "2026-11-19", value: 95.9 },
    { timestamp: "2026-11-20", value: 94.4 },
  ],
  INFY: [
    { timestamp: "2026-11-16", value: 100 },
    { timestamp: "2026-11-17", value: 103.8 },
    { timestamp: "2026-11-18", value: 107.9 },
    { timestamp: "2026-11-19", value: 105.2 },
    { timestamp: "2026-11-20", value: 108.6 },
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
          "is the surface that alerts dropped_symbols/warning) — see CoverageNotes. Charts are " +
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
      <DemoStack width={CHART_WIDTH}>
        <DemoPanel title="Normalised price chart" detail={SNAPSHOT_LABEL} meta="3 series · rebased at 100" testId="story-correlation-chart-frame">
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
      <DemoStack width={CHART_WIDTH}>
        <DemoPanel title="Normalised price chart · loading" detail={SNAPSHOT_LABEL} meta="loader over empty plot" testId="story-correlation-chart-loading-frame">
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
      <DemoStack width={CHART_WIDTH}>
        <DemoPanel title="Normalised price chart · empty" detail={SNAPSHOT_LABEL} meta="36px band · overlay is pointer-events-none" testId="story-correlation-chart-empty-frame">
          <Stack gap="sm">
            <CorrelationChart normalized={{}} symbols={[]} />
            <Text size="xs" c="dimmed">
              The whole surface is the 36px band above: no symbols, no plot height, overlay text only.
            </Text>
          </Stack>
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
          "Pairwise correlation grid: fill encodes the coefficient on the −1…1 visualMap and the " +
          "wrapper's valueFormatter formats tooltips to two decimals ('Correlation: 0.71', never a " +
          "percent); diagonal is 1.00. In-cell numeric labels are gated on the mounted cell width " +
          "(≥34px) inside CorrelationHeatmap — in this detached-host canvas they may not paint; " +
          "hover a cell for the formatted value. Underlying typed fixture: pair_counts " +
          "[[5,5,5],[5,5,5],[5,5,5]], method log-returns.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={CHART_WIDTH}>
        <DemoPanel title="Correlation matrix" detail={SNAPSHOT_LABEL} meta="3×3 · coefficients, not percents" testId="story-correlation-matrix-frame">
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
          "(N/A label, subject to the same mounted-width gate as the loaded story), never 0.00. " +
          "The RELIANCE×TCS pair still reads 0.42. pair_counts counts " +
          "overlapping observations (5 per pair here), so it stays populated where the " +
          "coefficient itself is undefined.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={CHART_WIDTH}>
        <DemoPanel title="Correlation matrix · null cells" detail={SNAPSHOT_LABEL} meta="zero-variance FLAT → N/A cells" testId="story-correlation-matrix-null-frame">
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
      <DemoStack width={CHART_WIDTH}>
        <DemoPanel title="Correlation matrix · dropped symbol" detail={SNAPSHOT_LABEL} meta="authoritative 2×2 axis" testId="story-correlation-matrix-dropped-frame">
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
      <DemoStack width={CHART_WIDTH}>
        <DemoPanel title="Correlation matrix · loading" detail={SNAPSHOT_LABEL} testId="story-correlation-matrix-loading-frame">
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
      <DemoStack width={CHART_WIDTH}>
        <DemoPanel title="Correlation matrix · empty" detail={SNAPSHOT_LABEL} testId="story-correlation-matrix-empty-frame">
          <CorrelationMatrix matrix={[]} symbols={[]} />
        </DemoPanel>
      </DemoStack>
    )),
};
