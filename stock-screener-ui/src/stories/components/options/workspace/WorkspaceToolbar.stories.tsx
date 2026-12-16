import type { Meta, StoryObj } from "@storybook/html-vite";
import { Button } from "@/ui";
import { WorkspaceToolbar } from "@/components/options/workspace/shell/WorkspaceToolbar";
import { solidStory } from "@/stories/solidStory";
import { NARROW, Specimen, WS_AS_OF, WS_EXPIRY, WS_PAGE_W, WS_SPOT, WS_SYMBOL } from "./workspaceStoryFixtures";

const meta: Meta = {
  title: "App/Options/Workspace/WorkspaceToolbar",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "Identity strip for the options workspace. Spot is an index level in points, as-of is frozen at " +
          "2026-11-20 09:15 IST and expiry is 2026-11-26; the status dot reflects snapshot/live/delayed, not a feed.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

export const SnapshotDesktop: Story = {
  name: "Toolbar · snapshot (page width)",
  parameters: {
    docs: { description: { story: "Snapshot status; spot 24,150 points, as-of 09:15 IST, expiry 2026-11-26." } },
  },
  render: () =>
    solidStory(() => (
      <Specimen width={WS_PAGE_W}>
        <WorkspaceToolbar
          symbol={WS_SYMBOL}
          spot={WS_SPOT}
          asOf={WS_AS_OF}
          expiry={WS_EXPIRY}
          status="snapshot"
          onRefresh={() => undefined}
        />
      </Specimen>
    )),
};

export const LiveNarrow: Story = {
  name: "Toolbar · live 390",
  parameters: {
    docs: { description: { story: "Live status dot and refresh at 390px; as-of/expiry hide at the small breakpoint." } },
  },
  render: () =>
    solidStory(() => (
      <Specimen width={NARROW}>
        <WorkspaceToolbar symbol={WS_SYMBOL} spot={WS_SPOT} asOf={WS_AS_OF} expiry={WS_EXPIRY} status="live" onRefresh={() => undefined} />
      </Specimen>
    )),
};

export const DelayedWithoutSpot: Story = {
  name: "Toolbar · delayed, no spot",
  parameters: {
    docs: { description: { story: "Missing feed spot renders an em dash, never a fabricated zero; delayed status is amber." } },
  },
  render: () =>
    solidStory(() => (
      <Specimen width={WS_PAGE_W}>
        <WorkspaceToolbar symbol="BANKNIFTY" asOf="—" expiry="2026-11-27" status="delayed">
          <Button size="xs" variant="subtle">Dock</Button>
        </WorkspaceToolbar>
      </Specimen>
    )),
};
