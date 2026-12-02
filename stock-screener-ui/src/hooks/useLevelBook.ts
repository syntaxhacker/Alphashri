import { createResource, type Accessor } from "solid-js";
import { fetchLevelBook } from "@/api/levels";
import type { LevelBookPayload } from "@/types/levels";

/**
 * The precomputed LevelBook for a chart symbol.
 *
 * This is the single source for reference levels (S/R, 52W, PDH/PDL/PDC,
 * pivots, VWAP). A missing snapshot or transient failure is non-fatal: the
 * chart simply has no LevelBook overlay. US and historical replay charts
 * disable the read because the snapshot is current-session India data.
 */
export function useLevelBook(
  symbol: Accessor<string | null | undefined>,
  enabled: Accessor<boolean> = () => true,
) {
  const [book] = createResource(
    () => {
      const value = enabled() ? String(symbol() ?? "").trim().toUpperCase() : "";
      return value || null;
    },
    async (value) => {
      if (!value) return null;
      try {
        return await fetchLevelBook(value, "1D");
      } catch {
        return null;
      }
    },
  );
  return book as Accessor<LevelBookPayload | null | undefined>;
}
