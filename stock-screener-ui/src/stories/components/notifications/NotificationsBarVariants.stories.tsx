import type { Meta, StoryObj } from "@storybook/html-vite";
import { For, Show, type JSX } from "solid-js";
import { ActionIcon, Badge, Box, Button, Chip, Group, Stack, Text } from "@/ui";
import { IconChevronRight, IconX } from "@/ui/icons";
import * as palette from "@/ui/palette";
import { solidStory } from "@/stories/solidStory";
import { Frame } from "./storyFrame";

/**
 * Design-picker specimens for the notifications drawer bar (V886). Fixed
 * 420px right-panel frames with mock chrome only — no live store, no portal,
 * no network; header buttons are inert. Colours are palette / fin tokens.
 * Rows are shortened echoes of the V1 compact row and V2 severity-rail card
 * from NotificationCardVariants; the shipped drawer is storied via the
 * notifier surfaces and its source of truth is NotificationsDrawer.tsx.
 */

type Severity = "info" | "warning" | "high" | "critical";

interface MockRow {
  id: string;
  entity: string;
  typeLabel: string;
  severity: Severity;
  title: string;
  body: string;
  value?: string;
  valueTone: "success" | "error" | "warning" | "info" | "secondary";
  timeAgo: string;
  unread: boolean;
}

const noop = () => undefined;

const KALYANIFRG: MockRow = {
  id: "bar-kalyanifrg",
  entity: "KALYANIFRG",
  typeLabel: "Day move",
  severity: "warning",
  title: "Day move crossed the +5% watch threshold",
  body: "Day move +5.3% vs previous close.",
  value: "+5.3%",
  valueTone: "success",
  timeAgo: "2m ago",
  unread: true,
};

const RELIANCE: MockRow = {
  id: "bar-reliance",
  entity: "RELIANCE",
  typeLabel: "Watch · price cross",
  severity: "warning",
  title: "Watched price crossed ₹1,305.3",
  body: "Watch alert triggered at ₹1,305.3.",
  value: "₹1,305.3",
  valueTone: "warning",
  timeAgo: "21m ago",
  unread: true,
};

const SECTOR: MockRow = {
  id: "bar-sector",
  entity: "Consumer Durables",
  typeLabel: "Sector velocity",
  severity: "high",
  title: "Sector velocity bearish, signed turnover -304 cr",
  body: "Bearish velocity at RelVol 1.0x, signed turnover -304 cr.",
  value: "-304 cr",
  valueTone: "error",
  timeAgo: "Yesterday",
  unread: true,
};

const NIFTY: MockRow = {
  id: "bar-nifty",
  entity: "NIFTY",
  typeLabel: "Index level cross",
  severity: "info",
  title: "Index level cross — 25,810",
  body: "NIFTY crossed the 25,810 level.",
  value: "25,810",
  valueTone: "info",
  timeAgo: "14m ago",
  unread: true,
};

const IOC: MockRow = {
  id: "bar-ioc",
  entity: "IOC",
  typeLabel: "Pattern breakout",
  severity: "info",
  title: "Pattern breakout — continuous_cross",
  body: "Breakout confirmed on a closing basis.",
  valueTone: "info",
  timeAgo: "Yesterday",
  unread: false,
};

const SEVERITY_COLOR: Record<Severity, string> = {
  info: palette.INFO,
  warning: palette.WARNING,
  high: palette.NEGATIVE,
  critical: palette.NEGATIVE,
};

const SEVERITY_DOT_CLASS: Record<Severity, string> = {
  info: "bg-fin-info",
  warning: "bg-fin-warning",
  high: "bg-fin-negative",
  critical: "bg-fin-negative",
};

const SEVERITY_LABEL: Record<Severity, string> = {
  info: "info",
  warning: "warning",
  high: "high",
  critical: "critical",
};

const FILTER_CHIPS = [
  { id: "all", label: "All · 12", active: true },
  { id: "unread", label: "Unread · 4", active: false },
  { id: "symbols", label: "Symbols · 7", active: false },
  { id: "sectors", label: "Sectors · 3", active: false },
  { id: "patterns", label: "Patterns · 2", active: false },
];

function Dot(props: { severity: Severity }): JSX.Element {
  return (
    <span
      aria-hidden="true"
      className={`inline-block size-2 shrink-0 rounded-full ${SEVERITY_DOT_CLASS[props.severity]}`}
    />
  );
}

function GearGlyph(): JSX.Element {
  return (
    <span aria-hidden="true" className="text-ui-label">⚙</span>
  );
}

