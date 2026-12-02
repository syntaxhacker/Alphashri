import { compressToEncodedURIComponent, decompressFromEncodedURIComponent } from "lz-string";
import {
  createDefaultOptionsWorkspaceState,
  type OptionLeg,
  type OptionsChart,
  type OptionsView,
  type OptionsWorkspaceState,
} from "../types/optionsWorkspace";

export const WORKSPACE_URL_PARAM = "s";
export const WORKSPACE_CODEC_VERSION = 1;

const VIEWS: readonly string[] = ["build", "positions", "replay", "analytics"];
const CHARTS: readonly string[] = ["payoff", "heatmap", "table"];

interface CompactLeg {
  i: string;
  y: string;
  e: string;
  k: number;
  r: "C" | "P";
  d: "buy" | "sell";
  q: number;
  p?: number;
  m: number;
}

interface CompactState {
  v: number;
  s: { i: string; n: string; y: string; l: CompactLeg[]; p?: string };
  vw: OptionsView;
  c: OptionsChart;
  w: { d: number; i: number; r: number; s?: number };
  x: { l?: string; k?: number };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function finite(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function text(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function positive(value: unknown, fallback: number): number {
  const number = finite(value);
  return number !== null && number > 0 ? number : fallback;
}

function isView(value: unknown): value is OptionsView {
  return typeof value === "string" && VIEWS.includes(value);
}

function isChart(value: unknown): value is OptionsChart {
  return typeof value === "string" && CHARTS.includes(value);
}

let autoIdSeq = 0;

function normalizeLeg(value: unknown, fallbackSymbol: string): OptionLeg | null {
  if (!isRecord(value)) return null;
  const strike = finite(value.strike);
  const right = value.right === "C" || value.right === "P" ? value.right : null;
  const side = value.side === "buy" || value.side === "sell" ? value.side : null;
  if (strike === null || right === null || side === null) return null;
  const symbol = text(value.symbol, fallbackSymbol).toUpperCase() || fallbackSymbol;
  const entryPrice = finite(value.entryPrice);
  return {
    id: text(value.id) || `leg-auto-${++autoIdSeq}`,
    symbol,
    expiry: text(value.expiry),
    strike,
    right,
    side,
    qty: positive(value.qty, 1),
    ...(entryPrice !== null ? { entryPrice } : {}),
    multiplier: positive(value.multiplier, 1),
  };
}

/** Single canonicalizer shared by the URL codec, the store and legacy migration. */
export function normalizeOptionsWorkspaceState(value: unknown): OptionsWorkspaceState {
  const defaults = createDefaultOptionsWorkspaceState();
  if (!isRecord(value)) return defaults;
  const rawStrategy = isRecord(value.strategy) ? value.strategy : {};
  const underlying = text(rawStrategy.underlying, defaults.strategy.underlying).toUpperCase() || defaults.strategy.underlying;
  const rawLegs = Array.isArray(rawStrategy.legs) ? rawStrategy.legs : [];
  const legs: OptionLeg[] = [];
  const usedIds = new Set<string>();
  for (const raw of rawLegs) {
    const leg = normalizeLeg(raw, underlying);
    if (!leg) continue;
    let id = leg.id;
    if (usedIds.has(id)) {
      let suffix = 2;
      while (usedIds.has(`${id}-${suffix}`)) suffix++;
      id = `${id}-${suffix}`;
    }
    usedIds.add(id);
    legs.push(id === leg.id ? leg : { ...leg, id });
  }
  const rawWhatIf = isRecord(value.whatIf) ? value.whatIf : {};
  const rawSelection = isRecord(value.selection) ? value.selection : {};
  const legId = text(rawSelection.legId);
  const spot = finite(rawWhatIf.spot);
  const strike = finite(rawSelection.strike);
  const presetId = text(rawStrategy.presetId);
  return {
    strategy: {
      id: text(rawStrategy.id, defaults.strategy.id) || defaults.strategy.id,
      name: text(rawStrategy.name, defaults.strategy.name),
      underlying,
      legs,
      ...(presetId ? { presetId } : {}),
    },
    view: isView(value.view) ? value.view : defaults.view,
    chart: isChart(value.chart) ? value.chart : defaults.chart,
    whatIf: {
      dteDays: Math.max(0, finite(rawWhatIf.dteDays) ?? defaults.whatIf.dteDays),
      ivPct: Math.max(0, finite(rawWhatIf.ivPct) ?? defaults.whatIf.ivPct),
      rangePct: Math.max(0, finite(rawWhatIf.rangePct) ?? defaults.whatIf.rangePct),
      ...(spot !== null ? { spot } : {}),
    },
    selection: {
      ...(legId && usedIds.has(legId) ? { legId } : {}),
      ...(strike !== null ? { strike } : {}),
    },
  };
}

export function encodeOptionsWorkspace(state: OptionsWorkspaceState): string {
  const normalized = normalizeOptionsWorkspaceState(state);
  const payload: CompactState = {
    v: WORKSPACE_CODEC_VERSION,
    s: {
      i: normalized.strategy.id,
      n: normalized.strategy.name,
      y: normalized.strategy.underlying,
      l: normalized.strategy.legs.map(
        (leg): CompactLeg => ({
          i: leg.id,
          y: leg.symbol,
          e: leg.expiry,
          k: leg.strike,
          r: leg.right,
          d: leg.side,
          q: leg.qty,
          ...(leg.entryPrice !== undefined ? { p: leg.entryPrice } : {}),
          m: leg.multiplier,
        }),
      ),
      ...(normalized.strategy.presetId !== undefined ? { p: normalized.strategy.presetId } : {}),
    },
    vw: normalized.view,
    c: normalized.chart,
    w: {
      d: normalized.whatIf.dteDays,
      i: normalized.whatIf.ivPct,
      r: normalized.whatIf.rangePct,
      ...(normalized.whatIf.spot !== undefined ? { s: normalized.whatIf.spot } : {}),
    },
    x: {
      ...(normalized.selection.legId !== undefined ? { l: normalized.selection.legId } : {}),
      ...(normalized.selection.strike !== undefined ? { k: normalized.selection.strike } : {}),
    },
  };
  return compressToEncodedURIComponent(JSON.stringify(payload));
}

function compactToLeg(value: unknown, fallbackSymbol: string): OptionLeg | null {
  if (!isRecord(value)) return null;
  return normalizeLeg(
    {
      id: value.i,
      symbol: value.y ?? fallbackSymbol,
      expiry: value.e,
      strike: value.k,
      right: value.r,
      side: value.d,
      qty: value.q,
      entryPrice: value.p,
      multiplier: value.m,
    },
    fallbackSymbol,
  );
}

function fromCompact(value: unknown): OptionsWorkspaceState | null {
  const defaults = createDefaultOptionsWorkspaceState();
  if (!isRecord(value) || value.v !== WORKSPACE_CODEC_VERSION) return null;
  if (!isView(value.vw) || !isChart(value.c)) return null;
  const rawStrategy = value.s;
  if (!isRecord(rawStrategy) || !Array.isArray(rawStrategy.l)) return null;
  const rawWhatIf = isRecord(value.w) ? value.w : {};
  const rawSelection = isRecord(value.x) ? value.x : {};
  const underlying = text(rawStrategy.y, defaults.strategy.underlying);
  const candidate: OptionsWorkspaceState = {
    strategy: {
      id: text(rawStrategy.i, defaults.strategy.id),
      name: text(rawStrategy.n, defaults.strategy.name),
      underlying,
      legs: rawStrategy.l
        .map((raw) => compactToLeg(raw, underlying))
        .filter((leg): leg is OptionLeg => leg !== null),
      ...(text(rawStrategy.p) ? { presetId: text(rawStrategy.p) } : {}),
    },
    view: value.vw,
    chart: value.c,
    whatIf: {
      dteDays: finite(rawWhatIf.d) ?? defaults.whatIf.dteDays,
      ivPct: finite(rawWhatIf.i) ?? defaults.whatIf.ivPct,
      rangePct: finite(rawWhatIf.r) ?? defaults.whatIf.rangePct,
      ...(finite(rawWhatIf.s) !== null ? { spot: finite(rawWhatIf.s) as number } : {}),
    },
    selection: {
      ...(text(rawSelection.l) ? { legId: text(rawSelection.l) } : {}),
      ...(finite(rawSelection.k) !== null ? { strike: finite(rawSelection.k) as number } : {}),
    },
  };
  return normalizeOptionsWorkspaceState(candidate);
}

export function decodeOptionsWorkspace(encoded: string | null | undefined): OptionsWorkspaceState | null {
  if (typeof encoded !== "string" || encoded.trim() === "") return null;
  try {
    // A raw `?s=` value turns lz-string's `+` into a space; the compressed
    // alphabet has no real spaces, so the substitution is unambiguous.
    const json = decompressFromEncodedURIComponent(encoded.replace(/ /g, "+"));
    if (!json) return null;
    return fromCompact(JSON.parse(json) as unknown);
  } catch {
    return null;
  }
}

export function readOptionsWorkspaceParam(
  search: string | URLSearchParams | null | undefined,
): string | null {
  if (!search) return null;
  try {
    const params =
      typeof search === "string"
        ? new URLSearchParams(search.startsWith("?") ? search.slice(1) : search)
        : search;
    const value = params.get(WORKSPACE_URL_PARAM);
    return value === null ? null : value.replace(/ /g, "+");
  } catch {
    return null;
  }
}

/** Safe on the server: no `window` access when it is absent. */
export function readOptionsWorkspaceParamFromLocation(): string | null {
  if (typeof window === "undefined" || !window.location) return null;
  return readOptionsWorkspaceParam(window.location.search);
}

export function withOptionsWorkspaceParam(search: string | null | undefined, encoded: string | null): string {
  const params = new URLSearchParams(search ?? "");
  if (encoded) params.set(WORKSPACE_URL_PARAM, encoded);
  else params.delete(WORKSPACE_URL_PARAM);
  const query = params.toString();
  return query ? `?${query}` : "";
}
