import type { Meta, StoryObj } from "@storybook/html-vite";
import { createSignal } from "solid-js";
import { Button, Stack, Text } from "@/ui";
import { Menu, Popover, PopoverDropdown, PopoverTarget } from "@/components/paper-trading/localOverlays";
import { solidStory } from "@/stories/solidStory";
import { Frame, Section } from "../storyFrame";

const meta: Meta = {
  title: "Containers/Paper Trading/Local Overlays",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "The paper-trading local Popover/Menu copies (src/components/paper-trading/localOverlays.tsx) — " +
          "the implementations PaperChart actually imports, distinct from the @/ui overlay primitives that " +
          "have their own stories. Both are pure interaction state (click toggles, outside-click closes, " +
          "menu items close-then-fire) with no fetch, store or timer, so they are storied directly as the " +
          "separable presentational children of the excluded PaperChart container.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

export const PopoverStates: Story = {
  name: "Local Popover · controlled open / uncontrolled toggle",
  parameters: {
    docs: {
      description: {
        story:
          "Both popover modes in labelled sections at a 640px frame: the controlled specimen stays open (opened pinned true; onClose still fires through the evidence line) with the real PaperChart dropdown copy, and the uncontrolled copy toggles on target/outside click.",
      },
    },
  },
  render: () =>
    solidStory(() => {
      const [msg, setMsg] = createSignal("no popover action yet");
      return (
        <Frame width={640}>
          <Stack gap="md">
            <Section label="Controlled open" note="opened is pinned true in this story; onClose still fires through the evidence line">
              <Popover opened onClose={() => setMsg("controlled popover close requested")} width={220} data-testid="story-local-popover-controlled">
                <PopoverTarget>
                  <Button size="xs" variant="outline">Chart options</Button>
                </PopoverTarget>
                <PopoverDropdown p="xs" data-testid="story-local-popover-dropdown">
                  <Stack gap="xs">
                    <Text size="xs">ORB / pivot / 52W / EMA line toggles live in this dropdown in PaperChart.</Text>
                    <Button size="xs" variant="light" onClick={() => setMsg("inside controlled popover clicked")}>
                      Inside action
                    </Button>
                  </Stack>
                </PopoverDropdown>
              </Popover>
            </Section>
            <Section label="Uncontrolled toggle" note="Click the target to open, click again or outside to close">
              <Popover width={200}>
                <PopoverTarget>
                  <Button size="xs" variant="outline">Toggle me</Button>
                </PopoverTarget>
                <PopoverDropdown p="xs" data-testid="story-local-popover-uncontrolled-dropdown">
                  <Text size="xs">Uncontrolled dropdown content.</Text>
                </PopoverDropdown>
              </Popover>
            </Section>
            <Text size="xs" c="secondary" aria-live="polite">{msg()}</Text>
          </Stack>
        </Frame>
      );
    }),
};

export const MenuStates: Story = {
  name: "Local Menu · items, divider, disabled",
  parameters: {
    docs: {
      description: {
        story:
          "Local Menu in a labelled 640px section: target toggles, item click closes then fires (readout proves it), the divider separates, and the disabled item is inert.",
      },
    },
  },
  render: () =>
    solidStory(() => {
      const [msg, setMsg] = createSignal("no menu action yet");
      return (
        <Frame width={640}>
          <Section label="Local menu" note="Target toggles; item click closes then fires · disabled item is inert">
            <Stack gap="sm">
              <Menu data-testid="story-local-menu">
                <Menu.Target>
                  <Button size="xs" variant="outline">Open menu</Button>
                </Menu.Target>
                <Menu.Dropdown data-testid="story-local-menu-dropdown">
                  <Menu.Item onClick={() => setMsg("menu item: refresh chart")}>Refresh chart</Menu.Item>
                  <Menu.Item onClick={() => setMsg("menu item: copy symbol")}>Copy symbol</Menu.Item>
                  <Menu.Divider />
                  <Menu.Item disabled onClick={() => setMsg("disabled item fired (bug)")}>
                    Disabled action
                  </Menu.Item>
                  <Menu.Item color="secondary" onClick={() => setMsg("menu item: secondary action")}>
                    Secondary action
                  </Menu.Item>
                </Menu.Dropdown>
              </Menu>
              <Text size="xs" c="secondary" aria-live="polite">{msg()}</Text>
            </Stack>
          </Section>
        </Frame>
      );
    }),
};