function VariantCaption(props: { name: string; note: string }): JSX.Element {
  return (
    <Stack gap="xs">
      <Text size="sm" fw={700}>{props.name}</Text>
      <Text size="xs" c="secondary">{props.note}</Text>
    </Stack>
  );
}

function VariantPanel(props: {
  name: string;
  note: string;
  meta: string;
  testId: string;
  children: JSX.Element;
}): JSX.Element {
  return (
    <Frame width={420}>
      <div data-testid={props.testId}>
        <Stack gap="sm">
          <VariantCaption name={props.name} note={props.note} />
          <Text size="xs" c="secondary" className="font-mono">{props.meta}</Text>
          <Box style={{ width: "420px", "max-width": "100%", "overflow-x": "auto" }}>
            {props.children}
          </Box>
        </Stack>
      </div>
    </Frame>
  );
}

function DrawerFrame(props: { header: JSX.Element; children: JSX.Element }): JSX.Element {
  return (
    <Box
      role="dialog"
      aria-label="Notifications (4)"
      style={{
        width: "420px",
        "max-width": "100%",
        background: palette.SURFACE,
        border: `1px solid ${palette.BORDER}`,
        "border-radius": "10px",
        overflow: "hidden",
        "box-shadow": palette.ELEVATION_DRAWER,
      }}
    >
      {props.header}
      {props.children}
    </Box>
  );
}

/** Shortened echo of the current drawer row (entity + type, title, body, severity/time footer). */
function CurrentRow(props: { row: MockRow; last?: boolean }): JSX.Element {
  const r = props.row;
  return (
    <Box
      className="px-3 py-2"
      style={props.last ? undefined : { "border-bottom": `1px solid ${palette.BORDER}` }}
    >
      <Stack gap="xs">
        <Group align="center" gap="xs" className="min-w-0">
          <Text size="sm" fw={600} truncate title={r.entity} className="min-w-0">{r.entity}</Text>
          <span className="shrink-0">
            <Badge size="xs" color="secondary">{r.typeLabel}</Badge>
          </span>
        </Group>
        <Text size="sm" className="text-pretty">{r.title}</Text>
        <Text size="xs" c="secondary" truncate title={r.body}>{r.body}</Text>
        <Group justify="space-between" align="center" gap="sm">
          <Group align="center" gap="xs">
            <Dot severity={r.severity} />
            <Text size="xs" c="secondary">{SEVERITY_LABEL[r.severity]}</Text>
            <Show when={r.unread}>
              <Text size="xs" fw={600}>Unread</Text>
            </Show>
          </Group>
          <Text size="xs" c="secondary" className="font-mono tabular-nums">{r.timeAgo}</Text>
        </Group>
      </Stack>
    </Box>
  );
}

/** Shortened V1 compact row for the filtered bar. */
function CompactRow(props: { row: MockRow; last?: boolean }): JSX.Element {
  const r = props.row;
  return (
    <Box
      className="px-3 py-2"
      style={props.last ? undefined : { "border-bottom": `1px solid ${palette.BORDER}` }}
    >
      <Group justify="space-between" align="center" gap="sm" style={{ width: "100%" }}>
        <Group align="center" gap="xs" className="min-w-0">
          <Dot severity={r.severity} />
          <Text size="sm" fw={600} truncate title={r.entity} className="min-w-0">{r.entity}</Text>
          <Show when={r.value}>
            <Text size="sm" fw={600} c={r.valueTone} className="shrink-0 font-mono tabular-nums">{r.value}</Text>
          </Show>
          <Text size="xs" c="secondary" truncate title={r.typeLabel} className="min-w-0">{r.typeLabel}</Text>
        </Group>
        <Group align="center" gap="xs" className="shrink-0">
          <Text size="xs" c="secondary" className="font-mono tabular-nums">{r.timeAgo}</Text>
          <IconChevronRight size={16} color={palette.TEXT_MUTED} />
        </Group>
      </Group>
    </Box>
  );
}

/** Shortened V2 severity-rail row (no action row) for the grouped bar. */
function RailRow(props: { row: MockRow; last?: boolean }): JSX.Element {
  const r = props.row;
  return (
    <Box
      style={{
        display: "flex",
        ...(props.last ? {} : { "border-bottom": `1px solid ${palette.BORDER}` }),
      }}
    >
      <span
        aria-hidden="true"
        style={{ width: "3px", "flex-shrink": "0", background: SEVERITY_COLOR[r.severity] }}
      />
      <Box className="min-w-0 flex-1 px-3 py-2">
        <Stack gap="xs">
          <Group justify="space-between" align="center" gap="sm">
            <Text size="sm" className="min-w-0" truncate title={`${r.entity} — ${r.title}`}>
              <span style={{ "font-weight": "600" }}>{r.entity}</span> — {r.title}
            </Text>
            <Show when={r.unread} fallback={<Text size="xs" c="secondary" className="shrink-0">Read</Text>}>
              <span className="shrink-0">
                <Badge size="xs" color="warning">Unread</Badge>
              </span>
            </Show>
          </Group>
          <Group justify="space-between" align="center" gap="sm">
            <Text size="xs" c="secondary">{r.typeLabel}</Text>
            <Text size="xs" c="secondary" className="font-mono tabular-nums">{r.timeAgo}</Text>
          </Group>
        </Stack>
      </Box>
    </Box>
  );
}

