import type { Meta, StoryObj } from "@storybook/html-vite";
import { Box, Stack } from "@/ui";
import { EChartsHost } from "@/components/charts/EChartsHost";
import * as palette from "@/ui/palette";
import { solidStory } from "@/stories/solidStory";
import { Frame, Section } from "./storyFrame";

const meta: Meta = {
  title: "Charts/Common/EChartsHost",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "The single ECharts lifecycle owner from src/components/charts/EChartsHost.tsx: lazy load, " +
          "init, accessor-driven setOption, ResizeObserver sizing and dispose. Consumers build options " +
          "only. The host root is a focusable role=img div sized by the caller's style, so every story " +
          "here gives it a deliberate box at a real chart-pane size. A null option defers loading " +
          "entirely until the first real option arrives (the empty/loading state). The sibling EChart " +
          "wrapper has its own specimen under Patterns/Common Chart Widgets; this is the host underneath it.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

const TIMES = ["09:15", "10:00", "10:45", "11:30", "12:15", "13:00"];

const lineOption = {
  animation: false,
  title: { text: "NIFTY · frozen session", textStyle: { color: palette.TEXT, fontSize: 12 } },
  tooltip: { trigger: "axis" },
  xAxis: { type: "category", data: TIMES },
  yAxis: { type: "value", scale: true },
  series: [
    {
      name: "NIFTY",
      type: "line",
      smooth: true,
      data: [23412, 23438, 23462, 23481, 23508, 23544],
      lineStyle: { color: palette.POSITIVE },
      itemStyle: { color: palette.POSITIVE },
    },
  ],
};

const barOption = {
  animation: false,
  title: { text: "Volume · frozen session", textStyle: { color: palette.TEXT, fontSize: 12 } },
  tooltip: { trigger: "axis" },
  xAxis: { type: "category", data: TIMES },
  yAxis: { type: "value" },
  series: [
    {
      name: "Volume",
      type: "bar",
      data: [182400, 146700, 121300, 138900, 165200, 119800],
      itemStyle: { color: palette.PRIMARY },
    },
  ],
};

export const LoadedOptions: Story = {
  name: "Loaded · line & bar options",
  parameters: {
    docs: {
      description: {
        story:
          "Frozen options through the real host (echarts loads lazily in the browser, no network): a line series and a bar series, each in a labelled section at a real 880×300 chart-pane size.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <Frame width={880}>
        <Stack gap="md">
          <Section label="Line series" note="NIFTY frozen session · smooth line · axis tooltip">
            <EChartsHost
              option={() => lineOption}
              data-testid="story-echartshost-line"
              label="NIFTY frozen session line chart"
              style={{ height: "300px", width: "100%" }}
            />
          </Section>
          <Section label="Bar series" note="Volume frozen session · same six time buckets">
            <EChartsHost
              option={() => barOption}
              data-testid="story-echartshost-bar"
              label="Volume frozen session bar chart"
              style={{ height: "300px", width: "100%" }}
            />
          </Section>
        </Stack>
      </Frame>
    )),
};

export const EmptyOptionLoading: Story = {
  name: "Empty option · loading deferred",
  parameters: {
    docs: {
      description: {
        story:
          "The option accessor returns null — the state every consumer shows while its data is loading: no chart is initialised, only the focusable labelled host box remains at 880×200.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <Frame width={880}>
        <Section label="No option yet (loading)" note="Null option defers loadEcharts/init entirely — only the labelled host box renders">
          <Box style={{ border: "1px solid var(--color-fin-border)", "border-radius": "4px" }}>
            <EChartsHost
              option={() => null}
              data-testid="story-echartshost-empty"
              label="Chart not loaded yet"
              style={{ height: "200px", width: "100%" }}
            />
          </Box>
        </Section>
      </Frame>
    )),
};
