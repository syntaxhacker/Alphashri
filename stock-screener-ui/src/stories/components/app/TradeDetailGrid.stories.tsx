import type { JSX } from "solid-js";
import type { Meta, StoryObj } from "@storybook/html-vite";
import { Box, Chip, Stack, Text, typeSize } from "@/ui";
import * as palette from "@/ui/palette";
import { ExitReasonBadge } from "@/components/common/BadgeComponents";
import { TradeDetailGrid, type TradeDetailSection } from "@/components/common/TradeDetailGrid";
import { fmtClockShort, fmtPts } from "@/components/replay/format";
import { formatDuration, formatNumber, formatSignedPnl, getPnLTextColor } from "@/utils/ui-helpers";
import { solidStory } from "@/stories/solidStory";

/** Gallery frame local to this file (StoryFrame's DemoPanel hides its chrome). */
function Gallery(props: { title: string; note: string; children: JSX.Element }) {
  return (
    <Stack gap="md" style={{ width: "100%", "max-width": "1120px", margin: "0 auto" }}>
      <Stack gap="xs">
        <Text size="lg" fw={700}>{props.title}</Text>
        <Text size="xs" c="dimmed">{props.note}</Text>
      </Stack>
      {props.children}
    </Stack>
  );
}

function Section(props: { title: string; note?: string; children: JSX.Element }) {
  return (
    <div
      class="flex flex-col gap-2 rounded-md border p-4"
      style={{ border: "1px solid var(--color-fin-border)", "background-color": "var(--color-fin-surface-alt)" }}
    >
      <Stack gap="xs">
        <Text size="sm" fw={700} tt="uppercase" style={{ "letter-spacing": "0.08em" }}>{props.title}</Text>
        {props.note ? <Text size="xs" c="dimmed">{props.note}</Text> : null}
      </Stack>
      {props.children}
    </div>
  );
}

function Specimen(props: { label: string; fill?: boolean; children: JSX.Element }) {
  return (
    <div
      class={`flex min-h-20 flex-col justify-center gap-2 p-4 ${props.fill ? "items-stretch" : "items-center"}`}
      style={{ border: "1px solid var(--color-fin-border)", "background-color": "var(--color-fin-surface)", "border-radius": "4px" }}
    >
      <div class={props.fill ? "w-full min-w-0" : ""}>{props.children}</div>
      <Text size="xs" c="dimmed" ta={props.fill ? "left" : "center"}>{props.label}</Text>
    </div>
  );
}

const SAMPLE_LABEL = "expanded trade rows · frozen fixtures, no fetch";

// Freeze the row-building the two hosts perform, over their test fixtures.
// Paper values mirror paper-trading/testFixtures.ts (mockTrade) mapped exactly
// as PaperHistoryTable's TradeStats maps them; entry/exit times are plain
// frozen strings (the host's formatTimeOnly is browser-local, and
// TradeDetailGrid.test.tsx pins "09:15" the same way). Replay values mirror
// ReplayTradeTable.test.tsx (T0 = 1788300000) mapped as ReplayTradeStats does.
const T0 = 1788300000;

interface FrozenPaperTrade {
  trade_id: string;
  peak_price: number | null;
  low_price: number | null;
  exit_price: number | null;
  costs: number;
  pnl: number;
  net_pnl: number;
  exit_reason: string;
  hold_duration_minutes: number | null;
}

const WINNING_PAPER_TRADE: FrozenPaperTrade = {
  trade_id: "trade-1",
  peak_price: 2650,
  low_price: 2480,
  exit_price: 2600,
  costs: 50,
  pnl: 10000,
  net_pnl: 9950,
  exit_reason: "TP",
  hold_duration_minutes: 315,
};

const LOSING_PAPER_TRADE: FrozenPaperTrade = {
  trade_id: "trade-2",
  peak_price: 2520,
  low_price: 2390,
  exit_price: 2405,
  costs: 50,
  pnl: -4800,
  net_pnl: -4850,
  exit_reason: "SL",
  hold_duration_minutes: null,
};

