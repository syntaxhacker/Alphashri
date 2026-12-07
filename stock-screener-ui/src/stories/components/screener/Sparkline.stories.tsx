import type { Meta, StoryObj } from "@storybook/html-vite";
import { SimpleGrid, Stack, Text } from "@/ui";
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
          "day change, which alone decides the green/red stroke (change \u2265 0 is positive). " +
          "Values are clamped to 0..1, the SVG uses preserveAspectRatio='none', and empty/single " +
          "data renders a flat mid-line instead of nothing. This is distinct from the values-shape " +
          "Sparkline storied at App/Components/Sparkline.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

export const Directions: Story = {
  name: "Sparkline (screener) · positive / negative",
  parameters: {
    docs: {
      description: {
        story:
          "Stroke colour follows the change sign, not the path shape: a falling path with a " +
          "positive day change would still paint green.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={880}>
        <DemoPanel title="Sparkline · directions" detail={SNAPSHOT_LABEL} testId="story-screener-spark-frame">
          <SimpleGrid cols={2} spacing="sm">
            <Stack gap="xs">
              <Text size="xs" fw={700} c="success">RELIANCE · +1.25%</Text>
              <Sparkline data={[0.1, 0.3, 0.6, 0.9]} change={1.25} />
            </Stack>
            <Stack gap="xs">
              <Text size="xs" fw={700} c="error">TCS · −0.84%</Text>
              <Sparkline data={[0.9, 0.7, 0.45, 0.2]} change={-0.84} />
            </Stack>
          </SimpleGrid>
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
      <DemoStack width={880}>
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
  name: "Sparkline (screener) · custom size",
  parameters: {
    docs: {
      description: { story: "width/height size both the wrapper box and the SVG viewBox (default 64×20)." },
    },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={880}>
        <DemoPanel title="Sparkline · 160×40" detail={SNAPSHOT_LABEL} testId="story-screener-spark-size-frame">
          <Sparkline data={[0.2, 0.35, 0.3, 0.55, 0.8]} change={3.2} width={160} height={40} />
        </DemoPanel>
      </DemoStack>
    )),
};
