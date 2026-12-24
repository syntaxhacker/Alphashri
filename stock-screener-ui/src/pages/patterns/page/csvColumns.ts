import type { CsvColumn } from "@/utils/copyCsv";
import { hitLastPrice } from "@/components/patterns/patternFormat";
import type { PatternHitDTO, PatternMatrixHitDTO } from "@/types/chartPatterns";

type ExportHit = PatternHitDTO | PatternMatrixHitDTO;

const asHit = (row: Record<string, unknown>): ExportHit => row as unknown as ExportHit;

/**
 * CSV columns mirror the visible List table first (same order and labels),
 * followed by wire metadata the table renders inside cells or not at all.
 * breakout_level/target/stop/rr are stripped by the API — CSV columns for
 * them would be permanently blank.
 */
export const PATTERNS_CSV_COLUMNS: CsvColumn[] = [
  { key: "symbol", header: "Symbol" },
  { key: "pattern_name", header: "Pattern" },
  { key: "confidence", header: "Score" },
  { key: "breakout_score", header: "BO" },
  { key: "direction", header: "Dir" },
  { key: "status", header: "Status" },
  { key: "quality", header: "Q" },
  { key: "to_52w_high", header: "52W gap %" },
  { key: "range_pos", header: "Pos %" },
  { key: "bars_ago", header: "Age" },
  { key: "last_price", header: "Price", value: (row) => hitLastPrice(asHit(row)) },
  { key: "day_change_pct", header: "Chg %" },
  { key: "pct_to_trigger", header: "To trigger" },
  { key: "pattern_id", header: "Pattern ID" },
  { key: "family", header: "Family" },
  { key: "timeframe", header: "Timeframe" },
  { key: "start_date", header: "Start" },
  { key: "end_date", header: "End" },
  { key: "volume_confirmed", header: "Vol confirmed" },
  { key: "start_price", header: "Start price" },
  { key: "end_price", header: "End price" },
];

/** Matrix exports lead with Timeframe so flattened sections stay separable. */
export const PATTERNS_MATRIX_CSV_COLUMNS: CsvColumn[] = [
  { key: "timeframe", header: "Timeframe" },
  ...PATTERNS_CSV_COLUMNS.filter((column) => column.key !== "timeframe"),
];
