import { buildSpotlightIndex, updateSpotlightIndex } from "./spotlightIndex";
import type {
  SpotlightIndex,
  SpotlightIndexDef,
  SpotlightItem,
  SpotlightRowInput,
  SpotlightThemeInput,
} from "./spotlightTypes";

/**
 * A navigable app page in the global palette. `subtitle` optionally overrides
 * the path shown as the item subtitle (the chart page needs "open a symbol"
 * instead of a bare route); pages without one subtitle their own path.
 */
export interface SpotlightPageDef {
  id: string;
  label: string;
  path: string;
  aliases?: readonly string[];
  subtitle?: string;
}

export interface SpotlightActionDef {
  id: string;
  label: string;
  description?: string;
}

/**
 * Every non-POC route in `src/App.tsx` (plus the Market screener tab,
 * addressable as `/screener/market` — see ScreenerPage's KNOWN_TABS).
 * Labels follow the brief's short names; the rail's longer names
 * ("Paper Trading", "Profitability", "Order Flow", …) ride along as aliases
 * so both spellings match. `/poc/*` routes are deliberately excluded.
 */
export const SPOTLIGHT_PAGES: SpotlightPageDef[] = [
  { id: "home", label: "Home", path: "/home" },
  { id: "screener", label: "Screener", path: "/screener" },
  { id: "market", label: "Market", path: "/screener/market", aliases: ["market screener"] },
  { id: "sector", label: "Sector", path: "/sector", aliases: ["Sector Analysis"] },
  { id: "patterns", label: "Patterns", path: "/patterns", aliases: ["chart patterns"] },
  { id: "backtest", label: "Backtest", path: "/backtest" },
  { id: "paper", label: "Paper", path: "/paper", aliases: ["Paper Trading"] },
  { id: "bots", label: "Bots", path: "/bots", aliases: ["bot"] },
  { id: "strategies", label: "Strategies", path: "/strategies", aliases: ["strategy"] },
  { id: "strategy-runner", label: "Strategy Runner", path: "/strategy-runner", aliases: ["runner"] },
  { id: "options", label: "Options", path: "/options", aliases: ["options workspace"] },
  { id: "index-report", label: "Index Report", path: "/report/index", aliases: ["nifty report"] },
  { id: "profit", label: "Profit", path: "/report/profit", aliases: ["Profitability", "profit report"] },
  { id: "news", label: "News", path: "/news" },
  { id: "settings", label: "Settings", path: "/settings", aliases: ["preferences"] },
  { id: "admin", label: "Admin", path: "/admin", aliases: ["administration"] },
  { id: "agri", label: "Agri", path: "/agri", aliases: ["Agri Prices", "mandi"] },
  { id: "orderflow", label: "OrderFlow", path: "/orderflow", aliases: ["Order Flow"] },
  { id: "replay", label: "Replay", path: "/replay", aliases: ["replay trading"] },
  { id: "chart", label: "Chart", path: "/chart", aliases: ["charts"], subtitle: "open a symbol" },
];

export const SPOTLIGHT_ACTIONS: SpotlightActionDef[] = [
  { id: "switch-universe-india", label: "Switch search universe to India" },
  { id: "switch-universe-usa", label: "Switch search universe to USA" },
];

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function joinKeywords(parts: readonly string[]): string {
  return parts.filter(Boolean).join(" ").toLowerCase();
}

function buildPageActionItems(
  universe: string | undefined,
  pages: readonly SpotlightPageDef[],
  actions: readonly SpotlightActionDef[],
): SpotlightItem[] {
  const normalizedUniverse = (universe ?? "").trim().toLowerCase();
  const currentUniverse = normalizedUniverse === "us" ? "usa" : normalizedUniverse;
  const skipActionId = currentUniverse ? `switch-universe-${currentUniverse}` : null;
  const items: SpotlightItem[] = [];
  const seen = new Set<string>();
  const emit = (item: SpotlightItem) => {
    if (seen.has(item.id)) return;
    seen.add(item.id);
    items.push(item);
  };

  for (const page of pages ?? []) {
    if (!page) continue;
    const id = text(page.id);
    const label = text(page.label);
    const path = text(page.path);
    if (!id || !label || !path) continue;
    const aliases = (page.aliases ?? []).map(text).filter(Boolean);
    const subtitle = text(page.subtitle) || path;
    emit({
      id: `page:${id}`,
      kind: "page",
      title: label,
      subtitle,
      path,
      keywords: joinKeywords([label, id, path, ...aliases]),
    });
  }

  for (const action of actions ?? []) {
    if (!action) continue;
    const id = text(action.id);
    const label = text(action.label);
    if (!id || !label || id === skipActionId) continue;
    const description = text(action.description);
    emit({
      id: `action:${id}`,
      kind: "action",
      title: label,
      ...(description ? { subtitle: description } : {}),
      actionId: id,
      keywords: joinKeywords([label, id, description]),
    });
  }

  return items;
}

// The default page/action defs never change at runtime, so their items are
// built once and shared forever (pages across every universe variant, each
// action across the variants that include it): identity-stable items let
// the ranking views cache (keyed by item object) hit across rebuilds.
// Callers get a fresh array each time; the items in it are the constants.
let stableDefaultPageActionItems: SpotlightItem[] | null = null;

function skipActionIdFor(universe: string | undefined): string | null {
  const normalizedUniverse = (universe ?? "").trim().toLowerCase();
  const currentUniverse = normalizedUniverse === "us" ? "usa" : normalizedUniverse;
  return currentUniverse ? `switch-universe-${currentUniverse}` : null;
}

