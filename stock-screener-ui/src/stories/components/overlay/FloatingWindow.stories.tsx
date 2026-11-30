import type { Meta, StoryObj } from "@storybook/html-vite";
import { createSignal, For, Show } from "solid-js";
import { solidStory } from "@/stories/solidStory";
import { Box, Button, FloatingWindow, Group, Stack, Text } from "@/ui";
import type { FloatingWindowGeometry } from "@/ui";
import { Page, Readout, Specimen, SpecimenGrid, Stage } from "./fixtures";

const meta: Meta = {
  title: "Design System/Components/Overlay/FloatingWindow",
  tags: ["autodocs"],
  // html-vite types `component` as a render function over a flat Args bag;
  // Solid components require concrete props, so the real component is cast here.
  component: FloatingWindow as unknown as Meta["component"],
  parameters: {
    docs: {
      description: {
        component:
          "FloatingWindow is a draggable, resizable panel positioned inside a relative container from a `geometry` signal `{ x, y, width, height }`. Drag the title bar to move it, drag any of the eight edges/corners to resize (clamped by `minWidth` / `minHeight`), and `onGeometryChange` reports the committed geometry after each gesture. Double-clicking the title bar or pressing the minimize control calls `onMinimize`; `minimized` hides the window. `onFocus` fires on pointer down. All manipulation is pointer-based — there is no keyboard move/resize in this primitive.",
      },
    },
  },
  argTypes: {
    title: { control: "text", description: "Title-bar text and the dialog aria-label." },
    geometry: { control: "object", description: "Controlled { x, y, width, height } in px." },
    "z-index": { control: { type: "number", step: 1 }, description: "Stacking order within the container." },
    minimized: { control: "boolean", description: "Hide the window while keeping its geometry." },
    minWidth: { control: { type: "number", min: 120, step: 10 }, description: "Resize clamp, default 260." },
    minHeight: { control: { type: "number", min: 80, step: 10 }, description: "Resize clamp, default 140." },
    onGeometryChange: { action: "onGeometryChange", description: "Fires with the final geometry after a drag/resize." },
    onFocus: { action: "onFocus", description: "Fires on pointer down on the window." },
    onMinimize: { action: "onMinimize", description: "Fires on the minimize control or title-bar double-click." },
    onClose: { action: "onClose", description: "Fires on the × control." },
  },
};
export default meta;
type Story = StoryObj;

function WindowBody(props: { title: string; caption: string }) {
  return (
    <Stack gap="xs" p="sm">
      <Text size="sm" fw={600}>{props.title}</Text>
      <Text size="xs" c="dimmed">{props.caption}</Text>
      <Box style={{ height: "1px", background: "var(--color-fin-border)" }} />
      <Group gap="sm" justify="space-between">
        <Text size="xs" fw={600}>Underlying</Text>
        <Text size="xs" c="dimmed">NIFTY</Text>
      </Group>
      <Group gap="sm" justify="space-between">
        <Text size="xs" fw={600}>Legs</Text>
        <Text size="xs" c="dimmed">2 · debit spread</Text>
      </Group>
    </Stack>
  );
}

export const GeometryAndResize: Story = {
  render: () =>
    solidStory(() => {
      const [geometry, setGeometry] = createSignal<FloatingWindowGeometry>({ x: 12, y: 12, width: 300, height: 188 });
      const g = () => geometry();
      return (
        <Page>
          <Specimen
            title="Geometry and resize"
            note="Drag the title bar to move; drag any edge or corner to resize. The readout follows the panel after each change."
          >
            <Stack gap="sm">
              <Group gap="sm" align="center" wrap="wrap">
                <Readout>Position {g().x}, {g().y} · window {g().width} × {g().height} px</Readout>
                <Button size="xs" variant="outline" onClick={() => setGeometry({ x: 12, y: 12, width: 300, height: 188 })}>
                  Reset geometry
                </Button>
              </Group>
              <Stage height={216}>
                <FloatingWindow
                  title="OPTIONS REPLAY"
                  geometry={geometry()}
                  z-index={3}
                  minWidth={200}
                  minHeight={120}
                  onGeometryChange={setGeometry}
                  testid="story-fw-geometry"
                >
                  <WindowBody title="Replay path · NIFTY" caption="Every resize handle is live." />
                </FloatingWindow>
              </Stage>
            </Stack>
          </Specimen>
        </Page>
      );
    }),
};

