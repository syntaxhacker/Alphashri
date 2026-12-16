import type { Meta, StoryObj } from "@storybook/html-vite";
import { For, Show, type JSX } from "solid-js";
import { ActionIcon, Box, Button, Group, Stack, Text } from "@/ui";
import { IconChevronRight, IconTrash, IconX } from "@/ui/icons";
import * as palette from "@/ui/palette";
import { solidStory } from "@/stories/solidStory";
import { Frame } from "./storyFrame";

/**
 * Lane D1 — TRADING TERMINAL philosophy specimen for notifications.
 * Bloomberg-terminal density done right: data-first, mono/tabular numbers,
 * everything scannable in one glance, keyboard-friendly, zero decoration.
 * Static mock rows only (no store, no network, inert actions); every colour
 * is a token from @/ui/palette or a fin utility class, never a raw literal.
 */

type Severity = "info" | "warning" | "high";
type Tone = "success" | "error" | "warning" | "info" | "secondary";

interface TermEvent {
  id: string;
  symbol: string;
  marketTag: string;
  move: string;
  moveTone: Tone;
  time: string;
  typeCode: string;
  event: string;
  metric: string;
  severity: Severity;
  severityLabel: string;
  unread: boolean;
}

const noop = () => undefined;

/** Grid shared by Card B and the bar list, so the column strip always aligns. */
const TABLE_COLS = "64px 132px minmax(0, 1fr) 80px 62px 56px";

const EVENTS: TermEvent[] = [
  {
    id: "d1-kalyanifrg",
    symbol: "KALYANIFRG",
    marketTag: "NSE",
    move: "+5.3%",
    moveTone: "success",
    time: "09:41:07",
    typeCode: "DAY",
    event: "DAY MOVE ≥ +5.0%",
    metric: "TRIG ≥ +5.0% · PREV CLOSE",
    severity: "warning",
    severityLabel: "WARN",
    unread: true,
  },
  {
    id: "d1-sector-velocity",
    symbol: "CONSUMER DURABLES",
    marketTag: "SECTOR",
    move: "−₹304cr",
    moveTone: "error",
    time: "09:33:52",
    typeCode: "VELOCITY",
    event: "VELOCITY BEARISH",
    metric: "−₹304cr · RELVOL 1.0x · BEARISH",
    severity: "high",
    severityLabel: "HIGH",
    unread: true,
  },
  {
    id: "d1-nifty",
    symbol: "NIFTY",
    marketTag: "INDEX",
    move: "25,810",
    moveTone: "info",
    time: "09:27:14",
    typeCode: "INDEX",
    event: "INDEX CROSS 25,810",
    metric: "TRIG 25,810 · INDEX LEVEL",
    severity: "info",
    severityLabel: "INFO",
    unread: true,
  },
  {
    id: "d1-reliance",
    symbol: "RELIANCE",
    marketTag: "NSE",
    move: "₹1,305.3",
    moveTone: "warning",
    time: "09:20:48",
    typeCode: "WATCH",
    event: "WATCH CROSS ₹1,305.3",
    metric: "TRIG ₹1,305.3 · WATCH PRICE",
    severity: "warning",
    severityLabel: "WARN",
    unread: true,
  },
  {
    id: "d1-ioc",
    symbol: "IOC",
    marketTag: "NSE",
    move: "—",
    moveTone: "secondary",
    time: "09:12:03",
    typeCode: "PATTERN",
    event: "PATTERN BREAKOUT",
    metric: "PATTERN CONTINUOUS_CROSS · CLOSE CONFIRMED",
    severity: "info",
    severityLabel: "INFO",
    unread: false,
  },
];

const SEVERITY_COLOR: Record<Severity, string> = {
  info: palette.INFO,
  warning: palette.WARNING,
  high: palette.NEGATIVE,
};

const FILTERS = [
  { key: "1", label: "ALL", active: true },
  { key: "2", label: "UNREAD", active: false },
  { key: "3", label: "SYM", active: false },
  { key: "4", label: "SEC", active: false },
];

function SeverityTick(props: { severity: Severity; label: string }): JSX.Element {
  return (
    <Group align="center" gap="xs" className="shrink-0">
      <span
        aria-hidden="true"
        className="inline-block shrink-0"
        style={{ width: "6px", height: "6px", background: SEVERITY_COLOR[props.severity] }}
      />
      <Text
        size="xs"
        fw={600}
        className="font-mono tabular-nums"
        style={{ color: SEVERITY_COLOR[props.severity] }}
      >
        {props.label}
      </Text>
    </Group>
  );
}

