import {
  SPOTLIGHT_GROUP_LABELS,
  SPOTLIGHT_GROUP_ORDER,
  type SpotlightGroup,
  type SpotlightIndex,
  type SpotlightItem,
  type SpotlightKind,
} from "./spotlightTypes";
import { RECENTS_MAX } from "./spotlightRecents";

/**
 * Scoring tiers, per token (the best tier a single token reaches wins;
 * scores sum across tokens, and any unmatched token zeroes the item —
 * multi-token queries are AND):
 *
 *   1000  exact symbol            symbol == token
 *    800  symbol prefix           symbol starts with token
 *    600  symbol substring        symbol contains token
 *    500  title word prefix       a title word starts with token
 *    450  acronym / keyword prefix
 *                                title acronym (word initials) or any
 *                                `keywords` word starts with token
 *    350  title substring         title contains token
 *    250  keywords substring      keywords blob contains token
 *    200  sector match            sector contains token
 *    100  bounded fuzzy           token is a subsequence of the
 *                                alphanumeric title/symbol within a
 *                                window of 4 x token length (tokens of
 *                                length >= 3 only; linear scan, no regex)
 *
 * Symbols are compared alphanumeric-only after an optional `EXCHANGE:`
 * prefix is dropped, so `BRK.B`, `BRK-B` and `NSE:RELIANCE` score like
 * their bare tickers. There is deliberately no kind prior: results are
 * grouped by kind, so a prior would only distort within-group order.
 */

const DEFAULT_PER_GROUP = 8;
const FUZZY_MIN_TOKEN_LENGTH = 3;
const FUZZY_WINDOW_FACTOR = 4;

function alphanumeric(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, "");
}

/** Split an already-lowercased string into alphanumeric words. */
function splitWords(lowerValue: string): string[] {
  return lowerValue.split(/[^a-z0-9]+/).filter(Boolean);
}

function normalizeToken(token: unknown): string {
  return typeof token === "string" ? alphanumeric(token) : "";
}