function defaultPageActionItems(universe: string | undefined): SpotlightItem[] {
  if (!stableDefaultPageActionItems) {
    stableDefaultPageActionItems = buildPageActionItems(
      undefined,
      SPOTLIGHT_PAGES,
      SPOTLIGHT_ACTIONS,
    );
  }
  const skipActionId = skipActionIdFor(universe);
  if (!skipActionId) return [...stableDefaultPageActionItems];
  return stableDefaultPageActionItems.filter(
    (item) => !(item.kind === "action" && item.actionId === skipActionId),
  );
}

/**
 * Page + action items for the global palette. Pages are
 * universe-independent. For actions, the switch-to-current-universe action
 * is a no-op and is omitted when `universe` is known — otherwise a bare
 * "universe" query tie-breaks alphabetically to "…to India" and seeds that
 * no-op active even when the user is already on India.
 *
 * With the default page/action defs the returned items are module-stable
 * constants (the same objects on every call); custom defs are built fresh,
 * as before.
 */
export function globalSpotlightPageActionItems(
  universe?: string,
  pages: readonly SpotlightPageDef[] = SPOTLIGHT_PAGES,
  actions: readonly SpotlightActionDef[] = SPOTLIGHT_ACTIONS,
): SpotlightItem[] {
  if (pages !== SPOTLIGHT_PAGES || actions !== SPOTLIGHT_ACTIONS) {
    return buildPageActionItems(universe, pages, actions);
  }
  return defaultPageActionItems(universe);
}

function sameSpotlightItem(a: SpotlightItem, b: SpotlightItem): boolean {
  return (
    a.id === b.id &&
    a.kind === b.kind &&
    a.title === b.title &&
    a.subtitle === b.subtitle &&
    a.symbol === b.symbol &&
    a.exchange === b.exchange &&
    a.sector === b.sector &&
    a.logoid === b.logoid &&
    a.memberCount === b.memberCount &&
    a.path === b.path &&
    a.actionId === b.actionId &&
    a.keywords === b.keywords
  );
}

function mergeGlobalItems(
  globals: readonly SpotlightItem[],
  marketItems: readonly SpotlightItem[],
): SpotlightItem[] {
  const items: SpotlightItem[] = [];
  const seen = new Set<string>();
  const pushAll = (source: readonly SpotlightItem[]) => {
    for (const item of source) {
      if (!item || seen.has(item.id)) continue;
      seen.add(item.id);
      items.push(item);
    }
  };
  pushAll(globals);
  pushAll(marketItems);
  return items;
}

// Reuse the previous object for an unchanged page/action id (custom defs);
// default-def items are already module constants, so this also keeps a
// hand-built previous index's objects when they are field-identical.
function reconcileGlobalItems(
  globals: readonly SpotlightItem[],
  prevItems: readonly SpotlightItem[],
): SpotlightItem[] {
  const prevById = new Map<string, SpotlightItem>();
  for (const item of prevItems) {
    if (item && typeof item.id === "string" && !prevById.has(item.id)) {
      prevById.set(item.id, item);
    }
  }
  return globals.map((item) => {
    const prev = prevById.get(item.id);
    return prev && sameSpotlightItem(prev, item) ? prev : item;
  });
}

export interface GlobalSpotlightIndexOpts {
  universe?: string;
  rows: SpotlightRowInput[];
  themes?: SpotlightThemeInput[];
  indices?: SpotlightIndexDef[];
  pages?: typeof SPOTLIGHT_PAGES;
  actions?: typeof SPOTLIGHT_ACTIONS;
  now?: number;
}

/**
 * Global index = pages + actions + market items, deduped by id with the
 * global (page/action) items first, so they win any collision. Pure: the
 * input arrays are never mutated.
 */
export function buildGlobalSpotlightIndex(opts: GlobalSpotlightIndexOpts): SpotlightIndex {
  const market = buildSpotlightIndex(opts.rows, {
    universe: opts.universe,
    themes: opts.themes,
    indices: opts.indices,
    now: opts.now,
  });

  return {
    items: mergeGlobalItems(
      globalSpotlightPageActionItems(opts.universe, opts.pages, opts.actions),
      market.items,
    ),
    builtAt: market.builtAt,
    universe: opts.universe ?? "",
  };
}

/**
 * Poll refresh of a global index: same ordering, dedupe and universe rules
 * as `buildGlobalSpotlightIndex`, but unchanged items keep their previous
 * object identity — market items via `updateSpotlightIndex` (the Market
 * panel's reconcile), page/action items via the module-stable constants /
 * previous-object reconcile. A null previous index or a universe mismatch
 * builds fresh, mirroring the panel. Identity matters because ranking
 * caches derived views in a WeakMap keyed by item object.
 */
export function updateGlobalSpotlightIndex(
  prev: SpotlightIndex | null | undefined,
  opts: GlobalSpotlightIndexOpts,
): SpotlightIndex {
  const targetUniverse = opts.universe ?? "";
  const reusablePrev =
    prev && Array.isArray(prev.items) && prev.universe === targetUniverse ? prev : null;
  const marketOpts = {
    universe: opts.universe,
    themes: opts.themes,
    indices: opts.indices,
    now: opts.now,
  };
  const market = reusablePrev
    ? updateSpotlightIndex(reusablePrev, opts.rows, marketOpts)
    : buildSpotlightIndex(opts.rows, marketOpts);
  const globals = globalSpotlightPageActionItems(opts.universe, opts.pages, opts.actions);

  return {
    items: mergeGlobalItems(
      reusablePrev ? reconcileGlobalItems(globals, reusablePrev.items) : globals,
      market.items,
    ),
    builtAt: market.builtAt,
    universe: targetUniverse,
  };
}
