import type { Meta, StoryObj } from "@storybook/html-vite";
import { Box, SimpleGrid, Stack, Text } from "@/ui";
import { Sparkline } from "@/components/charts/Sparkline";
import { solidStory } from "@/stories/solidStory";
import { DemoPanel, DemoStack, Specimen } from "../app/StoryFrame";

const FIXTURE_LABEL = "session closes normalised to 0..1 · screener data branch";

const meta: Meta = {
  title: "Charts/Common/Sparkline",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "The merged Sparkline primitive from src/components/charts/Sparkline.tsx (also re-exported by " +
          "components/common and components/screener). It has two call shapes: the `values` branch " +
          "(raw values, min/max normalised, renders nothing below two finite points) is already storied " +
          "under App/Components/Sparkline and App/Components/ChartPrimitives. This file covers the " +
          "remaining branch: the screener `data` shape, where the API has already normalised closes to " +
          "0..1, the day-change sign picks the green/red stroke, and empty or single-point data still " +
          "renders a flat mid-line. That branch hardcodes data-testid=\"sparkline\", so specimens below " +
          "are told apart by their caption text, not testids.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

const Row = (props: { name: string; caption: string; children: import("solid-js").JSX.Element }) => (
  <Box style={{ padding: "12px 16px", "background-color": "var(--color-fin-surface-alt)", "border-radius": "4px" }}>
    <Stack gap="xs" align="flex-start">
      <Text size="xs" fw={700} c="secondary">{props.name}</Text>
      <Text size="xs" c="dimmed">{props.caption}</Text>
      {props.children}
    </Stack>
  </Box>
);

export const DataDirections: Story = {
  render: () =>
    solidStory(() => (
      <DemoStack>
        <DemoPanel title="Sparkline · data branch directions" detail={FIXTURE_LABEL} meta="default 64×20" testId="story-chart-spark-directions-frame">
          <Stack gap="sm">
            <Specimen label="Rising, falling, flat and empty at the default screener size">
              <SimpleGrid cols={2} spacing="sm">
                <Row name="RELIANCE" caption="rising · change +1.84% · positive stroke">
                  <Sparkline data={[0.1, 0.3, 0.55, 0.9]} change={1.84} />
                </Row>
                <Row name="TCS" caption="falling · change −2.31% · negative stroke">
                  <Sparkline data={[0.9, 0.65, 0.4, 0.15]} change={-2.31} />
                </Row>
                <Row name="INFY" caption="flat · change 0% · mid-line">
                  <Sparkline data={[0.5, 0.5, 0.5, 0.5]} change={0} />
                </Row>
                <Row name="SBIN" caption="empty · no points · flat mid-line">
                  <Sparkline data={[]} change={0} />
                </Row>
              </SimpleGrid>
            </Specimen>
          </Stack>
        </DemoPanel>
      </DemoStack>
    )),
};

export const DataNarrowAndSinglePoint: Story = {
  render: () =>
    solidStory(() => (
      <DemoStack>
        <DemoPanel title="Sparkline · data branch narrow and single-point" detail={FIXTURE_LABEL} meta="44×12 narrow · single point" testId="story-chart-spark-narrow-frame">
          <Stack gap="sm">
            <Specimen label="Narrow boxes and the one-point fallback">
              <SimpleGrid cols={2} spacing="sm">
                <Row name="HDFCBANK" caption="rising · 44×12 narrow box">
                  <Sparkline data={[0.15, 0.45, 0.8]} change={0.92} width={44} height={12} />
                </Row>
                <Row name="ICICIBANK" caption="falling · 44×12 narrow box">
                  <Sparkline data={[0.85, 0.5, 0.2]} change={-1.17} width={44} height={12} />
                </Row>
                <Row name="AXISBANK" caption="single point · flat line at that value">
                  <Sparkline data={[0.8]} change={1} />
                </Row>
                <Row name="KOTAKBANK" caption="out-of-range values clamp to 0..1">
                  <Sparkline data={[-0.4, 0.5, 1.6]} change={0.4} />
                </Row>
              </SimpleGrid>
            </Specimen>
          </Stack>
        </DemoPanel>
      </DemoStack>
    )),
};