function VariantPanel(props: {
  name: string;
  note: string;
  testId: string;
  specimenWidth: string;
  children: JSX.Element;
}): JSX.Element {
  const width = Number.parseInt(props.specimenWidth, 10);
  return (
    <Frame width={Number.isFinite(width) ? width : 640}>
      <div data-testid={props.testId}>
        <Stack gap="sm">
          <Stack gap="xs">
            <Text size="sm" fw={700}>{props.name}</Text>
            <Text size="xs" c="secondary">{props.note}</Text>
          </Stack>
          <Box style={{ width: props.specimenWidth, "max-width": "100%", "overflow-x": "auto" }}>
            {props.children}
          </Box>
        </Stack>
      </div>
    </Frame>
  );
}

/** Card A — 2-line dense terminal row; unread rows carry the 2px left tick bar. */
function DenseRow(props: { event: TermEvent; last?: boolean }): JSX.Element {
  const e = props.event;
  return (
    <Box
      data-testid={`d1-dense-${e.id}`}
      style={{
        display: "flex",
        "align-items": "stretch",
        background: palette.SURFACE,
        ...(props.last ? {} : { "border-bottom": `1px solid ${palette.BORDER_SUBTLE}` }),
      }}
    >
      <span
        aria-hidden="true"
        style={{
          width: "2px",
          "flex-shrink": "0",
          background: e.unread ? SEVERITY_COLOR[e.severity] : "transparent",
        }}
      />
      <Box className="min-w-0 flex-1 px-2 py-1" style={{ "font-family": palette.MONO }}>
        <Group justify="space-between" align="center" gap="sm" style={{ width: "100%" }}>
          <Group align="center" gap="xs" className="min-w-0">
            <Text size="sm" fw={700} truncate title={e.symbol} className="min-w-0 font-mono">
              {e.symbol}
            </Text>
            <span className="shrink-0 border border-fin-border px-1">
              <Text size="xs" c="secondary" className="font-mono">{e.marketTag}</Text>
            </span>
          </Group>
          <Group align="center" gap="sm" className="shrink-0">
            <Text
              size="lg"
              fw={700}
              c={e.moveTone}
              title={e.event}
              className="shrink-0 font-mono tabular-nums"
              style={{ "min-width": "88px", "text-align": "right" }}
            >
              {e.move}
            </Text>
            <Text
              size="xs"
              c="secondary"
              className="shrink-0 font-mono tabular-nums"
              style={{ width: "64px", "text-align": "right" }}
            >
              {e.time}
            </Text>
          </Group>
        </Group>
        <Group justify="space-between" align="center" gap="sm" className="mt-1" style={{ width: "100%" }}>
          <Group align="center" gap="xs" className="min-w-0">
            <span className="shrink-0 border border-fin-border bg-fin-surface-alt px-1">
              <Text size="xs" c="secondary" className="font-mono">[{e.typeCode}]</Text>
            </span>
            <Text size="xs" c="secondary" truncate title={e.metric} className="min-w-0 font-mono tabular-nums">
              {e.metric}
            </Text>
          </Group>
          <SeverityTick severity={e.severity} label={e.severityLabel} />
        </Group>
      </Box>
    </Box>
  );
}

/** Column header strip shared by Card B and the bar list (same grid as the rows). */
function ColumnStrip(): JSX.Element {
  const strip = (label: string, align: "left" | "right" | "center") => (
    <Text
      size="xs"
      fw={700}
      c="secondary"
      className="min-w-0 font-mono uppercase"
      style={{ "text-align": align }}
    >
      {label}
    </Text>
  );
  return (
    <Box
      aria-hidden="true"
      style={{
        display: "grid",
        "grid-template-columns": TABLE_COLS,
        "align-items": "center",
        gap: "8px",
        padding: "4px 8px",
        background: palette.BG,
        "border-bottom": `1px solid ${palette.BORDER}`,
        "font-family": palette.MONO,
      }}
    >
      {strip("TIME", "left")}
      {strip("SYMBOL", "left")}
      {strip("EVENT", "left")}
      {strip("MOVE", "right")}
      {strip("SEV", "center")}
      <span />
    </Box>
  );
}

