import type { Meta, StoryObj } from "@storybook/html-vite";
import { For, Show, type JSX } from "solid-js";
import { ActionIcon, Box, Button, Group, Stack, Text } from "@/ui";
import { IconX } from "@/ui/icons";
import * as palette from "@/ui/palette";
import { solidStory } from "@/stories/solidStory";
import { Frame } from "./storyFrame";

/**
 * Design D3 — radical minimal (Apple / Vercel restraint). Typography does the
 * work: one text hierarchy, colour only for the move/value and the severity
 * dot, no chips, badges, rails or icon tiles. Static mock rows only — no live
 * store, no network, buttons inert. Mock copy is human-first: raw payload
 * terms (signed turnover, continuous_cross, threshold) are translated into
 * plain English sentences, never shown as-is.
 */

type Severity = "info" | "warning" | "high" | "critical";
type Tone = "success" | "error" | "warning" | "info";

interface MockEvent {
  id: string;
  entity: string;
  severity: Severity;
  /** Prominent value put straight after the symbol on line 1 (Card A only). */
  value?: string;
  valueTone?: Tone;
  /** Plain-English line 2 (Card A). */
  sentence: string;
  timeAgo: string;
  unread: boolean;
}

const noop = () => undefined;

const EVENTS: MockEvent[] = [
  {
    id: "d3-kalyanifrg",
    entity: "KALYANIFRG",
    severity: "warning",
    value: "+5.3%",
    valueTone: "success",
    sentence: "Moved +5.3% today — past the move you were watching for.",
    timeAgo: "2m ago",
    unread: true,
  },
  {
    id: "d3-sector",
    entity: "Consumer Durables",
    severity: "high",
    value: "-₹304 cr",
    valueTone: "error",
    sentence: "Falling today — ₹304 crore more sold than bought across the sector.",
    timeAgo: "9m ago",
    unread: true,
  },
  {
    id: "d3-nifty",
    entity: "NIFTY",
    severity: "info",
    value: "25,810",
    valueTone: "info",
    sentence: "Crossed 25,810, the level you were watching.",
    timeAgo: "14m ago",
    unread: true,
  },
  {
    id: "d3-reliance",
    entity: "RELIANCE",
    severity: "warning",
    value: "₹1,305.3",
    valueTone: "warning",
    sentence: "Crossed ₹1,305.3, the price you were watching.",
    timeAgo: "21m ago",
    unread: true,
  },
  {
    id: "d3-ioc",
    entity: "IOC",
    severity: "info",
    sentence: "Broke out above its recent range — a move worth a look.",
    timeAgo: "Yesterday",
    unread: false,
  },
];

const SEVERITY_LABEL: Record<Severity, string> = {
  info: "info",
  warning: "warning",
  high: "high",
  critical: "critical",
};

const SEVERITY_DOT_CLASS: Record<Severity, string> = {
  info: "bg-fin-info",
  warning: "bg-fin-warning",
  high: "bg-fin-negative",
  critical: "bg-fin-negative",
};

/** One-line sentence (Card B): bold entity, coloured value, plain rest. */
interface SentencePart {
  text: string;
  kind: "entity" | "value" | "plain";
  tone?: Tone;
}

const SENTENCES: Array<{ id: string; severity: Severity; timeAgo: string; unread: boolean; parts: SentencePart[] }> = [
  {
    id: "d3-b-kalyanifrg",
    severity: "warning",
    timeAgo: "2m ago",
    unread: true,
    parts: [
      { text: "KALYANIFRG", kind: "entity" },
      { text: " moved ", kind: "plain" },
      { text: "+5.3%", kind: "value", tone: "success" },
      { text: " today — past the move you were watching for", kind: "plain" },
    ],
  },
  {
    id: "d3-b-sector",
    severity: "high",
    timeAgo: "9m ago",
    unread: true,
    parts: [
      { text: "Consumer Durables", kind: "entity" },
      { text: " falling — ", kind: "plain" },
      { text: "₹304 cr", kind: "value", tone: "error" },
      { text: " more sold than bought", kind: "plain" },
    ],
  },
  {
    id: "d3-b-nifty",
    severity: "info",
    timeAgo: "14m ago",
    unread: true,
    parts: [
      { text: "NIFTY", kind: "entity" },
      { text: " crossed ", kind: "plain" },
      { text: "25,810", kind: "value", tone: "info" },
    ],
  },
  {
    id: "d3-b-reliance",
    severity: "warning",
    timeAgo: "21m ago",
    unread: true,
    parts: [
      { text: "RELIANCE", kind: "entity" },
      { text: " crossed ", kind: "plain" },
      { text: "₹1,305.3", kind: "value", tone: "warning" },
      { text: ", the price you were watching", kind: "plain" },
    ],
  },
  {
    id: "d3-b-ioc",
    severity: "info",
    timeAgo: "Yesterday",
    unread: false,
    parts: [
      { text: "IOC", kind: "entity" },
      { text: " broke out above its recent range", kind: "plain" },
    ],
  },
];

