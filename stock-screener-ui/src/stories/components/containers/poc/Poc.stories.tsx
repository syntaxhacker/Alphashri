import type { Meta, StoryObj } from "@storybook/html-vite";
import { For } from "solid-js";
import { Box, Text } from "@/ui";
import { KitPoc } from "@/pages/poc/KitPoc";
import { PocScrollShell } from "@/pages/poc/PocScrollShell";
import { solidStory } from "@/stories/solidStory";
import { Frame, Section } from "../storyFrame";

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
  parameters: {
    docs: {
      description: {
        story:
          "PocScrollShell at a deliberate 720×320 frame: the page root is clipped and the 24-row frozen child list scrolls only inside the labelled inner region — the outer shell never scrolls.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <Frame width={720}>
        <Section label="POC scroll shell" note="Page root clipped; content scrolls in the labelled region · tall frozen child list inside a 320px frame">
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
        </Section>
      </Frame>
    )),
};

export const KitPocPage: Story = {
  name: "KitPoc · composed audit page",
  parameters: {
    docs: {
      description: {
        story:
          "The full /poc/kit surface rendered exactly as routed at 880px inside a 620px frame: every control family in the kit at its " +
          "default step, driven by KitPoc's own local signals. Interactive controls only mutate that local " +
          "state (the CopyButton writes to the clipboard only if clicked); no API is called. Individual " +
          "primitives also have dedicated stories under Inputs/Form/Data Display.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <Frame width={880}>
        <Section label="Kit POC page" note="Composed POC route · local signal state only · the page's own scroll shell scrolls inside the frame">
          <Box style={{ height: "620px" }}>
            <KitPoc />
          </Box>
        </Section>
      </Frame>
    )),
};
