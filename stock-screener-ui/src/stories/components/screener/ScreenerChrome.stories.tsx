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

const meta: Meta = {
  title: "App/Screener/Header, Filters & Selection",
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
      <DemoStack width={880}>
        <DemoPanel title="Screener header" detail={SNAPSHOT_LABEL} testId="story-screener-header-frame">
          <ScreenerHeader
            status="3 stocks · updated 15:10 IST"
            isLoading={false}
            autoRefreshSeconds={60}
            provider="upstox"
            mode="intraday"
            onRefresh={noop}
            onAutoRefreshChange={noop}
            onProviderChange={noop}
            onModeChange={noop}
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
          "isLoading disables the number/select controls and spins the refresh icon; hideStatus " +
          "drops the status text entirely (the shell-page form).",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={880}>
        <DemoPanel title="Screener header · loading" detail={SNAPSHOT_LABEL} testId="story-screener-header-loading-frame">
          <Stack gap="md">
            <ScreenerHeader
              status="Loading..."
              isLoading
              autoRefreshSeconds={0}
              provider="upstox"
              mode="historical"
              onRefresh={noop}
              onAutoRefreshChange={noop}
              onProviderChange={noop}
              onModeChange={noop}
            />
            <ScreenerHeader
              status="hidden behind hideStatus"
              isLoading={false}
              autoRefreshSeconds={30}
              provider="indmoney"
              mode="intraday"
              hideStatus
              onRefresh={noop}
              onAutoRefreshChange={noop}
              onProviderChange={noop}
              onModeChange={noop}
            />
          </Stack>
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
      <DemoStack width={880}>
        <DemoPanel title="Inline filters · placeholder" detail={SNAPSHOT_LABEL} testId="story-inline-filters-frame">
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
        <DemoStack width={880}>
          <DemoPanel title="Inline filters · with chips" detail={SNAPSHOT_LABEL} testId="story-inline-filters-chips-frame">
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

export const SelectionBarPopulated: Story = {
  name: "SelectionBar · 2 selected",
  parameters: {
    docs: {
      description: {
        story:
          "Seeded with the real selection setter: the count badge, Clear and an enabled Compare " +
          "(Compare needs \u2265 2 symbols; with 0 or 1 selected the bar renders nothing or a " +
          "disabled Compare — those branches are unit-tested, not blank stories). Seeding is " +
          "restored on cleanup.",
      },
    },
  },
  render: () =>
    solidStory(() => {
      const previous = state.selectedSymbols;
      state.setSelectedSymbols(["RELIANCE", "TCS"]);
      onCleanup(() => state.setSelectedSymbols(previous));
      return (
        <DemoStack width={880}>
          <DemoPanel title="Selection bar" detail={SNAPSHOT_LABEL} testId="story-selection-bar-frame">
            <Stack gap="sm">
              <Text size="xs" c="dimmed">Bar over an empty results region:</Text>
              <SelectionBar onCompare={noop} />
            </Stack>
          </DemoPanel>
        </DemoStack>
      );
    }),
};
