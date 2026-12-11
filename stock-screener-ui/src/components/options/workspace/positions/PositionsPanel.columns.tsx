import { Show } from "solid-js";
import { Badge, Box, Text, ToolbarRow } from "@/ui";
import type { TableColumnDef } from "@/components/common/TanStackTable";
import { PnlText } from "@/components/common/PnlText";
import { formatCurrencyCompact } from "@/utils/ui-helpers";
import { OPTIONS_ACCENT, OPTIONS_MUTED, OPTIONS_TEXT, OPTIONS_WARN } from "@/ui/palette";
import type { OptionPaperPosition } from "@/types/optionsPaper";

/** Exact signed rupee amount, matching the replay desk (never `+1.2K`). */
export function exactSigned(value: number): string {
  const sign = value > 0 ? "+" : "";
  return `${sign}₹${value.toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
}

export function legSummary(position: OptionPaperPosition): string {
  if (position.legs.length === 0) return "—";
  const count = position.legs.length;
  return `${count} ${count === 1 ? "leg" : "legs"} · ${position.legs
    .map((leg) => `${leg.action} ${leg.optType} ${leg.strike.toLocaleString("en-IN")}`)
    .join(" / ")}`;
}

/** IST `HH:MM` of a wire timestamp, or null when it does not parse. */
function istClockOf(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const ts = parseMarkTs(raw);
  if (!Number.isFinite(ts)) return null;
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Kolkata",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(new Date(ts));
}

/**
 * Legs cell tooltip: the visible summary plus each leg's fill time (IST) and
 * booked entry costs when the backend carries them. Tooltip-only — the cell
 * text and totals are unchanged, and an unparseable fill time is omitted
 * rather than relabelled.
 */
export function legCellTitle(position: OptionPaperPosition): string {
  if (position.legs.length === 0) return legSummary(position);
  return position.legs
    .map((leg) => {
      const parts = [`${leg.action} ${leg.optType} ${leg.strike.toLocaleString("en-IN")}`];
      const filled = istClockOf(leg.fillTime);
      if (filled) parts.push(`filled ${filled}`);
      if (leg.entryCosts != null && Number.isFinite(leg.entryCosts)) {
        parts.push(
          `costs ₹${leg.entryCosts.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`,
        );
      }
      return parts.join(" · ");
    })
    .join(" / ");
}

/** "DEBIT ₹473" / "CREDIT …" net-premium label, shared by cell and confirm. */
export function netPremiumText(position: Pick<OptionPaperPosition, "netDebit">): string {
  return `${position.netDebit < 0 ? "CREDIT" : "DEBIT"} ${formatCurrencyCompact(Math.abs(position.netDebit))}`;
}

const OFFSET_SUFFIX = /(?:[zZ]|[+-]\d{2}:?\d{2})$/;

/**
 * Parse a wire mark timestamp to epoch ms. The options-paper API emits naive
 * IST wall-clock strings (`2026-12-08T18:31:00`, no offset): `Date.parse`
 * would read those in the runner's local zone and an IST format would then
 * double-shift the clock. Naive values are therefore pinned to +05:30;
 * offset-aware values (`+05:30`, `Z`) parse as written.
 */
export function parseMarkTs(raw: string): number {
  const value = raw.trim();
  if (!value) return Number.NaN;
  if (OFFSET_SUFFIX.test(value)) return Date.parse(value);
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return Date.parse(`${value}T00:00:00+05:30`);
  if (/^\d{4}-\d{2}-\d{2}[T ]/.test(value)) {
    return Date.parse(`${value.replace(" ", "T")}+05:30`);
  }
  return Date.parse(value);
}

/** IST calendar day (`YYYY-MM-DD`) of an instant; pinned TZ, runner-independent. */
function istDayKey(ms: number): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(ms));
}

/**
 * "Stale · as of HH:MM" (IST) of the stalest mark, only when a mark is
 * >60s old. A mark from a different IST day is date-qualified
 * ("Stale · as of 16 Nov 22:27"): a bare clock next to a "Today" tab
 * would read as today/future. Short form everywhere: even this needs
 * ~190px at 12px mono, far wider than a numeric P&L column.
 */
export function staleMarkCaption(
  rows: readonly OptionPaperPosition[],
  nowMs: number = Date.now(),
): string | null {
  let oldest: number | null = null;
  for (const row of rows) {
    if (!row.markTs) continue;
    const ts = parseMarkTs(row.markTs);
    if (!Number.isFinite(ts) || nowMs - ts <= 60_000) continue;
    if (oldest === null || ts < oldest) oldest = ts;
  }
  if (oldest === null) return null;
  const clock = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Kolkata",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(new Date(oldest));
  if (istDayKey(oldest) === istDayKey(nowMs)) return `Stale · as of ${clock}`;
  const day = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Kolkata",
    day: "numeric",
    month: "short",
  }).format(new Date(oldest));
  return `Stale · as of ${day} ${clock}`;
}

/**
 * Booked identity for a row: "#7 · 2026-11-22 09:15" (IST) from `entryTs`,
 * falling back to `createdAt`, then to the bare "#7" — never a fabricated
 * time. Compact drops the year ("#7 · 22 Nov 09:15") so the line still fits
 * the narrow structure column. Both formats read the same parsed instant,
 * so a `Z` entry converts to IST exactly like the desktop label.
 */
export function bookedLabel(
  position: Pick<OptionPaperPosition, "id" | "entryTs" | "createdAt">,
  compact = false,
): string {
  const raw = position.entryTs?.trim() ? position.entryTs : position.createdAt;
  const ts = raw ? parseMarkTs(raw) : Number.NaN;
  if (!Number.isFinite(ts)) return `#${position.id}`;
  const clock = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Kolkata",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(new Date(ts));
  if (!compact) return `#${position.id} · ${istDayKey(ts)} ${clock}`;
  const day = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Kolkata",
    day: "numeric",
    month: "short",
  }).format(new Date(ts));
  return `#${position.id} · ${day} ${clock}`;
}

