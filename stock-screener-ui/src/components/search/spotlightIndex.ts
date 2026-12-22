import type {
  SpotlightIndex,
  SpotlightItem,
  SpotlightRowInput,
  SpotlightThemeInput,
  SpotlightIndexDef,
} from "./spotlightTypes";

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function acronym(name: string): string {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .map((word) => word.charAt(0))
    .join("");
}

function joinKeywords(parts: readonly string[]): string {
  return parts.filter(Boolean).join(" ").toLowerCase();
}

function memberCountOf(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function sameItem(a: SpotlightItem, b: SpotlightItem): boolean {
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
    a.keywords === b.keywords
  );
}

type BuildSpotlightIndexOpts = {
  universe?: string;
  themes?: SpotlightThemeInput[];
  indices?: SpotlightIndexDef[];
  now?: number;
};

/**
 * The normalized row inputs an item was derived from, remembered per emitted
 * item object. The next poll can recognize an unchanged row from its previous
 * item alone, so the candidate item (subtitle join, acronym split, keyword
 * lowercase) is not rebuilt only to be discarded by the identity check.
 * WeakMap: an entry dies with the item that was dropped from the index.
 */
interface RowSignature {
  kind: SpotlightItem["kind"];
  title: string;
  symbol: string;
  exchange: string;
  sector: string;
  logoid: string;
  name: string;
}

const rowSignatures = new WeakMap<SpotlightItem, RowSignature>();

function sameSignature(signature: RowSignature, next: RowSignature): boolean {
  return (
    signature.kind === next.kind &&
    signature.title === next.title &&
    signature.symbol === next.symbol &&
    signature.exchange === next.exchange &&
    signature.sector === next.sector &&
    signature.logoid === next.logoid &&
    signature.name === next.name
  );
}

function assemble(
  rows: readonly SpotlightRowInput[],
  opts: BuildSpotlightIndexOpts | undefined,
  prevItems: readonly SpotlightItem[] | undefined,
): SpotlightIndex {
  const universe = text(opts?.universe);
  const items: SpotlightItem[] = [];
  const seen = new Set<string>();
  const sectorCounts = new Map<string, number>();

  const prevById = new Map<string, SpotlightItem>();
  if (prevItems) {
    for (const item of prevItems) {
      if (item && typeof item.id === "string" && !prevById.has(item.id)) {
        prevById.set(item.id, item);
      }
    }
  }
  // Reuse the previous object for an unchanged id so downstream memoised
  // rendering sees a stable reference; changed/new items are fresh objects.
  // A signature (when given) is attached to whichever object is emitted.
  const emit = (item: SpotlightItem, signature?: RowSignature) => {
    const prev = prevById.get(item.id);
    const emitted = prev && sameItem(prev, item) ? prev : item;
    items.push(emitted);
    if (signature) rowSignatures.set(emitted, signature);
  };

  for (const row of rows ?? []) {
    if (!row) continue;
    const symbol = text(row.symbol);
    if (!symbol) continue;
    const exchange = text(row.exchange);
    const sector = text(row.sector);
    const id = `stock:${exchange}:${symbol}`;
    if (seen.has(id)) continue;
    seen.add(id);

    const name = text(row.name);
    const logoid = text(row.logoid);
    const kind: SpotlightItem["kind"] = row.etf ? "etf" : "stock";
    const title = name || symbol;

    // Identity-keyed short circuit: when this exact previous item was built
    // from the same inputs, every derived field (subtitle, keywords, kind,
    // title) is identical too - reuse it without redoing the derivation.
    const prev = prevById.get(id);
    const signature = prev ? rowSignatures.get(prev) : undefined;
    if (
      prev &&
      signature &&
      sameSignature(signature, { kind, title, symbol, exchange, sector, logoid, name })
    ) {
      items.push(prev);
      if (sector) sectorCounts.set(sector, (sectorCounts.get(sector) ?? 0) + 1);
      continue;
    }

    const subtitleParts = [exchange, sector].filter(Boolean);

    emit(
      {
        id,
        kind,
        title,
        ...(subtitleParts.length ? { subtitle: subtitleParts.join(" · ") } : {}),
        symbol,
        ...(exchange ? { exchange } : {}),
        ...(sector ? { sector } : {}),
        ...(logoid ? { logoid } : {}),
        keywords: joinKeywords([symbol, name, sector, name ? acronym(name) : ""]),
      },
      { kind, title, symbol, exchange, sector, logoid, name },
    );

    if (sector) sectorCounts.set(sector, (sectorCounts.get(sector) ?? 0) + 1);
  }

  for (const [name, count] of sectorCounts) {
    const id = `sector:${name}`;
    if (seen.has(id)) continue;
    seen.add(id);
    emit({
      id,
      kind: "sector",
      title: name,
      subtitle: count === 1 ? "1 stock" : `${count} stocks`,
      sector: name,
      memberCount: count,
      keywords: name.toLowerCase(),
    });
  }

  for (const theme of opts?.themes ?? []) {
    const name = text(theme?.name);
    if (!name) continue;
    const id = `theme:${name}`;
    if (seen.has(id)) continue;
    seen.add(id);
    const memberCount = memberCountOf(theme.memberCount);
    emit({
      id,
      kind: "theme",
      title: name,
      ...(memberCount !== undefined ? { memberCount } : {}),
      keywords: name.toLowerCase(),
    });
  }

  for (const def of opts?.indices ?? []) {
    if (!def) continue;
    const defId = text(def.id);
    if (!defId) continue;
    const defUniverse = text(def.universe);
    if (universe && defUniverse.toLowerCase() !== universe.toLowerCase()) continue;
    const id = `index:${defId}`;
    if (seen.has(id)) continue;
    seen.add(id);
    const title = text(def.title) || defId;
    const memberCount = memberCountOf(def.memberCount);
    const extraKeywords = Array.isArray(def.keywords)
      ? def.keywords.filter((keyword): keyword is string => typeof keyword === "string")
      : [];
    emit({
      id,
      kind: "index",
      title,
      ...(memberCount !== undefined ? { memberCount } : {}),
      keywords: joinKeywords([defId, title, defUniverse, ...extraKeywords]),
    });
  }

  return { items, builtAt: opts?.now ?? Date.now(), universe };
}

export function buildSpotlightIndex(
  rows: readonly SpotlightRowInput[],
  opts?: BuildSpotlightIndexOpts,
): SpotlightIndex {
  return assemble(rows, opts, undefined);
}

/**
 * Rebuilds an index from fresh rows/opts (e.g. the next 2s snapshot poll)
 * while reusing previous item objects whose fields are unchanged.
 * Ordering, ids, dedupe, sector counts and theme/index rules are exactly
 * `buildSpotlightIndex`'s; only object identity carries over.
 */
export function updateSpotlightIndex(
  prev: SpotlightIndex,
  rows: readonly SpotlightRowInput[],
  opts?: BuildSpotlightIndexOpts,
): SpotlightIndex {
  const prevItems = Array.isArray(prev?.items) ? prev.items : undefined;
  return assemble(rows, opts, prevItems);
}
