import type { Meta, StoryObj } from "@storybook/html-vite";
import { For } from "solid-js";
import { solidStory } from "@/stories/solidStory";
import { Badge, Group, Stack, Text, ThemeIcon } from "@/ui";
import { IconActivity, IconAlertCircle, IconBolt, IconRefresh } from "@/ui/icons";
import { Frame, Section } from "./fixtures";

const meta: Meta = {
  title: "Design System/Components/Misc/ThemeIcon",
  tags: ["autodocs"],
  component: ThemeIcon as unknown as Meta["component"],
  parameters: {
    docs: {
      description: {
        component:
          "ThemeIcon is a fixed-square glyph wrapper for inline SVG icons. `size` accepts xs/sm/md/lg/xl (20 / 28 / 36 / 48 / 56px) or a numeric px value; `radius` accepts xs (4px), xl (16px) or a number (6px default). `color` is looked up in sxTheme.palette, so semantic names resolve to the shared anchors. `variant` picks filled (solid contrast fill), light (the default subtle fill), outline, default or white (both use the paper background).",
      },
    },
  },
  argTypes: {
    size: {
      control: "select",
      options: ["xs", "sm", "md", "lg", "xl", 44],
      description: "Preset size or numeric px; presets are xs 20 · sm 28 · md 36 · lg 48 · xl 56.",
    },
    color: {
      control: "select",
      options: ["primary", "secondary", "success", "error", "warning", "info"],
      description: "Resolved from sxTheme.palette; a literal colour string is also accepted.",
    },
    variant: {
      control: "select",
      options: ["light", "filled", "outline", "default", "white"],
      description: "light is the default tinted fill; outline keeps a transparent background.",
    },
    radius: { control: "select", options: ["xs", "md", "lg", "xl"], description: "Corner treatment in px." },
    children: { control: "text", description: "Glyph or icon element rendered inside." },
  },
  args: { size: "md", color: "primary", variant: "light", radius: "md" },
};
export default meta;
type Story = StoryObj;

const SIZE_ROWS: Array<{ size: "xs" | "sm" | "md" | "lg" | "xl" | 44; label: string }> = [
  { size: "xs", label: "xs · 20" },
  { size: "sm", label: "sm · 28" },
  { size: "md", label: "md · 36" },
  { size: "lg", label: "lg · 48" },
  { size: "xl", label: "xl · 56" },
  { size: 44, label: "44 · numeric" },
];

export const Playground: Story = {
  name: "Playground · controls",
  parameters: {
    docs: {
      description: {
        story:
          "Controls drive one ThemeIcon inside a status-row frame at 480px, so size/variant/colour changes read against a real label + badge row instead of a floating tile.",
      },
    },
  },
  render: (args) =>
    solidStory(() => (
      <Frame width={480}>
        <Section
          label="Status row"
          note={`size="${String(args.size)}" · variant="${String(args.variant)}" · color="${String(args.color)}" · radius="${String(args.radius)}"`}
        >
          <Group
            gap="sm"
            align="center"
            style={{ border: "1px solid var(--color-fin-border)", "border-radius": "4px", background: "var(--color-fin-surface-alt)", padding: "8px" }}
          >
            <ThemeIcon size={args.size} color={args.color} variant={args.variant} radius={args.radius}>
              {args.children ?? <IconBolt size={16} />}
            </ThemeIcon>
            <Text size="sm" style={{ flex: 1, "min-width": 0 }}>Market data feed</Text>
            <Badge size="xs" color="success">live</Badge>
          </Group>
        </Section>
      </Frame>
    )),
};