/** Card B — single-line table row; View/Clear glyphs are static (shown, not hover-gated). */
function TableTerminalRow(props: { event: TermEvent; last?: boolean }): JSX.Element {
  const e = props.event;
  return (
    <Box
      data-testid={`d1-table-${e.id}`}
      className="hover:bg-fin-surface-alt"
      style={{
        display: "grid",
        "grid-template-columns": TABLE_COLS,
        "align-items": "center",
        gap: "8px",
        padding: "4px 8px",
        "font-family": palette.MONO,
        ...(props.last ? {} : { "border-bottom": `1px solid ${palette.BORDER_SUBTLE}` }),
      }}
    >
      <Text size="xs" c="secondary" className="font-mono tabular-nums">{e.time}</Text>
      <Text
        size="xs"
        fw={e.unread ? 700 : 400}
        c={e.unread ? undefined : "secondary"}
        truncate
        title={e.symbol}
        className="min-w-0 font-mono"
      >
        {e.symbol}
      </Text>
      <Text size="xs" c="secondary" truncate title={e.event} className="min-w-0 font-mono">
        {e.event}
      </Text>
      <Text
        size="xs"
        fw={700}
        c={e.moveTone}
        className="font-mono tabular-nums"
        style={{ "text-align": "right" }}
      >
        {e.move}
      </Text>
      <Box style={{ display: "flex", "justify-content": "center" }}>
        <SeverityTick severity={e.severity} label={e.severityLabel} />
      </Box>
      <Group align="center" gap="xs" justify="flex-end" className="shrink-0">
        <ActionIcon variant="subtle" size="xs" aria-label={`View ${e.symbol}`} onClick={noop}>
          <IconChevronRight size={13} color={palette.TEXT_MUTED} />
        </ActionIcon>
        <ActionIcon variant="subtle" size="xs" aria-label={`Clear ${e.symbol}`} onClick={noop}>
          <IconTrash size={13} color={palette.TEXT_MUTED} />
        </ActionIcon>
      </Group>
    </Box>
  );
}

function GearGlyph(): JSX.Element {
  return (
    <span aria-hidden="true" className="text-ui-label">⚙</span>
  );
}

