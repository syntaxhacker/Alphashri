import type { Meta, StoryObj } from "@storybook/html-vite";
import { createSignal } from "solid-js";
import { Box, Button, Group, Stack, Text } from "@/ui";
import { ChartDockOutlet } from "@/components/common/ChartDockOutlet";
import { ChartErrorBoundary } from "@/components/common/ChartErrorBoundary";
import { PatternChartBody } from "@/components/patterns/PatternChartBody";
import { PatternChartLegend } from "@/components/patterns/PatternChartLegend";
import { PatternChartToolbar } from "@/components/patterns/PatternChartToolbar";
import { PatternFullscreenView } from "@/components/patterns/PatternFullscreenView";
import { PatternTradingViewChart } from "@/components/patterns/PatternTradingViewChart";
import { KeyPointLegend } from "@/components/patterns/KeyPointLegend";
import { PivotList } from "@/components/patterns/PatternPivotList";
import { SRZoneSummary } from "@/components/patterns/SRZoneSummary";
import { buildPatternTVData } from "@/components/patterns/patternTVData";
import * as palette from "@/ui/palette";
import { solidStory } from "@/stories/solidStory";
import { DemoPanel, DemoStack, Specimen } from "../app/StoryFrame";
import {
  HIT_HEAD_SHOULDERS,
  HIT_IRCON,
  STORY_CANDLES,
  STORY_HITS,
  STORY_INDICATORS,
  STORY_SR_ZONES,
  STORY_TIMEFRAMES,
  STORY_TV_ZONES,
} from "./fixtures";

const FIXTURE_LABEL = "frozen IRCON daily candles · 80 bars · no network";
/**
 * `symbol=""` + `levelBook={null}` are deliberate: both stop the body/fullscreen
 * view from fetching the implied-move and LevelBook endpoints, so the story
 * renders purely from the frozen props below, exactly as the tests inject them.
 */
const NO_FETCH = { levelBook: null, symbol: "" } as const;

