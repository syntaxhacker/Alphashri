/**
 * Shared contract for Spotlight Search. All search lanes (index building,
 * querying, grouping, recents, applying a selection) build against these
 * types verbatim — change them here and every consumer follows.
 *
 * `keywords` is precomputed lowercase search text (symbol + name + sector +
 * aliases) built once when the index is built, so the per-keystroke query
 * path only lowercases the query and runs a substring check — it never
 * re-normalizes thousands of items' fields on every keystroke.
 *
 * "recent" is a display group, never a stored kind: `SpotlightItem.kind`
 * excludes it, so the shared `SpotlightIndex` stays a pure universe
 * snapshot. Recents are a per-user/per-session overlay projected into a
 * "recent" `SpotlightGroup` at grouping time, which keeps them out of the
 * shared index (no per-user mutation, no stale entries when an item leaves
 * the universe).
 */
export type SpotlightKind = "stock" | "etf" | "sector" | "theme" | "index" | "recent";

export interface SpotlightItem {
  id: string;
  kind: Exclude<SpotlightKind, "recent">;
  title: string;
  subtitle?: string;
  symbol?: string;
  exchange?: string;
  sector?: string;
  logoid?: string;
  memberCount?: number;
  /** Precomputed lowercase search text (symbol+name+sector+aliases). */
  keywords: string;
}

export interface SpotlightGroup {
  kind: SpotlightKind;
  label: string;
  items: SpotlightItem[];
}

export interface SpotlightIndex {
  items: SpotlightItem[];
  builtAt: number;
  universe: string;
}

export interface SpotlightRowInput {
  symbol: string;
  name?: string | null;
  sector?: string | null;
  exchange?: string | null;
  etf?: boolean | null;
  logoid?: string | null;
  capTier?: string | null;
}

export interface SpotlightThemeInput {
  name: string;
  memberCount?: number | null;
}

export interface SpotlightIndexDef {
  id: string;
  title: string;
  universe: "india" | "usa";
  memberCount?: number | null;
}

export type SpotlightApplyPatch =
  | { type: "symbol"; symbol: string; exchange?: string }
  | { type: "sectors"; sectors: string[] }
  | { type: "themes"; themes: string[] }
  | { type: "index"; indexId: string };

export const SPOTLIGHT_GROUP_ORDER: SpotlightKind[] = [
  "recent",
  "stock",
  "etf",
  "sector",
  "theme",
  "index",
];

export const SPOTLIGHT_GROUP_LABELS: Record<SpotlightKind, string> = {
  recent: "Recent",
  stock: "Stocks",
  etf: "ETFs",
  sector: "Sectors",
  theme: "Themes",
  index: "Indices",
};
