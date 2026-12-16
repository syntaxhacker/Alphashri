import type { SpotlightApplyPatch, SpotlightItem } from "./spotlightTypes";

/**
 * Pure adapter: SpotlightItem -> filter patch for the panel (wiring lives in
 * the integration lane; this module only maps).
 *
 *   stock | etf  -> { type: "symbol", symbol, exchange? }   (symbol required)
 *   sector         -> { type: "sectors", sectors: [sector ?? title] }
 *   theme          -> { type: "themes", themes: [title] }
 *   index          -> { type: "index", indexId }  (see indexIdOf)
 *   anything else / missing required field -> null
 */

const INDEX_ID_PREFIX = "index:";

function indexIdOf(item: SpotlightItem): string | null {
  // An explicit symbol wins verbatim; otherwise strip the "index:" prefix
  // from the id (a bare id without the prefix is used as-is).
  if (item.symbol?.trim()) return item.symbol;
  const id = item.id ?? "";
  const suffix = id.startsWith(INDEX_ID_PREFIX) ? id.slice(INDEX_ID_PREFIX.length) : id;
  return suffix.trim() ? suffix : null;
}

export function spotlightApplyPatch(item: SpotlightItem): SpotlightApplyPatch | null {
  if (!item) return null;
  switch (item.kind) {
    case "stock":
    case "etf": {
      if (!item.symbol?.trim()) return null;
      return item.exchange?.trim()
        ? { type: "symbol", symbol: item.symbol, exchange: item.exchange }
        : { type: "symbol", symbol: item.symbol };
    }
    case "sector": {
      // A blank sector is treated as absent, falling back to the title.
      const name = item.sector?.trim() ? item.sector : item.title;
      return name?.trim() ? { type: "sectors", sectors: [name] } : null;
    }
    case "theme":
      return item.title?.trim() ? { type: "themes", themes: [item.title] } : null;
    case "index": {
      const indexId = indexIdOf(item);
      return indexId ? { type: "index", indexId } : null;
    }
    default:
      return null;
  }
}

function mergeNames(current: string[], incoming: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const name of [...current, ...incoming]) {
    if (!name?.trim() || seen.has(name)) continue;
    seen.add(name);
    out.push(name);
  }
  return out;
}

export function mergeSectors(
  current: string[],
  patch: Extract<SpotlightApplyPatch, { type: "sectors" }>,
): string[];
export function mergeSectors(current: string[], sectors: string[]): string[];
export function mergeSectors(current: string[], patch: SpotlightApplyPatch | string[]): string[] {
  const incoming = Array.isArray(patch) ? patch : patch?.type === "sectors" ? patch.sectors : [];
  return mergeNames(current, incoming);
}

export function mergeThemes(
  current: string[],
  patch: Extract<SpotlightApplyPatch, { type: "themes" }>,
): string[];
export function mergeThemes(current: string[], themes: string[]): string[];
export function mergeThemes(current: string[], patch: SpotlightApplyPatch | string[]): string[] {
  const incoming = Array.isArray(patch) ? patch : patch?.type === "themes" ? patch.themes : [];
  return mergeNames(current, incoming);
}

export function toggleSector(current: string[], name: string): string[] {
  if (!name?.trim()) return [...current];
  return current.includes(name) ? current.filter((n) => n !== name) : [...current, name];
}

export function toggleTheme(current: string[], name: string): string[] {
  if (!name?.trim()) return [...current];
  return current.includes(name) ? current.filter((n) => n !== name) : [...current, name];
}
