import type { Meta, StoryObj } from "@storybook/html-vite";
import { createSignal } from "solid-js";
import { Button, Stack, Text } from "@/ui";
import { Menu, Popover, PopoverDropdown, PopoverTarget } from "@/components/paper-trading/localOverlays";
import { solidStory } from "@/stories/solidStory";
import { DemoPanel, DemoStack, Specimen } from "../../app/StoryFrame";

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
  render: () =>
    solidStory(() => {
      const [msg, setMsg] = createSignal("no popover action yet");
      return (
        <DemoStack width={640}>
          <DemoPanel title="Local popover" detail="click targets toggle; outside click closes the uncontrolled copy" meta="controlled specimen stays open (onClose is recorded)" testId="story-local-popover-frame">
            <Stack gap="md">
              <Specimen label="Controlled open" detail="opened is pinned true in this story; onClose still fires through the evidence line.">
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
              </Specimen>
              <Specimen label="Uncontrolled toggle" detail="Click the target to open, click again or outside to close.">
                <Popover width={200}>
                  <PopoverTarget>
                    <Button size="xs" variant="outline">Toggle me</Button>
                  </PopoverTarget>
                  <PopoverDropdown p="xs" data-testid="story-local-popover-uncontrolled-dropdown">
                    <Text size="xs">Uncontrolled dropdown content.</Text>
                  </PopoverDropdown>
                </Popover>
              </Specimen>
              <Text size="xs" c="secondary" aria-live="polite">{msg()}</Text>
            </Stack>
          </DemoPanel>
        </DemoStack>
      );
    }),
};

export const MenuStates: Story = {
  name: "Local Menu · items, divider, disabled",
  render: () =>
    solidStory(() => {
      const [msg, setMsg] = createSignal("no menu action yet");
      return (
        <DemoStack width={640}>
          <DemoPanel title="Local menu" detail="target toggles; item click closes then fires" meta="disabled item is inert" testId="story-local-menu-frame">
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
          </DemoPanel>
        </DemoStack>
      );
    }),
};
