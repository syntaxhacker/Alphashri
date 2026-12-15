import type { CsvColumn } from "@/utils/copyCsv";

export const PATTERNS_CSV_COLUMNS: CsvColumn[] = [
  { key: "symbol", header: "Symbol" },
  { key: "pattern_id", header: "Pattern ID" },
  { key: "pattern_name", header: "Pattern" },
  { key: "family", header: "Family" },
  { key: "direction", header: "Direction" },
  { key: "status", header: "Status" },
  { key: "quality", header: "Quality" },
  { key: "confidence", header: "Confidence" },
  { key: "timeframe", header: "Timeframe" },
  { key: "start_date", header: "Start" },
  { key: "end_date", header: "End" },
  // breakout_level/target/stop/rr are stripped by the API — CSV columns for
  // them would be permanently blank.
  { key: "volume_confirmed", header: "Vol confirmed" },
  { key: "bars_ago", header: "Bars ago" },
  // Visible List fields that exist on the wire (PatternHitDTO), appended so
  // the existing column order is unchanged for current consumers.
  { key: "breakout_score", header: "BO" },
  { key: "to_52w_high", header: "52W gap %" },
  { key: "range_pos", header: "Pos %" },
  { key: "start_price", header: "Start price" },
  { key: "end_price", header: "End price" },
  { key: "pct_to_trigger", header: "To trigger" },
];

/** Matrix exports lead with Timeframe so flattened sections stay separable. */
export const PATTERNS_MATRIX_CSV_COLUMNS: CsvColumn[] = [
  { key: "timeframe", header: "Timeframe" },
  ...PATTERNS_CSV_COLUMNS.filter((column) => column.key !== "timeframe"),
];
