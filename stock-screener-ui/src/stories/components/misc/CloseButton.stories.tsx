import type { Meta, StoryObj } from "@storybook/html-vite";
import { createSignal, Show } from "solid-js";
import { solidStory } from "@/stories/solidStory";
import { Box, CloseButton, Group, Stack, Text } from "@/ui";
import { Frame, Section } from "./fixtures";

const meta: Meta = {
  title: "Design System/Components/Misc/CloseButton",
  tags: ["autodocs"],
  component: CloseButton as unknown as Meta["component"],
  parameters: {
    docs: {
      description: {
        component:
          "CloseButton is a labelled × button. `size` maps xs/sm to 20px, md to 24px and lg/xl to 32px (numbers are bucketed), `variant` picks filled / light / outline / subtle / transparent chrome, and `disabled` dims the button and blocks pointer events. The component ships an `aria-label=\"close\"` default; pass a more specific one for each placement so screen-reader users know what will be dismissed.",
      },
    },
  },
  argTypes: {
    size: {
      control: "select",
      options: ["xs", "sm", "md", "lg", "xl", 28],
      description: "Preset size or numeric px (numbers bucket to 20 / 24 / 32px).",
    },
    variant: {
      control: "select",
      options: ["transparent", "filled", "light", "outline", "subtle"],
      description: "Chrome treatment; transparent is the default.",
    },
    disabled: { control: "boolean", description: "Dim the button and block clicks." },
    onClick: { action: "close clicked", description: "Called with no arguments when activated." },
  },
  args: { size: "md", variant: "transparent", disabled: false },
};
export default meta;
type Story = StoryObj;

function ClickReadout(props: { clicks: () => number }) {
  return (
    <Box
      style={{
        padding: "8px 12px",
        border: "1px solid var(--color-fin-border)",
        "border-radius": "4px",
        background: "var(--color-fin-surface-alt)",
      }}
    >
      <Text size="xs" c="dimmed">{props.clicks()} panel dismissal{props.clicks() === 1 ? "" : "s"} recorded</Text>
    </Box>
  );
}

export const Playground: Story = {
  name: "Playground · controls",
  parameters: {
    docs: {
      description: {
        story:
          "Controls drive one close button inside a labelled banner frame at its real 520px usage width; every click lands on the readout so the specimen is verifiable without the actions panel.",
      },
    },
  },
  render: (args) =>
    solidStory(() => {
      const [clicks, setClicks] = createSignal(0);
      return (
        <Frame width={520}>
          <Section
            label="Dismissible notice"
            note={`size="${String(args.size)}" · variant="${String(args.variant)}" · disabled=${String(args.disabled)}`}
          >
            <Stack gap="sm">
              <Box
                style={{
                  display: "flex",
                  "align-items": "center",
                  "justify-content": "space-between",
                  gap: "8px",
                  border: "1px solid var(--color-fin-border)",
                  "border-radius": "4px",
                  background: "var(--color-fin-surface-alt)",
                  padding: "8px",
                }}
              >
                <Text size="sm">Feed resumed · quotes are live again.</Text>
                <CloseButton
                  size={args.size}
                  variant={args.variant}
                  disabled={args.disabled}
                  aria-label="Dismiss feed notice"
                  onClick={() => setClicks((n) => n + 1)}
                />
              </Box>
              <ClickReadout clicks={clicks} />
            </Stack>
          </Section>
        </Frame>
      );
    }),
};

