import type { Meta, StoryObj } from "@storybook/html-vite";
import { For, Show, type JSX } from "solid-js";
import { ActionIcon, Badge, Box, Button, Group, Stack, Text } from "@/ui";
import {
  IconActivity,
  IconAlertTriangle,
  IconArrowDown,
  IconBellRinging,
  IconSearch,
  IconTarget,
  IconX,
} from "@/ui/icons";
import { IconFilter } from "@/components/common/Icons";
import * as palette from "@/ui/palette";
import { solidStory } from "@/stories/solidStory";
import { Frame } from "./storyFrame";

/**
 * Lane D2 — MODERN SAAS design proposal (Linear/Height-grade). Static mock
 * rows only: no live store, no network, buttons inert. Calm hierarchy,
 * generous spacing, subtle borders, one accent per severity, readable at
 * arm's length. Every hue derives from the palette (alpha tints only).
 */

type Severity = "info" | "warning" | "high" | "critical";
type Tone = "success" | "error" | "warning" | "info";

interface MockEvent {
  id: string;
  entity: string;
  typeLabel: string;
  severity: Severity;
  title: string;
  body: string;
  value?: string;
  valueTone: Tone;
  timeAgo: string;
  unread: boolean;
  icon: "alert" | "down" | "target" | "activity" | "bell";
}

const noop = () => undefined;

const KALYANIFRG: MockEvent = {
  id: "d2-kalyanifrg",
  entity: "KALYANIFRG",
  typeLabel: "Day move",
  severity: "warning",
  title: "KALYANIFRG — Day move +5.3%",
  body: "Day move +5.3% vs previous close, flagged by the momentum watch scanner at the open bell.",
  value: "+5.3%",
  valueTone: "success",
  timeAgo: "2m ago",
  unread: true,
  icon: "alert",
};

const SECTOR: MockEvent = {
  id: "d2-sector-velocity",
  entity: "Consumer Durables",
  typeLabel: "Sector velocity",
  severity: "high",
  title: "Consumer Durables — Bearish",
  body: "Bearish velocity at RelVol 1.0x with signed turnover of −₹304 cr across the basket.",
  value: "−₹304 cr",
  valueTone: "error",
  timeAgo: "9m ago",
  unread: true,
  icon: "down",
};

const IOC: MockEvent = {
  id: "d2-ioc-breakout",
  entity: "IOC",
  typeLabel: "Pattern breakout",
  severity: "info",
  title: "IOC — Pattern breakout",
  body: "Breakout confirmed on a closing basis after the continuous cross setup.",
  valueTone: "info",
  timeAgo: "26m ago",
  unread: false,
  icon: "target",
};

const NIFTY: MockEvent = {
  id: "d2-nifty-cross",
  entity: "NIFTY",
  typeLabel: "Index level cross",
  severity: "info",
  title: "NIFTY — Crossed 25,810",
  body: "NIFTY crossed the 25,810 level watched on the index panel.",
  value: "25,810",
  valueTone: "info",
  timeAgo: "14m ago",
  unread: true,
  icon: "activity",
};

const RELIANCE: MockEvent = {
  id: "d2-reliance-watch",
  entity: "RELIANCE",
  typeLabel: "Watch · price cross",
  severity: "warning",
  title: "RELIANCE — Crossed ₹1,305.3",
  body: "Watch alert triggered as RELIANCE crossed ₹1,305.3 on the intraday tape.",
  value: "₹1,305.3",
  valueTone: "warning",
  timeAgo: "21m ago",
  unread: false,
  icon: "bell",
};

const ALL_EVENTS: MockEvent[] = [KALYANIFRG, SECTOR, NIFTY, RELIANCE, IOC];

const SEVERITY_COLOR: Record<Severity, string> = {
  info: palette.INFO,
  warning: palette.WARNING,
  high: palette.NEGATIVE,
  critical: palette.NEGATIVE,
};

const VALUE_COLOR: Record<Tone, string> = {
  success: palette.POSITIVE,
  error: palette.NEGATIVE,
  warning: palette.WARNING,
  info: palette.INFO,
};

const DOT_CLASS: Record<Severity, string> = {
  info: "bg-fin-info",
  warning: "bg-fin-warning",
  high: "bg-fin-negative",
  critical: "bg-fin-negative",
};

