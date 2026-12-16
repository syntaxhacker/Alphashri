import type { Meta, StoryObj } from "@storybook/html-vite";
import { For, type JSX } from "solid-js";
import {
  ActionIcon,
  Avatar,
  Badge,
  Box,
  Button,
  Group,
  SegmentedControl,
  Stack,
  Text,
} from "@/ui";
import { IconArrowDown, IconChevronDown, IconTarget, IconX } from "@/ui/icons";
import * as palette from "@/ui/palette";
import { solidStory } from "@/stories/solidStory";
import { Frame } from "./storyFrame";

/**
 * Design D4 — GROUPED INTELLIGENCE. The drawer answers "what is happening",
 * not "dump every event": repeat alerts for one symbol/sector collapse into
 * one group card with the latest move leading, a severity rollup (peak
 * severity on the header, per-row dots inside), a trend strip, and the
 * earlier alerts one tap away. Static mock specimens only — no live store,
 * no network, buttons are inert, every hue is a palette token.
 *
 * Grouping failure modes this lane is honest about: (1) mixed severities in
 * one group — the header badge shows the PEAK severity, per-row dots keep
 * the lower-severity alerts visible, and "Clear" on a group must never
 * silently clear a higher-severity alert hiding inside it; (2) ordering —
 * groups sort by their NEWEST alert (a fresh alert re-pins the group to the
 * top) and rows inside a group are latest-first, so the group order is not
 * the order the user first saw the alerts in; (3) singles that match no
 * group (IOC breakout) stay ungrouped instead of forcing a fake group.
 */

type Severity = "info" | "warning" | "high";

interface TimelineRow {
  id: string;
  time: string;
  typeLabel: string;
  move: string;
  severity: Severity;
}

/** KALYANIFRG ×5 today, latest first — the verbatim D4 queue. */
const KALYANI_TIMELINE: TimelineRow[] = [
  { id: "k-1529", time: "15:29", typeLabel: "Day move", move: "+5.3%", severity: "warning" },
  { id: "k-1514", time: "15:14", typeLabel: "Day move", move: "+5.0%", severity: "warning" },
  { id: "k-1112", time: "11:12", typeLabel: "Intraday move", move: "+3.9%", severity: "info" },
  { id: "k-0945", time: "09:45", typeLabel: "Intraday move", move: "+3.4%", severity: "info" },
  { id: "k-0930", time: "09:30", typeLabel: "5m move", move: "+3.6%", severity: "info" },
];

/** Chronological bar heights for the trend strip (09:30 → 15:29). */
const TREND_BARS = [7, 6, 8, 10, 12];

const SECTOR_MOVERS = [
  { id: "m-titan", symbol: "TITAN", move: "-2.8%" },
  { id: "m-havells", symbol: "HAVELLS", move: "-2.1%" },
  { id: "m-whirlpool", symbol: "WHIRLPOOL", move: "-1.6%" },
];

const noop = () => undefined;

const SEVERITY_DOT_CLASS: Record<Severity, string> = {
  info: "bg-fin-info",
  warning: "bg-fin-warning",
  high: "bg-fin-negative",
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
  children: JSX.Element;
}): JSX.Element {
  return (
    <Frame width={420}>
      <div data-testid={props.testId}>
        <Stack gap="sm">
          <VariantCaption name={props.name} note={props.note} />
          <Text size="xs" c="secondary">{props.meta}</Text>
          <Box style={{ width: "420px", "max-width": "100%", "overflow-x": "auto" }}>
            {props.children}
          </Box>
        </Stack>
      </div>
    </Frame>
  );
}

