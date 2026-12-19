import { PATTERN_LABELS } from "@/config/patternCatalog";

/** Fields pattern-based backtests attach to each trade record. */
export interface PatternTradeMeta {
  pattern_id?: string | null;
  pattern_name?: string | null;
  matched_patterns?: string[] | null;
  matched_pattern_names?: string[] | null;
  match_mode?: string | null;
}

/**
 * Resolve the pattern name(s) that actually triggered a trade.
 * New records carry `matched_pattern_names`; older ones may only have
 * `pattern_name`/`pattern_id`, which are mapped through the catalog.
 */
export function tradePatternNames(trade: PatternTradeMeta | null | undefined): string[] {
  if (!trade) return [];
  const out: string[] = [];
  const push = (value: unknown) => {
    if (typeof value !== "string") return;
    const trimmed = value.trim();
    if (trimmed && !out.includes(trimmed)) out.push(trimmed);
  };
  if (Array.isArray(trade.matched_pattern_names) && trade.matched_pattern_names.length > 0) {
    for (const name of trade.matched_pattern_names) push(name);
  } else if (typeof trade.pattern_name === "string" && trade.pattern_name.trim()) {
    push(trade.pattern_name);
  } else if (Array.isArray(trade.matched_patterns) && trade.matched_patterns.length > 0) {
    for (const id of trade.matched_patterns) {
      if (typeof id === "string") push(PATTERN_LABELS[id] ?? id);
    }
  } else if (typeof trade.pattern_id === "string" && trade.pattern_id.trim()) {
    const id = trade.pattern_id.trim();
    push(PATTERN_LABELS[id] ?? id);
  }
  return out;
}

/** Display label e.g. `Bear Flag` or `Bear Flag OR Head & Shoulders`. */
export function tradePatternLabel(trade: PatternTradeMeta | null | undefined): string {
  const names = tradePatternNames(trade);
  if (names.length === 0) return "";
  const joiner = trade?.match_mode === "all" ? " AND " : " OR ";
  return names.join(joiner);
}