function SeverityIcon(props: { kind: MockEvent["icon"]; color: string }): JSX.Element {
  switch (props.kind) {
    case "alert":
      return <IconAlertTriangle size={20} color={props.color} />;
    case "down":
      return <IconArrowDown size={20} color={props.color} />;
    case "target":
      return <IconTarget size={20} color={props.color} />;
    case "activity":
      return <IconActivity size={20} color={props.color} />;
    case "bell":
      return <IconBellRinging size={20} color={props.color} />;
  }
}

function MovePill(props: { event: MockEvent }): JSX.Element {
  const e = props.event;
  const color = VALUE_COLOR[e.valueTone];
  return (
    <span
      className="shrink-0 rounded-full px-2 py-0.5 font-mono text-xs font-bold tabular-nums"
      style={{ background: palette.alpha(color, 0.12), color }}
    >
      {e.value}
    </span>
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
  specimenWidth: string;
  children: JSX.Element;
}): JSX.Element {
  const width = Number.parseInt(props.specimenWidth, 10);
  return (
    <Frame width={Number.isFinite(width) ? width : 640}>
      <div data-testid={props.testId}>
        <Stack gap="sm">
          <VariantCaption name={props.name} note={props.note} />
          <Text size="xs" c="secondary">{props.meta}</Text>
          <Box style={{ width: props.specimenWidth, "max-width": "100%", "overflow-x": "auto" }}>
            {props.children}
          </Box>
        </Stack>
      </div>
    </Frame>
  );
}

/** Card A — Clean card: white-space-rich, severity icon tile, hover ghost actions. */
function CleanCardRow(props: { event: MockEvent }): JSX.Element {
  const e = props.event;
  const accent = SEVERITY_COLOR[e.severity];
  return (
    <Box
      className="group p-4"
      style={{
        background: palette.SURFACE,
        border: `1px solid ${palette.BORDER}`,
        "border-radius": "10px",
      }}
    >
      <Group align="flex-start" gap="md" style={{ width: "100%" }}>
        <Box
          aria-hidden="true"
          className="shrink-0"
          style={{
            width: "40px",
            height: "40px",
            display: "flex",
            "align-items": "center",
            "justify-content": "center",
            "border-radius": "10px",
            background: palette.alpha(accent, 0.12),
          }}
        >
          <SeverityIcon kind={e.icon} color={accent} />
        </Box>
        <Stack gap="xs" className="min-w-0 flex-1">
          <Group align="center" gap="sm" className="min-w-0" wrap="nowrap">
            <Text size="lg" fw={700} truncate title={e.entity} className="min-w-0">{e.entity}</Text>
            <Show when={e.value}>
              <MovePill event={e} />
            </Show>
          </Group>
          <Text size="sm" c="secondary" className="line-clamp-2 text-pretty">{e.body}</Text>
          <Group justify="space-between" align="center" gap="sm" className="mt-1">
            <Group align="center" gap="xs" className="min-w-0">
              <Text size="xs" c="secondary" truncate title={`${e.timeAgo} • ${e.typeLabel}`} className="min-w-0">
                {e.timeAgo} • {e.typeLabel}
              </Text>
              <Show when={e.unread} fallback={<Text size="xs" c="secondary" className="shrink-0">Read</Text>}>
                <span className="shrink-0">
                  <Badge size="xs" color="warning">Unread</Badge>
                </span>
              </Show>
            </Group>
            <Group
              align="center"
              gap="xs"
              className="shrink-0 opacity-0 transition-opacity duration-150 focus-within:opacity-100 group-hover:opacity-100"
            >
              <Button variant="subtle" size="xs" onClick={noop}>View</Button>
              <Button variant="subtle" size="xs" onClick={noop}>Clear</Button>
            </Group>
          </Group>
        </Stack>
      </Group>
    </Box>
  );
}

