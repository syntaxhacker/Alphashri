import type { JSX } from "solid-js";
import { Badge, typeSize } from "@/ui";
import * as palette from "@/ui/palette";
import { pickTextColor } from "@/utils/contrast";
import { istClock } from "@/utils/marketClock";
import type { TableColumnDef } from "@/components/common/TanStackTable";
import {
  BadgeCell,
  NumCell,
  SymbolCell,
  TextCell,
} from "@/components/common/tableCells";
import type { AbnormalItem, AbnormalSeverity } from "@/api/abnormalRadar";

/**
 * Severity is an intensity scale, not a direction or a trading signal. It uses
 * red/amber/blue/slate in that order so it never borrows the bull/bear green-red
 * pair for a non-directional concept.
 */
export const SEVERITY_TONE: Record<AbnormalSeverity, string> = {
  critical: palette.NEGATIVE,
  high: palette.WARNING,
  warning: palette.INFO,
  info: palette.TEXT_MUTED,
};

export const SEVERITY_LABEL: Record<AbnormalSeverity, string> = {
  critical: "Critical",
  high: "High",
  warning: "Warning",
  info: "Info",
};

const TAG_LABELS: Record<string, string> = {
  circuit_lock: "Circuit lock",
  queue_imbalance: "Queue imbalance",
  vwap_dislocation: "VWAP dislocation",
  circuit_steps: "Circuit steps",
  fno_debut: "F&O debut",
  put_one_sided: "One-sided puts",
  call_write_wall: "Call write wall",
  bearish_oi_flow: "Bearish OI flow",
};

const CIRCUIT_LABELS: Record<string, string> = {
  upper: "Upper circuit",
  lower: "Lower circuit",
  none: "No lock",
  unknown: "Unknown",
};

/** Human-readable IST clock from the shared exchange-session clock helper. */
export function formatIstStamp(iso: string | null | undefined): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  const { weekday, minutes } = istClock(date);
  const hh = String(Math.floor(minutes / 60)).padStart(2, "0");
  const mm = String(minutes % 60).padStart(2, "0");
  return `${weekday} ${hh}:${mm} IST`;
}