function paperSections(trade: FrozenPaperTrade): TradeDetailSection[] {
  const grossColor = getPnLTextColor(trade.pnl) === "success" ? palette.POSITIVE : palette.NEGATIVE;
  const netColor =
    getPnLTextColor(trade.net_pnl) === "success" ? palette.POSITIVE : palette.NEGATIVE;
  return [
    {
      title: "Entry",
      rows: [
        { label: "Trade ID", value: `#${trade.trade_id}`, color: palette.PRIMARY },
        { label: "Entry Time", value: "09:15", color: palette.TEXT },
        {
          label: "Peak",
          value: `₹${trade.peak_price?.toFixed(2) ?? "-"}`,
          color: trade.peak_price ? palette.POSITIVE : palette.TEXT_MUTED,
        },
        {
          label: "Low",
          value: `₹${trade.low_price?.toFixed(2) ?? "-"}`,
          color: trade.low_price ? palette.NEGATIVE : palette.TEXT_MUTED,
        },
        {
          label: "Hold",
          value:
            trade.hold_duration_minutes != null ? formatDuration(trade.hold_duration_minutes) : "-",
          color: palette.TEXT_MUTED,
        },
      ],
    },
    {
      title: "Exit",
      rows: [
        { label: "Exit Time", value: "14:30", color: palette.TEXT },
        {
          label: "Exit Price",
          value: trade.exit_price != null ? `₹${trade.exit_price.toFixed(2)}` : "-",
          color: palette.TEXT,
        },
        { label: "Costs", value: `₹${formatNumber(trade.costs)}`, color: palette.NEGATIVE },
        { label: "Gross P&L", value: formatSignedPnl(trade.pnl), color: grossColor },
        { label: "Net P&L", value: formatSignedPnl(trade.net_pnl), color: netColor },
      ],
      footer: (
        <div
          class="paper-trade-stats-exit-reason flex items-center py-[2.8px] gap-[2.8px]"
          id={`paper-trade-stats-exit-reason-${trade.trade_id}`}
        >
          <Text
            className="paper-trade-stats-label min-w-[62px] shrink-0 leading-[1.1]"
            size="xs"
            c="dimmed"
          >
            Exit Reason
          </Text>
          <ExitReasonBadge reason={trade.exit_reason} />
        </div>
      ),
    },
  ];
}

interface FrozenReplayTrade {
  time: number;
  exit_time: number;
  entry: number;
  sl: number;
  tp: number | null;
  exit: number;
  result: "TP" | "SL" | "TRAIL" | "BE" | "EOD" | "REV" | "REJ" | "MAX_HOLD" | null;
  pnl: number;
  rr: number;
}

const CLOSED_REPLAY_TRADE: FrozenReplayTrade = {
  time: T0,
  exit_time: T0 + 3600,
  entry: 29062.3,
  sl: 29034.9,
  tp: 29076.7,
  exit: 29076.7,
  result: "TP",
  pnl: 14.4,
  rr: 0.5,
};

const OPEN_REPLAY_TRADE: FrozenReplayTrade = {
  time: T0 + 7200,
  exit_time: T0 + 10800,
  entry: 29100.0,
  sl: 29130.0,
  tp: 29070.0,
  exit: 0,
  result: null,
  pnl: 0,
  rr: 0,
};

function replaySections(trade: FrozenReplayTrade, clock: number): TradeDetailSection[] {
  const closed = trade.exit_time <= clock;
  const risk = Math.abs(trade.entry - trade.sl);
  return [
    {
      title: "ENTRY",
      rows: [
        { label: "Time", value: fmtClockShort(trade.time) },
        { label: "Price", value: trade.entry.toFixed(1) },
        { label: "Stop", value: trade.sl.toFixed(1), color: palette.NEGATIVE },
        {
          label: "Target",
          value: trade.tp != null ? trade.tp.toFixed(1) : "trail",
          color: palette.POSITIVE,
        },
        { label: "Risk", value: `${risk.toFixed(1)} pts`, color: palette.TEXT_MUTED },
      ],
    },
    {
      title: "EXIT",
      rows: [
        { label: "Time", value: closed ? fmtClockShort(trade.exit_time) : "…" },
        { label: "Price", value: closed ? trade.exit.toFixed(1) : "…" },
        {
          label: "Hold",
          value: closed ? formatDuration((trade.exit_time - trade.time) / 60) : "…",
          color: palette.TEXT_MUTED,
        },
        {
          label: "P&L",
          value: closed ? fmtPts(trade.pnl) : "…",
          color: closed ? (trade.pnl >= 0 ? palette.POSITIVE : palette.NEGATIVE) : undefined,
        },
        {
          label: "R",
          value: closed ? `${trade.rr >= 0 ? "+" : ""}${trade.rr.toFixed(1)}R` : "…",
          color: closed ? (trade.rr >= 0 ? palette.POSITIVE : palette.NEGATIVE) : undefined,
        },
      ],
      footer: (
        <Box style={{ display: "flex", "align-items": "center", gap: "3px", padding: "1px 0" }}>
          <Text
            size="xs"
            style={{
              "line-height": 1.1,
              "min-width": "72px",
              "flex-shrink": 0,
              "font-size": `${typeSize("micro")}px`,
              color: palette.TEXT_MUTED,
            }}
          >
            Reason
          </Text>
          {closed && trade.result ? (
            <ExitReasonBadge reason={trade.result} />
          ) : (
            <Chip
              size="xs"
              color="warning"
              style={{ height: "18px", "font-size": `${typeSize("micro")}px` }}
            >
              OPEN
            </Chip>
          )}
        </Box>
      ),
    },
  ];
}

