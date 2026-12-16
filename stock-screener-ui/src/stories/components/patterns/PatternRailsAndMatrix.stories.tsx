import type { Meta, StoryObj } from "@storybook/html-vite";
import { createSignal } from "solid-js";
import { Box, Stack, Text } from "@/ui";
import { NearTriggerRail } from "@/components/patterns/NearTriggerRail";
import {
  PatternTfColumnsMatrix,
  type PatternTfColumnsSection,
} from "@/components/patterns/PatternTfColumnsMatrix";
import type {
  PatternHitDTO,
  PatternMatrixHitDTO,
  PatternMatrixRow,
} from "@/types/chartPatterns";
import { solidStory } from "@/stories/solidStory";
import { DemoPanel, DemoStack } from "../app/StoryFrame";

/**
 * Fixture factories mirror PatternTfColumnsMatrix.test.tsx / NearTriggerRail.test.tsx
 * (same defaults and overrides the unit tests pin), with realistic symbols in place
 * of the tests' AAA/BBB placeholders.
 */
function makeMatrixHit(overrides: Partial<PatternHitDTO> = {}): PatternHitDTO {
  return {
    id: 1,
    symbol: "RELIANCE",
    name: "Reliance Industries Ltd.",
    timeframe: "5m",
    pattern_id: "double_bottom",
    pattern_name: "Double Bottom",
    family: "reversal",
    direction: "bullish",
    status: "confirmed",
    quality: "strong",
    confidence: 80,
    start_date: "2026-01-01",
    end_date: "2026-02-01",
    start_price: 100,
    end_price: 110,
    bars_ago: 3,
    volume_confirmed: true,
    trendlines: [],
    notes: "",
    ...overrides,
  };
}

function makeRow(
  symbol: string,
  hits: PatternMatrixHitDTO[],
  name: string | null = `${symbol} Ltd.`,
): PatternMatrixRow {
  return {
    symbol,
    name,
    ltp: 100,
    day_change_pct: 1,
    timeframes: {},
    hits,
    best: hits[0] ?? null,
    hit_count: hits.length,
  };
}

function section(
  timeframe: string,
  rows: PatternMatrixRow[],
  extra: Partial<PatternTfColumnsSection> = {},
): PatternTfColumnsSection {
  return { timeframe, label: timeframe, rows, count: rows.length, loading: false, error: null, ...extra };
}

function makeRailHit(overrides: Partial<PatternHitDTO> = {}): PatternHitDTO {
  return {
    id: 1,
    symbol: "RELIANCE",
    name: null,
    timeframe: "1D",
    pattern_id: "falling_wedge",
    pattern_name: "Falling Wedge",
    family: "reversal",
    direction: "bullish",
    status: "confirmed",
    quality: "strong",
    confidence: 80,
    start_date: "2026-04-26",
    end_date: "2026-09-26",
    start_price: 100,
    end_price: 110,
    bars_ago: 1,
    volume_confirmed: true,
    trendlines: [],
    notes: "",
    ...overrides,
  };
}

const FIXTURE_LABEL =
  "frozen sections/hits mirroring PatternTfColumnsMatrix.test.tsx + NearTriggerRail.test.tsx · callbacks echo below";

