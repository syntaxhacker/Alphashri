import type { Meta, StoryObj } from "@storybook/html-vite";
import { For } from "solid-js";
import { Group, SimpleGrid, Stack, Text } from "@/ui";
import { Sparkline } from "@/components/screener/Sparkline";
import { solidStory } from "@/stories/solidStory";
import { DemoPanel, DemoStack } from "../app/StoryFrame";

const SNAPSHOT_LABEL = "frozen 0..1 normalised closes from the screener API · fixture values";

const meta: Meta = {
  title: "App/Screener/Sparkline",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "The screener-shape Sparkline re-exported by src/components/screener/Sparkline.tsx from " +
          "src/components/charts/Sparkline.tsx: it takes API-normalised 0..1 closes plus the row's " +
          "day change, which alone decides the green/red stroke (change ≥ 0 is positive). " +
          "Values are clamped to 0..1, the SVG uses preserveAspectRatio='none', and empty/single " +
          "data renders a flat mid-line instead of nothing. This is distinct from the values-shape " +
          "Sparkline storied at App/Components/Sparkline. Framed at 640px in row context — its " +
          "real usage is the 64×20 trend cell of a screener row.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

const DIRECTION_ROWS: ReadonlyArray<{ symbol: string; data: number[]; change: number; caption: string }> = [
  { symbol: "RELIANCE", data: [0.1, 0.3, 0.6, 0.9], change: 1.25, caption: "Rising path, positive change" },
  { symbol: "TCS", data: [0.9, 0.7, 0.45, 0.2], change: -0.84, caption: "Falling path, negative change" },
  { symbol: "INFY", data: [0.8, 0.55, 0.65, 0.4], change: 0.42, caption: "Falling path, positive change — stroke follows the sign, not the shape" },
];

export const Directions: Story = {
  name: "Sparkline (screener) · positive / negative in rows",
  parameters: {
    docs: {
      description: {
        story:
          "Stroke colour follows the change sign, not the path shape: INFY's falling path still " +
          "paints green because its day change is positive. Default cell size is 64×20.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={640}>
        <DemoPanel title="Sparkline · directions" detail={SNAPSHOT_LABEL} testId="story-screener-spark-frame">
          <Stack gap="xs">
            <For each={DIRECTION_ROWS}>
              {(row) => (
                <Group gap="sm" align="center">
                  <Text size="sm" fw={700} c={row.change >= 0 ? "success" : "error"} style={{ width: "96px" }}>
                    {row.symbol} {row.change >= 0 ? "+" : "−"}{Math.abs(row.change).toFixed(2)}%
                  </Text>
                  <Sparkline data={row.data} change={row.change} />
                  <Text size="xs" c="dimmed">{row.caption}</Text>
                </Group>
              )}
            </For>
          </Stack>
        </DemoPanel>
      </DemoStack>
    )),
};

export const EdgeCases: Story = {
  name: "Sparkline (screener) · empty / single / clamped",
  parameters: {
    docs: {
      description: {
        story:
          "Empty and single-point data draw a flat line at the value's height; out-of-range input " +
          "is clamped into the plot instead of escaping the box.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={640}>
        <DemoPanel title="Sparkline · edge cases" detail={SNAPSHOT_LABEL} testId="story-screener-spark-edge-frame">
          <SimpleGrid cols={3} spacing="sm">
            <Stack gap="xs">
              <Text size="xs" fw={700}>Empty data</Text>
              <Sparkline data={[]} change={0} />
            </Stack>
            <Stack gap="xs">
              <Text size="xs" fw={700}>Single point</Text>
              <Sparkline data={[0.8]} change={1} />
            </Stack>
            <Stack gap="xs">
              <Text size="xs" fw={700}>Clamped values</Text>
              <Sparkline data={[-0.4, 0.5, 1.4]} change={2.1} />
            </Stack>
          </SimpleGrid>
        </DemoPanel>
      </DemoStack>
    )),
};

export const CustomSize: Story = {
  name: "Sparkline (screener) · default vs custom 160×40",
  parameters: {
    docs: {
      description: {
        story:
          "width/height size both the wrapper box and the SVG viewBox (default 64×20 cell shown " +
          "alongside the 160×40 custom size).",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={640}>
        <DemoPanel title="Sparkline · sizes" detail={SNAPSHOT_LABEL} testId="story-screener-spark-size-frame">
          <Group gap="lg" align="flex-end">
            <Stack gap="xs">
              <Text size="xs" fw={700}>Default 64×20</Text>
              <Sparkline data={[0.2, 0.35, 0.3, 0.55, 0.8]} change={3.2} />
            </Stack>
            <Stack gap="xs">
              <Text size="xs" fw={700}>Custom 160×40</Text>
              <Sparkline data={[0.2, 0.35, 0.3, 0.55, 0.8]} change={3.2} width={160} height={40} />
            </Stack>
          </Group>
        </DemoPanel>
      </DemoStack>
    )),
};
