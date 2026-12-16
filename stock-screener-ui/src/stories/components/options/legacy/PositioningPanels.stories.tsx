import type { Meta, StoryObj } from "@storybook/html-vite";
import { Show, createSignal } from "solid-js";
import { Stack } from "@/ui";
import { PositioningHeader } from "@/components/options/Positioning/PositioningHeader";
import { VerdictBanner } from "@/components/options/Positioning/VerdictBanner";
import { ReadingTable } from "@/components/options/Positioning/ReadingTable";
import { PositioningStrikeTable } from "@/components/options/Positioning/PositioningStrikeTable";
import { PositioningChart } from "@/components/options/Positioning/PositioningChart";
import type { PositioningMode, PositioningView } from "@/utils/positioning";
import { solidStory } from "@/stories/solidStory";
import { DemoPanel, DemoStack } from "@/stories/components/app/StoryFrame";
import { POSITIONING_DATA, POSITIONING_ROWS } from "../shared/fixtures";

const meta: Meta = {
  title: "App/Options/Legacy/Positioning Panels",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "Pure positioning presentation: verdict, reading table, strike heat table and net-Cr " +
          "chart over one frozen payload. PositioningPanel is not staged — it calls " +
          "`getPositioning()` on mount and needs broker OAuth for live data.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

const Panels = (props: { view: PositioningView }) => (
  <Stack gap="md">
    <VerdictBanner data={POSITIONING_DATA} />
    <ReadingTable data={POSITIONING_DATA} />
    <Show when={props.view === "table"} fallback={<PositioningChart rows={POSITIONING_ROWS} height={360} data-testid="story-positioning-chart" />}>
      <PositioningStrikeTable rows={POSITIONING_ROWS} />
    </Show>
  </Stack>
);

export const InteractiveViews: Story = {
  name: "PositioningPanels · table/chart switch (full width)",
  parameters: {
    docs: {
      description: {
        story:
          "Verdict (bullish, 68.4% lean), reading table and strike heat table at full width; Table/Chart and since-open mode switches are live signals.",
      },
    },
  },
  render: () =>
    solidStory(() => {
      const [mode, setMode] = createSignal<PositioningMode>("since_open");
      const [view, setView] = createSignal<PositioningView>("table");
      return (
        <DemoStack width={1280}>
          <DemoPanel title="Positioning · table and chart" detail="NIFTY 24DEC · spot 24,350 · 7 strikes" meta="Switch Table / Chart in the canvas">
            <PositioningHeader
              underlying="NIFTY"
              onUnderlyingChange={() => undefined}
              mode={mode()}
              onModeChange={setMode}
              view={view()}
              onViewChange={setView}
              timestamp={POSITIONING_DATA.timestamp}
            />
            <Panels view={view()} />
          </DemoPanel>
        </DemoStack>
      );
    }),
};

export const ChartView: Story = {
  name: "PositioningPanels · chart only",
  parameters: {
    docs: {
      description: {
        story: "Net ₹ crore by strike chart over the same frozen 7-strike payload, no service call.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={1280}>
        <DemoPanel title="Positioning · chart only" detail="Net ₹ crore by strike" meta="Frozen rows, no options service">
          <Panels view="chart" />
        </DemoPanel>
      </DemoStack>
    )),
};
