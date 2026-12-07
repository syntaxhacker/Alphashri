import type { Meta, StoryObj } from "@storybook/html-vite";
import type { JSX } from "solid-js";
import { Box, SimpleGrid, Stack, Text } from "@/ui";
import {
  IconArrowsExchange,
  IconCalendarEvent,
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
  title: "App/Screener/Icons",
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

export const ScreenerSpecificSet: Story = {
  name: "Screener icons · locally defined set",
  parameters: {
    docs: {
      description: {
        story:
          "The glyphs with no @/ui/icons counterpart: copy, trending-up, chart-dots, world, " +
          "network, layout-dashboard, coins, chevron-up, calendar-event, arrows-exchange — " +
          "plus the IconClock className adapter. All at 20px, stroke currentColor.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={880}>
        <DemoPanel title="Screener icons · local definitions" testId="story-screener-icons-frame">
          <SimpleGrid cols={6} spacing="xs">
            <IconTile label="Copy"><IconCopy size={20} /></IconTile>
            <IconTile label="Trending up"><IconTrendingUp size={20} /></IconTile>
            <IconTile label="Chart dots"><IconChartDots size={20} /></IconTile>
            <IconTile label="World"><IconWorld size={20} /></IconTile>
            <IconTile label="Network"><IconNetwork size={20} /></IconTile>
            <IconTile label="Dashboard"><IconLayoutDashboard size={20} /></IconTile>
            <IconTile label="Coins"><IconCoins size={20} /></IconTile>
            <IconTile label="Chevron up"><IconChevronUp size={20} /></IconTile>
            <IconTile label="Calendar event"><IconCalendarEvent size={20} /></IconTile>
            <IconTile label="Arrows exchange"><IconArrowsExchange size={20} /></IconTile>
            <IconTile label="Clock (adapter)"><IconClock size={20} /></IconTile>
          </SimpleGrid>
        </DemoPanel>
      </DemoStack>
    )),
};