function SectionBar(props: { label: string; summary: string }): JSX.Element {
  return (
    <Box
      className="px-3 py-1"
      style={{
        background: palette.SURFACE_ALT,
        "border-bottom": `1px solid ${palette.BORDER}`,
      }}
    >
      <Group justify="space-between" align="center" gap="sm">
        <Text size="xs" fw={600} className="uppercase">{props.label}</Text>
        <Text size="xs" c="secondary">{props.summary}</Text>
      </Group>
    </Box>
  );
}

const meta: Meta = {
  title: "Notifications/Drawer Bar Variants",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "Design-picker specimens for the notifications drawer bar (V886): three header " +
          "treatments inside a fixed 420px right-panel frame with mock chrome only — no live " +
          "store, no portal, no network. Rows reuse the same frozen mock events as the card " +
          "variants (KALYANIFRG +5.3% day move, Consumer Durables sector velocity at -304 cr / " +
          "RelVol 1.0x, IOC pattern breakout continuous_cross, NIFTY index cross 25,810, " +
          "RELIANCE watch cross at 1,305.3) shortened to drawer density. The shipped drawer " +
          "header is B1; B2/B3 are alternatives to evaluate, not wired behaviour.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

export const B1CurrentSlideOverHeader: Story = {
  name: "B1 — Current slide-over header",
  render: () =>
    solidStory(() => (
      <VariantPanel
        name="B1 — Current slide-over header"
        note="Matches the shipped drawer exactly; the two-row header costs vertical space before the first alert."
        meta="Notifications (4) · Mark all read · Clear all · gear · close"
        testId="story-notifbar-b1-frame"
      >
        <DrawerFrame
          header={
            <Box
              className="px-3 py-2"
              style={{ "border-bottom": `1px solid ${palette.BORDER}` }}
            >
              <Group justify="space-between" align="center" gap="xs">
                <Text size="sm" fw={600}>Notifications (4)</Text>
                <ActionIcon
                  variant="subtle"
                  size="sm"
                  aria-label="Close notifications"
                  onClick={noop}
                >
                  <IconX size={16} />
                </ActionIcon>
              </Group>
              <Group justify="space-between" align="center" gap="xs" className="mt-1">
                <Group align="center" gap="xs">
                  <Button variant="subtle" size="xs" onClick={noop}>Mark all read</Button>
                  <Button variant="subtle" size="xs" onClick={noop}>Clear all</Button>
                </Group>
                <ActionIcon
                  variant="subtle"
                  size="sm"
                  aria-label="Notification preferences"
                  onClick={noop}
                >
                  <GearGlyph />
                </ActionIcon>
              </Group>
            </Box>
          }
        >
          <For each={[KALYANIFRG, RELIANCE, SECTOR, IOC]}>
            {(row, i) => <CurrentRow row={row} last={i() === 3} />}
          </For>
        </DrawerFrame>
      </VariantPanel>
    )),
};

export const B2CompactHeaderFilterChips: Story = {
  name: "B2 — Compact header + filter chips",
  render: () =>
    solidStory(() => (
      <VariantPanel
        name="B2 — Compact header + filter chips"
        note="One-row header plus All/Unread/Symbols/Sectors/Patterns filters tame a mixed feed; Clear all is demoted out of the header."
        meta="single-row header · filter chip counts · shortened compact rows"
        testId="story-notifbar-b2-frame"
      >
        <DrawerFrame
          header={
            <Box style={{ "border-bottom": `1px solid ${palette.BORDER}` }}>
              <Box className="px-3 py-2">
                <Group justify="space-between" align="center" gap="xs">
                  <Text size="sm" fw={600}>Notifications (4)</Text>
                  <Group align="center" gap="xs">
                    <Button variant="subtle" size="xs" onClick={noop}>Mark all read</Button>
                    <ActionIcon
                      variant="subtle"
                      size="sm"
                      aria-label="Notification preferences"
                      onClick={noop}
                    >
                      <GearGlyph />
                    </ActionIcon>
                    <ActionIcon
                      variant="subtle"
                      size="sm"
                      aria-label="Close notifications"
                      onClick={noop}
                    >
                      <IconX size={16} />
                    </ActionIcon>
                  </Group>
                </Group>
              </Box>
              <Box
                className="px-3 py-2"
                style={{ "border-top": `1px solid ${palette.BORDER}` }}
              >
                <Group align="center" gap="xs" wrap="wrap">
                  <For each={FILTER_CHIPS}>
                    {(chip) => (
                      <Chip size="xs" checked={chip.active} onChange={noop}>
                        {chip.label}
                      </Chip>
                    )}
                  </For>
                </Group>
              </Box>
            </Box>
          }
        >
          <For each={[KALYANIFRG, RELIANCE, NIFTY, SECTOR]}>
            {(row, i) => <CompactRow row={row} last={i() === 3} />}
          </For>
        </DrawerFrame>
      </VariantPanel>
    )),
};

export const B3GroupedSectionHeader: Story = {
  name: "B3 — Grouped-section header",
  render: () =>
    solidStory(() => (
      <VariantPanel
        name="B3 — Grouped-section header"
        note="Today/Yesterday section labels pre-group by age; the per-section counts repeat the header unread count."
        meta="compact header · Today/Yesterday section bars with counts · shortened rail rows"
        testId="story-notifbar-b3-frame"
      >
        <DrawerFrame
          header={
            <Box
              className="px-3 py-2"
              style={{ "border-bottom": `1px solid ${palette.BORDER}` }}
            >
              <Group justify="space-between" align="center" gap="xs">
                <Text size="sm" fw={600}>Notifications (4)</Text>
                <Group align="center" gap="xs">
                  <Button variant="subtle" size="xs" onClick={noop}>Mark all read</Button>
                  <ActionIcon
                    variant="subtle"
                    size="sm"
                    aria-label="Notification preferences"
                    onClick={noop}
                  >
                    <GearGlyph />
                  </ActionIcon>
                  <ActionIcon
                    variant="subtle"
                    size="sm"
                    aria-label="Close notifications"
                    onClick={noop}
                  >
                    <IconX size={16} />
                  </ActionIcon>
                </Group>
              </Group>
            </Box>
          }
        >
          <SectionBar label="Today" summary="3 alerts · 3 unread" />
          <For each={[KALYANIFRG, RELIANCE, NIFTY]}>
            {(row, i) => <RailRow row={row} last={i() === 2} />}
          </For>
          <SectionBar label="Yesterday" summary="2 alerts · 1 unread" />
          <For each={[SECTOR, IOC]}>
            {(row, i) => <RailRow row={row} last={i() === 1} />}
          </For>
        </DrawerFrame>
      </VariantPanel>
    )),
};

export const EmptyDrawer: Story = {
  name: "Empty — drawer with no alerts",
  parameters: {
    docs: {
      description: {
        story:
          "The B1 header at count zero inside the same fixed 420px drawer frame: Mark all read / Clear all stay visible but the list area carries 'No notifications' copy instead of rows.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <VariantPanel
        name="Empty — no alerts"
        note="Header count drops to zero; the body must say the tray is empty rather than rendering a blank drawer."
        meta="420px drawer · B1 header (0) · empty copy in the list area"
        testId="story-notifbar-empty-frame"
      >
        <DrawerFrame
          header={
            <Box className="px-3 py-2" style={{ "border-bottom": `1px solid ${palette.BORDER}` }}>
              <Group justify="space-between" align="center" gap="xs">
                <Text size="sm" fw={600}>Notifications (0)</Text>
                <ActionIcon variant="subtle" size="sm" aria-label="Close notifications" onClick={noop}>
                  <IconX size={16} />
                </ActionIcon>
              </Group>
              <Group justify="space-between" align="center" gap="xs" className="mt-1">
                <Group align="center" gap="xs">
                  <Button variant="subtle" size="xs" onClick={noop}>Mark all read</Button>
                  <Button variant="subtle" size="xs" onClick={noop}>Clear all</Button>
                </Group>
                <ActionIcon variant="subtle" size="sm" aria-label="Notification preferences" onClick={noop}>
                  <GearGlyph />
                </ActionIcon>
              </Group>
            </Box>
          }
        >
          <Box className="px-3 py-6" style={{ "text-align": "center" }}>
            <Stack gap="xs" align="center">
              <Text size="sm" fw={600}>No notifications</Text>
              <Text size="xs" c="secondary" className="text-pretty">
                No alerts yet — day moves, sector velocity and pattern breakouts will land here as they fire.
              </Text>
            </Stack>
          </Box>
        </DrawerFrame>
      </VariantPanel>
    )),
};
