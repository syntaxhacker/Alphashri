import {
  createDefaultOptionsWorkspaceState,
  type OptionLeg,
  type OptionsWorkspaceState,
} from "../types/optionsWorkspace";
import { decodeOptionsWorkspace, encodeOptionsWorkspace, normalizeOptionsWorkspaceState } from "../utils/optionsWorkspaceUrl";

export const WORKSPACE_STORAGE_KEY = "options.workspace.v1";
export const MIGRATION_MARKER_KEY = "options.workspace.migrated.v1";
const MIGRATION_MARKER_VALUE = "1";

export const LEGACY_STORAGE_KEYS = {
  dockLegsPrefix: "options.legs.v1.",
  dockLegsIndex: "options.legs.v1.index",
  simulator: "options-simulator-saved-v1",
  premiumSetups: "premium-paper-setups",
  premiumTrades: "premium-paper-trades",
} as const;

function storage(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

function readItem(store: Storage, key: string): string | null {
  try {
    return store.getItem(key);
  } catch {
    return null;
  }
}

function writeItem(store: Storage, key: string, value: string): void {
  try {
    store.setItem(key, value);
  } catch {
    // Storage unavailable (quota/privacy mode): keep working in memory.
  }
}

function removeItem(store: Storage, key: string): void {
  try {
    store.removeItem(key);
  } catch {
    // Storage unavailable: nothing to remove.
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function finite(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function positive(value: unknown): number | null {
  const number = finite(value);
  return number !== null && number > 0 ? number : null;
}

function text(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function parseArray(raw: string | null): unknown[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function workspaceFromLegs(name: string, underlying: string, legs: OptionLeg[]): OptionsWorkspaceState | null {
  if (legs.length === 0) return null;
  const defaults = createDefaultOptionsWorkspaceState();
  return {
    ...defaults,
    strategy: { ...defaults.strategy, id: `strategy-${name.toLowerCase().replace(/\s+/g, "-")}`, name, underlying, legs },
  };
}

function mapDockLeg(raw: unknown, symbol: string): OptionLeg | null {
  if (!isRecord(raw)) return null;
  const strike = finite(raw.strike);
  const right = raw.type === "CE" ? "C" : raw.type === "PE" ? "P" : raw.right === "C" || raw.right === "P" ? raw.right : null;
  const side =
    raw.side === "buy" || raw.side === "sell"
      ? raw.side
      : raw.action === "BUY"
        ? "buy"
        : raw.action === "SELL"
          ? "sell"
          : null;
  if (strike === null || right === null || side === null) return null;
  const entryPrice = finite(raw.premium) ?? finite(raw.entryPrice) ?? finite(raw.entry);
  return {
    id: text(raw.key) || text(raw.id) || `${symbol}|${right}|${strike}|${side}`,
    symbol: symbol.toUpperCase(),
    expiry: text(raw.expiry),
    strike,
    right,
    side,
    qty: positive(raw.lots) ?? positive(raw.qty) ?? 1,
    ...(entryPrice !== null ? { entryPrice } : {}),
    // Dock `lotSize` is the contract size; keep it so payoff parity holds.
    multiplier: positive(raw.lotSize) ?? positive(raw.multiplier) ?? 1,
  };
}

function readDockWorkspace(store: Storage): OptionsWorkspaceState | null {
  const symbols = new Set<string>();
  for (const item of parseArray(readItem(store, LEGACY_STORAGE_KEYS.dockLegsIndex))) {
    if (typeof item === "string") symbols.add(item.toUpperCase());
  }
  try {
    for (let index = 0; index < store.length; index++) {
      const key = store.key(index);
      if (key?.startsWith(LEGACY_STORAGE_KEYS.dockLegsPrefix) && key !== LEGACY_STORAGE_KEYS.dockLegsIndex) {
        symbols.add(key.slice(LEGACY_STORAGE_KEYS.dockLegsPrefix.length).toUpperCase());
      }
    }
  } catch {
    // A storage implementation without key enumeration still has the index.
  }
  const legs: OptionLeg[] = [];
  for (const symbol of symbols) {
    for (const raw of parseArray(readItem(store, LEGACY_STORAGE_KEYS.dockLegsPrefix + symbol))) {
      const leg = mapDockLeg(raw, symbol);
      if (leg) legs.push(leg);
    }
  }
  return workspaceFromLegs("Options Dock", legs[0]?.symbol ?? "NIFTY", legs);
}

function mapBuilderLeg(raw: unknown, underlying: string, fallbackExpiry: string): OptionLeg | null {
  if (!isRecord(raw)) return null;
  const strike = finite(raw.strike);
  const right = raw.optionType === "CE" ? "C" : raw.optionType === "PE" ? "P" : raw.right === "C" || raw.right === "P" ? raw.right : null;
  const side =
    raw.action === "BUY" || raw.action === "SELL"
      ? raw.action === "BUY"
        ? "buy"
        : "sell"
      : raw.side === "buy" || raw.side === "sell"
        ? raw.side
        : null;
  if (strike === null || right === null || side === null) return null;
  const entryPrice = finite(raw.entry) ?? finite(raw.entryPrice) ?? finite(raw.premium);
  return {
    id: text(raw.legId) || text(raw.id) || `leg-${right}-${strike}-${side}`,
    symbol: underlying,
    expiry: text(raw.expiry) || fallbackExpiry,
    strike,
    right,
    side,
    qty: positive(raw.qty) ?? positive(raw.lots) ?? 1,
    ...(entryPrice !== null ? { entryPrice } : {}),
    multiplier: positive(raw.multiplier) ?? positive(raw.lotSize) ?? 1,
  };
}

function readSimulatorWorkspace(store: Storage): OptionsWorkspaceState | null {
  for (const raw of parseArray(readItem(store, LEGACY_STORAGE_KEYS.simulator))) {
    if (!isRecord(raw) || !Array.isArray(raw.legs)) continue;
    const underlying = text(raw.underlying, "NIFTY").toUpperCase() || "NIFTY";
    const expiry = text(raw.expiry);
    const legs = raw.legs
      .map((leg) => mapBuilderLeg(leg, underlying, expiry))
      .filter((leg): leg is OptionLeg => leg !== null);
    if (legs.length) {
      const state = workspaceFromLegs(text(raw.name, "Simulator") || "Simulator", underlying, legs);
      if (state) return { ...state, strategy: { ...state.strategy, presetId: text(raw.id) || undefined } };
    }
  }
  return null;
}

function readPremiumSetupWorkspace(store: Storage): OptionsWorkspaceState | null {
  for (const raw of parseArray(readItem(store, LEGACY_STORAGE_KEYS.premiumSetups))) {
    if (!isRecord(raw) || !Array.isArray(raw.legs)) continue;
    const underlying = text(raw.underlying, "NIFTY").toUpperCase() || "NIFTY";
    const legs = raw.legs
      .map((leg) => mapBuilderLeg(leg, underlying, ""))
      .filter((leg): leg is OptionLeg => leg !== null);
    if (legs.length) {
      const state = workspaceFromLegs(text(raw.name, "Paper Setup") || "Paper Setup", underlying, legs);
      if (state) return { ...state, strategy: { ...state.strategy, presetId: text(raw.templateId) || undefined } };
    }
  }
  return null;
}

function mapPremiumTrade(raw: unknown): OptionLeg | null {
  if (!isRecord(raw)) return null;
  const strike = finite(raw.strike);
  const right = raw.side === "CE" ? "C" : raw.side === "PE" ? "P" : null;
  if (strike === null || right === null) return null;
  const entryPrice = finite(raw.entry);
  return {
    id: text(raw.id) || `trade-${right}-${strike}`,
    symbol: text(raw.underlying, "NIFTY").toUpperCase() || "NIFTY",
    expiry: "",
    strike,
    right,
    side: "buy",
    qty: positive(raw.qty) ?? 1,
    ...(entryPrice !== null ? { entryPrice } : {}),
    multiplier: 1,
  };
}

function readPremiumTradesWorkspace(store: Storage): OptionsWorkspaceState | null {
  const legs = parseArray(readItem(store, LEGACY_STORAGE_KEYS.premiumTrades))
    .map(mapPremiumTrade)
    .filter((leg): leg is OptionLeg => leg !== null);
  return workspaceFromLegs("Paper Trades", legs[0]?.symbol ?? "NIFTY", legs);
}

export function isOptionsWorkspaceMigrated(): boolean {
  const store = storage();
  return store !== null && readItem(store, MIGRATION_MARKER_KEY) === MIGRATION_MARKER_VALUE;
}

export function markOptionsWorkspaceMigrated(): void {
  const store = storage();
  if (store) writeItem(store, MIGRATION_MARKER_KEY, MIGRATION_MARKER_VALUE);
}

export function loadSavedOptionsWorkspace(): OptionsWorkspaceState | null {
  const store = storage();
  return store ? decodeOptionsWorkspace(readItem(store, WORKSPACE_STORAGE_KEY)) : null;
}

export function saveOptionsWorkspace(state: OptionsWorkspaceState): void {
  const store = storage();
  if (store) writeItem(store, WORKSPACE_STORAGE_KEY, encodeOptionsWorkspace(state));
}

export function clearSavedOptionsWorkspace(): void {
  const store = storage();
  if (store) removeItem(store, WORKSPACE_STORAGE_KEY);
}

/**
 * Reads dock/simulator/premium storage at most once per browser: the marker is
 * written even when nothing migrates, and no legacy key is ever deleted.
 */
export function migrateLegacyWorkspace(): OptionsWorkspaceState | null {
  const store = storage();
  if (!store || isOptionsWorkspaceMigrated()) return null;
  let migrated: OptionsWorkspaceState | null = null;
  try {
    migrated =
      readDockWorkspace(store) ??
      readSimulatorWorkspace(store) ??
      readPremiumSetupWorkspace(store) ??
      readPremiumTradesWorkspace(store);
  } catch {
    migrated = null;
  }
  markOptionsWorkspaceMigrated();
  return migrated ? normalizeOptionsWorkspaceState(migrated) : null;
}

export function loadInitialOptionsWorkspace(): OptionsWorkspaceState {
  const saved = loadSavedOptionsWorkspace();
  if (saved) {
    markOptionsWorkspaceMigrated();
    return saved;
  }
  return migrateLegacyWorkspace() ?? createDefaultOptionsWorkspaceState();
}
