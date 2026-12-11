import type { Meta, StoryObj } from "@storybook/html-vite";
import { createSignal, onMount } from "solid-js";
import { Box, Group, Stack, Text } from "@/ui";
import { AppliedFilters } from "@/components/patterns/AppliedFilters";
import { ChartIndicatorsMenu } from "@/components/patterns/ChartIndicatorsMenu";
import { ChartTimeframeSelect } from "@/components/patterns/ChartTimeframeSelect";
import { FilterNumber } from "@/components/patterns/FilterNumber";
import { LookbackSelect } from "@/components/patterns/LookbackSelect";
import { MembersButton } from "@/components/patterns/MembersButton";
import { PatternFilterRail } from "@/components/patterns/PatternFilterRail";
import { PatternPresets } from "@/components/patterns/PatternPresets";
import { ReplayScanControl } from "@/components/patterns/ReplayScanControl";
import { ResultsSearch } from "@/components/patterns/ResultsSearch";
import { SymbolTvLink } from "@/components/patterns/SymbolTvLink";
import { TimeframeSelect } from "@/components/patterns/TimeframeSelect";
import { UniverseBar } from "@/components/patterns/UniverseBar";
import type { PatternDef, PatternFilters } from "@/types/chartPatterns";
import { solidStory } from "@/stories/solidStory";
import { DemoPanel, DemoStack, Specimen } from "../app/StoryFrame";
import {
  makeFilters,
  makeJob,
  STORY_DRAWN_INDICATORS_SMA20,
  STORY_HITS,
  STORY_INDICATORS,
  STORY_SR_ZONES,
  STORY_TIMEFRAMES,
  STORY_UNIVERSES,
} from "./fixtures";

const FIXTURE_LABEL = "frozen controls · every callback writes to local signal state";