/** Card B — List item refined: initial tile, two lines, right time/dot column, hairlines. */
function RefinedRow(props: { event: MockEvent; last?: boolean }): JSX.Element {
  const e = props.event;
  const accent = SEVERITY_COLOR[e.severity];
  return (
    <Box
      className="px-4 py-3"
      style={props.last ? undefined : { "border-bottom": `1px solid ${palette.BORDER_SUBTLE}` }}
    >
      <Group align="flex-start" gap="md" style={{ width: "100%" }}>
        <Box
          aria-hidden="true"
          className="shrink-0 text-sm font-bold"
          style={{
            width: "36px",
            height: "36px",
            display: "flex",
            "align-items": "center",
            "justify-content": "center",
            "border-radius": "10px",
            background: palette.alpha(accent, 0.14),
            color: accent,
          }}
        >
          {e.entity.charAt(0)}
        </Box>
        <Stack gap="xs" className="min-w-0 flex-1">
          <Text size="sm" fw={600} truncate title={e.title} className="min-w-0">{e.title}</Text>
          <Text size="xs" c="secondary" className="line-clamp-2 text-pretty">{e.body}</Text>
        </Stack>
        <Stack gap="xs" className="shrink-0 items-end">
          <Text size="xs" c="secondary" className="font-mono tabular-nums">{e.timeAgo}</Text>
          <Show when={e.unread}>
            <span aria-hidden="true" className={`inline-block size-2 rounded-full ${DOT_CLASS[e.severity]}`} />
          </Show>
        </Stack>
      </Group>
    </Box>
  );
}

function ListShell(props: { children: JSX.Element }): JSX.Element {
  return (
    <Box
      style={{
        width: "440px",
        "max-width": "100%",
        background: palette.SURFACE,
        border: `1px solid ${palette.BORDER}`,
        "border-radius": "10px",
        overflow: "hidden",
      }}
    >
      {props.children}
    </Box>
  );
}