export const SizesVariantsAndDisabled: Story = {
  name: "Sizes · variants · disabled",
  parameters: {
    docs: {
      description: {
        story:
          "Every size bucket and variant in one 720px frame, then the disabled state proven inert: the locked button shares a counter with its enabled twin, and only the enabled twin moves it.",
      },
    },
  },
  render: () =>
    solidStory(() => {
      const [clicks, setClicks] = createSignal(0);
      const bump = () => setClicks((n) => n + 1);
      return (
        <Frame width={720}>
          <Stack gap="md">
            <Section label="Sizes" note="Presets bucket to 20px (xs/sm), 24px (md) and 32px (lg/xl); numeric sizes bucket the same way.">
              <Group gap="sm" align="flex-start" wrap="wrap">
                <Stack gap="xs" align="center"><CloseButton size="xs" variant="outline" aria-label="Close extra small" /> <Text size="xs" c="dimmed">xs · 20</Text></Stack>
                <Stack gap="xs" align="center"><CloseButton size="sm" variant="outline" aria-label="Close small" /> <Text size="xs" c="dimmed">sm · 20</Text></Stack>
                <Stack gap="xs" align="center"><CloseButton size="md" variant="outline" aria-label="Close medium" /> <Text size="xs" c="dimmed">md · 24</Text></Stack>
                <Stack gap="xs" align="center"><CloseButton size="lg" variant="outline" aria-label="Close large" /> <Text size="xs" c="dimmed">lg · 32</Text></Stack>
                <Stack gap="xs" align="center"><CloseButton size="xl" variant="outline" aria-label="Close extra large" /> <Text size="xs" c="dimmed">xl · 32</Text></Stack>
                <Stack gap="xs" align="center"><CloseButton size={28} variant="outline" aria-label="Close numeric size" /> <Text size="xs" c="dimmed">28 · bucketed</Text></Stack>
              </Group>
            </Section>

            <Section label="Variants" note="The aria-label names the panel each button would dismiss.">
              <Group gap="sm" align="flex-start" wrap="wrap">
                {(["transparent", "filled", "light", "outline", "subtle"] as const).map((variant) => (
                  <Stack gap="xs" align="center">
                    <CloseButton size="md" variant={variant} aria-label={`Close ${variant} example`} />
                    <Text size="xs" c="dimmed">{variant}</Text>
                  </Stack>
                ))}
              </Group>
            </Section>

            <Section
              label="Disabled is inert"
              note="The native disabled attribute plus pointer-events-none keep the locked button inert; the enabled twin proves the counter still works."
            >
              <Stack gap="sm">
                <Group gap="sm" align="center">
                  <CloseButton disabled aria-label="Close disabled panel" onClick={bump} />
                  <CloseButton aria-label="Close enabled panel" onClick={bump} />
                  <ClickReadout clicks={clicks} />
                </Group>
                <Text size="xs" c="dimmed">Clicking the locked control does not increment the counter; the enabled twin does.</Text>
              </Stack>
            </Section>
          </Stack>
        </Frame>
      );
    }),
};

export const Composition: Story = {
  name: "Usage · dismissible banner & panel header",
  parameters: {
    docs: {
      description: {
        story:
          "CloseButton at its two real placements — a notice banner (sm/subtle) and a panel header (default transparent) — inside a 560px frame. Both close for real (local signals) and reopen from the controls below.",
      },
    },
  },
  render: () =>
    solidStory(() => {
      const [bannerVisible, setBannerVisible] = createSignal(true);
      const [panelVisible, setPanelVisible] = createSignal(true);
      return (
        <Frame width={560}>
          <Section label="Dismissible chrome" note="Both controls carry a specific aria-label for the surface they close.">
            <Stack gap="sm">
              <Show
                when={bannerVisible()}
                fallback={
                  <Text size="xs" c="dimmed">
                    Notice dismissed — reopen it below. (Empty state: the banner unmounts cleanly, no placeholder box.)
                  </Text>
                }
              >
                <Box
                  style={{
                    display: "flex",
                    "align-items": "center",
                    "justify-content": "space-between",
                    gap: "8px",
                    border: "1px solid var(--color-fin-border)",
                    "border-radius": "4px",
                    background: "var(--color-fin-surface-alt)",
                    padding: "8px",
                  }}
                >
                  <Text size="sm">Feed resumed · quotes are live again.</Text>
                  <CloseButton size="sm" variant="subtle" aria-label="Dismiss feed notice" onClick={() => setBannerVisible(false)} />
                </Box>
              </Show>
              <Show
                when={panelVisible()}
                fallback={<Text size="xs" c="dimmed">Panel closed — reopen it below.</Text>}
              >
                <Box style={{ border: "1px solid var(--color-fin-border)", "border-radius": "4px", background: "var(--color-fin-surface)" }}>
                  <Group gap="sm" align="center" style={{ "justify-content": "space-between", padding: "8px", "border-bottom": "1px solid var(--color-fin-border)" }}>
                    <Text size="sm" fw={600}>Panel header</Text>
                    <CloseButton aria-label="Close panel" onClick={() => setPanelVisible(false)} />
                  </Group>
                  <Text size="sm" c="dimmed" style={{ padding: "8px" }}>
                    The body stays mounted until the header close is pressed.
                  </Text>
                </Box>
              </Show>
              <Group gap="xs">
                <button type="button" aria-label="Reopen notice" onClick={() => setBannerVisible(true)}>Reopen notice</button>
                <button type="button" aria-label="Reopen panel" onClick={() => setPanelVisible(true)}>Reopen panel</button>
              </Group>
            </Stack>
          </Section>
        </Frame>
      );
    }),
};