const meta: Meta = {
  title: "Patterns/Filters and Controls",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "Filter/toolbar workflow controls: UniverseBar, PatternFilterRail, AppliedFilters, PatternPresets, " +
          "ResultsSearch, ChartTimeframeSelect, TimeframeSelect, LookbackSelect, FilterNumber, " +
          "ChartIndicatorsMenu, ReplayScanControl, MembersButton and SymbolTvLink. Every control is driven " +
          "by a real Solid signal with a readout, mirroring the component tests. Excluded: SymbolFilter " +
          "(typing fires a debounced symbol search against the API) and IndexMembersDrawer (opening it " +
          "fetches index constituents); the presentational MembersButton trigger is included instead. " +
          "PDH/PDL session levels were removed from the indicator registry and menu (no Levels group; " +
          "S/R zones remain under Zones) — see IndicatorsMenuOpenNoPdhPdl, held open.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

const readout = (text: string) => (
  <Text size="xs" c="secondary" aria-live="polite">{text}</Text>
);

export const UniverseBarStates: Story = {
  render: () =>
    solidStory(() => {
      const [universe, setUniverse] = createSignal("nifty500");
      const [scans, setScans] = createSignal(0);
      const base = {
        universes: STORY_UNIVERSES,
        queuePosition: null,
        job: null,
        error: null,
      };
      return (
        <DemoStack>
          <DemoPanel title="Universe bar" detail={FIXTURE_LABEL} meta="idle · scanning · error · custom scope" testId="story-universe-bar-frame">
            <Stack gap="md">
              <Specimen label="Idle (interactive)" detail="Pills select the universe; Scan again increments the readout.">
                <UniverseBar
                  {...base}
                  universe={universe()}
                  setUniverse={setUniverse}
                  scanning={false}
                  scan={() => setScans((n) => n + 1)}
                />
                {readout(`universe=${universe()} · scans=${scans()}`)}
              </Specimen>
              <Specimen label="Scanning with a running job">
                <UniverseBar
                  {...base}
                  universe="nifty500"
                  setUniverse={() => {}}
                  scanning
                  job={makeJob()}
                  scan={() => {}}
                />
              </Specimen>
              <Specimen label="Queue error status line">
                <UniverseBar
                  {...base}
                  universe="nifty50"
                  setUniverse={() => {}}
                  scanning={false}
                  error="Queue is full — try again in a moment."
                  scan={() => {}}
                />
              </Specimen>
              <Specimen label="Custom 3-symbol scope">
                <UniverseBar
                  {...base}
                  universe="custom"
                  customUniverse="custom"
                  customSymbolCount={3}
                  setUniverse={() => {}}
                  scanning={false}
                  scan={() => {}}
                />
              </Specimen>
            </Stack>
          </DemoPanel>
        </DemoStack>
      );
    }),
};

export const FilterRailAndChips: Story = {
  render: () =>
    solidStory(() => {
      const [filters, setFilters] = createSignal<PatternFilters>(
        makeFilters({
          pattern_id: ["double_bottom"],
          direction: ["bullish", "bearish"],
          status: ["confirmed"],
          quality: "textbook",
          volume_confirmed: true,
          min_rr: 1.5,
          min_base_days: 90,
          sort: "newest",
        }),
      );
      const patch = (key: string, value: unknown) =>
        setFilters((prev) => ({ ...prev, [key]: value }) as PatternFilters);
      const apply = (next: Partial<PatternFilters>) => setFilters((prev) => ({ ...prev, ...next }));
      const reset = () => setFilters(makeFilters());
      return (
        <DemoStack>
          <DemoPanel title="Pattern filter rail" detail={FIXTURE_LABEL} meta="rail layout in a 340px column" testId="story-filter-rail-frame">
            <Box style={{ width: "min(340px, 100%)" }}>
              <PatternFilterRail
                patterns={[
                  { pattern_id: "falling_wedge", name: "Falling Wedge", family: "reversal", direction: "bullish", description: "" },
                  { pattern_id: "double_bottom", name: "Double Bottom", family: "reversal", direction: "bullish", description: "" },
                ]}
                results={STORY_HITS}
                filters={filters()}
                setFilter={patch}
                resetFilters={reset}
                applyFilters={apply}
                layout="rail"
              />
            </Box>
          </DemoPanel>
          <DemoPanel title="Applied filter chips" detail={FIXTURE_LABEL} meta="clicking a chip drops that one filter" testId="story-applied-filters-frame">
            <AppliedFilters
              filters={filters()}
              patterns={[
                { pattern_id: "double_bottom", name: "Double Bottom", family: "reversal", direction: "bullish", description: "" },
              ] as PatternDef[]}
              setFilter={patch}
              resetFilters={reset}
            />
            {readout(JSON.stringify({
              pattern_id: filters().pattern_id,
              direction: filters().direction,
              quality: filters().quality,
            }))}
          </DemoPanel>
        </DemoStack>
      );
    }),
};

export const PresetsAndSearch: Story = {
  render: () =>
    solidStory(() => {
      const [filters, setFilters] = createSignal<PatternFilters>(makeFilters({ direction: ["bullish"] }));
      const patch = (key: string, value: unknown) =>
        setFilters((prev) => ({ ...prev, [key]: value }) as PatternFilters);
      const apply = (next: Partial<PatternFilters>) => setFilters((prev) => ({ ...prev, ...next }));
      return (
        <DemoStack>
          <DemoPanel title="Pattern presets and results search" detail={FIXTURE_LABEL} meta="built-in presets apply; saved presets persist in localStorage" testId="story-pattern-presets-frame">
            <Stack gap="md">
              <Specimen label="PatternPresets" detail="Picking a built-in preset merges its partial filters into the signal.">
                <PatternPresets filters={filters()} applyFilters={apply} />
              </Specimen>
              <Specimen label="ResultsSearch" detail="Typing debounces into filters.q; clearing resets the input.">
                <ResultsSearch filters={filters()} setFilter={patch} />
              </Specimen>
              {readout(`direction=${JSON.stringify(filters().direction)} · q=${JSON.stringify(filters().q)} · sort=${filters().sort}`)}
            </Stack>
          </DemoPanel>
        </DemoStack>
      );
    }),
};

export const TimeframeAndNumberControls: Story = {
  render: () =>
    solidStory(() => {
      const [chartTf, setChartTf] = createSignal("1D");
      const [selectedTfs, setSelectedTfs] = createSignal<string[]>(["1D"]);
      const [lookback, setLookback] = createSignal<number | null>(250);
      const [minRr, setMinRr] = createSignal<number | null>(1.5);
      return (
        <DemoStack>
          <DemoPanel title="Timeframe, lookback and numeric controls" detail={FIXTURE_LABEL} meta="single clock · multi-select ladder · bars lookback · R:R number" testId="story-timeframe-controls-frame">
            <Stack gap="md">
              <Group gap="lg" align="flex-start" wrap="wrap">
                <Stack gap="xs">
                  <Text size="xs" fw={600} c="secondary">ChartTimeframeSelect (single)</Text>
                  <ChartTimeframeSelect timeframes={STORY_TIMEFRAMES} value={chartTf()} onChange={setChartTf} />
                </Stack>
                <Stack gap="xs">
                  <Text size="xs" fw={600} c="secondary">LookbackSelect (bars)</Text>
                  <LookbackSelect value={lookback()} onChange={setLookback} />
                </Stack>
                <Stack gap="xs">
                  <Text size="xs" fw={600} c="secondary">FilterNumber (min R:R)</Text>
                  <FilterNumber testId="story-filter-min-rr" value={minRr()} onChange={setMinRr} min={0} step={0.5} placeholder="Any" />
                </Stack>
              </Group>
              <Specimen label="TimeframeSelect (multi)" detail="Options toggle in catalog order; the selection can never be emptied.">
                <TimeframeSelect timeframes={STORY_TIMEFRAMES} value={selectedTfs()} onChange={setSelectedTfs} />
              </Specimen>
              <Specimen label="FilterNumber disabled">
                <FilterNumber testId="story-filter-disabled" value={2} onChange={() => {}} disabled />
              </Specimen>
              {readout(`chartTf=${chartTf()} · multi=[${selectedTfs().join(", ")}] · lookback=${lookback() ?? "auto"} · minRr=${minRr() ?? "any"}`)}
            </Stack>
          </DemoPanel>
        </DemoStack>
      );
    }),
};

export const IndicatorsMenuAndReplay: Story = {
  render: () =>
    solidStory(() => {
      const [replay, setReplay] = createSignal("no replay run yet");
      return (
        <DemoStack>
          <DemoPanel title="Chart indicators menu and replay scan" detail={FIXTURE_LABEL} meta="indicator prefs are the app-wide store; toggling here changes them for the session" testId="story-indicators-menu-frame">
            <Stack gap="md">
              <Specimen label="Wide trigger" detail="Trigger first; open it to see grouped availability and reasons. The held-open pose is IndicatorsMenuOpenNoPdhPdl below.">
                <ChartIndicatorsMenu timeframe="1D" candleCount={300} indicators={STORY_INDICATORS} srZones={STORY_SR_ZONES} />
              </Specimen>
              <Specimen label="Compact trigger">
                <ChartIndicatorsMenu compact timeframe="5m" candleCount={300} indicators={STORY_INDICATORS} srZones={STORY_SR_ZONES} />
              </Specimen>
              <Specimen label="No indicator payload" detail="Series-dependent rows disable with their reason when no payload is present.">
                <ChartIndicatorsMenu timeframe="1D" candleCount={0} indicators={null} srZones={[]} />
              </Specimen>
              <Specimen label="ReplayScanControl" detail="Enable replay to reveal the slower-scan warning and as-of/from inputs.">
                <ReplayScanControl
                  onReplayScan={(args) => setReplay(`replay asOf=${args.asOf ?? "null"} from=${args.from ?? "null"}`)}
                />
              </Specimen>
              {readout(replay())}
            </Stack>
          </DemoPanel>
        </DemoStack>
      );
    }),
};

/**
 * Primary PDH/PDL proof: the full indicator list, held open on a 1D chart.
 * ChartIndicatorsMenu has no controlled `open` prop (internal signal), so the
 * pose clicks its own trigger on mount — the same onMount + querySelector
 * pattern as the design-system focus specimens — guarded by aria-expanded so
 * the play function cannot toggle it shut. Opening it must show no PDH row,
 * no PDL row and no Levels heading.
 */
export const IndicatorsMenuOpenNoPdhPdl: Story = {
  render: () =>
    solidStory(() => {
      let hostEl: HTMLDivElement | undefined;
      onMount(() => {
        const trigger = hostEl?.querySelector<HTMLButtonElement>(
          '[data-testid="patterns-chart-indicators-trigger"]',
        );
        if (trigger && trigger.getAttribute("aria-expanded") !== "true") trigger.click();
      });
      return (
        <DemoStack>
          <DemoPanel title="Indicators menu · open, no PDH/PDL" detail={FIXTURE_LABEL} meta="1D chart · drawable ids = sma20 only · held open on mount" testId="story-indicators-menu-open-frame">
            <Stack gap="md">
              <Specimen label="Full indicator list (held open)" detail="Click the trigger again, or click outside, to close; reopening shows the same list.">
                <Box style={{ "min-height": "460px" }}>
                  <div
                    ref={(el) => {
                      hostEl = el;
                    }}
                  >
                    <ChartIndicatorsMenu
                      timeframe="1D"
                      candleCount={300}
                      indicators={STORY_INDICATORS}
                      srZones={STORY_SR_ZONES}
                      presentIndicatorIds={STORY_DRAWN_INDICATORS_SMA20}
                    />
                  </div>
                </Box>
              </Specimen>
              <Text size="xs" c="dimmed">
                {`Groups in order: MAs (SMA20, SMA50, SMA200) · Studies (VWAP, BB 20,2) · Signals (Crosses 50/200) · Zones (S/R zones). ` +
                  `PDH and PDL were removed from the registry, so the open menu has no PDH row, no PDL row and no empty Levels heading. ` +
                  `presentIndicatorIds={sma20} mirrors DRAWN_SMA20 in ChartIndicatorsMenu.test.tsx: SMA20 is the drawable row, VWAP reads ` +
                  `"Intraday only" on 1D and the remaining rows read "No data" even though the payload fixture carries their series.`}
              </Text>
            </Stack>
          </DemoPanel>
        </DemoStack>
      );
    }),
  play: ({ canvasElement }) => {
    const trigger = canvasElement.querySelector<HTMLButtonElement>(
      '[data-testid="patterns-chart-indicators-trigger"]',
    );
    if (trigger && trigger.getAttribute("aria-expanded") !== "true") trigger.click();
  },
};

export const MembersAndSymbolLinks: Story = {
  render: () =>
    solidStory(() => {
      const [note, setNote] = createSignal("nothing clicked yet");
      return (
        <DemoStack>
          <DemoPanel title="Members button and symbol TV links" detail={FIXTURE_LABEL} meta="index members trigger · TradingView links · copy button" testId="story-members-links-frame">
            <Stack gap="sm">
              <Group gap="md" align="center" wrap="wrap">
                <MembersButton symbol="NIFTY" testId="story-members-nifty" onShowMembers={(s) => setNote(`members for ${s}`)} />
                <MembersButton symbol="BANKNIFTY" testId="story-members-bank" size={14} iconSize={11} onShowMembers={(s) => setNote(`members for ${s}`)} />
                <SymbolTvLink symbol="IRCON" testId="story-tv-ircon">IRCON</SymbolTvLink>
                <SymbolTvLink symbol="SENSEX" testId="story-tv-sensex">SENSEX</SymbolTvLink>
                <SymbolTvLink symbol="NSE:RELIANCE" testId="story-tv-reliance" showCopy>RELIANCE</SymbolTvLink>
              </Group>
              {readout(note())}
              <Text size="xs" c="dimmed">
                TV links open TradingView in a new tab; the copy button writes the bare symbol to the clipboard without following the link.
              </Text>
            </Stack>
          </DemoPanel>
        </DemoStack>
      );
    }),
};