export const Collapse: Story = {
  render: () =>
    solidStory(() => {
      const [minimized, setMinimized] = createSignal(false);
      const [visible, setVisible] = createSignal(true);
      return (
        <Page>
          <Specimen
            title="Collapse and close"
            note="Use the minimize control or double-click the title bar to collapse the panel; it keeps its size and position."
          >
            <Stack gap="sm">
              <Group gap="xs" wrap="wrap">
                <Button size="xs" variant="outline" disabled={!visible()} onClick={() => setMinimized((v) => !v)}>
                  {minimized() ? "Restore" : "Minimize"}
                </Button>
                <Button size="xs" variant="outline" onClick={() => setVisible((v) => !v)}>
                  {visible() ? "Close" : "Reopen"}
                </Button>
                <Readout>{!visible() ? "Panel closed" : minimized() ? "Panel collapsed to its title bar" : "Panel expanded"}</Readout>
              </Group>
              <Stage height={216}>
                <Show when={visible()}>
                  <FloatingWindow
                    title="COLLAPSIBLE PANEL"
                    geometry={{ x: 12, y: 12, width: 300, height: 176 }}
                    z-index={2}
                    minimized={minimized()}
                    onMinimize={() => setMinimized((v) => !v)}
                    onClose={() => setVisible(false)}
                    testid="story-fw-collapse"
                  >
                    <WindowBody title="Session notes" caption="Double-click the title bar to collapse." />
                  </FloatingWindow>
                </Show>
              </Stage>
            </Stack>
          </Specimen>
        </Page>
      );
    }),
};

export const LayeringAndFocus: Story = {
  render: () =>
    solidStory(() => {
      const [focused, setFocused] = createSignal("none");
      const windows = [
        { id: "front", title: "FRONT PANEL", order: "On top", z: 5, geometry: { x: 12, y: 12, width: 260, height: 136 } },
        { id: "back", title: "BACK PANEL", order: "Behind", z: 2, geometry: { x: 36, y: 76, width: 260, height: 136 } },
      ];
      return (
        <Page>
          <SpecimenGrid>
            <Specimen title="Layering" note="Click either panel to focus it; the top panel sits in front of the other.">
              <Stack gap="sm">
                <Readout>{focused() === "none" ? "No panel focused yet" : `${focused() === "front" ? "Front" : "Back"} panel has focus`}</Readout>
                <Stage height={240}>
                  <For each={windows}>
                    {(w) => (
                      <FloatingWindow
                        title={w.title}
                        geometry={w.geometry}
                        z-index={w.z}
                        minWidth={200}
                        minHeight={120}
                        onFocus={() => setFocused(w.id)}
                        testid={`story-fw-${w.id}`}
                      >
                        <Stack gap="xs" p="sm">
                          <Text size="sm" fw={600}>{w.title}</Text>
                          <Box style={{ height: "1px", background: "var(--color-fin-border)" }} />
                          <Group gap="sm" justify="space-between">
                            <Text size="xs" fw={600}>State</Text>
                            <Text size="xs" c="dimmed">paper</Text>
                          </Group>
                        </Stack>
                      </FloatingWindow>
                    )}
                  </For>
                </Stage>
              </Stack>
            </Specimen>
            <Specimen title="Focus readout" note="Both panels use the same content; only their position and stacking order differ.">
              <Stack gap="xs">
                {windows.map((w, i) => (
                  <Box>
                    {i > 0 ? <Box style={{ height: "1px", "margin-bottom": "8px", background: "var(--color-fin-border)" }} /> : null}
                    <Group gap="sm" justify="space-between">
                      <Text size="xs" fw={600} c={focused() === w.id ? "primary" : undefined}>{w.title}</Text>
                      <Text size="xs" c="dimmed">{w.order}</Text>
                    </Group>
                  </Box>
                ))}
              </Stack>
            </Specimen>
          </SpecimenGrid>
        </Page>
      );
    }),
};
