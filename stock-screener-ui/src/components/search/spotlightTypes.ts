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
 * excludes it (only "recent"), so the shared `SpotlightIndex` stays a pure
 * universe snapshot. Recents are a per-user/per-session overlay projected
 * into a "recent" `SpotlightGroup` at grouping time, which keeps them out
 * of the shared index (no per-user mutation, no stale entries when an item
 * leaves the universe). "page" and "action" ARE storable kinds: the global
 * palette indexes them alongside market kinds so one query flows through
 * the same ranking/grouping, with pages carrying a `path` and actions a
 * stable `actionId` for the applier to resolve.
 */
export type SpotlightKind =
  | "stock"
  | "etf"
  | "sector"
  | "theme"
  | "index"
  | "page"
  | "action"
  | "recent";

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
  /** Route a "page" item navigates to when applied. */
  path?: string;
  /** Stable dispatcher id an "action" item runs when applied. */
  actionId?: string;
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
  /** Additive search tokens for the canonical spoken name (e.g. "50" for
   *  a bare `NIFTY` title); search-only, never displayed. */
  keywords?: readonly string[];
}

/**
 * `universe` is stamped by the global host at store/delegation time with the
 * universe the pick was made in. The panel drops a patch whose stamp differs
 * from its own universe (a USA sector/index/symbol pick must never apply
 * verbatim to the India panel, and vice versa). Absent = legacy patch stored
 * before stamping existed (sessionStorage only, same tab session); those
 * apply for back-compat.
 */
export type SpotlightApplyPatch =
  | { type: "symbol"; symbol: string; exchange?: string; universe?: "india" | "usa" }
  | { type: "sectors"; sectors: string[]; universe?: "india" | "usa" }
  | { type: "themes"; themes: string[]; universe?: "india" | "usa" }
  | { type: "index"; indexId: string; universe?: "india" | "usa" };

export const SPOTLIGHT_GROUP_ORDER: SpotlightKind[] = [
  "recent",
  "page",
  "action",
  "stock",
  "etf",
  "sector",
  "theme",
  "index",
];

export const SPOTLIGHT_GROUP_LABELS: Record<SpotlightKind, string> = {
  recent: "Recent",
  page: "Pages",
  action: "Actions",
  stock: "Stocks",
  etf: "ETFs",
  sector: "Sectors",
  theme: "Themes",
  index: "Indices",
};
