import type { Meta, StoryObj } from "@storybook/html-vite";
import type { JSX } from "solid-js";
import { For } from "solid-js";
import { Box, Group, SimpleGrid, Stack, Text } from "@/ui";
import {
  IconArrowsExchange,
  IconChartDots,
  IconChevronUp,
  IconClock,
  IconCoins,
  IconCopy,
  IconLayoutDashboard,
  IconNetwork,
  IconTrendingUp,
  IconWorld,
} from "@/components/screener/icons";
import { solidStory } from "@/stories/solidStory";
import { DemoPanel, DemoStack } from "../app/StoryFrame";

const meta: Meta = {
  title: "App/Screener/ScreenerIcons",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "The screener-specific glyphs defined locally in src/components/screener/icons.tsx " +
          "(Tabler path data rendered as native SVG, stroke=currentColor). Names this module " +
          "re-exports from @/ui/icons (alert-circle, refresh, chevrons, table, users, X, …) are " +
          "deliberately not repeated here — they are storied at App/Components/Icons, which " +
          "covers the common set. IconClock is shown because this module wraps the canonical " +
          "icon with a className adapter for screener consumers.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

function IconTile(props: { label: string; children: JSX.Element }) {
  return (
    <Box
      style={{
        padding: "12px 8px",
        "background-color": "var(--color-fin-surface-alt)",
        "border-radius": "4px",
        "text-align": "center",
      }}
    >
      <Stack gap="xs" align="center">
        {props.children}
        <Text size="xs" c="secondary">{props.label}</Text>
      </Stack>
    </Box>
  );
}

const ICONS: ReadonlyArray<{ label: string; glyph: () => JSX.Element }> = [
  { label: "Copy", glyph: () => <IconCopy size={20} /> },
  { label: "Trending up", glyph: () => <IconTrendingUp size={20} /> },
  { label: "Chart dots", glyph: () => <IconChartDots size={20} /> },
  { label: "World", glyph: () => <IconWorld size={20} /> },
  { label: "Network", glyph: () => <IconNetwork size={20} /> },
  { label: "Dashboard", glyph: () => <IconLayoutDashboard size={20} /> },
  { label: "Coins", glyph: () => <IconCoins size={20} /> },
  { label: "Chevron up", glyph: () => <IconChevronUp size={20} /> },
  { label: "Arrows exchange", glyph: () => <IconArrowsExchange size={20} /> },
  { label: "Clock (adapter)", glyph: () => <IconClock size={20} /> },
];

export const ScreenerSpecificSet: Story = {
  name: "Screener icons · locally defined set",
  parameters: {
    docs: {
      description: {
        story:
          "The glyphs with no @/ui/icons counterpart: copy, trending-up, chart-dots, world, " +
          "network, layout-dashboard, coins, chevron-up, arrows-exchange — " +
          "plus the IconClock className adapter. All at 20px, stroke currentColor.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={880}>
        <DemoPanel title="Screener icons · local definitions" testId="story-screener-icons-frame">
          <SimpleGrid cols={5} spacing="xs">
            <For each={ICONS}>
              {(icon) => <IconTile label={icon.label}>{icon.glyph()}</IconTile>}
            </For>
          </SimpleGrid>
        </DemoPanel>
      </DemoStack>
    )),
};

const USAGE_SIZES = [14, 16, 20, 24] as const;
const USAGE_GLYPHS: ReadonlyArray<{ label: string; glyph: (size: number) => JSX.Element }> = [
  { label: "Copy symbols", glyph: (size) => <IconCopy size={size} /> },
  { label: "Compare", glyph: (size) => <IconChartDots size={size} /> },
  { label: "Approaching", glyph: (size) => <IconTrendingUp size={size} /> },
];

export const UsageSizes: Story = {
  name: "Screener icons · usage sizes 14–24",
  parameters: {
    docs: {
      description: {
        story:
          "The sizes these glyphs actually render at: 14 in dense table actions, 16 in the " +
          "selection bar, 20 in section headers. Same stroke=currentColor at every size.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={880}>
        <DemoPanel title="Screener icons · usage sizes" testId="story-screener-icons-sizes-frame">
          <Stack gap="sm">
            <For each={USAGE_SIZES}>
              {(size) => (
                <Group gap="md" align="center">
                  <Text size="xs" c="dimmed" style={{ width: "48px" }}>{size}px</Text>
                  <For each={USAGE_GLYPHS}>
                    {(glyph) => (
                      <Group gap="xs" align="center">
                        {glyph.glyph(size)}
                        <Text size="xs" c="secondary">{glyph.label}</Text>
                      </Group>
                    )}
                  </For>
                </Group>
              )}
            </For>
          </Stack>
        </DemoPanel>
      </DemoStack>
    )),
};
