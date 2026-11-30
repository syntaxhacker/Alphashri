import type { Meta, StoryObj } from "@storybook/html-vite";
import { createSignal } from "solid-js";
import { solidStory } from "@/stories/solidStory";
import { Box, Button, Flex, Group, Popover, PopoverDropdown, PopoverTarget, Stack, Text } from "@/ui";
import type { UIPopoverProps } from "@/ui";
import { Page, Readout, Specimen, SpecimenGrid, Stage } from "./fixtures";

const dismissalCopy = (reason: string) =>
  ({ "onChange(false)": "an outside click", onClose: "the close action", "explicit button": "the close button" })[reason] ?? reason;

const positions = [
  "top", "top-start", "top-end",
  "bottom", "bottom-start", "bottom-end",
  "left", "left-start", "left-end",
  "right", "right-start", "right-end",
] as const satisfies readonly NonNullable<UIPopoverProps["position"]>[];

const meta: Meta = {
  title: "Design System/Components/Overlay/Popover",
  tags: ["autodocs"],
  // html-vite types `component` as a render function over a flat Args bag;
  // Solid components require concrete props, so the real component is cast here.
  component: Popover as unknown as Meta["component"],
  parameters: {
    docs: {
      description: {
        component:
          "Popover is a compound primitive: Popover, PopoverTarget and PopoverDropdown. It is controlled with `opened` + `onChange` or uncontrolled by toggling the target. The dropdown is positioned from the anchor rect with `position`, `offset` and `width`; Escape and a click outside close it by default. With `trapFocus`, Tab stays inside the dropdown and the page behind it is inert while it is open.",
      },
    },
  },
  argTypes: {
    opened: { control: "boolean", description: "Controlled open state." },
    onChange: { action: "onChange", description: "Called with the next opened state." },
    onClose: { action: "onClose", description: "Called after dismissal." },
    position: { control: "select", options: [...positions], description: "Anchor-relative placement." },
    width: { control: "text", description: "Dropdown width: a number becomes px, a string is used verbatim." },
    offset: { control: { type: "number", min: 0, step: 2 }, description: "Gap from the anchor in px." },
    shadow: { control: "select", options: ["sm", "md", "lg", "xl"], description: "Shadow preset on the dropdown." },
    withArrow: { control: "boolean", description: "Accepted for compatibility; the local dropdown draws no arrow." },
    trapFocus: { control: "boolean", description: "Keep Tab inside the dropdown while it is open." },
    closeOnClickOutside: { control: "boolean", description: "mousedown outside closes the dropdown (default true)." },
  },
};
export default meta;
type Story = StoryObj;

export const OpenDropdown: Story = {
  render: () =>
    solidStory(() => (
      <Page>
        <Specimen
          title="Open dropdown"
          note="A held-open layout specimen — the panel and rows stay in flow for a stable capture. The live specimens below show placement and dismissal."
        >
          <Box
            style={{
              "min-height": "180px",
              padding: "12px",
              background: "var(--color-fin-surface-alt)",
              "border-radius": "4px",
            }}
          >
            <Stack gap="xs" style={{ "max-width": "300px" }}>
              <Text size="sm" fw={600}>Structure settings</Text>
              <Box style={{ height: "1px", background: "var(--color-fin-border)" }} />
              <Group gap="sm" justify="space-between">
                <Text size="xs" fw={600}>Universe</Text>
                <Text size="xs" c="dimmed">NIFTY 500</Text>
              </Group>
              <Group gap="sm" justify="space-between">
                <Text size="xs" fw={600}>Legs</Text>
                <Text size="xs" c="dimmed">2 · debit spread</Text>
              </Group>
              <Text size="xs" c="dimmed">Settings are shown without the floating chrome so the layout stays fixed.</Text>
            </Stack>
          </Box>
        </Specimen>
      </Page>
    )),
};

export const Positions: Story = {
  render: () =>
    solidStory(() => {
      const [position, setPosition] = createSignal<UIPopoverProps["position"]>("bottom-start");
      const [opened, setOpened] = createSignal(false);
      return (
        <Page>
          <Specimen title="Positions" note="Pick an anchor-relative placement, then toggle the target; the dropdown is measured from its rect.">
            <Stack gap="sm">
              <Stage height={160}>
                <Flex gap={12} align="center" wrap="wrap">
                  <Popover opened={opened()} onChange={setOpened} position={position()} offset={6} shadow="md">
                    <PopoverTarget>
                      <Button size="sm" variant="outline">Toggle · {position()}</Button>
                    </PopoverTarget>
                    <PopoverDropdown p="sm">
                      <Stack gap="xs">
                        <Text size="sm" fw={600}>Anchored dropdown</Text>
                        <Text size="xs" c="dimmed">Anchored dropdown · Escape and outside click close.</Text>
                      </Stack>
                    </PopoverDropdown>
                  </Popover>
                </Flex>
              </Stage>
              <Flex wrap="wrap" gap={8}>
                {positions.map((p) => (
                  <Button size="xs" variant={position() === p ? "filled" : "outline"} onClick={() => { setPosition(p); }}>
                    {p}
                  </Button>
                ))}
              </Flex>
            </Stack>
          </Specimen>
        </Page>
      );
    }),
};