const meta: Meta = {
  title: "App/Components/TradeDetailGrid",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "The shared expanded-trade context grid from src/components/common/TradeDetailGrid.tsx: " +
          "titled sections of label/value rows, with each host keeping its own row building. The " +
          "`paper` variant (PaperHistoryTable expanded rows) is a two-column borderless grid with " +
          "optional historical DOM id builders; the `replay` variant (ReplayTradeTable expanded " +
          "rows) is a single centred column of bordered SURFACE cards. Footers are caller-rendered " +
          "trailing rows (the exit-reason badge, or the replay OPEN chip). Fixtures mirror the " +
          "hosts' test data (paper mockTrade, replay T0 trades); no fetch or clock is read.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

export const PaperVariant: Story = {
  render: () =>
    solidStory(() => (
      <Gallery title="Trade detail grid — paper variant" note={`${SAMPLE_LABEL} · PaperHistoryTable expanded row`}>
        <Section title="Winning trade — TP exit" note="trade-1 · net positive · two-column borderless Entry/Exit grid with the exit-reason footer.">
          <Specimen label="trade-1 · TP · net +₹9,950" fill>
            <TradeDetailGrid
              variant="paper"
              sections={paperSections(WINNING_PAPER_TRADE)}
              ids={{
                container: `paper-trade-stats-${WINNING_PAPER_TRADE.trade_id}`,
                section: (title) =>
                  `paper-trade-stats-${title.toLowerCase()}-${WINNING_PAPER_TRADE.trade_id}`,
                title: (title) =>
                  `paper-trade-stats-${title.toLowerCase()}-title-${WINNING_PAPER_TRADE.trade_id}`,
                row: (label) =>
                  `paper-trade-stats-row-${WINNING_PAPER_TRADE.trade_id}-${label.replace(/\s+/g, "-").toLowerCase()}`,
              }}
            />
          </Specimen>
        </Section>
      </Gallery>
    )),
};

/** Losing branch: negative gross/net colours, SL badge, and the missing-hold dash. */
export const PaperLoss: Story = {
  render: () =>
    solidStory(() => (
      <Gallery title="Trade detail grid — paper loss" note={`${SAMPLE_LABEL} · PaperHistoryTable expanded row`}>
        <Section title="Losing trade — SL exit" note="trade-2 · SL exit · hold — · negative gross/net colours and the SL badge footer.">
          <Specimen label="trade-2 · SL · hold —" fill>
            <TradeDetailGrid
              variant="paper"
              sections={paperSections(LOSING_PAPER_TRADE)}
              ids={{
                container: `paper-trade-stats-${LOSING_PAPER_TRADE.trade_id}`,
                section: (title) =>
                  `paper-trade-stats-${title.toLowerCase()}-${LOSING_PAPER_TRADE.trade_id}`,
                title: (title) =>
                  `paper-trade-stats-${title.toLowerCase()}-title-${LOSING_PAPER_TRADE.trade_id}`,
                row: (label) =>
                  `paper-trade-stats-row-${LOSING_PAPER_TRADE.trade_id}-${label.replace(/\s+/g, "-").toLowerCase()}`,
              }}
            />
          </Specimen>
        </Section>
      </Gallery>
    )),
};

/** Replay variant in both host states: clock past exit (TP badge) and clock before exit (ellipses + OPEN). */
export const ReplayVariant: Story = {
  render: () =>
    solidStory(() => (
      <Gallery title="Trade detail grid — replay variant" note={`${SAMPLE_LABEL} · ReplayTradeTable expanded rows`}>
        <Section title="Closed trade" note="Clock past exit_time — ENTRY risk 27.4 pts, EXIT P&L +14.4 pts, TP badge footer.">
          <Specimen label="closed TP · +14.4 pts · +0.5R" fill>
            <TradeDetailGrid
              variant="replay"
              sections={replaySections(CLOSED_REPLAY_TRADE, T0 + 7200)}
            />
          </Specimen>
        </Section>
        <Section title="Open trade" note="Clock before exit_time — EXIT rows are ellipses under an OPEN chip.">
          <Specimen label="open · EXIT rows pending" fill>
            <TradeDetailGrid
              variant="replay"
              sections={replaySections(OPEN_REPLAY_TRADE, T0 + 7300)}
            />
          </Specimen>
        </Section>
      </Gallery>
    )),
};
