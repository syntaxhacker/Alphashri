import type { Meta, StoryObj } from "@storybook/html-vite";
import { For, Show, type JSX } from "solid-js";
import { ActionIcon, Avatar, Badge, Box, Button, Group, Stack, Text } from "@/ui";
import {
  IconAlertTriangle,
  IconArrowDown,
  IconChevronDown,
  IconChevronRight,
  IconTarget,
  IconX,
} from "@/ui/icons";
import * as palette from "@/ui/palette";
import { solidStory } from "@/stories/solidStory";
import { Frame } from "./storyFrame";

/**
 * Design-picker specimens for the notification card (V886). Static mock rows
 * only: no live store, no network, buttons are inert. Colours come from the
 * palette / fin utilities so the theme guard stays green; the shipped
 * surfaces live in ShellHomeNews/Notifications/Alerts.
 */

type Severity = "info" | "warning" | "high" | "critical";
type Tone = "success" | "error" | "warning" | "info" | "secondary";

interface MockEvent {
  id: string;
  entity: string;
  company?: string;
  typeLabel: string;
  severity: Severity;
  title: string;
  body: string;
  value?: string;
  valueTone: Tone;
  timeAgo: string;
  unread: boolean;
}

const noop = () => undefined;

const KALYANIFRG: MockEvent = {
  id: "mock-kalyanifrg-day-move",
  entity: "KALYANIFRG",
  company: "Kalyani Forgings",
  typeLabel: "Day move",
  severity: "warning",
  title: "Day move crossed the +5% watch threshold",
  body: "Day move +5.3% vs previous close, flagged by the momentum watch scanner.",
  value: "+5.3%",
  valueTone: "success",
  timeAgo: "2m ago",
  unread: true,
};

const SECTOR: MockEvent = {
  id: "mock-sector-velocity",
  entity: "Consumer Durables",
  typeLabel: "Sector velocity",
  severity: "high",
  title: "Sector velocity bearish, signed turnover -304 cr",
  body: "Bearish velocity at RelVol 1.0x with signed turnover of -304 cr across the basket.",
  value: "-304 cr",
  valueTone: "error",
  timeAgo: "9m ago",
  unread: true,
};

const IOC: MockEvent = {
  id: "mock-ioc-breakout",
  entity: "IOC",
  company: "Indian Oil Corp",
  typeLabel: "Pattern breakout",
  severity: "info",
  title: "Pattern breakout — continuous_cross",
  body: "Breakout confirmed on a closing basis after the continuous cross.",
  valueTone: "info",
  timeAgo: "26m ago",
  unread: false,
};

const NIFTY: MockEvent = {
  id: "mock-nifty-cross",
  entity: "NIFTY",
  typeLabel: "Index level cross",
  severity: "info",
  title: "Index level cross — 25,810",
  body: "NIFTY crossed the 25,810 level watched on the index panel.",
  value: "25,810",
  valueTone: "info",
  timeAgo: "14m ago",
  unread: true,
};

const RELIANCE: MockEvent = {
  id: "mock-reliance-watch",
  entity: "RELIANCE",
  company: "Reliance Industries",
  typeLabel: "Watch · price cross",
  severity: "warning",
  title: "Watched price crossed ₹1,305.3",
  body: "Watch alert triggered as RELIANCE crossed ₹1,305.3.",
  value: "₹1,305.3",
  valueTone: "warning",
  timeAgo: "21m ago",
  unread: true,
};

const ALL_EVENTS: MockEvent[] = [KALYANIFRG, SECTOR, NIFTY, RELIANCE, IOC];

const KALYANI_GROUP = [
  { id: "g1", label: "Day move +5.3%", meta: "Day move", severity: "warning" as Severity, timeAgo: "2m ago" },
  { id: "g2", label: "Volume spike 2.1x average", meta: "Volume", severity: "info" as Severity, timeAgo: "18m ago" },
  { id: "g3", label: "Intraday +3.8% in 30 min", meta: "Intraday move", severity: "info" as Severity, timeAgo: "34m ago" },
];

const SEVERITY_LABEL: Record<Severity, string> = {
  info: "Info",
  warning: "Warning",
  high: "High",
  critical: "Critical",
};

const SEVERITY_COLOR: Record<Severity, string> = {
  info: palette.INFO,
  warning: palette.WARNING,
  high: palette.NEGATIVE,
  critical: palette.NEGATIVE,
};