function tokenizeQuery(query: string): string[] {
  if (typeof query !== "string") return [];
  return query
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

/**
 * Whether `token` occurs as a subsequence of `haystack` inside a window
 * of `FUZZY_WINDOW_FACTOR * token.length` characters. Every occurrence of
 * the first character is tried as the window start (an early spurious
 * first letter must not hide a tight later match), and the inner scan
 * never leaves its window — O(n * window), never exponential.
 */
function isBoundedSubsequence(token: string, haystack: string): boolean {
  if (token.length < FUZZY_MIN_TOKEN_LENGTH || haystack.length < token.length) return false;
  const maxSpan = token.length * FUZZY_WINDOW_FACTOR;
  // Jump between first-letter occurrences with native indexOf instead of
  // scanning every character in JS; the tried starts are identical.
  for (
    let start = haystack.indexOf(token.charAt(0));
    start !== -1 && start + token.length <= haystack.length;
    start = haystack.indexOf(token.charAt(0), start + 1)
  ) {
    const limit = Math.min(haystack.length, start + maxSpan);
    let matched = 1;
    for (let i = start + 1; i < limit && matched < token.length; i += 1) {
      if (haystack[i] === token[matched]) matched += 1;
    }
    if (matched === token.length) return true;
  }
  return false;
}

interface ItemViews {
  symbol: string;
  titleLower: string;
  /** Built lazily on the first fuzzy check that needs it. */
  titleAlphanumeric: string | undefined;
  titleWords: string[];
  acronym: string;
  keywordsLower: string;
  keywordWords: string[];
  sectorLower: string;
}

function buildViews(item: SpotlightItem): ItemViews {
  const symbolRaw = typeof item.symbol === "string" ? item.symbol : "";
  const symbolCore = symbolRaw.slice(symbolRaw.lastIndexOf(":") + 1);
  const titleLower = (typeof item.title === "string" ? item.title : "").toLowerCase();
  const titleWords = splitWords(titleLower);
  // `keywords` is a precomputed lowercase blob per the shared contract;
  // lowercasing again keeps hand-built items honest.
  const keywordsLower = (typeof item.keywords === "string" ? item.keywords : "").toLowerCase();
  return {
    symbol: alphanumeric(symbolCore),
    titleLower,
    titleAlphanumeric: undefined,
    titleWords,
    acronym: titleWords.map((word) => word.charAt(0)).join(""),
    keywordsLower,
    keywordWords: splitWords(keywordsLower),
    sectorLower: (typeof item.sector === "string" ? item.sector : "").toLowerCase(),
  };
}

// Index items are stable objects (an updated index replaces changed rows
// with new objects), so derived views are cached by identity instead of
// re-lowercasing/splitting every title on every keystroke. Mutating an
// item in place is therefore invisible to later queries — replace it.
const viewsCache = new WeakMap<SpotlightItem, ItemViews>();

function viewsOf(item: SpotlightItem): ItemViews {
  if (item === null || typeof item !== "object") return buildViews(item);
  const cached = viewsCache.get(item);
  if (cached) return cached;
  const views = buildViews(item);
  viewsCache.set(item, views);
  return views;
}

function titleAlphanumericOf(views: ItemViews): string {
  views.titleAlphanumeric ??= views.titleLower.replace(/[^a-z0-9]+/g, "");
  return views.titleAlphanumeric;
}

function tokenScore(views: ItemViews, token: string): number {
  if (views.symbol) {
    if (views.symbol === token) return 1000;
    if (views.symbol.startsWith(token)) return 800;
    if (views.symbol.includes(token)) return 600;
  }
  if (views.titleWords.some((word) => word.startsWith(token))) return 500;
  if (
    (views.acronym !== "" && views.acronym.startsWith(token)) ||
    views.keywordWords.some((word) => word.startsWith(token))
  ) {
    return 450;
  }
  if (views.titleLower.includes(token)) return 350;
  if (views.keywordsLower.includes(token)) return 250;
  if (views.sectorLower !== "" && views.sectorLower.includes(token)) return 200;
  // Fuzzy is the most expensive tier, so it runs only when every cheaper
  // tier missed this token; the first-letter guard skips the subsequence
  // scan entirely when the letter cannot start a match in that haystack.
  if (token.length >= FUZZY_MIN_TOKEN_LENGTH) {
    const first = token.charAt(0);
    if (views.symbol.includes(first) && isBoundedSubsequence(token, views.symbol)) return 100;
    if (
      views.titleLower.includes(first) &&
      isBoundedSubsequence(token, titleAlphanumericOf(views))
    ) {
      return 100;
    }
  }
  return 0;
}

/**
 * Score one item against pre-split tokens. Returns 0 when there are no
 * usable tokens or when any token fails to match (AND semantics).
 */
/** Score pre-normalized tokens against cached views (AND semantics). */
function scoreWithViews(views: ItemViews, normalizedTokens: readonly string[]): number {
  let total = 0;
  for (const token of normalizedTokens) {
    const score = tokenScore(views, token);
    if (score === 0) return 0;
    total += score;
  }
  return total;
}

export function scoreSpotlightItem(item: SpotlightItem, tokens: string[]): number {
  const normalized = (Array.isArray(tokens) ? tokens : []).map(normalizeToken).filter(Boolean);
  if (normalized.length === 0) return 0;
  return scoreWithViews(viewsOf(item), normalized);
}

function labelFor(kind: string): string {
  return (SPOTLIGHT_GROUP_LABELS as Record<string, string | undefined>)[kind] ?? kind;
}

/**
 * Present kinds in `SPOTLIGHT_GROUP_ORDER` order; kinds missing from the
 * order map (forward-compat defensive case) follow, alphabetically.
 */
function orderedKinds(present: ReadonlySet<string>): string[] {
  const known = new Set<string>(SPOTLIGHT_GROUP_ORDER);
  const inOrder = SPOTLIGHT_GROUP_ORDER.filter((kind) => present.has(kind));
  const unknown = [...present].filter((kind) => !known.has(kind)).sort();
  return [...inOrder, ...unknown];
}

function toGroups(
  buckets: ReadonlyMap<string, SpotlightItem[]>,
  perGroup: number,
): SpotlightGroup[] {
  const groups: SpotlightGroup[] = [];
  for (const kind of orderedKinds(new Set(buckets.keys()))) {
    const items = buckets.get(kind)?.slice(0, perGroup) ?? [];
    if (items.length === 0) continue;
    groups.push({ kind: kind as SpotlightKind, label: labelFor(kind), items });
  }
  return groups;
}

function compareTitleAsc(a: SpotlightItem, b: SpotlightItem): number {
  const left = (typeof a.title === "string" ? a.title : "").toLowerCase();
  const right = (typeof b.title === "string" ? b.title : "").toLowerCase();
  if (left < right) return -1;
  if (left > right) return 1;
  if (a.id < b.id) return -1;
  if (a.id > b.id) return 1;
  return 0;
}

/**
 * Query the index. An empty (or punctuation-only) query returns the top
 * `perGroup` items per kind in index order, with `recents` projected
 * first as the `recent` group, items as-is; projected recents are
 * excluded (by id) from their kind buckets so an id appears in exactly
 * one group — kind groups backfill from the remaining items. A
 * non-empty query scores
 * every item (recents are an empty-query shortcut only), drops zeros,
 * sorts by score desc then title asc, groups by kind in
 * `SPOTLIGHT_GROUP_ORDER`, and caps each group at `perGroup`.
 */
export function querySpotlightIndex(
  index: SpotlightIndex,
  query: string,
  opts?: { perGroup?: number; recents?: SpotlightItem[] },
): SpotlightGroup[] {
  const rawCap = opts?.perGroup ?? DEFAULT_PER_GROUP;
  const perGroup = Number.isFinite(rawCap) ? Math.max(0, Math.floor(rawCap)) : DEFAULT_PER_GROUP;
  const tokens = tokenizeQuery(query);
  const items = Array.isArray(index?.items) ? index.items : [];

  if (tokens.length === 0) {
    const buckets = new Map<string, SpotlightItem[]>();
    const recents = Array.isArray(opts?.recents) ? opts.recents : [];
    const projectedRecents = recents.slice(0, Math.min(RECENTS_MAX, perGroup));
    if (projectedRecents.length > 0) {
      buckets.set("recent", projectedRecents);
    }
    // Recents are snapshots that may duplicate index rows by id; keeping
    // them only in the recent group guarantees unique ids across groups
    // (DOM ids / aria-selected), while kind groups backfill from the rest.
    const projectedRecentIds = new Set(projectedRecents.map((item) => item.id));
    for (const item of items) {
      if (projectedRecentIds.has(item.id)) continue;
      const bucket = buckets.get(item.kind);
      if (bucket) bucket.push(item);
      else buckets.set(item.kind, [item]);
    }
    return toGroups(buckets, perGroup);
  }

  const scored: { item: SpotlightItem; score: number }[] = [];
  for (const item of items) {
    // `tokens` is already normalized by tokenizeQuery, so scoring goes
    // straight against cached views with no per-item token re-processing.
    const score = scoreWithViews(viewsOf(item), tokens);
    if (score > 0) scored.push({ item, score });
  }
  scored.sort((a, b) => b.score - a.score || compareTitleAsc(a.item, b.item));

  const buckets = new Map<string, SpotlightItem[]>();
  for (const { item } of scored) {
    const bucket = buckets.get(item.kind);
    if (bucket) bucket.push(item);
    else buckets.set(item.kind, [item]);
  }
  return toGroups(buckets, perGroup);
}
