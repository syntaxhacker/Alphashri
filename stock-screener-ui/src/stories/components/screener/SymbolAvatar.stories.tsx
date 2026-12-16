import type { Meta, StoryObj } from "@storybook/html-vite";
import { For } from "solid-js";
import { Group, Stack, Text } from "@/ui";
import { SymbolAvatar } from "@/components/screener/SymbolAvatar";
import { solidStory } from "@/stories/solidStory";
import { DemoPanel, DemoStack } from "../app/StoryFrame";

const SNAPSHOT_LABEL = "frozen screener rows · 2026-11-20 IST · no logo fetch (logo=null)";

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
          "SymbolAvatar.test.tsx. Tint is a stable hash of the symbol over palette SCALE tokens. " +
          "Framed at 640px in its real usage context (symbol cell at the head of a screener row), " +
          "not as a loose specimen in a page-width canvas.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

const ROWS: ReadonlyArray<{ symbol: string; name?: string }> = [
  { symbol: "RELIANCE", name: "Reliance Industries" },
  { symbol: "TCS", name: "Tata Consultancy Services" },
  { symbol: "INFY" },
  { symbol: "HDFCBANK" },
];

export const InitialsFallback: Story = {
  name: "SymbolAvatar · initials in row context",
  parameters: {
    docs: {
      description: {
        story:
          "Default 20px disc at the head of a screener row: each symbol hashes to one of six " +
          "palette tints, so neighbouring rows stay distinguishable without a legend. Title " +
          "carries the company name when supplied (hover RELIANCE / TCS).",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={640}>
        <DemoPanel title="Symbol avatar · initials" detail={SNAPSHOT_LABEL} testId="story-symbol-avatar-frame">
          <Stack gap="xs">
            <For each={ROWS}>
              {(row) => (
                <Group gap="sm" align="center">
                  <SymbolAvatar symbol={row.symbol} name={row.name} logo={null} />
                  <Text size="sm">{row.symbol}</Text>
                  <Text size="xs" c="dimmed">{row.name ?? "—"}</Text>
                </Group>
              )}
            </For>
          </Stack>
        </DemoPanel>
      </DemoStack>
    )),
};

const SIZES: ReadonlyArray<{ size: number; label: string }> = [
  { size: 16, label: "16px · market-table cell" },
  { size: 20, label: "20px · default" },
  { size: 32, label: "32px" },
  { size: 48, label: "48px" },
];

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
      <DemoStack width={640}>
        <DemoPanel title="Symbol avatar · sizes" detail={SNAPSHOT_LABEL} testId="story-symbol-avatar-sizes-frame">
          <Stack gap="xs">
            <For each={SIZES}>
              {({ size, label }) => (
                <Group gap="sm" align="center">
                  <SymbolAvatar symbol="RELIANCE" logo={null} size={size} />
                  <Text size="xs" c="dimmed">{label}</Text>
                </Group>
              )}
            </For>
          </Stack>
        </DemoPanel>
      </DemoStack>
    )),
};
