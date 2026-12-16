import type { Meta, StoryObj } from "@storybook/html-vite";
import { For } from "solid-js";
import { Box, Chip, Stack, Text } from "@/ui";
import { PatternScrollRegion } from "@/components/patterns/PatternScrollRegion";
import { solidStory } from "@/stories/solidStory";
import { Frame, Section } from "../storyFrame";

const meta: Meta = {
  title: "Containers/Patterns Pages/Pattern Scroll Region",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "The labelled, focusable scrollport that owns horizontal (or both-axis) scrolling for dense " +
          "pattern surfaces, with its narrow-only sideways cue above the region and optional " +
          "sticky-first-column pinning. Pure props + children — the same shapes PatternScrollRegion.test " +
          "renders — so arrow-key scrolling targets the child’s own .paper-tanstack-scroll element in " +
          "horizontal mode and the region itself in vertical mode. The cue is CSS-hidden from md up, so " +
          "it is only visible at phone widths.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

const WIDE_LABELS = ["Symbol", "Pattern", "Confidence", "R:R", "Range pos", "Breakout", "Rel volume", "52W gap", "Score"];

function wideRow() {
  return (
    <Box className="flex w-[920px] gap-2 p-2">
      <For each={WIDE_LABELS}>
        {(label) => (
          <Chip size="sm" variant="light" className="shrink-0">{label}</Chip>
        )}
      </For>
    </Box>
  );
}

export const HorizontalRegion: Story = {
  name: "PatternScrollRegion · horizontal, cue on/off",
  parameters: {
    docs: {
      description: {
        story:
          "Horizontal region at the 880px dense-table width in two labelled sections: default (cue enabled, sticky first column) and cue-suppressed (showCue=false — the narrow layout that wraps instead of scrolling). The 920px child row overflows both; arrow keys scroll it when focused.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <Frame width={880}>
        <Stack gap="md">
          <Section label="Default (cue enabled, sticky first column)" note="Wide child row overflows the region; sticky-first-column variant keeps the identifier pinned">
            <PatternScrollRegion
              testId="story-scroll-region"
              cueTestId="story-scroll-cue"
              ariaLabel="Story results, scroll sideways for more columns"
              stickyFirstColumn
            >
              {wideRow()}
            </PatternScrollRegion>
          </Section>
          <Section label="Cue suppressed" note="showCue=false — the narrow layout that wraps instead of scrolling uses this">
            <PatternScrollRegion
              testId="story-scroll-region-nocue"
              cueTestId="story-scroll-cue-nocue"
              ariaLabel="Story results without a sideways cue"
              showCue={false}
            >
              {wideRow()}
            </PatternScrollRegion>
          </Section>
        </Stack>
      </Frame>
    )),
};

export const VerticalRegion: Story = {
  name: "PatternScrollRegion · vertical both-axis",
  parameters: {
    docs: {
      description: {
        story:
          "Vertical region owning both axes inside a fixed 240px frame at 880px width: an 18-row frozen list scrolls inside the region (or via arrow keys when focused); the inner style block neutralises the table scrollport exactly as the app mounts it.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <Frame width={880}>
        <Section label="Vertical both-axis region" note="Region owns both axes; tall child list inside a fixed-height frame">
          <Box style={{ height: "240px", display: "flex", "flex-direction": "column" }}>
            <PatternScrollRegion
              testId="story-scroll-region-vertical"
              cueTestId="story-scroll-cue-vertical"
              ariaLabel="Story results, scroll vertically for more rows and sideways for more columns"
              vertical
            >
              <Box className="flex w-[920px] flex-col gap-1 p-2">
                <For each={Array.from({ length: 18 }, (_, i) => i)}>
                  {(i) => (
                    <Text size="sm" className="whitespace-nowrap">
                      Row {i + 1} — frozen specimen row, scroll the region (or focus it and use arrow keys).
                    </Text>
                  )}
                </For>
              </Box>
            </PatternScrollRegion>
          </Box>
        </Section>
      </Frame>
    )),
};