const meta: Meta = {
  title: "Notifications/Design D2 SaaS",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "Lane D2 — MODERN SAAS (Linear/Height-grade) notification design proposal: calm hierarchy, " +
          "generous spacing, subtle borders, one accent per severity, readable at arm's length. " +
          "Card A 'Clean card' is a white-space-rich card with a severity icon tile, symbol + move pill " +
          "title row, two-line muted body, time/type/Unread footer and hover-revealed View/Clear ghost " +
          "actions. Card B 'List item refined' is a boxless list row: initial tile, two-line title/body, " +
          "right time-ago + unread-dot column, hairline dividers. The bar variant is a slide-over header: " +
          "large Notifications title + count pill, '3 unread • Clear all' subtitle, search/filter icon row " +
          "and a sticky frosted surface-alt header over Card B rows. Mock data: KALYANIFRG +5.3% day move " +
          "(warning), Consumer Durables velocity bearish high −₹304 cr at RelVol 1.0x, IOC pattern breakout, " +
          "NIFTY index cross 25,810 and RELIANCE watch cross ₹1,305.3. Static specimens only — no live " +
          "store, no network, inert buttons, palette tokens only.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

export const ACleanCard: Story = {
  name: "Card A — Clean card",
  render: () =>
    solidStory(() => (
      <VariantPanel
        name="Card A — Clean card"
        note="White-space-rich card for triage from a feed or toast stack; hover a card to reveal the View/Clear ghost actions (hover the first card in captures)."
        meta="40px tinted icon tile · symbol lg bold + move pill · 2-line muted body · time • type • Unread · hover View/Clear"
        testId="story-d2-cleancard-frame"
        specimenWidth="440px"
      >
        <Stack gap="md" style={{ width: "440px", "max-width": "100%" }}>
          <For each={[KALYANIFRG, SECTOR, IOC]}>{(event) => <CleanCardRow event={event} />}</For>
        </Stack>
      </VariantPanel>
    )),
};

export const ListItemRefined: Story = {
  name: "Card B — List item refined",
  render: () =>
    solidStory(() => (
      <VariantPanel
        name="Card B — List item refined"
        note="Boxless list for the drawer inbox: one container, hairlines between items, identity from the initial tile; time and unread dot stay in a quiet right column."
        meta="initial tile · title / body two lines · right time-ago + unread dot · BORDER_SUBTLE hairlines, no per-item boxes"
        testId="story-d2-listitem-frame"
        specimenWidth="440px"
      >
        <ListShell>
          <For each={ALL_EVENTS}>
            {(event, i) => <RefinedRow event={event} last={i() === ALL_EVENTS.length - 1} />}
          </For>
        </ListShell>
      </VariantPanel>
    )),
};

export const SlideOverHeader: Story = {
  name: "Bar — Slide-over header",
  render: () =>
    solidStory(() => (
      <VariantPanel
        name="Bar — Slide-over header"
        note="Sticky frosted header keeps title, unread count and search/filter pinned while Card B rows scroll under it; Clear all is demoted to a quiet text button in the subtitle."
        meta="lg title + count pill · 3 unread • Clear all · search field + filter icon · sticky alpha(SURFACE_ALT) frosted header"
        testId="story-d2-bar-frame"
        specimenWidth="420px"
      >
        <Box
          role="dialog"
          aria-label="Notifications, 3 unread"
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
          <Box
            style={{
              position: "sticky",
              top: "0",
              "z-index": "1",
              background: palette.alpha(palette.SURFACE_ALT, 0.9),
              "backdrop-filter": "blur(10px)",
              "border-bottom": `1px solid ${palette.BORDER_SUBTLE}`,
            }}
            className="px-4 py-4"
          >
            <Stack gap="sm">
              <Group justify="space-between" align="center" gap="sm">
                <Group align="center" gap="sm" className="min-w-0">
                  <Text size="lg" fw={700} truncate title="Notifications" className="min-w-0">Notifications</Text>
                  <span
                    aria-label="5 notifications, 3 unread"
                    className="shrink-0 rounded-full px-2 py-0.5 font-mono text-xs font-bold tabular-nums"
                    style={{ background: palette.alpha(palette.PRIMARY, 0.14), color: palette.PRIMARY }}
                  >
                    5
                  </span>
                </Group>
                <ActionIcon
                  variant="subtle"
                  size="sm"
                  aria-label="Close notifications"
                  onClick={noop}
                  className="shrink-0"
                >
                  <IconX size={16} />
                </ActionIcon>
              </Group>
              <Group align="center" gap="xs">
                <Text size="sm" c="secondary">3 unread</Text>
                <Text size="sm" c="secondary" aria-hidden="true">•</Text>
                <Button variant="subtle" size="xs" onClick={noop}>Clear all</Button>
              </Group>
              <Group align="center" gap="sm" wrap="nowrap">
                <Box
                  className="flex min-w-0 flex-1 items-center gap-2 px-2"
                  style={{
                    height: "30px",
                    background: palette.SURFACE,
                    border: `1px solid ${palette.BORDER_SUBTLE}`,
                    "border-radius": "6px",
                  }}
                >
                  <IconSearch size={14} color={palette.TEXT_MUTED} />
                  <Text size="xs" c="secondary" truncate className="min-w-0">Search notifications…</Text>
                </Box>
                <ActionIcon
                  variant="subtle"
                  size="sm"
                  aria-label="Filter notifications"
                  onClick={noop}
                  className="shrink-0"
                >
                  <IconFilter size={16} />
                </ActionIcon>
              </Group>
            </Stack>
          </Box>
          <For each={ALL_EVENTS}>
            {(event, i) => <RefinedRow event={event} last={i() === ALL_EVENTS.length - 1} />}
          </For>
        </Box>
      </VariantPanel>
    )),
};

export const EmptyInbox: Story = {
  name: "Empty — inbox with no alerts",
  parameters: {
    docs: {
      description: {
        story:
          "The SaaS inbox at zero alerts (440px list width): one calm empty card instead of rows — icon tile slot stays empty, title and one muted line carry the state.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <VariantPanel
        name="Empty — no alerts"
        note="Zero rows in the 440px inbox: a single calm empty card, no skeleton, no spinner."
        meta="440px · empty card · title + muted line"
        testId="story-d2-empty-frame"
        specimenWidth="440px"
      >
        <Box
          className="px-4 py-6"
          style={{
            width: "440px",
            "max-width": "100%",
            background: palette.SURFACE,
            border: `1px solid ${palette.BORDER}`,
            "border-radius": "10px",
            "text-align": "center",
          }}
        >
          <Stack gap="xs" align="center">
            <Text size="sm" fw={600}>You're all caught up</Text>
            <Text size="xs" c="secondary" className="text-pretty">
              No alerts right now — day moves, sector velocity and pattern breakouts will appear here when they fire.
            </Text>
          </Stack>
        </Box>
      </VariantPanel>
    )),
};
