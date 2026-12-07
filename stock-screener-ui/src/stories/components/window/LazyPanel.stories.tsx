import type { Meta, StoryObj } from "@storybook/html-vite";
import { UIProvider } from "@/ui";
import type { DockPanelApi, DockPanelContext, DockPanelSpec } from "@/components/dock/types";
import { PanelSkeleton, lazyPanelSpec } from "@/components/window/panels/lazyPanel";
import { solidStory } from "@/stories/solidStory";
import { DemoPanel, DemoStack } from "../app/StoryFrame";

const meta: Meta = {
  title: "App/Window/LazyPanel",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "The lazy-panel skeleton from src/components/window/panels/lazyPanel.tsx: PanelSkeleton " +
          "fills the window body (panel-skeleton-<id>) while a deferred chunk loads, so late panels " +
          "never shift the frame. The second story mounts a real lazyPanelSpec whose loader never " +
          "resolves, proving the Suspense fallback path — no chunk, fetch or network is involved.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

export const Skeleton: Story = {
  name: "PanelSkeleton · direct",
  parameters: {
    docs: {
      description: {
        story: "The bare skeleton for a named panel: loader plus 'Loading <title>…' centred in the body.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <UIProvider forceColorScheme="dark">
        <DemoStack width={640}>
          <DemoPanel title="Panel skeleton" testId="story-lazy-skeleton-frame">
            <div style={{ height: "180px" }}>
              <PanelSkeleton id="market.heatmap" title="MARKET HEATMAP" />
            </div>
          </DemoPanel>
        </DemoStack>
      </UIProvider>
    )),
};

export const LazySpecPending: Story = {
  name: "lazyPanelSpec · pending chunk",
  parameters: {
    docs: {
      description: {
        story:
          "lazyPanelSpec keeps id/title/geometry synchronous and defers only mount: with a " +
          "never-resolving loader the window body holds the skeleton indefinitely.",
      },
    },
  },
  render: () =>
    solidStory(() => {
      const spec = lazyPanelSpec(
        {
          id: "options.chain",
          page: "report",
          title: "OPTIONS CHAIN",
          size: 1,
          minWidth: 360,
          singleton: false,
          requires: [],
        },
        () => new Promise<DockPanelSpec>(() => {}),
      );
      const ctx = (): DockPanelContext => ({ symbol: "NIFTY", expiry: "2026-12-31" });
      const api: DockPanelApi = { data: () => undefined, commands: {} };
      return (
        <UIProvider forceColorScheme="dark">
          <DemoStack width={640}>
            <DemoPanel title="Lazy panel · pending" testId="story-lazy-spec-frame">
              <div style={{ height: "180px" }}>{spec.mount(ctx, api)}</div>
            </DemoPanel>
          </DemoStack>
        </UIProvider>
      );
    }),
};
