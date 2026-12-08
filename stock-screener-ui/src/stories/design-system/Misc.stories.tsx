import type { Meta, StoryObj } from "@storybook/html-vite";
import { solidStory } from "@/stories/solidStory";
import {
  Avatar, Badge, CloseButton, Divider, Flex, Group, Stack, Text, ThemeIcon,
} from "@/ui";
import * as palette from "@/ui/palette";
import { ComponentIndex, FamilyFooter, FamilyHero, FamilyPage, SpecimenPanel, type FamilyComponentRef } from "./FamilyLanding";

const meta: Meta = {
  title: "Design System/Misc",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "Family landing page for the small finishing pieces: Avatar, ThemeIcon and CloseButton. Each has its own page under Design System/Components/Misc; this page is an index plus two composed examples showing them in panel chrome.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

const components: FamilyComponentRef[] = [
  { id: "design-system-components-misc-avatar--docs", name: "Avatar", note: "Initials, tone and size steps" },
  { id: "design-system-components-misc-closebutton--docs", name: "CloseButton", note: "Dismiss control in three sizes" },
  { id: "design-system-components-misc-themeicon--docs", name: "ThemeIcon", note: "Toned icon tile with variants" },
];

const PanelChromeSpecimen = () => (
  <Flex gap="md" align="center" wrap="wrap" style={{ "max-width": "720px", padding: "12px", background: palette.SURFACE_ALT }}>
    <ThemeIcon color="primary">↻</ThemeIcon>
    <Stack gap="xs" style={{ "min-width": "220px", flex: 1 }}>
      <Text size="sm" fw={600}>Replay session</Text>
      <Text size="xs" c="dimmed">Icon, initials and dismiss control in one header row.</Text>
    </Stack>
    <Badge variant="light" color="success">READY</Badge>
    <Avatar color="primary">AS</Avatar>
    <CloseButton aria-label="Close replay session" />
  </Flex>
);

export const FamilyLanding: Story = {
  render: () =>
    solidStory(() => (
      <FamilyPage>
        <FamilyHero
          name="Misc"
          count={components.length}
          caption="panel chrome"
          purpose="The small finishing pieces that keep panels consistent: Avatar for an account or desk identity, ThemeIcon for a toned glyph tile and CloseButton for dismissal. They are deliberately quiet so they never compete with the data beside them."
          specimen={<PanelChromeSpecimen />}
        />
        <ComponentIndex items={components} />
        <SpecimenPanel title="Avatars" note="Initials with tone and size steps; no image assets required.">
          <Group gap="md" align="center" wrap="wrap">
            <Avatar>AS</Avatar>
            <Avatar color="primary">N</Avatar>
            <Avatar color="success">P</Avatar>
            <Avatar color="error">L</Avatar>
            <Avatar size="xs">xs</Avatar>
            <Avatar size="sm">sm</Avatar>
            <Avatar size="lg">lg</Avatar>
            <Avatar size={56}>56</Avatar>
          </Group>
        </SpecimenPanel>
        <SpecimenPanel title="Theme icons and close buttons" note="Toned tiles and dismiss controls carry their role as a caption, not a bare glyph.">
          <Stack gap="md">
            <Group gap="md" align="flex-start" wrap="wrap">
              <Stack gap="xs" align="center">
                <ThemeIcon color="primary">↻</ThemeIcon>
                <Text size="xs" c="dimmed">primary</Text>
              </Stack>
              <Stack gap="xs" align="center">
                <ThemeIcon color="success" variant="light">✓</ThemeIcon>
                <Text size="xs" c="dimmed">success</Text>
              </Stack>
              <Stack gap="xs" align="center">
                <ThemeIcon color="warning" variant="outline">!</ThemeIcon>
                <Text size="xs" c="dimmed">warning</Text>
              </Stack>
              <Stack gap="xs" align="center">
                <ThemeIcon color="error" variant="filled">×</ThemeIcon>
                <Text size="xs" c="dimmed">error</Text>
              </Stack>
              <Stack gap="xs" align="center">
                <ThemeIcon size="lg">Σ</ThemeIcon>
                <Text size="xs" c="dimmed">lg</Text>
              </Stack>
              <Stack gap="xs" align="center">
                <ThemeIcon size="xl" radius="xl">∞</ThemeIcon>
                <Text size="xs" c="dimmed">xl</Text>
              </Stack>
            </Group>
            <Divider />
            <Group gap="md" align="flex-start" wrap="wrap">
              <Stack gap="xs" align="center">
                <CloseButton aria-label="Close, default size" />
                <Text size="xs" c="dimmed">default</Text>
              </Stack>
              <Stack gap="xs" align="center">
                <CloseButton size="sm" aria-label="Close, small size" />
                <Text size="xs" c="dimmed">sm</Text>
              </Stack>
              <Stack gap="xs" align="center">
                <CloseButton size="lg" aria-label="Close, large size" />
                <Text size="xs" c="dimmed">lg</Text>
              </Stack>
              <Stack gap="xs" align="center">
                <CloseButton variant="filled" aria-label="Close, filled" />
                <Text size="xs" c="dimmed">filled</Text>
              </Stack>
              <Stack gap="xs" align="center">
                <CloseButton variant="outline" aria-label="Close, outline" />
                <Text size="xs" c="dimmed">outline</Text>
              </Stack>
              <Stack gap="xs" align="center">
                <CloseButton disabled aria-label="Close, disabled" />
                <Text size="xs" c="dimmed">disabled</Text>
              </Stack>
            </Group>
          </Stack>
        </SpecimenPanel>
        <FamilyFooter source="src/ui" pages="src/stories/components/Misc" />
      </FamilyPage>
    )),
};