function CardShell(props: { children: JSX.Element }): JSX.Element {
  return (
    <Box
      style={{
        width: "420px",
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

/** One expanded timeline row: time • severity dot • type • move (right). */
function TimelineMiniRow(props: { row: TimelineRow; last?: boolean }): JSX.Element {
  const r = props.row;
  return (
    <Box
      className="px-3 py-1"
      style={props.last ? undefined : { "border-bottom": `1px solid ${palette.BORDER_SUBTLE}` }}
    >
      <Group align="center" gap="xs" style={{ width: "100%" }}>
        <Text
          size="xs"
          c="secondary"
          className="shrink-0 font-mono tabular-nums"
          style={{ width: "40px" }}
        >
          {r.time}
        </Text>
        <Dot severity={r.severity} />
        <Text size="xs" c="secondary" truncate title={r.typeLabel} className="min-w-0">
          {r.typeLabel}
        </Text>
        <Box style={{ flex: "1" }} />
        <Text size="xs" fw={600} c="success" className="shrink-0 font-mono tabular-nums">
          {r.move}
        </Text>
      </Group>
    </Box>
  );
}

/** Card A — symbol group card: 5 KALYANIFRG alerts as one aggregate. */
function SymbolGroupCard(): JSX.Element {
  return (
    <CardShell>
      <Box className="px-3 py-2" style={{ "border-bottom": `1px solid ${palette.BORDER}` }}>
        <Group justify="space-between" align="flex-start" gap="sm">
          <Group align="center" gap="xs" className="min-w-0">
            <Avatar size="sm" radius="md" color="warning" alt="KALYANIFRG">K</Avatar>
            <Stack gap="xs" className="min-w-0">
              <Group align="center" gap="xs" className="min-w-0">
                <Text size="sm" fw={700} truncate title="KALYANIFRG" className="min-w-0">
                  KALYANIFRG
                </Text>
                <span className="shrink-0">
                  <Badge size="xs" color="warning">5 alerts</Badge>
                </span>
              </Group>
              <Text size="xs" c="secondary" truncate title="Kalyani Forgings" className="min-w-0">
                Kalyani Forgings
              </Text>
            </Stack>
          </Group>
          <Stack gap="xs" className="shrink-0" style={{ "text-align": "right" }}>
            <Text size="lg" fw={700} c="success" className="font-mono tabular-nums">+5.3%</Text>
            <Text size="xs" c="secondary" className="font-mono tabular-nums">day · 15:29</Text>
          </Stack>
        </Group>
        <Group align="center" gap="xs" className="mt-2">
          <span aria-hidden="true" className="inline-flex shrink-0 items-end gap-1">
            <For each={TREND_BARS}>
              {(h, i) => (
                <span
                  style={{
                    width: "5px",
                    height: `${h}px`,
                    "border-radius": "2px",
                    background: palette.alpha(palette.POSITIVE, 0.35 + i() * 0.16),
                  }}
                />
              )}
            </For>
          </span>
          <Text size="xs" c="secondary" className="min-w-0">
            Climbing all day — first alert +3.6% at 09:30
          </Text>
        </Group>
      </Box>
      <For each={KALYANI_TIMELINE.slice(0, 3)}>
        {(row, i) => <TimelineMiniRow row={row} last={i() === 2} />}
      </For>
      <Box
        className="px-3 py-2"
        style={{ "border-top": `1px solid ${palette.BORDER_SUBTLE}` }}
      >
        <Group justify="space-between" align="center" gap="xs">
          <Group align="center" gap="xs" className="min-w-0">
            <IconChevronDown size={14} color={palette.TEXT_MUTED} />
            <Text size="xs" c="secondary" className="min-w-0">+2 earlier today</Text>
          </Group>
          <Group align="center" gap="xs" className="shrink-0">
            <Dot severity="warning" />
            <Text size="xs" c="secondary">Peak severity: warning</Text>
          </Group>
        </Group>
      </Box>
    </CardShell>
  );
}

/** Card B — sector digest card: Consumer Durables velocity in plain words. */
function SectorDigestCard(): JSX.Element {
  return (
    <CardShell>
      <Box className="px-3 py-2">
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
              <Text size="xs" c="secondary" className="uppercase">Sector digest · Bearish</Text>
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
          Household names slipped together today. Money left the group, but trading stayed
          near normal — a drift lower, not a rush for the exit.
        </Text>
        <Group align="center" gap="xs" wrap="wrap" className="mt-2">
          <Box
            className="px-2 py-1"
            style={{
              border: `1px solid ${palette.BORDER}`,
              "border-radius": "20px",
              background: palette.alpha(palette.NEGATIVE, 0.12),
            }}
          >
            <Text size="xs" fw={700} c="error" className="font-mono tabular-nums">
              -₹304 cr <span style={{ "font-weight": "400" }}>out today</span>
            </Text>
          </Box>
          <Box
            className="px-2 py-1"
            style={{
              border: `1px solid ${palette.BORDER}`,
              "border-radius": "20px",
              background: palette.SURFACE_ALT,
            }}
          >
            <Text size="xs" fw={600} className="font-mono tabular-nums">
              Volume 1.0× normal
            </Text>
          </Box>
        </Group>
      </Box>
      <Box
        className="px-3 py-2"
        style={{
          "border-top": `1px solid ${palette.BORDER}`,
          background: palette.SURFACE_ALT,
        }}
      >
        <Text size="xs" fw={600} c="secondary" className="uppercase">Fell most today</Text>
        <Stack gap="xs" className="mt-1">
          <For each={SECTOR_MOVERS}>
            {(m) => (
              <Group justify="space-between" align="center" gap="xs">
                <Text size="sm" fw={600} truncate title={m.symbol} className="min-w-0 font-mono">
                  {m.symbol}
                </Text>
                <Text size="sm" fw={600} c="error" className="shrink-0 font-mono tabular-nums">
                  {m.move}
                </Text>
              </Group>
            )}
          </For>
        </Stack>
        <Text size="xs" c="secondary" className="mt-2">
          3 sector alerts rolled into this digest · peak severity: high
        </Text>
      </Box>
    </CardShell>
  );
}

/** Sticky group header, repeated compactly at the top of each group. */
function StickyGroupHeader(props: { title: string; summary: string }): JSX.Element {
  return (
    <Box
      className="px-3 py-1"
      style={{
        background: palette.SURFACE_ALT,
        "border-bottom": `1px solid ${palette.BORDER}`,
      }}
    >
      <Group justify="space-between" align="center" gap="sm">
        <Text size="xs" fw={700} className="min-w-0 uppercase" truncate title={props.title}>
          {props.title}
        </Text>
        <Text size="xs" c="secondary" className="shrink-0 font-mono tabular-nums">
          {props.summary}
        </Text>
      </Group>
    </Box>
  );
}

const meta: Meta = {
  title: "Notifications/Design D4 Grouped",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "Design D4 — GROUPED INTELLIGENCE: the drawer answers \"what is happening\", not " +
          "\"dump every event\". Repeat alerts aggregate by symbol/sector with the latest move " +
          "leading, a peak-severity rollup on the header (per-row dots keep weaker alerts " +
          "visible), a today trend strip, and earlier alerts behind a \"+N earlier\" footer. " +
          "Mock data: KALYANIFRG x5 (09:30 +3.6% 5m, 09:45 +3.4%, 11:12 +3.9%, 15:14 +5.0% day, " +
          "15:29 +5.3% day), Consumer Durables digest at -₹304 cr / volume 1.0x normal, IOC " +
          "pattern breakout (ungrouped), NIFTY 25,810 level cross and RELIANCE watch cross at " +
          "₹1,305.3 in the bar footer. Static specimens only: no live store, no network, " +
          "inert controls, palette tokens only. Known failure modes: mixed severities inside " +
          "one group (peak badge can mask a lesser alert — clearing a group must not silently " +
          "clear a hidden higher-severity alert), and ordering (groups sort by newest alert, " +
          "so a group re-pins to the top when a fresh alert lands and may not match the order " +
          "the user first saw).",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

export const ASymbolGroupCard: Story = {
  name: "A — Symbol group card",
  render: () =>
    solidStory(() => (
      <VariantPanel
        name="A — Symbol group card"
        note="Five KALYANIFRG alerts become one card: latest move leads, the day's climb is a trend strip, earlier alerts hide behind the footer. Mixed severities roll up to the peak (warning) while per-row dots keep the info alerts visible."
        meta="avatar tile · KALYANIFRG + name muted · 5 alerts badge · +5.3% latest right · 3-row mini-list · +2 earlier today"
        testId="story-d4-a-frame"
      >
        <SymbolGroupCard />
      </VariantPanel>
    )),
};

export const BSectorDigestCard: Story = {
  name: "B — Sector digest card",
  render: () =>
    solidStory(() => (
      <VariantPanel
        name="B — Sector digest card"
        note="Sector velocity rewritten as a plain-language digest: money-out and volume chips up front, biggest fallers listed so the group never hides which names moved. Risk: digest copy can over-smooth a fast breakdown — the chips keep the numbers honest."
        meta="bearish arrow tile · Consumer Durables · -₹304 cr + volume 1.0× normal chips · 3 top-mover rows"
        testId="story-d4-b-frame"
      >
        <SectorDigestCard />
      </VariantPanel>
    )),
};

export const GroupedDrawerBar: Story = {
  name: "Bar — Grouped drawer (420px)",
  render: () =>
    solidStory(() => (
      <VariantPanel
        name="Bar — Grouped drawer (420px)"
        note="Group mode is a first-class switch (By symbol active); sticky group headers repeat the symbol while scrolling. Singles that match no group — IOC breakout — stay ungrouped under their own header instead of forcing a fake group."
        meta="420px panel · By symbol | Chronological | By type · Clear all · 2 groups + IOC ungrouped"
        testId="story-d4-bar-frame"
      >
        <CardShell>
          <Box className="px-3 py-2" style={{ "border-bottom": `1px solid ${palette.BORDER}` }}>
            <Group justify="space-between" align="center" gap="xs">
              <Text size="sm" fw={700}>Notifications</Text>
              <Group align="center" gap="xs" className="shrink-0">
                <Button variant="subtle" size="xs" onClick={noop}>Clear all</Button>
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
            <Box className="mt-2">
              <SegmentedControl
                size="xs"
                fullWidth
                value="symbol"
                onChange={noop}
                data-testid="story-d4-group-mode"
                data={[
                  { value: "symbol", label: "By symbol" },
                  { value: "chronological", label: "Chronological" },
                  { value: "type", label: "By type" },
                ]}
              />
            </Box>
          </Box>

          <StickyGroupHeader title="KALYANIFRG · 5 alerts" summary="+5.3% day · 15:29" />
          <For each={KALYANI_TIMELINE.slice(0, 2)}>
            {(row, i) => <TimelineMiniRow row={row} last={i() === 1} />}
          </For>
          <Box className="px-3 py-1">
            <Group align="center" gap="xs">
              <IconChevronDown size={14} color={palette.TEXT_MUTED} />
              <Text size="xs" c="secondary">+3 more today</Text>
            </Group>
          </Box>

          <StickyGroupHeader title="Consumer Durables · digest" summary="-₹304 cr today" />
          <Box className="px-3 py-2" style={{ "border-bottom": `1px solid ${palette.BORDER}` }}>
            <Text size="sm" c="secondary" className="text-pretty">
              Household names slipped together — money left, trading stayed normal.
            </Text>
            <Text size="xs" c="secondary" className="mt-1 font-mono tabular-nums">
              TITAN -2.8% · HAVELLS -2.1% · WHIRLPOOL -1.6%
            </Text>
          </Box>

          <StickyGroupHeader title="Ungrouped · 1 alert" summary="pattern" />
          <Box className="px-3 py-2" style={{ "border-bottom": `1px solid ${palette.BORDER}` }}>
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
                  background: palette.alpha(palette.INFO, 0.12),
                }}
              >
                <IconTarget size={16} color={palette.INFO} />
              </Box>
              <Stack gap="xs" className="min-w-0 flex-1">
                <Text size="sm" fw={600} truncate title="IOC — Pattern breakout" className="min-w-0">
                  IOC — Pattern breakout
                </Text>
                <Text size="xs" c="secondary" className="text-pretty">
                  Breakout confirmed on a closing basis.
                </Text>
                <Group align="center" gap="xs">
                  <Dot severity="info" />
                  <Text size="xs" c="secondary">Info · Yesterday</Text>
                </Group>
              </Stack>
              <Text size="xs" c="secondary" className="shrink-0">Read</Text>
            </Group>
          </Box>

          <Box className="px-3 py-2">
            <Text size="xs" fw={600} c="secondary" className="uppercase">Also today</Text>
            <Stack gap="xs" className="mt-1">
              <Group align="center" gap="xs">
                <Dot severity="info" />
                <Text size="xs" truncate title="NIFTY crossed 25,810" className="min-w-0">
                  NIFTY crossed <span className="font-mono tabular-nums">25,810</span>
                </Text>
              </Group>
              <Group align="center" gap="xs">
                <Dot severity="warning" />
                <Text size="xs" truncate title="RELIANCE watch crossed ₹1,305.3" className="min-w-0">
                  RELIANCE watch crossed <span className="font-mono tabular-nums">₹1,305.3</span>
                </Text>
              </Group>
            </Stack>
          </Box>
        </CardShell>
      </VariantPanel>
    )),
};

export const EmptyGrouped: Story = {
  name: "Empty — grouped drawer, no groups",
  parameters: {
    docs: {
      description: {
        story:
          "The grouped drawer with nothing to group (420px): the By symbol | Chronological | By type switch stays, and the body says there are no groups yet instead of rendering empty group cards.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <VariantPanel
        name="Empty — no groups yet"
        note="Switch kept, zero groups: the body explains grouping needs at least one alert per symbol."
        meta="420px panel · grouped switch · empty copy"
        testId="story-d4-empty-frame"
      >
        <CardShell>
          <Box className="px-3 py-2" style={{ "border-bottom": `1px solid ${palette.BORDER}` }}>
            <Group justify="space-between" align="center" gap="xs">
              <Text size="sm" fw={600}>Notifications (0)</Text>
              <Group align="center" gap="xs">
                <Button variant="subtle" size="xs" onClick={noop}>Clear all</Button>
                <ActionIcon variant="subtle" size="sm" aria-label="Close notifications" onClick={noop}>
                  <IconX size={16} />
                </ActionIcon>
              </Group>
            </Group>
            <Box className="mt-2">
              <SegmentedControl
                size="xs"
                value="symbol"
                onChange={noop}
                data={[
                  { value: "symbol", label: "By symbol" },
                  { value: "chrono", label: "Chronological" },
                  { value: "type", label: "By type" },
                ]}
              />
            </Box>
          </Box>
          <Box className="px-3 py-6" style={{ "text-align": "center" }}>
            <Stack gap="xs" align="center">
              <Text size="sm" fw={600}>No alerts to group</Text>
              <Text size="xs" c="secondary" className="text-pretty">
                When alerts fire, repeats for one symbol will collapse into a single group card here.
              </Text>
            </Stack>
          </Box>
        </CardShell>
      </VariantPanel>
    )),
};
