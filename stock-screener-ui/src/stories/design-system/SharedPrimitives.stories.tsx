import type { Meta, StoryObj } from "@storybook/html-vite";
import { createSignal, For, Match, onCleanup, onMount, Show, Switch } from "solid-js";
import { solidStory } from "@/stories/solidStory";
import { Anchor, Box, Button, Chip, Divider, Flex, Group, SegmentedControl, Stack, Text } from "@/ui";
import * as palette from "@/ui/palette";
import { BrokerAuthNotice } from "@/components/common/BrokerAuthNotice";
import { FilterStatusRow, FILTER_STATUS_CLEAR_ALL_LABEL } from "@/components/common/FilterStatusRow";
import { RangeInput } from "@/components/common/RangeInput";
import { SectionHeader } from "@/components/common/SectionHeader";
import { Sparkline } from "@/components/common/Sparkline";
import { TableEmptyState } from "@/components/common/TableEmptyState";
import { TableLoadingState } from "@/components/common/TableLoadingState";
import { TradeStatsGrid } from "@/components/common/TradeStatsGrid";
import { docsHref, FamilyFooter, FamilyHero, FamilyPage, SpecimenPanel, type FamilyComponentRef } from "./FamilyLanding";

const meta: Meta = {
  title: "App/Shared widgets",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "Family landing page for widgets shared across screen features: section headers, filter status, range input, sparklines, table states, broker notices and trade summaries. Their dedicated pages live under App/Components; this page shows them composed around one sample screener toolbar.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

const components: FamilyComponentRef[] = [
  { id: "app-components-sectionheader--docs", name: "SectionHeader", note: "Title with badge and tone" },
  { id: "app-components-filterstatusrow--docs", name: "FilterStatusRow", note: "Active chips and clear-all" },
  { id: "app-components-rangeinput--docs", name: "RangeInput", note: "Two-ended numeric range" },
  { id: "app-components-sparkline--docs", name: "Sparkline", note: "Inline trend sketch" },
  { id: "app-components-valuesandstates--docs", name: "ValuesAndStates", note: "Live value and table state widgets" },
  { id: "app-components-tradestatsgrid--docs", name: "TradeStatsGrid", note: "Trade summary metrics" },
  { id: "app-components-states--docs", name: "States", note: "Empty, error and inline loading" },
];

/** Every page is listed at once: there is no reveal control with no result. */
const StaticComponentIndex = () => (
  <Stack gap="sm">
    <Text size="xs" fw={700} tt="uppercase" c="primary" className="font-mono">Index</Text>
    <Flex gap="sm" align="baseline" wrap="wrap">
      <Text size="lg" fw={700}>Components in this family</Text>
      <Text size="xs" c="dimmed">Every card opens a dedicated page.</Text>
    </Flex>
    <div style={{ display: "grid", "grid-template-columns": "repeat(auto-fill, minmax(220px, 1fr))", gap: "8px" }}>
      <For each={components}>
        {(item) => (
          <Box style={{ padding: "8px", "border-radius": "4px", border: `1px solid ${palette.BORDER}`, background: palette.SURFACE }}>
            <Stack gap="xs">
              <Anchor href={docsHref(item.id)} target="_top" c="info" fw={600} size="sm" underline="hover">
                {item.name}
              </Anchor>
              <Text size="xs" c="dimmed">{item.note}</Text>
            </Stack>
          </Box>
        )}
      </For>
    </div>
  </Stack>
);

const FILTER_LABELS = ["Large cap", "Positive", "NIFTY 500"];
const TREND_UP = [3, 4, 3.5, 6, 5, 7, 8];
const TREND_DOWN = [8, 7, 7.5, 6, 5, 4, 3];

/**
 * The chip strip is a fixed 24px, horizontally scrolling row. Its clear-all
 * button is pinned inside that same row, which collides with the last chip on
 * a phone. Below 640px the action moves to its own row below the chips.
 */
const useNarrowHost = () => {
  const [narrow, setNarrow] = createSignal(false);
  onMount(() => {
    if (typeof window === "undefined" || !window.matchMedia) return;
    const query = window.matchMedia("(max-width: 639px)");
    const update = () => setNarrow(query.matches);
    update();
    query.addEventListener("change", update);
    onCleanup(() => query.removeEventListener("change", update));
  });
  return narrow;
};

const ToolbarSpecimen = () => {
  const [checked, setChecked] = createSignal<boolean[]>([true, true, false]);
  const narrow = useNarrowHost();
  const clearAll = () => setChecked(FILTER_LABELS.map(() => false));
  return (
    <Stack gap="sm" style={{ "max-width": "760px" }}>
      <SectionHeader title="Market breadth" badge={12} color="primary" />
      <FilterStatusRow
        testId="story-hero-filter-status"
        hasFilters={checked().some(Boolean)}
        onClearAll={narrow() ? undefined : clearAll}
      >
        <For each={FILTER_LABELS}>
          {(label, index) => (
            <Chip
              label={label}
              checked={checked()[index()]}
              onChange={(next) => setChecked((prev) => prev.map((value, i) => (i === index() ? next : value)))}
            />
          )}
        </For>
      </FilterStatusRow>
      <Show when={narrow()}>
        <Flex justify="flex-end" wrap="wrap">
          <Button size="xs" variant="subtle" onClick={clearAll} data-testid="story-hero-filter-clear-all">
            {FILTER_STATUS_CLEAR_ALL_LABEL}
          </Button>
        </Flex>
      </Show>
      <Flex gap="lg" align="center" wrap="wrap">
        <Stack gap="xs">
          <Sparkline values={TREND_UP} color="var(--color-fin-positive)" testId="hero-up" />
          <Text size="xs" c="dimmed">Breadth rising</Text>
        </Stack>
        <Stack gap="xs">
          <Sparkline values={TREND_DOWN} color="var(--color-fin-negative)" testId="hero-down" />
          <Text size="xs" c="dimmed">Breadth falling</Text>
        </Stack>
      </Flex>
    </Stack>
  );
};

const RangeSpecimen = () => {
  const [min, setMin] = createSignal<number | null>(10);
  const [max, setMax] = createSignal<number | null>(80);
  return (
    <Flex gap="lg" align="center" wrap="wrap">
      <Box style={{ width: "420px" }}>
        <RangeInput
          label="52-week distance"
          domain={[0, 100]}
          min={min()}
          max={max()}
          onMinChange={(value) => setMin(value)}
          onMaxChange={(value) => setMax(value)}
          step={1}
          formatValue={(v) => `${v}%`}
          testId="story-range"
        />
        <Text size="xs" c="dimmed" style={{ "margin-top": "8px" }}>
          Selection: {min() ?? "unbounded"}% to {max() ?? "unbounded"}%
        </Text>
      </Box>
      <Group gap="lg" align="flex-start" wrap="wrap">
        <Stack gap="xs">
          <Sparkline values={TREND_UP} color="var(--color-fin-positive)" testId="up" />
          <Text size="xs" c="dimmed">Positive</Text>
        </Stack>
        <Stack gap="xs">
          <Sparkline values={TREND_DOWN} color="var(--color-fin-negative)" testId="down" />
          <Text size="xs" c="dimmed">Negative</Text>
        </Stack>
        <Stack gap="xs">
          <Sparkline values={[1, 2, 1, 2, 3, 2, 4]} color="var(--color-fin-primary)" testId="primary" />
          <Text size="xs" c="dimmed">Primary</Text>
        </Stack>
      </Group>
    </Flex>
  );
};

type TableState = "empty" | "loading" | "notice";

const TABLE_STATES = [
  { value: "empty", label: "NO MATCHES" },
  { value: "loading", label: "LOADING" },
  { value: "notice", label: "CONNECT REQUIRED" },
];

/** One results region with a state selector: the row states stay attached to a table. */
const TableStatesSpecimen = () => {
  const [state, setState] = createSignal<TableState>("empty");
  const [widened, setWidened] = createSignal(false);
  return (
    <Stack gap="sm" style={{ "max-width": "640px" }}>
      <SegmentedControl
        aria-label="Table state"
        value={state()}
        onChange={(next) => setState(next as TableState)}
        data={TABLE_STATES}
      />
      <Text size="xs" c="dimmed">
        {`Screener rows · ${widened() ? "filter widened" : "filter applied"}`}
      </Text>
      <Divider />
      <Box style={{ background: palette.SURFACE_ALT, "min-height": "180px", padding: "8px" }}>
        <Switch fallback={
          <TableEmptyState
            message="No rows for this filter"
            action={<Button size="xs" onClick={() => { setWidened(true); setState("loading"); }}>Reset filters</Button>}
          />
        }>
          <Match when={state() === "loading"}>
            <TableLoadingState message="Loading paper positions" />
          </Match>
          <Match when={state() === "notice"}>
            <BrokerAuthNotice connectTestId="story-connect" />
          </Match>
        </Switch>
      </Box>
      <Text size="xs" c="dimmed">Reset widens the filter; the connect notice points at Settings.</Text>
    </Stack>
  );
};

export const FamilyLanding: Story = {
  render: () =>
    solidStory(() => (
      <FamilyPage>
        <FamilyHero
          name="Shared primitives"
          count={components.length}
          caption="screener toolbar"
          purpose="Widgets owned by screen features but reused across them: headers, filter chips, range controls, sparklines, table states, broker notices and trade summaries. Keeping them here means a screener and a paper page show the same empty row and the same filter chip."
          specimen={<ToolbarSpecimen />}
        />
        <StaticComponentIndex />
        <SpecimenPanel title="Range and sparklines" note="A bounded selection plus three sample trend shapes, without motion.">
          <RangeSpecimen />
        </SpecimenPanel>
        <SpecimenPanel title="Table states" note="One results region, switched between empty, loading and connect-notice states.">
          <TableStatesSpecimen />
        </SpecimenPanel>
        <SpecimenPanel title="Trade stats" note="Frozen three-trade summary; gross and net figures stay readable at a glance.">
          <Box style={{ "max-width": "760px" }}>
            <TradeStatsGrid
              trades={[{ pnl: 120, net_pnl: 110 }, { pnl: -40, net_pnl: -48 }, { pnl: 80, net_pnl: 72 }]}
              summary={{ win_rate: 66.7, profit_factor: 5.0, net_pnl: 134, winners: 2, losers: 1 }}
              isRunning={false}
              emptyText="No closed trades yet"
              testId="story-trade-stats"
            />
          </Box>
        </SpecimenPanel>
        <FamilyFooter source="src/components/common" pages="src/stories/components/app" />
      </FamilyPage>
    )),
};
