import type { Meta, StoryObj } from "@storybook/html-vite";
import type { JSX } from "solid-js";
import { Box, SimpleGrid, Stack, Text } from "@/ui";
import { Sparkline } from "@/components/charts/Sparkline";
import * as palette from "@/ui/palette";
import { solidStory } from "@/stories/solidStory";
import { Frame, Section } from "./storyFrame";

const meta: Meta = {
  title: "Charts/Common/Sparkline",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "The merged Sparkline primitive from src/components/charts/Sparkline.tsx (also re-exported by " +
          "components/common and components/screener). It has two call shapes: the screener `data` branch " +
          "(closes already normalised to 0..1 by the API; day-change sign picks the green/red stroke; " +
          "empty or single-point data still renders a flat line at the value) and the chart `values` branch " +
          "(raw values min/max-normalised, explicit colour, renders nothing below two finite points). " +
          "Both branches are shown below at their real usage sizes. The data branch hardcodes " +
          "data-testid=\"sparkline\", so specimens are told apart by their caption text, not testids.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

const Row = (props: { name: string; caption: string; children: JSX.Element }) => (
  <Box style={{ padding: "8px 12px", "background-color": palette.SURFACE_ALT, "border-radius": "4px" }}>
    <Stack gap="xs" align="flex-start">
      <Text size="xs" fw={700} c="secondary">{props.name}</Text>
      <Text size="xs" c="dimmed">{props.caption}</Text>
      {props.children}
    </Stack>
  </Box>
);

export const ScreenerDataBranch: Story = {
  name: "Screener data branch · directions, narrow & empty",
  parameters: {
    docs: {
      description: {
        story:
          "The screener `data` shape at its default 64×20 row size and the narrow 44×12 box, in one 880px frame of labelled sections: rising/falling/flat, then the edge cases — empty data (flat mid-line), a single point (flat at that value) and out-of-range values clamped to 0..1.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <Frame width={880}>
        <Stack gap="md">
          <Section label="Data branch · directions" note="Session closes normalised to 0..1 · day-change sign picks the stroke · default 64×20">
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
              <Row name="SBIN" caption="empty · no points · flat mid-line (empty state)">
                <Sparkline data={[]} change={0} />
              </Row>
            </SimpleGrid>
          </Section>
          <Section label="Data branch · narrow box & edge cases" note="44×12 narrow box · single point · out-of-range values clamp to 0..1">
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
          </Section>
        </Stack>
      </Frame>
    )),
};

export const ValuesBranch: Story = {
  name: "Values branch · raw series, empty renders nothing",
  parameters: {
    docs: {
      description: {
        story:
          "The chart `values` shape: raw prices are min/max-normalised in the component, colour is explicit, and — unlike the data branch — fewer than two finite points renders nothing at all (the empty cell below is genuinely empty, by the component's contract).",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <Frame width={880}>
        <Section label="Values branch · raw prices normalised in-component" note="Default 44×12 · explicit colour prop · fewer than 2 finite points renders nothing">
          <SimpleGrid cols={2} spacing="sm">
            <Row name="NIFTY · rising closes" caption="raw values [23412 … 23544] · positive colour">
              <Sparkline values={[23412, 23438, 23462, 23481, 23508, 23544]} color={palette.POSITIVE} />
            </Row>
            <Row name="NIFTY · falling closes" caption="raw values descending · negative colour">
              <Sparkline values={[23544, 23508, 23481, 23462, 23438, 23412]} color={palette.NEGATIVE} />
            </Row>
            <Row name="Empty values" caption="[] · renders nothing (empty state)">
              <Sparkline values={[]} color={palette.POSITIVE} />
            </Row>
            <Row name="Single value" caption="[23412] · below the 2-point minimum, renders nothing">
              <Sparkline values={[23412]} color={palette.POSITIVE} />
            </Row>
          </SimpleGrid>
        </Section>
      </Frame>
    )),
};
