import type { Meta, StoryObj } from "@storybook/html-vite";
import { ReplayWorkspace } from "@/components/options/workspace/replay/ReplayWorkspace";
import { solidStory } from "@/stories/solidStory";
import {
  WS_PAGE_W,
  NARROW,
  RouterFallback,
  seedReplay,
  Specimen,
  WS_EXPIRY,
  WS_SYMBOL,
} from "./workspaceStoryFixtures";

const meta: Meta = {
  title: "App/Options/Workspace/ReplayWorkspace",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "Thin frame around the existing replay panel. The empty story needs no data; the loaded story seeds " +
          "a matching preview + recorded frames so the panel short-circuits on mount — no replay endpoint, " +
          "router or server. Frames are 2026-11-20 09:47–11:47 IST for NIFTY 26-Nov; P&L is ₹ net of entry " +
          "charges only. `useNavigate()` is satisfied by a no-op RouterContext navigator.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

export const NoStructure: Story = {
  name: "Replay · no structure (page width)",
  parameters: {
    docs: { description: { story: "No pending preview or position id: the existing empty replay state renders; nothing is fetched." } },
  },
  render: () => {
    seedReplay(false);
    return solidStory(() => (
      <Specimen width={WS_PAGE_W} height={620}>
        <RouterFallback><ReplayWorkspace /></RouterFallback>
      </Specimen>
    ));
  },
};

export const DeepLinkHints: Story = {
  name: "Replay · deep-link hints 390",
  parameters: {
    docs: { description: { story: "Explicit underlying/expiry hints stand in for ?underlying=&expiry=; still no structure or fetch." } },
  },
  render: () => {
    seedReplay(false);
    return solidStory(() => (
      <Specimen width={NARROW} height={700}>
        <RouterFallback>
          <ReplayWorkspace underlying={WS_SYMBOL} expiry={WS_EXPIRY} />
        </RouterFallback>
      </Specimen>
    ));
  },
};

export const LoadedReplay: Story = {
  name: "Replay · loaded frames",
  parameters: {
    docs: {
      description: {
        story: "Recorded bear put spread replay: 3 frames, ₹2,940 unrealized, 0 gaps; host Greeks slot wired locally.",
      },
    },
  },
  render: () => {
    seedReplay(true);
    return solidStory(() => (
      <Specimen width={WS_PAGE_W} height={760}>
        <RouterFallback>
          <ReplayWorkspace
            underlying={WS_SYMBOL}
            expiry={WS_EXPIRY}
            greeks={<span data-testid="story-replay-greeks">Net delta · see risk strip</span>}
            onCommitted={() => undefined}
          />
        </RouterFallback>
      </Specimen>
    ));
  },
};
