import type { Meta, StoryObj } from "@storybook/html-vite";
import { solidStory } from "@/stories/solidStory";
import { Avatar, Badge, Group, Stack, Text } from "@/ui";
import { AVATAR_IMAGE, Frame, Section, STORY_USERS } from "./fixtures";

const meta: Meta = {
  title: "Design System/Components/Misc/Avatar",
  tags: ["autodocs"],
  component: Avatar as unknown as Meta["component"],
  parameters: {
    docs: {
      description: {
        component:
          "Avatar is a circular-by-default image or initials badge. `size` takes xs/sm/md/lg/xl or a number (default 40px), `color` picks a semantic fill, and `radius` switches the corner treatment. With no `src` the label comes from `children`, else from `alt` initialised to the first letter of up to two words, else a question mark. Setting `src` always renders an `<img>` — there is no load-error fallback in the component, so the fallback section shows the real fallback paths (absent src, null src, no label at all) alongside a local data-URI photo. There is no loading state in the component.",
      },
    },
  },
  argTypes: {
    size: {
      control: "select",
      options: ["xs", "sm", "md", "lg", "xl", 56],
      description: "Preset size or numeric px; presets are xs 24 · sm 32 · md 40 · lg 48 · xl 56.",
    },
    color: {
      control: "select",
      options: ["primary", "secondary", "success", "error", "warning", "info", "danger"],
      description: "Semantic fill. Unset uses the neutral surface with text ink.",
    },
    radius: { control: "select", options: ["xs", "sm", "md", "lg", "xl"], description: "Corner treatment." },
    src: { control: "text", description: "Image URL or data URI. When set, an <img> replaces the label." },
    alt: { control: "text", description: "Image alt text; without children it also supplies the initials." },
    children: { control: "text", description: "Explicit label; overrides alt-derived initials." },
  },
  args: { size: "md", color: "primary", alt: "Ada Lovelace" },
};
export default meta;
type Story = StoryObj;

export const Playground: Story = {
  name: "Playground · controls",
  parameters: {
    docs: {
      description: {
        story:
          "Controls drive one avatar at the default md (40px) size, staged inside a member-row frame at its real 560px usage width so the specimen reads in context, not as a floating glyph.",
      },
    },
  },
  render: (args) =>
    solidStory(() => (
      <Frame width={560}>
        <Section
          label="Playground"
          note={`${String(args.src ? "Photo shown" : "Initials shown")} · size="${String(args.size)}" · color="${String(args.color)}" · radius="${String(args.radius ?? "default (xl)")}"`}
        >
          <Group
            gap="sm"
            align="center"
            style={{ border: "1px solid var(--color-fin-border)", "border-radius": "4px", background: "var(--color-fin-surface-alt)", padding: "8px" }}
          >
            <Avatar
              size={args.size}
              color={args.color}
              radius={args.radius}
              src={args.src ?? null}
              alt={args.alt ?? "Avatar"}
            >
              {args.children ?? undefined}
            </Avatar>
            <Stack gap="0" style={{ flex: 1, "min-width": 0 }}>
              <Text size="sm" fw={600}>{String(args.alt ?? "Avatar")}</Text>
              <Text size="xs" c="dimmed">Set a photo URL in controls to swap initials for the image</Text>
            </Stack>
          </Group>
        </Section>
      </Frame>
    )),
};

