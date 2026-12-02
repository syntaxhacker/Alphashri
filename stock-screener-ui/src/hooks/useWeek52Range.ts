import { createResource, type Accessor } from "solid-js";
import { fetchWeek52Range } from "@/api/levels";
import type { Week52Range } from "@/types/levels";

/**
 * Synced 52W high/low for a chart symbol.
 *
 * A missing row, auth failure or transient API error is non-fatal: the chart
 * simply has no 52W reference lines. For historical replay or a US chart the
 * caller disables the read so a current-session range never appears on data
 * from another session/market.
 */
export function useWeek52Range(
  symbol: Accessor<string | null | undefined>,
  enabled: Accessor<boolean> = () => true,
) {
  const [range] = createResource(
    () => {
      const value = enabled() ? String(symbol() ?? "").trim().toUpperCase() : "";
      return value || null;
    },
    async (value) => {
      if (!value) return null;
      try {
        return await fetchWeek52Range(value);
      } catch {
        return null;
      }
    },
  );
  return range as Accessor<Week52Range | null | undefined>;
}