const SEVERITY_BADGE_COLOR: Record<Severity, string> = {
  info: "info",
  warning: "warning",
  high: "error",
  critical: "error",
};

const SEVERITY_DOT_CLASS: Record<Severity, string> = {
  info: "bg-fin-info",
  warning: "bg-fin-warning",
  high: "bg-fin-negative",
  critical: "bg-fin-negative",
};

const AVATAR_COLOR: Record<Severity, string> = {
  info: "info",
  warning: "warning",
  high: "error",
  critical: "error",
};

function Dot(props: { severity: Severity }): JSX.Element {
  return (
    <span
      aria-hidden="true"
      className={`inline-block size-2 shrink-0 rounded-full ${SEVERITY_DOT_CLASS[props.severity]}`}
    />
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
          <Text size="xs" c="secondary" className="font-mono">{props.meta}</Text>
          <Box style={{ width: props.specimenWidth, "max-width": "100%", "overflow-x": "auto" }}>
            {props.children}
          </Box>
        </Stack>
      </div>
    </Frame>
  );
}

function CardShell(props: { width: string; children: JSX.Element }): JSX.Element {
  return (
    <Box
      style={{
        width: props.width,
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

/** V1 — Compact row. */
function CompactRow(props: { event: MockEvent; last?: boolean }): JSX.Element {
  const e = props.event;
  return (
    <Box
      className="px-3 py-2"
      style={props.last ? undefined : { "border-bottom": `1px solid ${palette.BORDER}` }}
    >
      <Group justify="space-between" align="center" gap="sm" style={{ width: "100%" }}>
        <Group align="center" gap="xs" className="min-w-0">
          <Dot severity={e.severity} />
          <Text size="sm" fw={600} truncate title={e.entity} className="min-w-0">{e.entity}</Text>
          <Show when={e.value}>
            <Text size="sm" fw={600} c={e.valueTone} className="shrink-0 font-mono tabular-nums">{e.value}</Text>
          </Show>
          <Text size="xs" c="secondary" truncate title={e.typeLabel} className="min-w-0">{e.typeLabel}</Text>
        </Group>
        <Group align="center" gap="xs" className="shrink-0">
          <Text size="xs" c="secondary" className="font-mono tabular-nums">{e.timeAgo}</Text>
          <IconChevronRight size={16} color={palette.TEXT_MUTED} />
        </Group>
      </Group>
    </Box>
  );
}

/** V2 — Severity-rail card with a static action row (shown, not hover-gated). */
function RailCard(props: { event: MockEvent }): JSX.Element {
  const e = props.event;
  return (
    <Box
      style={{
        display: "flex",
        background: palette.SURFACE,
        border: `1px solid ${palette.BORDER}`,
        "border-radius": "10px",
        overflow: "hidden",
      }}
    >
      <span
        aria-hidden="true"
        style={{ width: "3px", "flex-shrink": "0", background: SEVERITY_COLOR[e.severity] }}
      />
      <Box className="min-w-0 flex-1 px-3 py-2">
        <Stack gap="xs">
          <Group justify="space-between" align="center" gap="sm">
            <Text size="sm" className="min-w-0" truncate title={`${e.entity} — ${e.title}`}>
              <span style={{ "font-weight": "600" }}>{e.entity}</span> — {e.title}
            </Text>
            <Show when={e.unread} fallback={<Text size="xs" c="secondary" className="shrink-0">Read</Text>}>
              <span className="shrink-0">
                <Badge size="xs" color="warning">Unread</Badge>
              </span>
            </Show>
          </Group>
          <Text size="xs" c="secondary" className="text-pretty">{e.body}</Text>
          <Group justify="space-between" align="center" gap="sm">
            <Group align="center" gap="xs">
              <Button variant="subtle" size="xs" onClick={noop}>View</Button>
              <Button variant="subtle" size="xs" onClick={noop}>Clear</Button>
            </Group>
            <Text size="xs" c="secondary" className="font-mono tabular-nums">{e.timeAgo}</Text>
          </Group>
        </Stack>
      </Box>
    </Box>
  );
}

/** V3 — Rich card. */
function RichRow(props: { event: MockEvent }): JSX.Element {
  const e = props.event;
  return (
    <Box
      className="px-3 py-3"
      style={{
        background: palette.SURFACE,
        border: `1px solid ${palette.BORDER}`,
        "border-radius": "10px",
      }}
    >
      <Group align="flex-start" gap="sm" style={{ width: "100%" }}>
        <Avatar size="lg" radius="md" color={AVATAR_COLOR[e.severity]} alt={e.entity}>
          {e.entity.charAt(0)}
        </Avatar>
        <Stack gap="xs" className="min-w-0 flex-1">
          <Group align="center" gap="xs" className="min-w-0">
            <Text size="sm" fw={700} truncate title={e.entity} className="min-w-0">{e.entity}</Text>
            <Show when={e.company}>
              <Text size="xs" c="secondary" truncate title={e.company} className="min-w-0">{e.company}</Text>
            </Show>
          </Group>
          <Text size="xs" c="secondary" className="text-pretty">{e.body}</Text>
          <Group align="center" gap="xs">
            <Badge size="xs" color={SEVERITY_BADGE_COLOR[e.severity]}>{SEVERITY_LABEL[e.severity]}</Badge>
            <Show when={e.unread}>
              <Text size="xs" fw={600}>Unread</Text>
            </Show>
            <Text size="xs" c="secondary" className="font-mono tabular-nums">{e.timeAgo}</Text>
          </Group>
        </Stack>
        <Box className="shrink-0" style={{ "text-align": "right" }}>
          <Show when={e.value}>
            <Stack gap="xs">
              <Text size="lg" fw={700} c={e.valueTone} className="font-mono tabular-nums">{e.value}</Text>
              <Text size="xs" c="secondary">{e.typeLabel}</Text>
            </Stack>
          </Show>
        </Box>
      </Group>
    </Box>
  );
}

/** V4 — Trader dense row. */
function DenseRow(props: { event: MockEvent; last?: boolean }): JSX.Element {
  const e = props.event;
  return (
    <Box
      className="px-2 py-1"
      style={{
        display: "flex",
        "align-items": "center",
        gap: "8px",
        "font-family": palette.MONO,
        ...(props.last ? {} : { "border-bottom": `1px solid ${palette.BORDER}` }),
      }}
    >
      <Text size="xs" c="secondary" className="shrink-0 font-mono tabular-nums" style={{ width: "64px" }}>
        {e.timeAgo}
      </Text>
      <Text size="sm" fw={600} truncate title={e.entity} className="font-mono" style={{ "min-width": "0" }}>
        {e.entity}
      </Text>
      <Badge size="xs" color="secondary">{e.typeLabel}</Badge>
      <Box style={{ flex: "1" }} />
      <Dot severity={e.severity} />
      <Show when={e.value}>
        <Text
          size="sm"
          fw={600}
          c={e.valueTone}
          className="shrink-0 font-mono tabular-nums"
          style={{ width: "96px", "text-align": "right" }}
        >
          {e.value}
        </Text>
      </Show>
    </Box>
  );
}

/** V6 — Elevated toast card. */
function ToastCard(props: { event: MockEvent; accent: string; icon: JSX.Element }): JSX.Element {
  const e = props.event;
  return (
    <Box
      className="p-3"
      style={{
        background: palette.SURFACE_ALT,
        border: `1px solid ${palette.BORDER}`,
        "border-radius": "10px",
        "box-shadow": palette.ELEVATION_TOAST,
      }}
    >
      <Group align="flex-start" gap="sm" style={{ width: "100%" }}>
        <Box
          aria-hidden="true"
          className="shrink-0"
          style={{
            width: "32px",
            height: "32px",
            display: "flex",
            "align-items": "center",
            "justify-content": "center",
            "border-radius": "6px",
            background: palette.alpha(props.accent, 0.12),
          }}
        >
          {props.icon}
        </Box>
        <Stack gap="xs" className="min-w-0 flex-1">
          <Text size="sm" fw={600} className="text-pretty">
            {e.entity} — {e.title}
          </Text>
          <Text size="xs" c="secondary" className="text-pretty">{e.body}</Text>
        </Stack>
        <ActionIcon
          variant="subtle"
          size="xs"
          aria-label="Dismiss notification"
          onClick={noop}
          className="shrink-0"
        >
          <IconX size={14} />
        </ActionIcon>
      </Group>
      <Group justify="space-between" align="center" gap="sm" className="mt-2">
        <Group align="center" gap="xs">
          <Button size="xs" onClick={noop}>View chart</Button>
          <Button variant="subtle" size="xs" onClick={noop}>Dismiss</Button>
        </Group>
        <Text size="xs" c="secondary" className="font-mono tabular-nums">{e.timeAgo}</Text>
      </Group>
    </Box>
  );
}

/** V7 — Minimal single-line row. */
function LineRow(props: { event: MockEvent; last?: boolean }): JSX.Element {
  const e = props.event;
  return (
    <Box
      className="px-3 py-1"
      style={props.last ? undefined : { "border-bottom": `1px solid ${palette.BORDER}` }}
    >
      <Group align="center" gap="xs" style={{ width: "100%" }}>
        <Dot severity={e.severity} />
        <Text
          size="xs"
          truncate
          title={`${e.entity} — ${e.title}`}
          className="min-w-0 flex-1"
        >
          {e.entity} · {e.title}
        </Text>
        <Text size="xs" c="secondary" className="shrink-0 font-mono tabular-nums">{e.timeAgo}</Text>
      </Group>
    </Box>
  );
}

const meta: Meta = {
  title: "Notifications/Card Variants",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "Design-picker specimens for the notification card (V886): eight layouts over the same " +
          "frozen mock events — KALYANIFRG day move +5.3% (warning), Consumer Durables sector " +
          "velocity bearish at signed turnover -304 cr / RelVol 1.0x (high), IOC pattern breakout " +
          "continuous_cross (info), NIFTY index level cross 25,810 (info) and a RELIANCE watch " +
          "price cross at 1,305.3 (warning). Static rows only: no live store, no network, action " +
          "buttons are inert, and every hue is a palette / fin token. The shipped toast and " +
          "market-alert surfaces are storied under ShellHomeNews/Notifications/Alerts.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

export const V1CompactRow: Story = {
  name: "V1 — Compact row",
  render: () =>
    solidStory(() => (
      <VariantPanel
        name="V1 — Compact row"
        note="Fastest scan and cheapest row height; loses severity and actions unless the row is tapped open."
        meta="severity dot · symbol · coloured move · muted type · time-ago · chevron"
        testId="story-notifcard-v1-frame"
        specimenWidth="420px"
      >
        <CardShell width="420px">
          <For each={[KALYANIFRG, RELIANCE, NIFTY]}>
            {(event, i) => <CompactRow event={event} last={i() === 2} />}
          </For>
        </CardShell>
      </VariantPanel>
    )),
};

export const V2SeverityRailCard: Story = {
  name: "V2 — Severity-rail card",
  render: () =>
    solidStory(() => (
      <VariantPanel
        name="V2 — Severity-rail card"
        note="Severity rail and View/Clear actions speed triage; tallest row, and the actions are hover-first on touch."
        meta="3px rail · title · body · Unread badge · static View/Clear row"
        testId="story-notifcard-v2-frame"
        specimenWidth="420px"
      >
        <Stack gap="sm" style={{ width: "420px", "max-width": "100%" }}>
          <For each={[KALYANIFRG, SECTOR, IOC]}>
            {(event) => <RailCard event={event} />}
          </For>
        </Stack>
      </VariantPanel>
    )),
};

export const V3RichCard: Story = {
  name: "V3 — Rich card",
  render: () =>
    solidStory(() => (
      <VariantPanel
        name="V3 — Rich card"
        note="Richest identity context (avatar, company, big move); wastes the most height on repeat alerts."
        meta="initial tile · symbol + company · large right-aligned move · severity badge + time"
        testId="story-notifcard-v3-frame"
        specimenWidth="420px"
      >
        <Stack gap="sm" style={{ width: "420px", "max-width": "100%" }}>
          <For each={[KALYANIFRG, RELIANCE]}>
            {(event) => <RichRow event={event} />}
          </For>
        </Stack>
      </VariantPanel>
    )),
};

export const V4TraderDenseRow: Story = {
  name: "V4 — Trader dense row",
  render: () =>
    solidStory(() => (
      <VariantPanel
        name="V4 — Trader dense row"
        note="Terminal density with aligned mono numbers; type chips read as codes to less technical users."
        meta="mono tabular-nums · time · symbol · type chip · right-aligned move"
        testId="story-notifcard-v4-frame"
        specimenWidth="560px"
      >
        <CardShell width="560px">
          <For each={ALL_EVENTS}>
            {(event, i) => <DenseRow event={event} last={i() === ALL_EVENTS.length - 1} />}
          </For>
        </CardShell>
      </VariantPanel>
    )),
};

export const V5GroupedBySymbol: Story = {
  name: "V5 — Grouped by symbol",
  render: () =>
    solidStory(() => (
      <VariantPanel
        name="V5 — Grouped by symbol"
        note="Collapses duplicate spam for one symbol into a single card; older alerts hide behind the +2 more line."
        meta="one card · 5 KALYANIFRG alerts · count badge · latest move · mini list of 3 + 2 more"
        testId="story-notifcard-v5-frame"
        specimenWidth="420px"
      >
        <CardShell width="420px">
          <Box
            className="px-3 py-2"
            style={{ "border-bottom": `1px solid ${palette.BORDER}` }}
          >
            <Group justify="space-between" align="center" gap="sm">
              <Group align="center" gap="xs" className="min-w-0">
                <Avatar size="sm" radius="md" color="warning" alt="KALYANIFRG">K</Avatar>
                <Text size="sm" fw={700} truncate title="KALYANIFRG" className="min-w-0">KALYANIFRG</Text>
                <span className="shrink-0">
                  <Badge size="xs" color="warning">5 alerts</Badge>
                </span>
              </Group>
              <Group align="center" gap="xs" className="shrink-0">
                <Text size="sm" fw={700} c="success" className="font-mono tabular-nums">+5.3%</Text>
                <Text size="xs" c="secondary" className="font-mono tabular-nums">2m ago</Text>
              </Group>
            </Group>
            <Text size="xs" c="secondary" className="mt-1">
              Latest first — repeat alerts for this symbol collapsed into one card.
            </Text>
          </Box>
          <For each={KALYANI_GROUP}>
            {(row, i) => (
              <Box
                className="px-3 py-1"
                style={i() === KALYANI_GROUP.length - 1 ? undefined : { "border-bottom": `1px solid ${palette.BORDER_SUBTLE}` }}
              >
                <Group align="center" gap="xs" style={{ width: "100%" }}>
                  <Dot severity={row.severity} />
                  <Text size="xs" fw={600} truncate title={row.label} className="min-w-0">{row.label}</Text>
                  <Text size="xs" c="secondary" className="shrink-0">{row.meta}</Text>
                  <Box style={{ flex: "1" }} />
                  <Text size="xs" c="secondary" className="shrink-0 font-mono tabular-nums">{row.timeAgo}</Text>
                </Group>
              </Box>
            )}
          </For>
          <Box className="px-3 py-2" style={{ "border-top": `1px solid ${palette.BORDER}` }}>
            <Group align="center" gap="xs">
              <IconChevronDown size={14} color={palette.PRIMARY} />
              <Text size="xs" fw={600} c="primary">+2 more alerts</Text>
            </Group>
          </Box>
        </CardShell>
      </VariantPanel>
    )),
};

export const V6ElevatedToastCard: Story = {
  name: "V6 — Elevated toast card",
  render: () =>
    solidStory(() => (
      <VariantPanel
        name="V6 — Elevated toast card"
        note="One urgent alert with a clear View chart action; the elevation blocks the canvas until dismissed."
        meta="raised surface + toast shadow · icon tile · title/body · View chart / Dismiss · close X"
        testId="story-notifcard-v6-frame"
        specimenWidth="420px"
      >
        <Stack gap="sm" style={{ width: "420px", "max-width": "100%" }}>
          <ToastCard
            event={KALYANIFRG}
            accent={palette.WARNING}
            icon={<IconAlertTriangle size={16} color={palette.WARNING} />}
          />
          <ToastCard
            event={RELIANCE}
            accent={palette.INFO}
            icon={<IconTarget size={16} color={palette.INFO} />}
          />
        </Stack>
      </VariantPanel>
    )),
};

export const V7MinimalSingleLine: Story = {
  name: "V7 — Minimal single-line",
  render: () =>
    solidStory(() => (
      <VariantPanel
        name="V7 — Minimal single-line"
        note="Cheapest tape for high alert volume; truncation hides the body and severity detail."
        meta="dot + truncated one-line title · time right · no chrome"
        testId="story-notifcard-v7-frame"
        specimenWidth="420px"
      >
        <CardShell width="420px">
          <For each={ALL_EVENTS}>
            {(event, i) => <LineRow event={event} last={i() === ALL_EVENTS.length - 1} />}
          </For>
        </CardShell>
      </VariantPanel>
    )),
};

export const V8SectorWideCard: Story = {
  name: "V8 — Sector wide card",
  render: () =>
    solidStory(() => (
      <VariantPanel
        name="V8 — Sector wide card"
        note="Gives sector velocity a scannable wide read; it only fits sector events and the stats row wraps at drawer width."
        meta="sector name large · direction arrow · signed turnover (₹ cr) + RelVol stats row"
        testId="story-notifcard-v8-frame"
        specimenWidth="640px"
      >
        <Box
          className="p-4"
          style={{
            width: "640px",
            "max-width": "100%",
            background: palette.SURFACE,
            border: `1px solid ${palette.BORDER}`,
            "border-radius": "10px",
          }}
        >
          <Group justify="space-between" align="flex-start" gap="sm">
            <Group align="center" gap="sm" className="min-w-0">
              <Box
                aria-hidden="true"
                className="shrink-0"
                style={{
                  width: "36px",
                  height: "36px",
                  display: "flex",
                  "align-items": "center",
                  "justify-content": "center",
                  "border-radius": "6px",
                  background: palette.alpha(palette.NEGATIVE, 0.12),
                }}
              >
                <IconArrowDown size={20} color={palette.NEGATIVE} />
              </Box>
              <Stack gap="xs" className="min-w-0">
                <Text size="xs" c="secondary" className="uppercase">Sector velocity · Bearish</Text>
                <Text size="lg" fw={700} truncate title="Consumer Durables" className="min-w-0">
                  Consumer Durables
                </Text>
              </Stack>
            </Group>
            <span className="shrink-0">
              <Badge size="xs" color="error">High</Badge>
            </span>
          </Group>
          <Text size="sm" c="secondary" className="mt-2 text-pretty">
            Bearish velocity across the Consumer Durables basket at RelVol 1.0x — signed turnover
            of -304 cr.
          </Text>
          <Group
            align="flex-start"
            gap="lg"
            className="mt-3"
            style={{ "border-top": `1px solid ${palette.BORDER}`, "padding-top": "8px", width: "100%" }}
          >
            <Stack gap="xs">
              <Text size="xs" c="secondary" className="uppercase">Signed turnover</Text>
              <Text size="sm" fw={700} c="error" className="font-mono tabular-nums">-₹304 cr</Text>
            </Stack>
            <Stack gap="xs">
              <Text size="xs" c="secondary" className="uppercase">RelVol</Text>
              <Text size="sm" fw={700} className="font-mono tabular-nums">1.0x</Text>
            </Stack>
            <Stack gap="xs">
              <Text size="xs" c="secondary" className="uppercase">Direction</Text>
              <Group align="center" gap="xs">
                <IconArrowDown size={14} color={palette.NEGATIVE} />
                <Text size="sm" fw={700} c="error">Bearish</Text>
              </Group>
            </Stack>
            <Box style={{ flex: "1" }} />
            <Text size="xs" c="secondary" className="font-mono tabular-nums">9m ago</Text>
          </Group>
        </Box>
      </VariantPanel>
    )),
};

export const EmptyTray: Story = {
  name: "Empty — tray with no alerts",
  parameters: {
    docs: {
      description: {
        story:
          "The empty tray every variant must also survive: the V1 compact shell at its real 420px drawer width with 'No notifications' copy instead of rows — the header chrome stays, the list area says why it is empty.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <VariantPanel
        name="Empty — no alerts"
        note="Same 420px shell, zero rows: the tray must say it is empty instead of collapsing to a blank box."
        meta="CardShell · 420px · empty copy centred in the list area"
        testId="story-notifcard-empty-frame"
        specimenWidth="420px"
      >
        <CardShell width="420px">
          <Box className="px-3 py-6" style={{ "text-align": "center" }}>
            <Stack gap="xs" align="center">
              <Text size="sm" fw={600}>No notifications</Text>
              <Text size="xs" c="secondary" className="text-pretty">
                Nothing crossed a watch threshold yet. New day-move, sector-velocity and pattern alerts will appear here.
              </Text>
            </Stack>
          </Box>
        </CardShell>
      </VariantPanel>
    )),
};