export const SizesColoursAndVariants: Story = {
  name: "Sizes · colours · variants",
  parameters: {
    docs: {
      description: {
        story:
          "Every size, semantic colour (light and filled) and variant in one 880px frame as labelled sections, all carrying real icons from @/ui/icons — the same glyphs the app places, at the sizes the app uses.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <Frame width={880}>
        <Stack gap="md">
          <Section label="Sizes" note="Preset sizes map to 20 / 28 / 36 / 48 / 56px; numeric sizes pass through as px.">
            <Group gap="sm" align="flex-start" wrap="wrap">
              <For each={SIZE_ROWS}>
                {(row) => (
                  <Stack gap="xs" align="center">
                    <ThemeIcon size={row.size} color="primary" aria-label={`Icon ${row.label}`}>
                      <IconBolt size={16} />
                    </ThemeIcon>
                    <Text size="xs" c="dimmed">{row.label}</Text>
                  </Stack>
                )}
              </For>
            </Group>
          </Section>

          <Section label="Colours · light (default)" note="The default fill is the palette hue at its subtle tint.">
            <Group gap="sm" align="flex-start" wrap="wrap">
              <Stack gap="xs" align="center"><ThemeIcon color="primary" aria-label="Primary light"><IconBolt size={16} /></ThemeIcon><Text size="xs" c="dimmed">primary</Text></Stack>
              <Stack gap="xs" align="center"><ThemeIcon color="secondary" aria-label="Secondary light"><IconActivity size={16} /></ThemeIcon><Text size="xs" c="dimmed">secondary</Text></Stack>
              <Stack gap="xs" align="center"><ThemeIcon color="success" aria-label="Success light"><IconActivity size={16} /></ThemeIcon><Text size="xs" c="dimmed">success</Text></Stack>
              <Stack gap="xs" align="center"><ThemeIcon color="error" aria-label="Error light"><IconAlertCircle size={16} /></ThemeIcon><Text size="xs" c="dimmed">error</Text></Stack>
              <Stack gap="xs" align="center"><ThemeIcon color="warning" aria-label="Warning light"><IconAlertCircle size={16} /></ThemeIcon><Text size="xs" c="dimmed">warning</Text></Stack>
              <Stack gap="xs" align="center"><ThemeIcon color="info" aria-label="Info light"><IconRefresh size={16} /></ThemeIcon><Text size="xs" c="dimmed">info</Text></Stack>
            </Group>
          </Section>

          <Section label="Colours · filled" note="Filled uses the palette contrast text as a solid background.">
            <Group gap="sm" align="flex-start" wrap="wrap">
              <Stack gap="xs" align="center"><ThemeIcon variant="filled" color="primary" aria-label="Primary filled"><IconBolt size={16} /></ThemeIcon><Text size="xs" c="dimmed">primary</Text></Stack>
              <Stack gap="xs" align="center"><ThemeIcon variant="filled" color="success" aria-label="Success filled"><IconActivity size={16} /></ThemeIcon><Text size="xs" c="dimmed">success</Text></Stack>
              <Stack gap="xs" align="center"><ThemeIcon variant="filled" color="error" aria-label="Error filled"><IconAlertCircle size={16} /></ThemeIcon><Text size="xs" c="dimmed">error</Text></Stack>
              <Stack gap="xs" align="center"><ThemeIcon variant="filled" color="warning" aria-label="Warning filled"><IconAlertCircle size={16} /></ThemeIcon><Text size="xs" c="dimmed">warning</Text></Stack>
              <Stack gap="xs" align="center"><ThemeIcon variant="filled" color="info" aria-label="Info filled"><IconRefresh size={16} /></ThemeIcon><Text size="xs" c="dimmed">info</Text></Stack>
            </Group>
          </Section>

          <Section label="Variants" note="outline keeps a transparent background; default and white both use the paper background.">
            <Group gap="sm" align="flex-start" wrap="wrap">
              {(["light", "filled", "outline", "default", "white"] as const).map((variant) => (
                <Stack gap="xs" align="center">
                  <ThemeIcon variant={variant} color="primary" aria-label={`${variant} theme icon`}><IconBolt size={16} /></ThemeIcon>
                  <Text size="xs" c="dimmed">{variant}</Text>
                </Stack>
              ))}
            </Group>
          </Section>
        </Stack>
      </Frame>
    )),
};

export const UsageRows: Story = {
  name: "Usage · status rows",
  parameters: {
    docs: {
      description: {
        story:
          "ThemeIcon at its app usage size (sm, 28px) carrying real status glyphs: healthy feed, exposure warning, queued refresh — label and badge carry the meaning, the icon tile carries the glyph.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <Frame width={520}>
        <Section label="Status rows" note="Last check: frame pinned · 09:41 IST">
          <Stack gap="sm">
            <Group gap="sm" align="center" style={{ border: "1px solid var(--color-fin-border)", "border-radius": "4px", background: "var(--color-fin-surface-alt)", padding: "8px" }}>
              <ThemeIcon size="sm" variant="light" color="success" aria-label="Feed healthy"><IconActivity size={14} /></ThemeIcon>
              <Text size="sm" style={{ flex: 1, "min-width": 0 }}>Market data feed</Text>
              <Badge size="xs" color="success">live</Badge>
            </Group>
            <Group gap="sm" align="center" style={{ border: "1px solid var(--color-fin-border)", "border-radius": "4px", background: "var(--color-fin-surface-alt)", padding: "8px" }}>
              <ThemeIcon size="sm" variant="filled" color="warning" aria-label="Risk warning"><IconAlertCircle size={14} /></ThemeIcon>
              <Text size="sm" style={{ flex: 1, "min-width": 0 }}>Exposure cap near limit</Text>
              <Badge size="xs" color="warning">review</Badge>
            </Group>
            <Group gap="sm" align="center" style={{ border: "1px solid var(--color-fin-border)", "border-radius": "4px", background: "var(--color-fin-surface-alt)", padding: "8px" }}>
              <ThemeIcon size="sm" variant="outline" color="info" radius="xl" aria-label="Refresh in progress"><IconRefresh size={14} /></ThemeIcon>
              <Text size="sm" style={{ flex: 1, "min-width": 0 }}>Snapshot refresh</Text>
              <Badge size="xs" color="info">queued</Badge>
            </Group>
          </Stack>
        </Section>
      </Frame>
    )),
};
