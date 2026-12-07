import type { Meta, StoryObj } from "@storybook/html-vite";
import { createSignal } from "solid-js";
import { Text, UIProvider } from "@/ui";
import { Window } from "@/components/window/Window";
import type { Rect } from "@/components/window/layout";
import type { WindowState } from "@/components/window/types";
import { solidStory } from "@/stories/solidStory";
import { DemoPanel, DemoStack } from "../app/StoryFrame";
import { storyWindowState, stubSpec } from "./fixtures";

const CANVAS = { w: 640, h: 360 };
const SPEC = stubSpec("story.stub", "OPTIONS ANALYTICS", "story-window-stub-body", "Frozen stub panel body — no fetch, no store.");

const meta: Meta = {
  title: "App/Window/Window",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "One floating desk frame from src/components/window/Window.tsx: title bar with the full " +
          "title on hover, pop-out / minimize / maximize / close buttons, eight resize handles and " +
          "keyboard move/resize. The body is the frozen stub spec from Window.test.tsx; callbacks " +
          "drive a local signal harness so minimize, maximize and close visibly take effect without " +
          "a WindowManager or registry fetch.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

function ChromeStory(initial: Partial<WindowState>) {
  return solidStory(() => {
    const [state, setState] = createSignal<WindowState>(storyWindowState(initial));
    const [last, setLast] = createSignal("—");
    const patch = (next: Partial<WindowState>) => setState((prev) => ({ ...prev, ...next }));
    return (
      <UIProvider forceColorScheme="dark">
        <DemoStack width={880}>
          <DemoPanel title="Window chrome" testId="story-window-chrome-frame">
            <Text size="xs" c="dimmed" data-testid="story-window-chrome-last-action">
              Last action: {last()}
            </Text>
            <div style={{ position: "relative", height: "360px", width: "640px" }}>
                <Window
                  state={state()}
                  canvas={() => CANVAS}
                  spec={SPEC}
                  context={() => ({})}
                  focused
                  locked={false}
                  onFocus={(id) => setLast(`focus ${id}`)}
                  onRectChange={(id: string, rect: Rect) => {
                    patch(rect);
                    setLast(`rect ${id} ${rect.w}x${rect.h}`);
                  }}
                  onMinimize={(id) => {
                    patch({ minimized: !state().minimized });
                    setLast(`minimize ${id}`);
                  }}
                  onMaximize={(id) => {
                    patch({ maximized: !state().maximized });
                    setLast(`maximize ${id}`);
                  }}
                  onClose={(id) => setLast(`close ${id} (story harness keeps the frame mounted)`)}
                  onPopOut={(id) => setLast(`pop-out ${id} (no window opened in a story)`)}
                  onAnnounce={setLast}
                />
            </div>
          </DemoPanel>
        </DemoStack>
      </UIProvider>
    );
  });
}

export const Focused: Story = {
  name: "Window · focused, stub body",
  parameters: {
    docs: {
      description: {
        story:
          "Focused frame (primary 2px border), truncated title carrying the full title tooltip, and " +
          "the four title buttons. Clicking minimize/maximize toggles the frame through the harness; " +
          "resize handles and arrow-key geometry are live.",
      },
    },
  },
  render: () => ChromeStory({}),
};

export const Minimized: Story = {
  name: "Window · minimized",
  parameters: {
    docs: {
      description: {
        story:
          "Minimized frames keep only the title bar — the body unmounts (its effects are disposed) " +
          "while the restore button stays reachable.",
      },
    },
  },
  render: () => ChromeStory({ minimized: true }),
};

export const Maximized: Story = {
  name: "Window · maximized",
  parameters: {
    docs: {
      description: {
        story:
          "Maximized geometry fills the canvas accessor while the saved restore rect stays in state; " +
          "the maximize button becomes 'Restore down'.",
      },
    },
  },
  render: () => ChromeStory({ maximized: true }),
};