function replayHref(position: OptionPaperPosition): string {
  const query = new URLSearchParams({ underlying: position.underlying, expiry: position.expiry });
  return `/options/replay/${position.id}?${query.toString()}`;
}

export interface PositionsColumnsOptions {
  /** The host decides whether to intercept the replay link. */
  onReplay: (event: MouseEvent, position: OptionPaperPosition) => void;
  /** Row CLOSE pressed: the panel confirms before anything is closed. */
  requestClose: (position: OptionPaperPosition) => void;
  closing: () => number | null;
  /** Narrow viewport: keep the P&L and the action reachable without scrolling. */
  compact?: boolean;
}

/** Column definitions only; the panel owns selection, filtering and fetching. */
export function createPositionsColumns(
  options: PositionsColumnsOptions,
): TableColumnDef<OptionPaperPosition>[] {
  const columns: TableColumnDef<OptionPaperPosition>[] = [
    {
      id: "structure",
      // Compact width is collision-bound (see the filter below), so its
      // header drops "/ EXPIRY" — the expiry line still renders in-cell.
      header: options.compact ? "UNDERLYING" : "UNDERLYING / EXPIRY",
      accessorKey: "underlying",
      meta: { align: "left" },
      size: options.compact ? 148 : 192,
      cell: ({ row }) => (
        <Box className="flex min-w-0 flex-col">
          <Text size="xs" fw={600} className="truncate">{row.original.underlying}</Text>
          <Text component="span" size="xs" c={OPTIONS_MUTED} className="truncate font-mono tabular-nums">
            {row.original.expiry}
          </Text>
          <Text
            component="span"
            size="xs"
            c={OPTIONS_MUTED}
            className="truncate font-mono tabular-nums"
            data-testid={`positions-booked-${row.original.id}`}
          >
            {bookedLabel(row.original, options.compact)}
          </Text>
        </Box>
      ),
    },
    {
      id: "status",
      header: "STATUS",
      accessorKey: "status",
      meta: { align: "center" },
      size: 82,
      cell: ({ row }) => (
        <Badge size="xs" variant="outline" color={row.original.status === "open" ? "success" : "neutral"}>
          {row.original.status.toUpperCase()}
        </Badge>
      ),
    },
    {
      id: "legs",
      header: "LEGS",
      accessorFn: legSummary,
      meta: { align: "left" },
      size: 240,
      cell: ({ row }) => (
        <Text
          size="xs"
          c={OPTIONS_TEXT}
          className="truncate"
          title={legCellTitle(row.original)}
          data-testid={`positions-legs-${row.original.id}`}
        >
          {legSummary(row.original)}
        </Text>
      ),
    },
    {
      id: "netDebit",
      header: "NET PREM",
      accessorKey: "netDebit",
      meta: { align: "right" },
      size: 96,
      cell: ({ row }) => (
        <Text size="xs" c={OPTIONS_MUTED} className="font-mono tabular-nums whitespace-nowrap">
          {netPremiumText(row.original)}
        </Text>
      ),
    },
    {
      id: "pnl",
      // The stale caption renders on its own line above the table (panel):
      // at 12px mono even "Stale · as of 16 Nov 22:27" is 26ch ≈ 187px,
      // wider than this numeric column can ever be at 390px.
      header: () => (
        <span className="block text-right">
          <span className="block" data-testid="positions-pnl-header-label">
            P&L
          </span>
        </span>
      ),
      accessorKey: "totalPnl",
      meta: { align: "right" },
      size: 96,
      // Prominent on purpose: body tier (13px) semibold via PnlText's default
      // weight — the largest numbers in the row. No `size` prop: it would
      // stamp text-ui-micro over the explicit text-ui-body class.
      cell: ({ row }) => (
        <PnlText value={row.original.totalPnl} className="text-ui-body">
          {exactSigned(row.original.totalPnl)}
        </PnlText>
      ),
    },
    {
      id: "actions",
      header: "ACTION",
      meta: { align: "center" },
      // 12px mono: REPLAY (6ch) + gap 4 + CLOSE (5ch) ≈ 83px of content, so
      // desktop needs ≥112 once cell padding is counted. Compact stacks the
      // two labels (REPLAY ≈ 43px) instead of shrinking them, per the budget
      // at the filter below — nowrap + shrink-0 keeps either form unclipable.
      size: options.compact ? 76 : 112,
      cell: ({ row }) => (
        <ToolbarRow
          gap={4}
          justify="center"
          wrap={false}
          className={options.compact ? "flex-col shrink-0" : "shrink-0"}
        >
          <a
            href={replayHref(row.original)}
            data-testid={`positions-replay-${row.original.id}`}
            onClick={(event) => options.onReplay(event, row.original)}
            className="shrink-0 whitespace-nowrap font-mono text-ui-micro uppercase hover:underline"
            style={{ color: OPTIONS_ACCENT }}
          >
            Replay
          </a>
          <Show when={row.original.status === "open"}>
            <button
              type="button"
              data-testid={`positions-close-${row.original.id}`}
              disabled={options.closing() === row.original.id}
              onClick={() => options.requestClose(row.original)}
              className="shrink-0 cursor-pointer whitespace-nowrap border-0 bg-transparent p-0 font-mono text-ui-micro uppercase hover:underline disabled:opacity-50"
              style={{ color: OPTIONS_WARN }}
            >
              Close
            </button>
          </Show>
        </ToolbarRow>
      ),
    },
  ];
  if (!options.compact) return columns;
  // 390px budget (panel uses the dense `paper` metrics: 16px cell padding;
  // usable ≈340px inside the shell px-4 + panel p-2): structure 148 (booked
  // "#19 · 8 Dec 09:40" = 17ch ≈ 122px ≤ 132px content) + P&L 96 (body-tier
  // 13px mono = 7.8px/ch, values ≤10ch ≈ 78px ≤ 80px content) + ACTION 76
  // stacked (REPLAY ≈ 43px ≤ 60px content) = 320px — the table's min-width —
  // so nothing scrolls sideways.
  // STATUS is redundant with the Open/Closed filter tab, and LEGS/NET PREM
  // stay reachable via the row's replay page; even a shortened LEGS cell
  // (≥109px) would push ACTION off-screen.
  return columns.filter((column) => column.id === "structure" || column.id === "pnl" || column.id === "actions");
}