const meta: Meta = {
  title: "Notifications/Design D1 Terminal",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "Lane D1 design proposal — trading-terminal philosophy: Bloomberg density, mono/tabular " +
          "numbers, scannable in one glance, keyboard-friendly, zero decoration. Three static " +
          "variants over the same five mock events (KALYANIFRG +5.3% day warning; Consumer Durables " +
          "sector velocity bearish high, -304cr churn at RelVol 1.0x; IOC pattern breakout " +
          "continuous_cross; NIFTY index cross 25,810; RELIANCE watch cross at 1,305.3). Card A is a " +
          "2-line dense row (2px unread tick bar, symbol + market tag, big right-aligned move, " +
          "clock time, then type chip + key metric + severity tick). Card B is a single-line table " +
          "row (time | symbol | event | move | severity) with hairline dividers, hover highlight and " +
          "static View/Clear glyphs. The bar composes the terminal drawer header (one-row title + " +
          "count, keyboard-hint filter chips, Clear all, gear, close) and the column strip " +
          "TIME/SYMBOL/EVENT/MOVE/SEV over the Card B list. Proof-of-concept only: no store, no " +
          "wiring, actions inert. Honest cost: at a real 420px drawer the table columns squeeze and " +
          "the event text truncates hard; the velocity and pattern rows lose their story without the " +
          "second line of Card A.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

export const DenseTerminalRow: Story = {
  name: "Card A — Dense terminal row",
  render: () =>
    solidStory(() => (
      <VariantPanel
        name="Card A — Dense terminal row"
        note="2 lines max · 2px unread tick bar · symbol + market tag · big mono move right · time · type chip + trigger/turnover metric + severity tick"
        testId="story-d1-dense-frame"
        specimenWidth="560px"
      >
        <Box
          style={{
            width: "560px",
            "max-width": "100%",
            background: palette.SURFACE,
            border: `1px solid ${palette.BORDER}`,
            "border-radius": "4px",
            overflow: "hidden",
          }}
        >
          <For each={EVENTS}>
            {(event, i) => <DenseRow event={event} last={i() === EVENTS.length - 1} />}
          </For>
        </Box>
      </VariantPanel>
    )),
};

export const TableRow: Story = {
  name: "Card B — Table row",
  render: () =>
    solidStory(() => (
      <VariantPanel
        name="Card B — Table row"
        note="Single-line grid · TIME/SYMBOL/EVENT/MOVE/SEV · hairline dividers · hover row highlight · static View/Clear glyphs"
        testId="story-d1-table-frame"
        specimenWidth="880px"
      >
        <Box
          style={{
            width: "880px",
            "max-width": "100%",
            background: palette.SURFACE,
            border: `1px solid ${palette.BORDER}`,
            "border-radius": "4px",
            overflow: "hidden",
            "font-family": palette.MONO,
          }}
        >
          <ColumnStrip />
          <For each={EVENTS}>
            {(event, i) => <TableTerminalRow event={event} last={i() === EVENTS.length - 1} />}
          </For>
        </Box>
      </VariantPanel>
    )),
};

export const TerminalDrawerBar: Story = {
  name: "Bar — Terminal drawer header",
  render: () =>
    solidStory(() => (
      <VariantPanel
        name="Bar — Terminal drawer header"
        note="Compact single row · title+count · filter chips [1]–[4] keyboard hints · Clear all · gear · close · column strip over the table list"
        testId="story-d1-bar-frame"
        specimenWidth="600px"
      >
        <Box
          role="dialog"
          aria-label="Notifications (4 unread)"
          data-testid="d1-drawer-panel"
          style={{
            width: "600px",
            "max-width": "100%",
            background: palette.SURFACE,
            border: `1px solid ${palette.BORDER}`,
            "border-radius": "4px",
            overflow: "hidden",
            "box-shadow": palette.ELEVATION_DRAWER,
            "font-family": palette.MONO,
          }}
        >
          <Box
            className="px-2 py-1"
            style={{
              display: "flex",
              "align-items": "center",
              gap: "8px",
              background: palette.SURFACE_ALT,
              "border-bottom": `1px solid ${palette.BORDER}`,
            }}
          >
            <Group align="center" gap="xs" className="shrink-0">
              <Text size="xs" fw={700} className="font-mono uppercase">Notifications</Text>
              <Text size="xs" fw={700} c="primary" className="font-mono tabular-nums">04</Text>
            </Group>
            <Group align="center" gap="xs" className="shrink-0">
              <For each={FILTERS}>
                {(chip) => (
                  <span
                    className="shrink-0 px-1"
                    style={{
                      border: `1px solid ${chip.active ? palette.PRIMARY : palette.BORDER}`,
                      color: chip.active ? palette.PRIMARY : palette.TEXT_MUTED,
                    }}
                  >
                    <Text
                      size="xs"
                      fw={chip.active ? 700 : 400}
                      className="font-mono"
                      style={{ color: chip.active ? palette.PRIMARY : palette.TEXT_MUTED }}
                    >
                      <span style={{ color: palette.PRIMARY }}>[{chip.key}]</span> {chip.label}
                    </Text>
                  </span>
                )}
              </For>
            </Group>
            <Box style={{ flex: "1" }} />
            <span className="shrink-0">
              <Button variant="subtle" size="xs" onClick={noop} className="font-mono">CLEAR ALL</Button>
            </span>
            <ActionIcon
              variant="subtle"
              size="xs"
              aria-label="Notification preferences"
              onClick={noop}
              className="shrink-0"
            >
              <GearGlyph />
            </ActionIcon>
            <ActionIcon
              variant="subtle"
              size="xs"
              aria-label="Close notifications"
              onClick={noop}
              className="shrink-0"
            >
              <IconX size={14} />
            </ActionIcon>
          </Box>
          <Show when={true}>
            <ColumnStrip />
          </Show>
          <For each={EVENTS}>
            {(event, i) => <TableTerminalRow event={event} last={i() === EVENTS.length - 1} />}
          </For>
        </Box>
      </VariantPanel>
    )),
};

export const EmptyDrawer: Story = {
  name: "Empty — terminal drawer, no alerts",
  parameters: {
    docs: {
      description: {
        story:
          "The terminal drawer at zero alerts: count reads 00, the TIME/SYMBOL/EVENT/MOVE/SEV column strip keeps the table contract visible, and one mono empty line replaces the rows — no spinner, no fabricated rows.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <VariantPanel
        name="Empty — no alerts"
        note="Count 00 · column strip kept · one mono empty line · 600px drawer frame"
        testId="story-d1-empty-frame"
        specimenWidth="600px"
      >
        <Box
          role="dialog"
          aria-label="Notifications (0 unread)"
          data-testid="d1-drawer-empty"
          style={{
            width: "600px",
            "max-width": "100%",
            background: palette.SURFACE,
            border: `1px solid ${palette.BORDER}`,
            "border-radius": "4px",
            overflow: "hidden",
            "box-shadow": palette.ELEVATION_DRAWER,
            "font-family": palette.MONO,
          }}
        >
          <Box
            className="px-2 py-1"
            style={{
              display: "flex",
              "align-items": "center",
              gap: "8px",
              background: palette.SURFACE_ALT,
              "border-bottom": `1px solid ${palette.BORDER}`,
            }}
          >
            <Group align="center" gap="xs" className="shrink-0">
              <Text size="xs" fw={700} className="font-mono uppercase">Notifications</Text>
              <Text size="xs" fw={700} c="primary" className="font-mono tabular-nums">00</Text>
            </Group>
            <Box style={{ flex: "1" }} />
            <span className="shrink-0">
              <Button variant="subtle" size="xs" onClick={noop} className="font-mono">CLEAR ALL</Button>
            </span>
            <ActionIcon variant="subtle" size="xs" aria-label="Close notifications" onClick={noop} className="shrink-0">
              <IconX size={14} />
            </ActionIcon>
          </Box>
          <ColumnStrip />
          <Box className="px-2 py-3" style={{ "font-family": palette.MONO }}>
            <Text size="xs" c="secondary" className="font-mono">— no alerts · watcher quiet —</Text>
          </Box>
        </Box>
      </VariantPanel>
    )),
};
