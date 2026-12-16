import type { Meta, StoryObj } from "@storybook/html-vite";
import { onCleanup } from "solid-js";
import { Stack, Text } from "@/ui";
import { ScreenerHeader } from "@/components/screener/ScreenerHeader";
import { ScreenerInlineFilters } from "@/components/screener/ScreenerInlineFilters";
import { SelectionBar } from "@/components/screener/SelectionBar";
import * as state from "@/state";
import { solidStory } from "@/stories/solidStory";
import { DemoPanel, DemoStack } from "../app/StoryFrame";

const SNAPSHOT_LABEL = "fixture props · callbacks are no-ops · no scan fetch";
const noop = () => undefined;

/** Chrome spans the screener page content region. */
const PAGE_WIDTH = 1180;

const meta: Meta = {
  title: "App/Screener/ScreenerChrome",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "Screener chrome from src/components/screener: ScreenerHeader (status + refresh/" +
          "auto-refresh/provider/mode controls), ScreenerInlineFilters (the always-mounted 24px " +
          "band: placeholder, filter chips, notes, status, Apply) and SelectionBar (the compare " +
          "bar over the global selection store). Header is pure props. The filter band and the " +
          "selection bar read module stores, so their populated stories seed those stores with " +
          "the real setters and restore them on cleanup; Apply/Compare remain inert in the story.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

const headerProps = {
  onRefresh: noop,
  onAutoRefreshChange: noop,
  onProviderChange: noop,
  onModeChange: noop,
};

export const HeaderLoaded: Story = {
  name: "ScreenerHeader · loaded",
  parameters: {
    docs: {
      description: {
        story: "Status line on the left; refresh, auto-refresh seconds, provider and mode controls on the right.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={PAGE_WIDTH}>
        <DemoPanel title="Screener header" detail={SNAPSHOT_LABEL} meta="status · refresh · auto-refresh · provider · mode" testId="story-screener-header-frame">
          <ScreenerHeader
            status="3 stocks · updated 15:10 IST"
            isLoading={false}
            autoRefreshSeconds={60}
            provider="upstox"
            mode="intraday"
            {...headerProps}
          />
        </DemoPanel>
      </DemoStack>
    )),
};

export const HeaderLoading: Story = {
  name: "ScreenerHeader · loading (controls disabled)",
  parameters: {
    docs: {
      description: {
        story:
          "isLoading disables the number/select controls and spins the refresh icon; the status " +
          "text reads 'Loading...'.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={PAGE_WIDTH}>
        <DemoPanel title="Screener header · loading" detail={SNAPSHOT_LABEL} meta="controls disabled · spinning refresh" testId="story-screener-header-loading-frame">
          <ScreenerHeader
            status="Loading..."
            isLoading
            autoRefreshSeconds={0}
            provider="upstox"
            mode="historical"
            {...headerProps}
          />
        </DemoPanel>
      </DemoStack>
    )),
};

export const HeaderHideStatus: Story = {
  name: "ScreenerHeader · hideStatus (shell-page form)",
  parameters: {
    docs: {
      description: {
        story:
          "hideStatus drops the status text entirely while keeping the same controls — the form " +
          "the shell page mounts above its results region.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={PAGE_WIDTH}>
        <DemoPanel title="Screener header · hideStatus" detail={SNAPSHOT_LABEL} meta="no status text · controls only" testId="story-screener-header-hidestatus-frame">
          <ScreenerHeader
            status="hidden behind hideStatus"
            isLoading={false}
            autoRefreshSeconds={30}
            provider="indmoney"
            mode="intraday"
            hideStatus
            {...headerProps}
          />
        </DemoPanel>
      </DemoStack>
    )),
};

export const InlineFiltersPlaceholder: Story = {
  name: "ScreenerInlineFilters · placeholder band",
  parameters: {
    docs: {
      description: {
        story:
          "Unknown screener id => no profile filters, so the standalone 24px Paper band shows the " +
          "muted 'No filters' placeholder. The band always mounts so the first filter cannot push " +
          "the table down. The embedded form drops the Paper border.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={PAGE_WIDTH}>
        <DemoPanel title="Inline filters · placeholder" detail={SNAPSHOT_LABEL} meta="24px band · standalone over embedded" testId="story-inline-filters-frame">
          <Stack gap="sm">
            <ScreenerInlineFilters activeScreener="story-unknown-screener" />
            <ScreenerInlineFilters activeScreener="story-unknown-screener" embedded />
          </Stack>
        </DemoPanel>
      </DemoStack>
    )),
};

export const InlineFiltersWithChips: Story = {
  name: "ScreenerInlineFilters · chips, note and status",
  parameters: {
    docs: {
      description: {
        story:
          "Seeded profile meta for a story-only screener id: chips replace the placeholder, the " +
          "note and stock-count status share the same 24px band, and Apply appears. Clicking " +
          "Apply would call fetchData in the app; in the story it is left inert by not clicking.",
      },
    },
  },
  render: () =>
    solidStory(() => {
      const previous = state.profileMetaById;
      state.setProfileMetaById({
        ...previous,
        story_screener: {
          filters: [
            { key: "rsi", label: "RSI \u2265 50", type: "number", min: 0, max: 100, default: 50 },
            { key: "volume_m", label: "Volume (M) \u2265 1", type: "number", min: 0, default: 1 },
          ],
        },
      });
      onCleanup(() => state.setProfileMetaById(previous));
      return (
        <DemoStack width={PAGE_WIDTH}>
          <DemoPanel title="Inline filters · with chips" detail={SNAPSHOT_LABEL} meta="chips · note · status · Apply" testId="story-inline-filters-chips-frame">
            <ScreenerInlineFilters
              activeScreener="story_screener"
              embedded
              status="265 stocks"
              notes={["52W from Upstox daily; LTP live when broker connected."]}
            />
          </DemoPanel>
        </DemoStack>
      );
    }),
};

function selectionBarStory(symbols: string[], panelTitle: string, metaLine: string, testId: string, story: string) {
  return {
    name: symbols.length === 1 ? "SelectionBar · 1 selected (Compare disabled)" : "SelectionBar · 2 selected (Compare enabled)",
    parameters: { docs: { description: { story } } },
    render: () =>
      solidStory(() => {
        const previous = state.selectedSymbols;
        state.setSelectedSymbols(symbols);
        onCleanup(() => state.setSelectedSymbols(previous));
        return (
          <DemoStack width={PAGE_WIDTH}>
            <DemoPanel title={panelTitle} detail={SNAPSHOT_LABEL} meta={metaLine} testId={testId}>
              <Stack gap="sm">
                <Text size="xs" c="dimmed">Bar over an empty results region:</Text>
                <SelectionBar onCompare={noop} />
              </Stack>
            </DemoPanel>
          </DemoStack>
        );
      }),
  } satisfies StoryObj;
}

export const SelectionBarPopulated: Story = selectionBarStory(
  ["RELIANCE", "TCS"],
  "Selection bar · 2 selected",
  "count badge · Clear · enabled Compare",
  "story-selection-bar-frame",
  "Seeded with the real selection setter: the count badge, Clear and an enabled Compare " +
    "(Compare needs ≥ 2 symbols). With 0 selected the bar renders nothing (SelectionBar.test.tsx); " +
    "seeding is restored on cleanup.",
);

export const SelectionBarSingle: Story = selectionBarStory(
  ["RELIANCE"],
  "Selection bar · 1 selected",
  "count badge · Clear · disabled Compare",
  "story-selection-bar-single-frame",
  "One selected symbol: the bar mounts with the count badge and Clear, but Compare stays " +
    "disabled until a second symbol is picked (count() < 2). Seeding is restored on cleanup.",
);
