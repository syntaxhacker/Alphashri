import type { Meta, StoryObj } from "@storybook/html-vite";
import { SimpleGrid, Stack, Text } from "@/ui";
import { SymbolAvatar } from "@/components/screener/SymbolAvatar";
import { solidStory } from "@/stories/solidStory";
import { DemoPanel, DemoStack } from "../app/StoryFrame";

const meta: Meta = {
  title: "App/Screener/SymbolAvatar",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "SymbolAvatar from src/components/screener/SymbolAvatar.tsx: a round tinted disc with " +
          "the symbol's first two letters when no logo resolves, or an <img> when a logo/logoid " +
          "is supplied (falling back to initials on load error, and resetting that latch when " +
          "the symbol changes). Stories here pass no logo, so nothing is fetched — the initials " +
          "fallback is the deterministic surface; the image branch is covered by " +
          "SymbolAvatar.test.tsx. Tint is a stable hash of the symbol over palette SCALE tokens.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

export const InitialsFallback: Story = {
  name: "SymbolAvatar · initials, varied tints",
  parameters: {
    docs: {
      description: {
        story:
          "Each symbol hashes to one of six palette tints, so neighbouring rows stay " +
          "distinguishable without a legend. Title carries the company name when supplied.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={880}>
        <DemoPanel title="Symbol avatar · initials" testId="story-symbol-avatar-frame">
          <SimpleGrid cols={4} spacing="sm">
            <Stack gap="xs" align="flex-start">
              <SymbolAvatar symbol="RELIANCE" name="Reliance Industries" logo={null} />
              <Text size="xs" c="dimmed">RELIANCE</Text>
            </Stack>
            <Stack gap="xs" align="flex-start">
              <SymbolAvatar symbol="TCS" name="Tata Consultancy Services" logo={null} />
              <Text size="xs" c="dimmed">TCS</Text>
            </Stack>
            <Stack gap="xs" align="flex-start">
              <SymbolAvatar symbol="INFY" logo={null} />
              <Text size="xs" c="dimmed">INFY</Text>
            </Stack>
            <Stack gap="xs" align="flex-start">
              <SymbolAvatar symbol="HDFCBANK" logo={null} />
              <Text size="xs" c="dimmed">HDFCBANK</Text>
            </Stack>
          </SimpleGrid>
        </DemoPanel>
      </DemoStack>
    )),
};

export const Sizes: Story = {
  name: "SymbolAvatar · sizes 16 / 20 / 32 / 48",
  parameters: {
    docs: {
      description: {
        story:
          "size sets the disc and scales the initials at 45% of it; 20 is the default, 16 is the " +
          "market-table cell size.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={880}>
        <DemoPanel title="Symbol avatar · sizes" testId="story-symbol-avatar-sizes-frame">
          <SimpleGrid cols={4} spacing="sm">
            <Stack gap="xs" align="flex-start">
              <SymbolAvatar symbol="RELIANCE" logo={null} size={16} />
              <Text size="xs" c="dimmed">16px</Text>
            </Stack>
            <Stack gap="xs" align="flex-start">
              <SymbolAvatar symbol="RELIANCE" logo={null} size={20} />
              <Text size="xs" c="dimmed">20px (default)</Text>
            </Stack>
            <Stack gap="xs" align="flex-start">
              <SymbolAvatar symbol="RELIANCE" logo={null} size={32} />
              <Text size="xs" c="dimmed">32px</Text>
            </Stack>
            <Stack gap="xs" align="flex-start">
              <SymbolAvatar symbol="RELIANCE" logo={null} size={48} />
              <Text size="xs" c="dimmed">48px</Text>
            </Stack>
          </SimpleGrid>
        </DemoPanel>
      </DemoStack>
    )),
};