export const WidthAndShadow: Story = {
  render: () =>
    solidStory(() => {
      const [width, setWidth] = createSignal<number | string>(280);
      const [opened, setOpened] = createSignal(true);
      return (
        <Page>
          <Specimen title="Width and shadow" note="The dropdown width accepts a number (px) or any CSS width string.">
            <Stack gap="sm">
              <Group gap="xs" wrap="wrap">
                <Button size="xs" variant={width() === 280 ? "filled" : "outline"} onClick={() => setWidth(280)}>
                  Fixed width · 280 px
                </Button>
                <Button size="xs" variant={width() === "min(420px, 80vw)" ? "filled" : "outline"} onClick={() => setWidth("min(420px, 80vw)")}>
                  Responsive width
                </Button>
                <Button size="xs" variant="outline" onClick={() => setOpened((v) => !v)}>
                  {opened() ? "Hide dropdown" : "Show dropdown"}
                </Button>
              </Group>
              <Readout>Dropdown width: {typeof width() === "number" ? `${width()} px` : "responsive, capped at 420 px"}</Readout>
              <Stage height={200}>
                <Popover opened={opened()} onChange={setOpened} position="bottom-start" width={width()} shadow="lg" offset={8}>
                  <PopoverTarget>
                    <Button size="sm" variant="outline">Open settings</Button>
                  </PopoverTarget>
                  <PopoverDropdown p="sm">
                    <Stack gap="xs">
                      <Text size="sm" fw={600}>Settings</Text>
                      <Box style={{ height: "1px", background: "var(--color-fin-border)" }} />
                      <Group gap="sm" justify="space-between">
                        <Text size="xs" fw={600}>Width</Text>
                        <Text size="xs" c="dimmed">{typeof width() === "number" ? `${width()} px` : "Fits the viewport"}</Text>
                      </Group>
                      <Box style={{ height: "48px", background: "var(--color-fin-surface-alt)" }} />
                    </Stack>
                  </PopoverDropdown>
                </Popover>
              </Stage>
            </Stack>
          </Specimen>
        </Page>
      );
    }),
};

export const FocusAndDismissal: Story = {
  render: () =>
    solidStory(() => {
      const [opened, setOpened] = createSignal(true);
      const [lastClosedBy, setLastClosedBy] = createSignal("—");
      const close = (reason: string) => {
        setLastClosedBy(reason);
        setOpened(false);
      };
      return (
        <Page>
          <Specimen
            title="Focus and dismissal"
            note="Escape and an outside click both dismiss. Tab stays inside the panel while it is open, and focus returns to the target."
          >
            <Stack gap="sm">
              <Readout>{`Dropdown ${opened() ? "open" : "closed"}${lastClosedBy() === "—" ? "" : ` · dismissed by ${dismissalCopy(lastClosedBy())}`}`}</Readout>
              <Stage height={200}>
                <Popover
                  opened={opened()}
                  onChange={(next) => {
                    if (!next) setLastClosedBy("onChange(false)");
                    setOpened(next);
                  }}
                  onClose={() => close("onClose")}
                  position="bottom-start"
                  trapFocus
                  closeOnClickOutside
                >
                  <PopoverTarget>
                    <Button size="sm" variant="outline">Open dropdown</Button>
                  </PopoverTarget>
                  <PopoverDropdown p="sm">
                    <Stack gap="xs">
                      <Text size="xs" c="dimmed">Tab stays inside this dropdown; Escape returns focus to the target.</Text>
                      <input aria-label="Dropdown field" placeholder="Focus me with Tab" />
                      <Button size="xs" onClick={() => close("explicit button")}>Close explicitly</Button>
                    </Stack>
                  </PopoverDropdown>
                </Popover>
              </Stage>
            </Stack>
          </Specimen>
        </Page>
      );
    }),
};

export const Playground: Story = {
  args: {
    position: "bottom",
    width: 300,
    offset: 6,
    shadow: "md",
    closeOnClickOutside: true,
    trapFocus: false,
  },
  render: (args) =>
    solidStory(() => {
      const [opened, setOpened] = createSignal(false);
      return (
        <Page>
          <SpecimenGrid>
            <Specimen title="Playground" note="Toggle the target; the controls set placement, width, spacing and dismissal.">
              <Stage height={180}>
                <Popover
                  opened={opened()}
                  onChange={setOpened}
                  position={args.position}
                  width={args.width}
                  offset={Number(args.offset ?? 0)}
                  shadow={args.shadow}
                  closeOnClickOutside={Boolean(args.closeOnClickOutside)}
                  trapFocus={Boolean(args.trapFocus)}
                >
                  <PopoverTarget>
                    <Button size="sm" variant="outline">Toggle popover</Button>
                  </PopoverTarget>
                  <PopoverDropdown p="sm">
                    <Stack gap="xs">
                      <Group gap="sm" justify="space-between">
                        <Text size="xs" fw={600}>Dropdown state</Text>
                        <Text size="xs" c="primary">Live</Text>
                      </Group>
                    </Stack>
                  </PopoverDropdown>
                </Popover>
              </Stage>
            </Specimen>
            <Specimen title="Open state" note="Held open for a stable capture; the target here is frozen. Use the live specimen on the left to toggle.">
              <Stage height={180}>
                <Popover opened position="bottom-start" width={280} closeOnClickOutside={false}>
                  <PopoverTarget><Button size="sm" variant="outline">Frozen target</Button></PopoverTarget>
                  <PopoverDropdown p="sm">
                    <Text size="xs" fw={600} c="primary">Status · open</Text>
                  </PopoverDropdown>
                </Popover>
              </Stage>
            </Specimen>
          </SpecimenGrid>
        </Page>
      );
    }),
};
