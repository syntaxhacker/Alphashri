import type { Meta, StoryObj } from "@storybook/html-vite";
import { Box, Stack, Text } from "@/ui";
import { EChartsHost } from "@/components/charts/EChartsHost";
import * as palette from "@/ui/palette";
import { solidStory } from "@/stories/solidStory";
import { DemoPanel, DemoStack, Specimen } from "../app/StoryFrame";

const FIXTURE_LABEL = "frozen options · echarts loads lazily in the browser, no network";

const meta: Meta = {
  title: "Charts/Common/EChartsHost",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "The single ECharts lifecycle owner from src/components/charts/EChartsHost.tsx: lazy load, " +
          "init, accessor-driven setOption, ResizeObserver sizing and dispose. Consumers build options " +
          "only. The host root is a focusable role=img div sized by the caller's style (its tests pass " +
          "explicit height/width), so every story here gives it a fixed-size box. A null option defers " +
          "loading entirely until the first real option arrives. The sibling EChart wrapper has its own " +
          "specimen under Patterns/Common Chart Widgets; this is the host underneath it.",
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

export const LineOption: Story = {
  render: () =>
    solidStory(() => (
      <DemoStack>
        <DemoPanel title="EChartsHost · line option" detail={FIXTURE_LABEL} meta="canvas renderer, 320px box" testId="story-echartshost-line-frame">
          <Specimen label="Line series">
            <EChartsHost
              option={() => lineOption}
              data-testid="story-echartshost-line"
              label="NIFTY frozen session line chart"
              style={{ height: "240px", width: "100%" }}
            />
          </Specimen>
        </DemoPanel>
      </DemoStack>
    )),
};

export const BarOption: Story = {
  render: () =>
    solidStory(() => (
      <DemoStack>
        <DemoPanel title="EChartsHost · bar option" detail={FIXTURE_LABEL} meta="canvas renderer, 320px box" testId="story-echartshost-bar-frame">
          <Specimen label="Bar series">
            <EChartsHost
              option={() => barOption}
              data-testid="story-echartshost-bar"
              label="Volume frozen session bar chart"
              style={{ height: "240px", width: "100%" }}
            />
          </Specimen>
        </DemoPanel>
      </DemoStack>
    )),
};

/** Null option: the host defers loadEcharts/init, leaving only its labelled empty box. */
export const EmptyOption: Story = {
  render: () =>
    solidStory(() => (
      <DemoStack>
        <DemoPanel title="EChartsHost · empty option" detail={FIXTURE_LABEL} meta="null option defers loading" testId="story-echartshost-empty-frame">
          <Stack gap="sm">
            <Text size="xs" c="dimmed">
              The option accessor returns null, so no chart is initialised — only the focusable host box remains.
            </Text>
            <Specimen label="No option yet">
              <Box style={{ border: "1px solid var(--color-fin-border)", "border-radius": "4px" }}>
                <EChartsHost
                  option={() => null}
                  data-testid="story-echartshost-empty"
                  label="Chart not loaded yet"
                  style={{ height: "120px", width: "100%" }}
                />
              </Box>
            </Specimen>
          </Stack>
        </DemoPanel>
      </DemoStack>
    )),
};
