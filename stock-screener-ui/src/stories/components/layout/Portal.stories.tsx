import type { Meta, StoryObj } from "@storybook/html-vite";
import { createSignal, onMount, Show } from "solid-js";
import { solidStory } from "@/stories/solidStory";
import { Box, Button, Group, Portal, Stack, Text } from "@/ui";
import { asStoryComponent, C, Demo, GalleryGrid, MONO, Note, Page, Section } from "./fixtures";

const meta: Meta = {
  title: "Design System/Components/Layout/Portal",
  tags: ["autodocs"],
  component: asStoryComponent(Portal),
  parameters: {
    docs: {
      description: {
        component:
          "Portal teleports its children out of the story DOM tree. With no target it mounts to document.body. target accepts an HTMLElement or a CSS selector string resolved against the document; when a selector matches nothing, the node falls back to document.body. The target is re-read when the caller changes it, so a ref-backed element is only valid after mount.",
      },
    },
  },
  argTypes: {
    target: { control: "text", description: "HTMLElement or CSS selector string; omitted → document.body" },
  },
};
export default meta;
type Story = StoryObj;

const landed = (text: string, tone: string) => (
  <Box p="sm" style={{ border: `1px solid ${tone}`, background: C.alt, "max-width": "420px" }}>
    <Text size="sm" fw={600} fs={MONO}>{text}</Text>
    <Text size="xs" c={C.muted} fs={MONO}>Shown outside the source box.</Text>
  </Box>
);

export const Playground: Story = {
  args: {},
  render: () =>
    solidStory(() => (
      <Page>
        <Section title="Playground" caption="With no target the content mounts to document.body — outside the outlined source box.">
          <Stack gap="md">
            <Note>With no destination set, the content appears at the end of the page — outside this outlined box.</Note>
            <Box p="sm" style={{ border: `1px dashed ${C.border}`, background: C.surface }}>
              <Text size="sm" fw={600}>Listed inside this box</Text>
              <Portal>{landed("Placed at the end of the page", C.primary)}</Portal>
            </Box>
          </Stack>
        </Section>
      </Page>
    )),
};

export const SelectorAndElementTargets: Story = {
  render: () =>
    solidStory(() => {
      const [mounted, setMounted] = createSignal(false);
      let elementHost: HTMLDivElement | undefined;
      onMount(() => requestAnimationFrame(() => setMounted(true)));
      return (
        <Page>
          <Section title="Explicit targets" caption="Two ways to choose a destination: a name found on the page, or the page element itself. Both items appear on the right.">
            <Stack gap="sm">
              <Note>The items start on the left and appear in the two highlighted areas on the right.</Note>
              <GalleryGrid>
                <Box p="sm" style={{ border: `1px solid ${C.border}`, background: C.surface }}>
                  <Text size="sm" fw={600}>Source tree</Text>
                  <Show when={mounted()}>
                    <Portal target="#layout-portal-selector-host">{landed("Placed in destination A", C.primary)}</Portal>
                    <Portal target={elementHost}>{landed("Placed in destination B", C.info)}</Portal>
                  </Show>
                </Box>
                <Stack gap="sm">
                  <div id="layout-portal-selector-host" style={{ "min-height": "72px", padding: "8px", border: `1px dashed ${C.border}`, background: C.surface }}>
                    <Text size="xs" c={C.muted} fs={MONO}>Destination A · found by name</Text>
                  </div>
                  <div ref={(el) => (elementHost = el)} style={{ "min-height": "72px", padding: "8px", border: `1px dashed ${C.border}`, background: C.surface }}>
                    <Text size="xs" c={C.muted} fs={MONO}>Destination B · taken from the page element</Text>
                  </div>
                </Stack>
              </GalleryGrid>
            </Stack>
          </Section>
        </Page>
      );
    }),
};