/** Registry order as passed in the app; the matrix displays it reversed (1M first). */
function loadedSections(): PatternTfColumnsSection[] {
  const reliance5m = makeMatrixHit({ id: 11, symbol: "RELIANCE", timeframe: "5m", pattern_name: "Double Bottom", bars_ago: 1 });
  const reliance5mBear = makeMatrixHit({
    id: 12,
    symbol: "RELIANCE",
    timeframe: "5m",
    pattern_id: "falling_wedge",
    pattern_name: "Falling Wedge",
    direction: "bearish",
    status: "forming",
    bars_ago: 4,
  });
  const tcs5m = makeMatrixHit({
    id: 13,
    symbol: "TCS",
    name: "Tata Consultancy Services Ltd.",
    timeframe: "5m",
    pattern_id: "consolidation",
    pattern_name: "Consolidation",
    direction: "neutral",
    confidence: 64,
    bars_ago: 5,
  });
  const infy5m = makeMatrixHit({
    id: 14,
    symbol: "INFY",
    name: "Infosys Ltd.",
    timeframe: "5m",
    pattern_id: "rising_wedge",
    pattern_name: "Rising Wedge",
    direction: "bearish",
    bars_ago: 30,
  });
  const powergrid1m = makeMatrixHit({
    id: 15,
    symbol: "POWERGRID",
    name: "Power Grid Corp. Ltd.",
    timeframe: "1m",
    pattern_id: "rounding_bottom",
    pattern_name: "Rounding Bottom",
    confidence: 58,
    bars_ago: 2,
  });
  const reliance1d = makeMatrixHit({
    id: 21,
    symbol: "RELIANCE",
    timeframe: "1D",
    pattern_id: "cup_and_handle",
    pattern_name: "Cup and Handle",
    bars_ago: 2,
  });
  const tcs1d = makeMatrixHit({
    id: 22,
    symbol: "TCS",
    name: "Tata Consultancy Services Ltd.",
    timeframe: "1D",
    pattern_id: "head_shoulders",
    pattern_name: "Head and Shoulders",
    direction: "bearish",
    status: "forming",
    confidence: 55,
    bars_ago: 6,
  });
  const reliance1w = makeMatrixHit({
    id: 31,
    symbol: "RELIANCE",
    timeframe: "1W",
    pattern_id: "ascending_triangle",
    pattern_name: "Ascending Triangle",
    bars_ago: 1,
  });
  const sbin1mth = makeMatrixHit({
    id: 41,
    symbol: "SBIN",
    name: "State Bank of India",
    timeframe: "1M",
    pattern_id: "bull_flag",
    pattern_name: "Bull Flag",
    quality: "textbook",
    confidence: 84,
    bars_ago: 1,
  });
  return [
    section("1m", [makeRow("POWERGRID", [powergrid1m], "Power Grid Corp. Ltd.")]),
    section("5m", [
      makeRow("RELIANCE", [reliance5m, reliance5mBear]),
      makeRow("TCS", [tcs5m], "Tata Consultancy Services Ltd."),
      makeRow("INFY", [infy5m], "Infosys Ltd."),
    ]),
    section("15m", []),
    section("1D", [
      makeRow("RELIANCE", [reliance1d]),
      makeRow("TCS", [tcs1d], "Tata Consultancy Services Ltd."),
    ]),
    section("1W", [makeRow("RELIANCE", [reliance1w])]),
    section("1M", [makeRow("SBIN", [sbin1mth], "State Bank of India")]),
  ];
}

const hitLabel = (hit: { symbol: string; pattern_name: string; timeframe: string; id: number }) =>
  `${hit.symbol} · ${hit.pattern_name} (${hit.timeframe}, #${hit.id})`;

/** Fill-height frame: the matrix is a flex-1 scroller, so the panel needs a bound height. */
function MatrixFrame(props: { height: number; children: import("solid-js").JSX.Element }) {
  return (
    <Box style={{ height: `${props.height}px`, "min-height": 0, display: "flex", "flex-direction": "column" }}>
      {props.children}
    </Box>
  );
}

/**
 * Deliberate-width scroll frame for the near-trigger rail, matching its real
 * PatternsPage slot (full page column, rail chips scroll sideways inside it):
 * the frame owns the horizontal scrollport and min-width:0 keeps the ancestor
 * chain shrinkable, so a 12-chip rail never widens the page.
 */
function RailFrame(props: { children: import("solid-js").JSX.Element }) {
  return (
    <Box
      style={{
        width: "100%",
        "max-width": "100%",
        "min-width": 0,
        "overflow-x": "auto",
      }}
    >
      {props.children}
    </Box>
  );
}