const meta: Meta = {
  title: "Patterns/Chart Body and Toolbar",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "Chart/dock workflow surfaces: PatternChartBody, PatternChartToolbar, PatternFullscreenView " +
          "(docked and modal), the direct PatternTradingViewChart, ChartErrorBoundary, ChartDockOutlet " +
          "against the inert default dock context, and the chart detail legends (PatternChartLegend, " +
          "KeyPointLegend, SRZoneSummary, PivotList). Excluded here: SymbolDockProvider — it needs a " +
          "Router, the symbol-chart hook and lazy dock panels, and its test mocks all three; " +
          "PreviewChartProvider — a context-only provider whose visible outputs (HoverPreview / " +
          "ExpandedPanel) already have their own stories under App/Components/ChartPreviews.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

const ChartFrame = (props: { height: number; children: import("solid-js").JSX.Element }) => (
  <Box
    style={{
      height: `${props.height}px`,
      display: "flex",
      "flex-direction": "column",
      "min-height": 0,
      border: "1px solid var(--color-fin-border)",
      "border-radius": "4px",
      overflow: "hidden",
      "background-color": "var(--color-fin-surface)",
    }}
  >
    {props.children}
  </Box>
);

export const ToolbarControls: Story = {
  render: () =>
    solidStory(() => {
      const [timeframe, setTimeframe] = createSignal("1D");
      const [asOf, setAsOf] = createSignal<string | null>("2026-09-26T10:00");
      const [fromDate, setFromDate] = createSignal<string | null>("2026-09-01T09:15");
      return (
        <DemoStack>
          <DemoPanel title="Pattern chart toolbar" detail={FIXTURE_LABEL} meta="timeframe + as-of replay" testId="story-pattern-toolbar-frame">
            <Stack gap="sm">
              <Specimen label="Full controls" detail="Timeframe and as-of inputs are live signals; the readout echoes every change.">
                <PatternChartToolbar
                  title="IRCON · Falling Wedge"
                  timeframe={timeframe()}
                  timeframes={STORY_TIMEFRAMES}
                  onTimeframeChange={setTimeframe}
                  asOf={asOf()}
                  fromDate={fromDate()}
                  onAsOfChange={(nextAsOf, nextFrom) => {
                    setAsOf(nextAsOf);
                    setFromDate(nextFrom);
                  }}
                />
                <Text size="xs" c="dimmed" aria-live="polite">
                  {`timeframe=${timeframe()} · from=${fromDate() ?? "null"} · asOf=${asOf() ?? "null"}`}
                </Text>
              </Specimen>
              <Specimen label="Title only, loading" detail="Optional controls absent; the spinner owns the trailing slot.">
                <PatternChartToolbar title="RELIANCE · Bull Flag" loading />
              </Specimen>
            </Stack>
          </DemoPanel>
        </DemoStack>
      );
    }),
};

export const ChartBodyLoaded: Story = {
  render: () =>
    solidStory(() => (
      <DemoStack>
        <DemoPanel title="Pattern chart body · loaded" detail={FIXTURE_LABEL} meta="hit + candles + indicators + zones" testId="story-chart-body-loaded-frame">
          <ChartErrorBoundary label="Pattern chart">
            <ChartFrame height={520}>
              <PatternChartBody
                hit={HIT_IRCON}
                candles={STORY_CANDLES}
                hits={STORY_HITS}
                timeframe="1D"
                indicators={STORY_INDICATORS}
                srZones={STORY_SR_ZONES}
                fill
                {...NO_FETCH}
              />
            </ChartFrame>
          </ChartErrorBoundary>
        </DemoPanel>
      </DemoStack>
    )),
};

export const ChartBodyEmptyAndError: Story = {
  render: () =>
    solidStory(() => (
      <DemoStack>
        <DemoPanel title="Pattern chart body · empty and chart error" detail={FIXTURE_LABEL} meta="no candles, with and without a failure code" testId="story-chart-body-empty-frame">
          <Stack gap="md">
            <Specimen label="No chart data">
              <ChartFrame height={300}>
                <PatternChartBody hit={null} candles={[]} fill {...NO_FETCH} />
              </ChartFrame>
            </Specimen>
            <Specimen label="Chart endpoint failure code under the empty state">
              <ChartFrame height={300}>
                <PatternChartBody
                  hit={null}
                  candles={[]}
                  fill
                  chartError="no_data"
                  chartNote="The chart endpoint returned no bars for this symbol."
                  {...NO_FETCH}
                />
              </ChartFrame>
            </Specimen>
          </Stack>
        </DemoPanel>
      </DemoStack>
    )),
};

export const ChartBodyLoading: Story = {
  render: () =>
    solidStory(() => (
      <DemoStack>
        <DemoPanel title="Pattern chart body · loading" detail={FIXTURE_LABEL} meta="candles painted, detection still pending" testId="story-chart-body-loading-frame">
          <ChartFrame height={420}>
            <PatternChartBody
              hit={null}
              candles={STORY_CANDLES}
              fill
              docked
              patternsLoading
              {...NO_FETCH}
            />
          </ChartFrame>
        </DemoPanel>
      </DemoStack>
    )),
};

export const FullscreenDocked: Story = {
  render: () =>
    solidStory(() => {
      const [index, setIndex] = createSignal(0);
      const hit = () => STORY_HITS[index()]!;
      return (
        <DemoStack>
          <DemoPanel title="Pattern fullscreen view · docked" detail={FIXTURE_LABEL} meta="right-rail panel, prev/next stepper" testId="story-fullscreen-docked-frame">
            <ChartFrame height={560}>
              <PatternFullscreenView
                opened
                docked
                onClose={() => setIndex(0)}
                hit={hit()}
                hits={STORY_HITS}
                candles={STORY_CANDLES}
                timeframe="1D"
                timeframes={STORY_TIMEFRAMES}
                indicators={STORY_INDICATORS}
                srZones={STORY_SR_ZONES}
                positionLabel={`${index() + 1} / ${STORY_HITS.length}`}
                onPrev={() => setIndex((i) => Math.max(0, i - 1))}
                onNext={() => setIndex((i) => Math.min(STORY_HITS.length - 1, i + 1))}
                onSelectHit={(next) => {
                  const found = STORY_HITS.findIndex((h) => h.id === next.id);
                  if (found >= 0) setIndex(found);
                }}
                {...NO_FETCH}
              />
            </ChartFrame>
          </DemoPanel>
        </DemoStack>
      );
    }),
};

export const FullscreenModal: Story = {
  render: () =>
    solidStory(() => {
      const [opened, setOpened] = createSignal(true);
      return (
        <DemoStack>
          <DemoPanel title="Pattern fullscreen view · modal" detail={FIXTURE_LABEL} meta="full-screen modal over the canvas" testId="story-fullscreen-modal-frame">
            <Group gap="sm" align="center">
              <Button size="sm" onClick={() => setOpened(true)}>Reopen pattern chart</Button>
              <Text size="xs" c="dimmed">Close the modal (or press Escape) to return here.</Text>
            </Group>
            <PatternFullscreenView
              opened={opened()}
              onClose={() => setOpened(false)}
              hit={HIT_IRCON}
              hits={STORY_HITS}
              candles={STORY_CANDLES}
              timeframe="1D"
              timeframes={STORY_TIMEFRAMES}
              indicators={STORY_INDICATORS}
              srZones={STORY_SR_ZONES}
              {...NO_FETCH}
            />
          </DemoPanel>
        </DemoStack>
      );
    }),
};

/** Direct canvas fixture: same candles/hit the body tests inject, real lightweight-charts in the browser. */
export const TradingViewChartDirect: Story = {
  render: () =>
    solidStory(() => (
      <DemoStack>
        <DemoPanel title="Pattern trading-view chart · direct" detail={FIXTURE_LABEL} meta="lightweight-charts canvas, fixed height" testId="story-tv-chart-frame">
          <ChartErrorBoundary label="Pattern chart">
            <PatternTradingViewChart
              hit={HIT_IRCON}
              candles={STORY_CANDLES}
              indicators={STORY_INDICATORS}
              srZones={STORY_SR_ZONES}
              timeframe="1D"
              height={340}
            />
          </ChartErrorBoundary>
        </DemoPanel>
      </DemoStack>
    )),
};

const Bomb = () => {
  throw new Error("story fixture: deliberate chart render failure");
};

export const ErrorBoundaryAndDockOutlet: Story = {
  render: () =>
    solidStory(() => (
      <DemoStack>
        <DemoPanel title="Chart error boundary and dock outlet" detail={FIXTURE_LABEL} meta="fallback contains the failure to the chart box" testId="story-chart-boundary-frame">
          <Stack gap="md">
            <Specimen label="ChartErrorBoundary fallback" detail="A throwing chart renders the local unavailable state instead of blanking the page.">
              <ChartErrorBoundary label="Price × gamma chart">
                <Bomb />
              </ChartErrorBoundary>
            </Specimen>
            <Specimen label="ChartDockOutlet (inert default context)" detail="Without SymbolDockProvider the outlet is an empty slot; the provider itself is excluded (see page notes).">
              <Box
                style={{
                  height: "96px",
                  border: "1px dashed var(--color-fin-border)",
                  "border-radius": "4px",
                  display: "flex",
                  "align-items": "center",
                  "justify-content": "center",
                }}
              >
                <ChartDockOutlet />
              </Box>
            </Specimen>
          </Stack>
        </DemoPanel>
      </DemoStack>
    )),
};

export const ChartLegends: Story = {
  render: () =>
    solidStory(() => {
      const { lines } = buildPatternTVData({ candles: STORY_CANDLES, hit: HIT_IRCON });
      const [hidden, setHidden] = createSignal<ReadonlySet<string>>(new Set());
      const toggle = (name: string) =>
        setHidden((prev) => {
          const next = new Set(prev);
          if (next.has(name)) next.delete(name);
          else next.add(name);
          return next;
        });
      return (
        <DemoStack>
          <DemoPanel title="Chart legends and detail lists" detail={FIXTURE_LABEL} meta="legend toggles, key points, S/R summary, pivots" testId="story-chart-legends-frame">
            <Stack gap="md">
              <Specimen label="PatternChartLegend" detail="Lines from buildPatternTVData plus level/marker entries; click toggles visibility.">
                <PatternChartLegend
                  lines={lines}
                  levels={[
                    { name: "Breakout", color: palette.SCALE_BLUE[5]! },
                    { name: "Target", color: palette.POSITIVE },
                    { name: "Stop", color: palette.NEGATIVE },
                  ]}
                  markers={[{ name: "Pivots", color: palette.NEUTRAL }]}
                  hidden={hidden()}
                  onToggle={toggle}
                />
                <Text size="xs" c="dimmed" aria-live="polite">
                  {hidden().size ? `hidden: ${[...hidden()].join(", ")}` : "nothing hidden"}
                </Text>
              </Specimen>
              <Specimen label="KeyPointLegend · head and shoulders" detail="LS / H / RS / N1 labels explained under the chart.">
                <KeyPointLegend hit={HIT_HEAD_SHOULDERS} />
              </Specimen>
              <Specimen label="SRZoneSummary · visible disclosure" detail="The default hidden (sr-only) form carries the same list for assistive tech.">
                <SRZoneSummary zones={STORY_TV_ZONES} visible testId="story-sr-levels" />
              </Specimen>
              <Specimen label="PivotList" detail="Collapsed audit list of swing pivots; toggle expands each dated pivot.">
                <PivotList pivots={HIT_IRCON.pivots} />
              </Specimen>
              <Specimen label="PivotList with no pivots" detail="Renders nothing for older persisted rows.">
                <Group gap="sm" align="center">
                  <PivotList pivots={[]} />
                  <Text size="xs" c="dimmed">Nothing rendered beside this caption.</Text>
                </Group>
              </Specimen>
            </Stack>
          </DemoPanel>
        </DemoStack>
      );
    }),
};