export const ToggleTarget: Story = {
  render: () =>
    solidStory(() => {
      const [mounted, setMounted] = createSignal(false);
      const [active, setActive] = createSignal(true);
      let host: HTMLDivElement | undefined;
      onMount(() => requestAnimationFrame(() => setMounted(true)));
      return (
        <Page>
          <Section title="Mount & unmount" caption="Hiding the content leaves the destination box just as it was.">
            <Stack gap="sm">
              <Group gap="xs">
                <Button size="xs" variant="outline" onClick={() => setActive((v) => !v)}>
                  {active() ? "Unmount portal content" : "Mount portal content"}
                </Button>
              </Group>
              <div ref={(el) => (host = el)} style={{ "min-height": "96px", padding: "12px", border: `1px dashed ${C.border}`, background: C.surface }}>
                <Text size="xs" c={C.muted} fs={MONO}>Destination box</Text>
                <Show when={mounted() && active()}>
                  <Portal target={host}>{landed("Mounted on demand", C.primary)}</Portal>
                </Show>
              </div>
            </Stack>
          </Section>
        </Page>
      );
    }),
};

export const ResponsiveTarget: Story = {
  render: () =>
    solidStory(() => {
      const [wide, setWide] = createSignal(false);
      let left: HTMLDivElement | undefined;
      let right: HTMLDivElement | undefined;
      return (
        <Page>
          <Section title="Changing the target" caption="Switching destinations moves the same content between the two boxes.">
            <Stack gap="sm">
              <Group gap="xs">
                <Button size="xs" variant={wide() ? "filled" : "outline"} onClick={() => setWide(false)}>Target A</Button>
                <Button size="xs" variant={wide() ? "outline" : "filled"} onClick={() => setWide(true)}>Target B</Button>
              </Group>
              <GalleryGrid>
                <div ref={(el) => (left = el)} style={{ "min-height": "80px", padding: "8px", border: `1px dashed ${C.border}` }}>
                  <Text size="xs" fs={MONO}>Host A</Text>
                </div>
                <div ref={(el) => (right = el)} style={{ "min-height": "80px", padding: "8px", border: `1px dashed ${C.border}` }}>
                  <Text size="xs" fs={MONO}>Host B</Text>
                </div>
              </GalleryGrid>
              <Portal target={wide() ? right : left}>{landed(wide() ? "Now in destination B" : "Now in destination A", C.info)}</Portal>
            </Stack>
          </Section>
        </Page>
      );
    }),
};

export const EdgeStates: Story = {
  render: () =>
    solidStory(() => (
      <Page>
        <Section title="Edge states" caption="If a destination cannot be found, the content appears at the end of the page. Nested content does too, and empty content shows nothing.">
          <Stack gap="sm">
            <Demo label="An unknown target falls back to the page body.">
              <Box p="sm" style={{ border: `1px solid ${C.border}`, background: C.surface }}>
                <Text size="sm" fs={MONO}>Source box</Text>
                <Portal target="#layout-portal-missing">{landed("Placed at the end of the page", C.warning)}</Portal>
              </Box>
            </Demo>
            <Demo label="Nested content still appears at the end of the page, not inside the outer destination.">
              <div id="layout-portal-nested-host" style={{ "min-height": "72px", padding: "8px", border: `1px dashed ${C.border}` }}>
                <Text size="xs" fs={MONO}>Outer destination</Text>
                <Portal target="#layout-portal-nested-host">
                  <Box p="xs" style={{ border: `1px solid ${C.info}`, background: C.surface }}>
                    <Text size="xs" fs={MONO}>Content in the outer destination</Text>
                    <Portal>{landed("Inner content at the end of the page", C.primary)}</Portal>
                  </Box>
                </Portal>
              </div>
            </Demo>
            <Demo label="With no content to show, nothing appears.">
              <Portal />
              <Note>No content is added to the page, and the surrounding layout is unchanged.</Note>
            </Demo>
          </Stack>
        </Section>
      </Page>
    )),
};