export const SizesColorsAndFallback: Story = {
  name: "Sizes · colours · initials & fallback",
  parameters: {
    docs: {
      description: {
        story:
          "All variant families in one 880px page frame, grouped as labelled sections: preset sizes, semantic colours, then the initials/fallback paths (name-derived initials, explicit label, photo, null/absent src, and the no-label question mark).",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <Frame width={880}>
        <Stack gap="md">
          <Section label="Sizes" note="Five preset sizes (xs 24 · sm 32 · md 40 · lg 48 · xl 56px), plus a custom numeric size.">
            <Group gap="sm" align="flex-start" wrap="wrap">
              <Stack gap="xs" align="center"><Avatar size="xs" color="primary" alt="Ada Lovelace" /> <Text size="xs" c="dimmed">xs · 24</Text></Stack>
              <Stack gap="xs" align="center"><Avatar size="sm" color="primary" alt="Ada Lovelace" /> <Text size="xs" c="dimmed">sm · 32</Text></Stack>
              <Stack gap="xs" align="center"><Avatar size="md" color="primary" alt="Ada Lovelace" /> <Text size="xs" c="dimmed">md · 40</Text></Stack>
              <Stack gap="xs" align="center"><Avatar size="lg" color="primary" alt="Ada Lovelace" /> <Text size="xs" c="dimmed">lg · 48</Text></Stack>
              <Stack gap="xs" align="center"><Avatar size="xl" color="primary" alt="Ada Lovelace" /> <Text size="xs" c="dimmed">xl · 56</Text></Stack>
              <Stack gap="xs" align="center"><Avatar size={56} color="primary" alt="Ada Lovelace" /> <Text size="xs" c="dimmed">custom · 56</Text></Stack>
            </Group>
          </Section>

          <Section label="Semantic colours" note="Each fill maps to one semantic role; without a colour the avatar uses the neutral surface.">
            <Group gap="sm" align="flex-start" wrap="wrap">
              <Stack gap="xs" align="center"><Avatar color="primary" alt="Priya Nair" /> <Text size="xs" c="dimmed">primary</Text></Stack>
              <Stack gap="xs" align="center"><Avatar color="secondary" alt="Second User" /> <Text size="xs" c="dimmed">secondary</Text></Stack>
              <Stack gap="xs" align="center"><Avatar color="success" alt="Suresh Kumar" /> <Text size="xs" c="dimmed">success</Text></Stack>
              <Stack gap="xs" align="center"><Avatar color="error" alt="Error Case" /> <Text size="xs" c="dimmed">error</Text></Stack>
              <Stack gap="xs" align="center"><Avatar color="warning" alt="Warning Case" /> <Text size="xs" c="dimmed">warning</Text></Stack>
              <Stack gap="xs" align="center"><Avatar color="info" alt="Info Case" /> <Text size="xs" c="dimmed">info</Text></Stack>
              <Stack gap="xs" align="center"><Avatar color="danger" alt="Danger Case" /> <Text size="xs" c="dimmed">danger</Text></Stack>
              <Stack gap="xs" align="center"><Avatar alt="Neutral User" /> <Text size="xs" c="dimmed">neutral</Text></Stack>
            </Group>
          </Section>

          <Section
            label="Initials derived from the name"
            note="No children: initials come from the first letters of up to two words of `alt`."
          >
            <Group gap="sm" align="flex-start" wrap="wrap">
              <Stack gap="xs" align="center"><Avatar alt="Ada Lovelace" /> <Text size="xs" c="dimmed">Ada Lovelace → AL</Text></Stack>
              <Stack gap="xs" align="center"><Avatar alt="Nifty Fifty" color="success" /> <Text size="xs" c="dimmed">Nifty Fifty → NF</Text></Stack>
              <Stack gap="xs" align="center"><Avatar alt="Single" color="info" /> <Text size="xs" c="dimmed">Single → S</Text></Stack>
              <Stack gap="xs" align="center"><Avatar color="warning">AS</Avatar> <Text size="xs" c="dimmed">explicit label AS</Text></Stack>
            </Group>
          </Section>

          <Section
            label="Photo or initials — fallback paths"
            note="A supplied photo replaces the label; null/absent src falls back to initials; no label at all renders the question mark."
          >
            <Group gap="sm" align="flex-start" wrap="wrap">
              <Stack gap="xs" align="center"><Avatar src={AVATAR_IMAGE} alt="Ada Lovelace" /> <Text size="xs" c="dimmed">with photo</Text></Stack>
              <Stack gap="xs" align="center"><Avatar src={AVATAR_IMAGE} alt="Ada Lovelace" size="lg" /> <Text size="xs" c="dimmed">with photo · lg</Text></Stack>
              <Stack gap="xs" align="center"><Avatar src={null} alt="Ada Lovelace" /> <Text size="xs" c="dimmed">src=null → initials</Text></Stack>
              <Stack gap="xs" align="center"><Avatar alt="Ada Lovelace" /> <Text size="xs" c="dimmed">no src → initials</Text></Stack>
              <Stack gap="xs" align="center"><Avatar color="info" alt="" /> <Text size="xs" c="dimmed">empty (no label)</Text></Stack>
            </Group>
          </Section>
        </Stack>
      </Frame>
    )),
};

export const UsageRows: Story = {
  name: "Usage · member rows",
  parameters: {
    docs: {
      description: {
        story:
          "Avatar at its real usage size (sm, 32px) inside member rows: photo, initials and initials again, each with name, sub-line and a presence badge. The frame is 560px, the row width used in settings/workspace lists.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <Frame width={560}>
        <Section label="Workspace members" note="Photo where available, name-derived initials otherwise.">
          <Stack gap="sm">
            {STORY_USERS.map((user) => (
              <Group
                gap="sm"
                align="center"
                style={{ border: "1px solid var(--color-fin-border)", "border-radius": "4px", background: "var(--color-fin-surface-alt)", padding: "8px" }}
              >
                {user.photo ? (
                  <Avatar src={AVATAR_IMAGE} alt={user.name} size="sm" />
                ) : (
                  <Avatar alt={user.name} size="sm" color={user.badgeColor === "success" ? "info" : "secondary"} />
                )}
                <Stack gap="0" style={{ flex: 1, "min-width": 0 }}>
                  <Text size="sm" fw={600}>{user.name}</Text>
                  <Text size="xs" c="dimmed">{user.sub}</Text>
                </Stack>
                <Badge size="xs" color={user.badgeColor}>{user.badge}</Badge>
              </Group>
            ))}
          </Stack>
        </Section>
      </Frame>
    )),
};
