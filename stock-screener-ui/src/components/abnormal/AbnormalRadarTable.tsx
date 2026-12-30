import { TanStackTable } from "@/components/common/TanStackTable";
import * as palette from "@/ui/palette";
import { alpha } from "@/ui/palette";
import type { AbnormalItem } from "@/api/abnormalRadar";
import { abnormalRadarColumns, abnormalRadarRailColumns, SEVERITY_TONE } from "./AbnormalRadarTable.columns";

// Re-exports keep the page's imports stable after the column split.
export { formatIstStamp, SEVERITY_LABEL, SEVERITY_TONE } from "./AbnormalRadarTable.columns";

export interface AbnormalRadarTableProps {
  items: AbnormalItem[];
  selectedSymbol?: string | null;
  onRowClick?: (item: AbnormalItem) => void;
  loading?: boolean;
  emptyMessage?: string;
  /** Master-detail rail mode: symbol, score and severity only. */
  compact?: boolean;
}

/**
 * Dense, sortable scan table on the shared TanStackTable. Column definitions
 * and their cell helpers live in `AbnormalRadarTable.columns.tsx`.
 */
export function AbnormalRadarTable(props: AbnormalRadarTableProps) {
  return (
    <TanStackTable<AbnormalItem>
      data={props.items}
      columns={props.compact ? abnormalRadarRailColumns : abnormalRadarColumns}
      dataTestId="abnormal-radar-table"
      ariaLabel="Abnormal radar scan"
      metricsPreset="default"
      minTableWidth={props.compact ? 248 : undefined}
      fillContainer
      stickyHeader
      initialSorting={[{ id: "score", desc: true }]}
      loading={props.loading}
      loadingMessage="Loading abnormal radar scan…"
      emptyMessage={props.emptyMessage ?? "No abnormal activity for this filter"}
      onRowClick={props.onRowClick}
      getRowTestId={(row) => `abnormal-row-${row.symbol}`}
      getRowKey={(row) => row.symbol}
      getRowStyle={(row) => {
        if (props.selectedSymbol && props.selectedSymbol === row.symbol) {
          return { "background-color": palette.STATE_SELECTED_SUBTLE };
        }
        const tone = SEVERITY_TONE[row.severity];
        if (row.severity === "critical" || row.severity === "high") {
          return { "background-color": alpha(tone, 0.08) };
        }
        return undefined;
      }}
    />
  );
}