const VALUE_COLOR: Record<Tone, string> = {
  success: palette.POSITIVE,
  error: palette.NEGATIVE,
  warning: palette.WARNING,
  info: palette.INFO,
};

/**
 * The only colour besides the value: an 8px severity dot, shown filled only
 * when unread. Read rows keep the same 8px slot empty so every symbol starts
 * on one baseline column; severity for read rows is carried by the
 * screen-reader text, not by another badge.
 */
function SeverityDot(props: { severity: Severity; unread: boolean }): JSX.Element {
  return (
    <span aria-hidden="true" className="inline-flex w-2 shrink-0 justify-center">
      <Show when={props.unread}>
        <span className={`inline-block size-2 rounded-full ${SEVERITY_DOT_CLASS[props.severity]}`} />
      </Show>
    </span>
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
          <Stack gap="xs">
            <Text size="sm" fw={700}>{props.name}</Text>
            <Text size="xs" c="secondary">{props.note}</Text>
          </Stack>
          <Text size="xs" c="secondary">{props.meta}</Text>
          <Box style={{ width: "420px", "max-width": "100%", "overflow-x": "auto" }}>
            {props.children}
          </Box>
        </Stack>
      </div>
    </Frame>
  );
}

function PanelFrame(props: { children: JSX.Element }): JSX.Element {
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

/** Card A — text-led row: symbol + coloured value on line 1, plain sentence below. */
function TextLedRow(props: { event: MockEvent; last?: boolean }): JSX.Element {
  const e = props.event;
  return (
    <Box
      className="px-4 py-3"
      style={props.last ? undefined : { "border-bottom": `1px solid ${palette.BORDER_SUBTLE}` }}
    >
      <Group justify="space-between" align="center" gap="sm" style={{ width: "100%" }}>
        <Group align="center" gap="xs" className="min-w-0">
          <SeverityDot severity={e.severity} unread={e.unread} />
          <Show when={e.unread}>
            <span className="sr-only">{`Unread, ${SEVERITY_LABEL[e.severity]}`}</span>
          </Show>
          <Text size="sm" fw={600} truncate title={e.entity} className="min-w-0">{e.entity}</Text>
          <Show when={e.value != null && e.valueTone != null}>
            <Text size="sm" fw={600} c={e.valueTone} className="shrink-0 tabular-nums">{e.value}</Text>
          </Show>
        </Group>
        <Text size="xs" c="secondary" className="shrink-0 tabular-nums">{e.timeAgo}</Text>
      </Group>
      <Text size="xs" c="secondary" className="mt-1 text-pretty" style={{ "padding-left": "16px" }}>
        {e.sentence}
      </Text>
    </Box>
  );
}

/** Card B — sentence row: one truncated line, bold entity + coloured value inline. */
function SentenceRow(props: {
  parts: SentencePart[];
  severity: Severity;
  unread: boolean;
  timeAgo: string;
  last?: boolean;
}): JSX.Element {
  const full = props.parts.map((p) => p.text).join("");
  return (
    <Box
      className="px-4 py-3"
      style={props.last ? undefined : { "border-bottom": `1px solid ${palette.BORDER_SUBTLE}` }}
    >
      <Group align="center" gap="xs" style={{ width: "100%" }}>
        <SeverityDot severity={props.severity} unread={props.unread} />
        <Show when={props.unread}>
          <span className="sr-only">{`Unread, ${SEVERITY_LABEL[props.severity]}`}</span>
        </Show>
        <Text size="sm" truncate title={full} className="min-w-0 flex-1">
          <For each={props.parts}>
            {(part) => (
              <Show
                when={part.kind === "plain"}
                fallback={
                  <span
                    style={
                      part.kind === "value" && part.tone
                        ? { "font-weight": "600", color: VALUE_COLOR[part.tone] }
                        : { "font-weight": "600" }
                    }
                  >
                    {part.text}
                  </span>
                }
              >
                <span>{part.text}</span>
              </Show>
            )}
          </For>
        </Text>
        <Text size="xs" c="secondary" className="shrink-0 tabular-nums">{props.timeAgo}</Text>
      </Group>
    </Box>
  );
}

const meta: Meta = {
  title: "Notifications/Design D3 Minimal",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "Design D3 — radical minimal: typography does the work, with colour saved for the move/value " +
          "and a single severity dot. Card A puts the symbol and its coloured value on one baseline with " +
          "a muted plain-English sentence under it; Card B compresses the same facts into one truncated " +
          "sentence with the symbol bold and the value coloured inline. The bar is a bare header " +
          "(title, muted count, text-only Clear all, close) with settings demoted to a quiet footer row. " +
          "Mock copy is human-first — e.g. a sector outflow is written as money sold rather than bought, " +
          "and a breakout as crossing above a recent range. Static specimens only, palette tokens only.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

export const ATextLedRow: Story = {
  name: "A — Text-led row",
  render: () =>
    solidStory(() => (
      <VariantPanel
        name="A — Text-led row"
        note="Symbol and move share one baseline; the sentence underneath explains it in words. The dot is the only severity cue, so read rows rely on the words alone."
        meta="dot slot · symbol semibold · value coloured, tabular · time right · muted sentence, indented to the symbol"
        testId="story-notif-d3-a-frame"
      >
        <PanelFrame>
          <For each={EVENTS}>
            {(event, i) => <TextLedRow event={event} last={i() === EVENTS.length - 1} />}
          </For>
        </PanelFrame>
      </VariantPanel>
    )),
};

export const BSentenceRow: Story = {
  name: "B — Sentence row",
  render: () =>
    solidStory(() => (
      <VariantPanel
        name="B — Sentence row"
        note="The whole alert reads as one sentence, cheapest row in the set; long sentences end in an ellipsis, so the tail of the story is the price of the format."
        meta="dot slot · one truncated line · bold symbol · coloured value inline · time right · hairline between rows"
        testId="story-notif-d3-b-frame"
      >
        <PanelFrame>
          <For each={SENTENCES}>
            {(row, i) => (
              <SentenceRow
                parts={row.parts}
                severity={row.severity}
                unread={row.unread}
                timeAgo={row.timeAgo}
                last={i() === SENTENCES.length - 1}
              />
            )}
          </For>
        </PanelFrame>
      </VariantPanel>
    )),
};

export const BarBareHeader: Story = {
  name: "Bar — Bare header, quiet footer",
  render: () =>
    solidStory(() => (
      <VariantPanel
        name="Bar — Bare header, quiet footer"
        note="One header line and no filter row: the first alert starts almost immediately. Filtering, if ever needed, would have to earn its way back in."
        meta="Notifications + muted count · Clear all (text) · close — Card A rows · settings in the footer"
        testId="story-notif-d3-bar-frame"
      >
        <Box
          role="dialog"
          aria-label="Notifications, 4 unread"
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
          <Box className="px-4 py-4">
            <Group justify="space-between" align="center" gap="sm" style={{ width: "100%" }}>
              <Group align="center" gap="xs">
                <Text size="lg" fw={600}>Notifications</Text>
                <Text size="sm" c="secondary" className="tabular-nums">4 unread</Text>
              </Group>
              <Group align="center" gap="xs" className="shrink-0">
                <Button variant="subtle" size="xs" onClick={noop}>Clear all</Button>
                <ActionIcon variant="subtle" size="sm" aria-label="Close notifications" onClick={noop}>
                  <IconX size={16} />
                </ActionIcon>
              </Group>
            </Group>
          </Box>
          <For each={EVENTS}>
            {(event, i) => <TextLedRow event={event} last={i() === EVENTS.length - 1} />}
          </For>
          <Box
            className="px-4 py-3"
            style={{ "border-top": `1px solid ${palette.BORDER_SUBTLE}` }}
          >
            <Group align="center" gap="xs">
              <span aria-hidden="true" className="text-ui-label" style={{ color: palette.TEXT_MUTED }}>⚙</span>
              <Button variant="subtle" size="xs" onClick={noop}>Notification settings</Button>
            </Group>
          </Box>
        </Box>
      </VariantPanel>
    )),
};

export const EmptyPanel: Story = {
  name: "Empty — panel with no alerts",
  parameters: {
    docs: {
      description: {
        story:
          "The minimal panel at zero alerts (420px): the bare header reads 'Nothing new' in the same quiet type scale — one line, no illustration, no empty-state card chrome.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <VariantPanel
        name="Empty — nothing new"
        note="Zero rows in the 420px panel: one quiet line in the minimal type scale."
        meta="420px panel · header line only · no chrome"
        testId="story-notif-d3-empty-frame"
      >
        <PanelFrame>
          <Box className="px-4 py-4">
            <Group justify="space-between" align="center" gap="sm" style={{ width: "100%" }}>
              <Group align="center" gap="xs">
                <Text size="lg" fw={600}>Notifications</Text>
                <Text size="sm" c="secondary">Nothing new</Text>
              </Group>
              <ActionIcon variant="subtle" size="sm" aria-label="Close notifications" onClick={noop}>
                <IconX size={16} />
              </ActionIcon>
            </Group>
            <Text size="sm" c="secondary" className="mt-2 text-pretty">
              No alerts yet. When something you watch moves, it will be written here in a sentence.
            </Text>
          </Box>
        </PanelFrame>
      </VariantPanel>
    )),
};
