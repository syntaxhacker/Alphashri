import type { Meta, StoryObj } from "@storybook/html-vite";
import { For } from "solid-js";
import { Box, Text } from "@/ui";
import { KitPoc } from "@/pages/poc/KitPoc";
import { PocScrollShell } from "@/pages/poc/PocScrollShell";
import { solidStory } from "@/stories/solidStory";
import { DemoPanel, DemoStack } from "../../app/StoryFrame";

const meta: Meta = {
  title: "Containers/POC/Poc Scroll Shell",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "POC route chrome: PocScrollShell (clipped page root, one labelled inner scroll region) and " +
          "KitPoc, the /poc/kit design-system audit page. Both are safely presentational — KitPoc's state " +
          "is local signals inside the component itself and neither fetches, reads a store or touches the " +
          "network, so the composed page is storied as-is inside a fixed-height frame.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

export const PocScrollShellRegion: Story = {
  name: "PocScrollShell · inner scroll region",
  render: () =>
    solidStory(() => (
      <DemoStack width={720}>
        <DemoPanel title="POC scroll shell" detail="page root clipped; content scrolls in the labelled region" meta="tall frozen child list inside a 320px frame" testId="story-poc-shell-frame">
          <Box style={{ height: "320px" }}>
            <PocScrollShell testId="story-poc-page" ariaLabel="POC content, scroll for more">
              <Box className="flex flex-col gap-1 p-3">
                <For each={Array.from({ length: 24 }, (_, i) => i)}>
                  {(i) => (
                    <Text size="sm">
                      POC content row {i + 1} — the outer shell never scrolls; this region owns overflow-y.
                    </Text>
                  )}
                </For>
              </Box>
            </PocScrollShell>
          </Box>
        </DemoPanel>
      </DemoStack>
    )),
};

export const KitPocPage: Story = {
  name: "KitPoc · composed audit page",
  parameters: {
    docs: {
      description: {
        story:
          "The full /poc/kit surface rendered exactly as routed: every control family in the kit at its " +
          "default step, driven by KitPoc's own local signals. Interactive controls only mutate that local " +
          "state (the CopyButton writes to the clipboard only if clicked); no API is called. Individual " +
          "primitives also have dedicated stories under Inputs/Form/Data Display.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={880}>
        <DemoPanel title="Kit POC page" detail="composed POC route · local signal state only" meta="fixed-height frame; the page's own scroll shell scrolls inside it" testId="story-kit-poc-frame">
          <Box style={{ height: "620px" }}>
            <KitPoc />
          </Box>
        </DemoPanel>
      </DemoStack>
    )),
};