const meta: Meta = {
  title: "App/Patterns/Rails & Matrix",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "PatternTfColumnsMatrix (src/components/patterns/PatternTfColumnsMatrix.tsx) — one union matrix: " +
          "rows are every symbol across the per-timeframe sections, columns are the timeframes in reverse " +
          "registry order (1M first, 1m last) with a Daily | Intraday divider, and each cell stacks that " +
          "symbol's pattern chips (max 4 + a naming overflow). Plus NearTriggerRail " +
          "(src/components/patterns/NearTriggerRail.tsx) — the confirmed/armed hits within ±2% of trigger, " +
          "sorted by absolute distance, capped at 12 chips. Both are pure props surfaces; selection and " +
          "retry callbacks echo into readouts so the specimens stay interactive without a store.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

export const MatrixLoaded: Story = {
  name: "PatternTfColumnsMatrix · loaded",
  parameters: {
    docs: {
      description: {
        story:
          "Six sections in registry order (1m…1M) display reversed; union rows lead with the higher-timeframe " +
          "symbols. RELIANCE stacks two chips in its 5m cell, TCS is the active row, the empty 15m column is " +
          "hidden behind the Show-empty-TFs toggle, and the Daily | Intraday divider lands on 5m. Freshness " +
          "dots ride every chip (fresh/recent/stale). Clicking a chip echoes the hit with its column timeframe.",
      },
    },
  },
  render: () =>
    solidStory(() => {
      const [selected, setSelected] = createSignal("nothing selected yet");
      return (
        <DemoStack width={1180}>
          <DemoPanel title="Pattern TF-columns matrix" detail={FIXTURE_LABEL} meta="15m empty-hidden · TCS active row" testId="story-tf-matrix-loaded-frame">
            <Stack gap="sm">
              <Text size="xs" c="secondary" aria-live="polite">{`Selected: ${selected()}`}</Text>
              <MatrixFrame height={560}>
                <PatternTfColumnsMatrix
                  sections={loadedSections()}
                  activeSymbol="TCS"
                  onSelect={(hit) => setSelected(hitLabel(hit))}
                />
              </MatrixFrame>
            </Stack>
          </DemoPanel>
        </DemoStack>
      );
    }),
};

export const MatrixLoading: Story = {
  name: "PatternTfColumnsMatrix · loading",
  parameters: {
    docs: {
      description: {
        story:
          "Top: every section still loading with no rows — the chart skeleton owns the surface. Below: a " +
          "loading-but-empty 15m section stays visible beside loaded sections with an ellipsis header and " +
          "loading cells (never the settled empty dot), while populated columns render normally.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={1180}>
        <DemoPanel title="Matrix · all sections loading" detail={FIXTURE_LABEL} meta="skeleton, no table" testId="story-tf-matrix-loading-frame">
          <MatrixFrame height={260}>
            <PatternTfColumnsMatrix
              sections={[section("5m", [], { loading: true }), section("1D", [], { loading: true })]}
              onSelect={() => undefined}
            />
          </MatrixFrame>
        </DemoPanel>
        <DemoPanel title="Matrix · one loading column beside loaded sections" detail={FIXTURE_LABEL} meta="15m · … header + loading cells" testId="story-tf-matrix-loading-column-frame">
          <MatrixFrame height={360}>
            <PatternTfColumnsMatrix
              sections={[
                section("15m", [], { loading: true }),
                section("5m", [makeRow("RELIANCE", [makeMatrixHit({ id: 51 })])]),
                section("1D", [
                  makeRow("RELIANCE", [makeMatrixHit({ id: 52, timeframe: "1D", pattern_id: "cup_and_handle", pattern_name: "Cup and Handle" })]),
                  makeRow("TCS", [makeMatrixHit({ id: 53, symbol: "TCS", name: "Tata Consultancy Services Ltd.", timeframe: "1D" })], "Tata Consultancy Services Ltd."),
                ]),
              ]}
              onSelect={() => undefined}
            />
          </MatrixFrame>
        </DemoPanel>
      </DemoStack>
    )),
};

export const MatrixEmpty: Story = {
  name: "PatternTfColumnsMatrix · empty",
  parameters: {
    docs: {
      description: {
        story:
          "Loaded sections with zero hits render the shared empty copy, not a blank matrix. The restrictive-" +
          "filters variant names the cause and offers the working Clear-all recovery (no duplicate Scan CTA).",
      },
    },
  },
  render: () =>
    solidStory(() => {
      const [cleared, setCleared] = createSignal("clear-all not clicked yet");
      return (
        <DemoStack width={1180}>
          <DemoPanel title="Matrix · empty" detail={FIXTURE_LABEL} meta="bare empty copy" testId="story-tf-matrix-empty-frame">
            <PatternTfColumnsMatrix
              sections={[section("5m", []), section("1D", [])]}
              onSelect={() => undefined}
            />
          </DemoPanel>
          <DemoPanel title="Matrix · restrictive empty" detail={FIXTURE_LABEL} meta="cause subcopy + Clear all" testId="story-tf-matrix-restrictive-frame">
            <Stack gap="sm">
              <Text size="xs" c="secondary" aria-live="polite">{cleared()}</Text>
              <PatternTfColumnsMatrix
                sections={[section("5m", []), section("1D", [])]}
                restrictiveEmpty
                onClearAllFilters={() => setCleared("clear-all clicked")}
                onSelect={() => undefined}
              />
            </Stack>
          </DemoPanel>
        </DemoStack>
      );
    }),
};

export const MatrixErrorColumn: Story = {
  name: "PatternTfColumnsMatrix · error column",
  parameters: {
    docs: {
      description: {
        story:
          "One failed timeframe (5m) keeps its column visible with dash cells and a failed header title, an " +
          "error strip with per-section Retry, and the bulk Retry-failed button; the healthy 1D chip still " +
          "selects. Retries echo into the readout.",
      },
    },
  },
  render: () =>
    solidStory(() => {
      const [log, setLog] = createSignal("no retry or selection yet");
      return (
        <DemoStack width={1180}>
          <DemoPanel title="Matrix · one errored column" detail={FIXTURE_LABEL} meta="5m failed · 1D healthy" testId="story-tf-matrix-error-frame">
            <Stack gap="sm">
              <Text size="xs" c="secondary" aria-live="polite">{log()}</Text>
              <MatrixFrame height={420}>
                <PatternTfColumnsMatrix
                  sections={[
                    section("5m", [], { error: "5m boom" }),
                    section("1D", [makeRow("RELIANCE", [makeMatrixHit({ id: 61, timeframe: "1D", pattern_id: "cup_and_handle", pattern_name: "Cup and Handle" })])]),
                  ]}
                  onSelect={(hit) => setLog(`selected ${hitLabel(hit)}`)}
                  onRetrySection={(tf) => setLog(`retry section ${tf}`)}
                />
              </MatrixFrame>
            </Stack>
          </DemoPanel>
        </DemoStack>
      );
    }),
};

export const MatrixAllFailed: Story = {
  name: "PatternTfColumnsMatrix · all sections failed",
  parameters: {
    docs: {
      description: {
        story:
          "Every section errored: no table renders — the legend, one labelled error row per timeframe and the " +
          "bulk Retry-failed-timeframes button own the surface (and no empty-TF toggle, since nothing is hidden).",
      },
    },
  },
  render: () =>
    solidStory(() => {
      const [log, setLog] = createSignal("no retry yet");
      return (
        <DemoStack width={1180}>
          <DemoPanel title="Matrix · all sections failed" detail={FIXTURE_LABEL} meta="errors only, bulk retry (2)" testId="story-tf-matrix-all-failed-frame">
            <Stack gap="sm">
              <Text size="xs" c="secondary" aria-live="polite">{log()}</Text>
              <MatrixFrame height={300}>
                <PatternTfColumnsMatrix
                  sections={[
                    section("5m", [], { error: "boom5" }),
                    section("1D", [], { error: "boom1d" }),
                  ]}
                  onSelect={() => undefined}
                  onRetrySection={(tf) => setLog((current) => `${current} · retry ${tf}`)}
                />
              </MatrixFrame>
            </Stack>
          </DemoPanel>
        </DemoStack>
      );
    }),
};

const RAIL_HITS: PatternHitDTO[] = [
  makeRailHit({ id: 1, symbol: "POWERGRID", name: "Power Grid Corp.", pct_to_trigger: -4.5 }),
  makeRailHit({ id: 2, symbol: "TCS", name: "Tata Consultancy Services", pattern_id: "consolidation", pattern_name: "Consolidation", pct_to_trigger: -1.8 }),
  makeRailHit({ id: 3, symbol: "NTPC", name: "NTPC Ltd.", status: "forming", pct_to_trigger: -0.2 }),
  makeRailHit({ id: 4, symbol: "SBIN", name: "State Bank of India", direction: "bearish", pattern_id: "rising_wedge", pattern_name: "Rising Wedge", pct_to_trigger: -1.2 }),
  makeRailHit({ id: 5, symbol: "RELIANCE", name: "Reliance Industries", timeframe: "5m", pct_to_trigger: 0.4 }),
  makeRailHit({ id: 6, symbol: "INFY", name: "Infosys", pattern_id: "ascending_triangle", pattern_name: "Ascending Triangle", pct_to_trigger: -2.0 }),
  makeRailHit({ id: 7, symbol: "ITC", name: "ITC Ltd.", pct_to_trigger: -2.01 }),
];

const OVERFLOW_HITS: PatternHitDTO[] = Array.from({ length: 15 }, (_, i) =>
  makeRailHit({
    id: i + 1,
    symbol: `S${String(i + 1).padStart(2, "0")}`,
    pattern_name: "Ascending Channel",
    pct_to_trigger: -0.1 * (i + 1),
  }),
);

export const NearTriggerRailLoaded: Story = {
  name: "NearTriggerRail · loaded",
  parameters: {
    docs: {
      description: {
        story:
          "Qualifying hits only (confirmed, armed when display_status is present, |distance| ≤ 2%), sorted by " +
          "absolute distance: RELIANCE +0.4% (strong, green) leads, then SBIN −1.2%, TCS −1.8%, INFY −2.0%. " +
          "The far (−4.5%), forming and −2.01% hits are excluded. The second panel pins the 12-chip cap: " +
          "15 qualifying hits show 12 chips plus “+3 more”. Both rails sit in a deliberate-width scroll " +
          "frame (the PatternsPage column): chips scroll sideways inside the frame, never widening the page. " +
          "Clicking a chip echoes the exact hit.",
      },
    },
  },
  render: () =>
    solidStory(() => {
      const [selected, setSelected] = createSignal("nothing selected yet");
      return (
        <DemoStack width={1180}>
          <DemoPanel title="Near-trigger rail" detail={FIXTURE_LABEL} meta="4 qualifying · far/forming excluded" testId="story-near-trigger-frame">
            <Stack gap="sm" className="min-w-0">
              <Text size="xs" c="secondary" aria-live="polite">{`Selected: ${selected()}`}</Text>
              <RailFrame>
                <NearTriggerRail hits={RAIL_HITS} onSelect={(hit) => setSelected(hitLabel(hit))} />
              </RailFrame>
            </Stack>
          </DemoPanel>
          <DemoPanel title="Near-trigger rail · overflow cap" detail={FIXTURE_LABEL} meta="15 qualifying · 12 chips + +3 more" testId="story-near-trigger-overflow-frame">
            <RailFrame>
              <NearTriggerRail hits={OVERFLOW_HITS} onSelect={(hit) => setSelected(hitLabel(hit))} />
            </RailFrame>
          </DemoPanel>
        </DemoStack>
      );
    }),
};

export const NearTriggerRailHidden: Story = {
  name: "NearTriggerRail · hidden (no qualifying hits)",
  parameters: {
    docs: {
      description: {
        story:
          "No hit qualifies (too far, still forming, or no trigger distance at all): the rail renders nothing " +
          "at all — the caption under this panel is story chrome marking the empty slot, the component itself " +
          "paints no surface.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={1180}>
        <DemoPanel title="Near-trigger rail · hidden" detail={FIXTURE_LABEL} meta="renders nothing by design" testId="story-near-trigger-hidden-frame">
          <Stack gap="sm">
            <NearTriggerRail
              hits={[
                makeRailHit({ id: 1, symbol: "POWERGRID", pct_to_trigger: -5 }),
                makeRailHit({ id: 2, symbol: "NTPC", status: "forming", pct_to_trigger: -0.5 }),
                makeRailHit({ id: 3, symbol: "ITC" }),
              ]}
              onSelect={() => undefined}
            />
            <Text size="xs" c="dimmed">
              Nothing qualifying — the rail above renders nothing (empty slot by design).
            </Text>
          </Stack>
        </DemoPanel>
      </DemoStack>
    )),
};
