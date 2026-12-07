import type { Meta, StoryObj } from "@storybook/html-vite";
import { For } from "solid-js";
import { Box, Chip, Stack, Text } from "@/ui";
import { PatternScrollRegion } from "@/components/patterns/PatternScrollRegion";
import { solidStory } from "@/stories/solidStory";
import { DemoPanel, DemoStack, Specimen } from "../../app/StoryFrame";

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
  render: () =>
    solidStory(() => (
      <DemoStack>
        <DemoPanel title="Pattern scroll region · horizontal" detail="wide child row overflows the region; arrow keys scroll it" meta="sticky first column variant keeps the identifier pinned" testId="story-scroll-region-horizontal-frame">
          <Stack gap="md">
            <Specimen label="Default (cue enabled, sticky first column)">
              <PatternScrollRegion
                testId="story-scroll-region"
                cueTestId="story-scroll-cue"
                ariaLabel="Story results, scroll sideways for more columns"
                stickyFirstColumn
              >
                {wideRow()}
              </PatternScrollRegion>
            </Specimen>
            <Specimen label="Cue suppressed" detail="showCue=false — the narrow layout that wraps instead of scrolling uses this.">
              <PatternScrollRegion
                testId="story-scroll-region-nocue"
                cueTestId="story-scroll-cue-nocue"
                ariaLabel="Story results without a sideways cue"
                showCue={false}
              >
                {wideRow()}
              </PatternScrollRegion>
            </Specimen>
          </Stack>
        </DemoPanel>
      </DemoStack>
    )),
};

export const VerticalRegion: Story = {
  name: "PatternScrollRegion · vertical both-axis",
  render: () =>
    solidStory(() => (
      <DemoStack>
        <DemoPanel title="Pattern scroll region · vertical" detail="region owns both axes; an inner style block neutralises the table scrollport" meta="tall child list inside a fixed-height frame" testId="story-scroll-region-vertical-frame">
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
        </DemoPanel>
      </DemoStack>
    )),
};