function tagLabel(tag: string): string {
  const key = tag.replace(/^abnormal_/, "").trim().toLowerCase();
  if (TAG_LABELS[key]) return TAG_LABELS[key];
  return key.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

const formatPrice = (v: number) =>
  v.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const formatChange = (v: number) => `${v >= 0 ? "+" : "−"}${Math.abs(v).toFixed(2)}%`;
const formatShare = (v: number) => `${(v * 100).toFixed(1)}%`;

function SeverityCell(props: { severity: AbnormalSeverity }): JSX.Element {
  const tone = () => SEVERITY_TONE[props.severity] ?? palette.TEXT_MUTED;
  return (
    <div class="flex w-full items-center justify-center">
      <Badge
        size="sm"
        variant="filled"
        data-testid={`abnormal-severity-${props.severity}`}
        title={`Severity: ${SEVERITY_LABEL[props.severity] ?? props.severity}`}
        className="text-ui-micro"
        style={{
          "background-color": tone(),
          // Contrast maths, never an eyeballed ink on a saturated fill.
          color: pickTextColor(tone(), palette.TEXT, palette.BG),
          height: "18px",
          "font-size": `${typeSize("micro")}px`,
        }}
      >
        {SEVERITY_LABEL[props.severity] ?? props.severity}
      </Badge>
    </div>
  );
}

/**
 * All 10 scan columns with explicit `meta.align` so header and body agree:
 * text left, numbers right, badges centre.
 */
export const abnormalRadarColumns: TableColumnDef<AbnormalItem>[] = [
  {
    id: "symbol",
    header: "Symbol",
    accessorKey: "symbol",
    size: 108,
    meta: { align: "left" },
    cell: ({ row }) => (
      <SymbolCell
        symbol={row.original.symbol}
        fw={700}
        testId={`abnormal-symbol-${row.original.symbol}`}
      />
    ),
  },
  {
    id: "score",
    header: "Score",
    accessorKey: "score",
    size: 72,
    meta: { align: "right" },
    cell: ({ row }) => (
      <NumCell
        value={row.original.score}
        fw={700}
        title="Anomaly score (0–100), descriptive only"
        testId={`abnormal-score-${row.original.symbol}`}
      />
    ),
  },
  {
    id: "severity",
    header: "Severity",
    accessorKey: "severity",
    size: 96,
    meta: { align: "center" },
    cell: ({ row }) => <SeverityCell severity={row.original.severity} />,
  },
  {
    id: "tags",
    header: "Tags",
    accessorFn: (row) => row.tags.map(tagLabel).join(", "),
    size: 230,
    meta: { align: "left" },
    cell: ({ row }) => (
      <TextCell
        value={row.original.tags.map(tagLabel).join(", ") || "—"}
        dimmed={row.original.tags.length === 0}
        title={row.original.tags.map(tagLabel).join(", ")}
        testId={`abnormal-tags-${row.original.symbol}`}
      />
    ),
  },
  {
    id: "title",
    header: "Event",
    accessorKey: "title",
    size: 260,
    meta: { align: "left" },
    cell: ({ row }) => (
      <TextCell
        value={row.original.title}
        title={row.original.title}
        testId={`abnormal-title-${row.original.symbol}`}
      />
    ),
  },
  {
    id: "ltp",
    header: "LTP",
    accessorKey: "ltp",
    size: 96,
    meta: { align: "right" },
    cell: ({ row }) => (
      <NumCell
        value={row.original.ltp}
        format={formatPrice}
        title="Last traded price (₹)"
        testId={`abnormal-ltp-${row.original.symbol}`}
      />
    ),
  },
  {
    id: "change_pct",
    header: "Change %",
    accessorKey: "change_pct",
    size: 92,
    meta: { align: "right" },
    cell: ({ row }) => (
      <NumCell
        value={row.original.change_pct}
        signed
        format={formatChange}
        title="Change vs previous close"
        testId={`abnormal-change-${row.original.symbol}`}
      />
    ),
  },
  {
    id: "circuit_status",
    header: "Circuit",
    accessorKey: "circuit_status",
    size: 112,
    meta: { align: "center" },
    cell: ({ row }) => {
      const status = row.original.circuit_status?.toLowerCase() ?? "unknown";
      const label = CIRCUIT_LABELS[status] ?? status;
      const locked = status === "upper" || status === "lower";
      return locked ? (
        <BadgeCell
          label={label}
          variant="light"
          color={palette.INFO}
          title={`Observed ${label.toLowerCase()} state`}
          testId={`abnormal-circuit-${row.original.symbol}`}
        />
      ) : (
        <div class="flex w-full items-center justify-center">
          <TextCell
            value={label}
            dimmed
            title={`Circuit status: ${label.toLowerCase()}`}
            testId={`abnormal-circuit-${row.original.symbol}`}
          />
        </div>
      );
    },
  },
  {
    id: "buy_share_ratio",
    header: "Bid share",
    accessorKey: "buy_share_ratio",
    size: 100,
    meta: { align: "right" },
    cell: ({ row }) => (
      <NumCell
        value={row.original.buy_share_ratio}
        format={formatShare}
        title="Share of resting cash-book quantity on the bid queue"
        testId={`abnormal-buy-share-${row.original.symbol}`}
      />
    ),
  },
  {
    id: "as_of",
    header: "As of (IST)",
    accessorKey: "as_of",
    size: 128,
    meta: { align: "right" },
    cell: ({ row }) => (
      <div class="flex w-full justify-end">
        <TextCell
          mono
          dimmed
          value={formatIstStamp(row.original.as_of)}
          title={row.original.as_of}
          testId={`abnormal-as-of-${row.original.symbol}`}
        />
      </div>
    ),
  },
];

/** Compact master-detail rail: same identifiers, sized for a 260px side rail. */
export const abnormalRadarRailColumns: TableColumnDef<AbnormalItem>[] = abnormalRadarColumns
  .slice(0, 3)
  .map((col) => ({
    ...col,
    size: col.id === "symbol" ? 116 : col.id === "score" ? 48 : 84,
  }));
