import type { Meta, StoryObj } from "@storybook/html-vite";
import { createSignal } from "solid-js";
import { UIProvider } from "@/ui";
import { WindowManager } from "@/components/window/WindowManager";
import type { CanvasSize } from "@/components/window/layout";
import type { WindowLayout } from "@/components/window/types";
import { solidStory } from "@/stories/solidStory";
import { DemoPanel, DemoStack } from "../app/StoryFrame";
import { storyWindowState, stubSpec } from "./fixtures";

const SPECS = [
  stubSpec("story.stub", "OPTIONS ANALYTICS", "story-manager-stub-body-a", "Stub panel A — frozen body, no fetch."),
  stubSpec("story.stub-b", "SECTOR TABLE", "story-manager-stub-body-b", "Stub panel B — frozen body, no fetch."),
];

const meta: Meta = {
  title: "App/Window/WindowManager",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "The desk canvas from src/components/window/WindowManager.tsx: DESK toolbar with Fit all " +
          "and Lock, absolutely positioned windows over a measured canvas, and the polite live " +
          "region announcing focus/minimize/maximize/close. A signal harness owns the layout the way " +
          "WindowManager.test.tsx does; specs are the frozen stubs in ./fixtures.ts, so nothing " +
          "fetches. Pass a sub-900px canvas to see the stacked one-column reflow.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

function managerStory(canvas: CanvasSize, lockedInitially: boolean, height: string) {
  return solidStory(() => {
    const [layout, setLayout] = createSignal<WindowLayout>({
      name: "Main",
      windows: [
        storyWindowState({ id: "a", x: 24, y: 20, w: 340, h: 230, z: 1 }),
        storyWindowState({
          id: "b",
          type: "story.stub-b",
          title: "SECTOR TABLE",
          x: 390,
          y: 70,
          w: 320,
          h: 210,
          z: 2,
        }),
      ],
    });
    return (
      <UIProvider forceColorScheme="dark">
        <DemoStack width={1024}>
          <DemoPanel title="Desk" testId="story-window-manager-frame">
            <div style={{ height, width: "100%" }}>
              <WindowManager
                layout={layout()}
                context={() => ({ symbol: "NIFTY", market: "india", timeframe: "1m" })}
                onLayoutChange={setLayout}
                canvas={canvas}
                lockedInitially={lockedInitially}
                specs={SPECS}
              />
            </div>
          </DemoPanel>
        </DemoStack>
      </UIProvider>
    );
  });
}

export const Desk: Story = {
  name: "WindowManager · two-window desk",
  parameters: {
    docs: {
      description: {
        story:
          "Two overlapping frames on an 880px canvas. Drag a title bar, use Fit all to recover an " +
          "off-canvas frame, or Lock to freeze every geometry path (handles disappear).",
      },
    },
  },
  render: () => managerStory({ w: 880, h: 520 }, false, "520px"),
};

export const Locked: Story = {
  name: "WindowManager · locked",
  parameters: {
    docs: {
      description: {
        story: "Locked desks keep the chrome but drop the resize handles and ignore drag/keyboard geometry.",
      },
    },
  },
  render: () => managerStory({ w: 880, h: 520 }, true, "520px"),
};

export const Stacked: Story = {
  name: "WindowManager · stacked narrow",
  parameters: {
    docs: {
      description: {
        story:
          "Below the 900px stack breakpoint the same layout becomes a scrollable single column: " +
          "full-width panes at the stacked height instead of floating rects.",
      },
    },
  },
  render: () => managerStory({ w: 390, h: 844 }, false, "560px"),
};
