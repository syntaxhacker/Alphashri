/**
 * Per-user saved pattern-combo strategies.
 *
 * Persisted through the generic `/api/user-configs/{scope}` envelope
 * (`backtest.pattern_strategies`), so revisioning and strict write validation
 * are shared with the other saved UI configs. Reads are tolerant; writes
 * replace the full list and carry the last revision as `If-Match`.
 */

import { createSignal } from "solid-js";
import { getUserConfig, putUserConfig } from "../api/userConfigs";
import {
  PATTERN_STRATEGIES_SCOPE,
  PATTERN_STRATEGIES_VERSION,
  clonePatternStrategy,
  normalizePatternStrategiesPayload,
} from "../config/patternStrategy";
import type { PatternStrategiesPayload, SavedPatternStrategy } from "../types/patternStrategy";

const [strategies, setStrategies] = createSignal<SavedPatternStrategy[]>([]);
const [loading, setLoading] = createSignal(false);
const [saving, setSaving] = createSignal(false);
const [error, setError] = createSignal<string | null>(null);

let revision: string | null = null;
let loaded = false;
let loadPromise: Promise<SavedPatternStrategy[]> | null = null;

export function getPatternStrategies(): SavedPatternStrategy[] {
  return strategies();
}

export function arePatternStrategiesLoading(): boolean {
  return loading();
}

export function isSavingPatternStrategies(): boolean {
  return saving();
}

export function getPatternStrategiesError(): string | null {
  return error();
}

export function findPatternStrategy(id: string | null | undefined): SavedPatternStrategy | undefined {
  if (!id) return undefined;
  return strategies().find((strategy) => strategy.id === id);
}

export async function loadPatternStrategies(force = false): Promise<SavedPatternStrategy[]> {
  if (!force && loaded) return strategies();
  if (!force && loadPromise) return loadPromise;
  setLoading(true);
  setError(null);
  const request = (async () => {
    try {
      const envelope = await getUserConfig<PatternStrategiesPayload>(PATTERN_STRATEGIES_SCOPE);
      const normalized = normalizePatternStrategiesPayload(envelope.config);
      revision = envelope.updated_at ?? null;
      setStrategies(normalized);
      loaded = true;
      return normalized;
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load saved pattern strategies");
      return strategies();
    } finally {
      setLoading(false);
    }
  })();
  loadPromise = request;
  void request.finally(() => {
    if (loadPromise === request) loadPromise = null;
  });
  return request;
}

async function persistStrategies(next: SavedPatternStrategy[]): Promise<SavedPatternStrategy[]> {
  const previous = strategies();
  setStrategies(next);
  setSaving(true);
  setError(null);
  try {
    const envelope = await putUserConfig<PatternStrategiesPayload>(
      PATTERN_STRATEGIES_SCOPE,
      { v: PATTERN_STRATEGIES_VERSION, strategies: next },
      { version: PATTERN_STRATEGIES_VERSION, ifMatch: revision },
    );
    const normalized = normalizePatternStrategiesPayload(envelope.config);
    revision = envelope.updated_at ?? revision;
    loaded = true;
    setStrategies(normalized);
    return normalized;
  } catch (err) {
    setStrategies(previous);
    const message = err instanceof Error ? err.message : "Failed to save pattern strategies";
    setError(message);
    throw err;
  } finally {
    setSaving(false);
  }
}

export async function savePatternStrategy(
  strategy: SavedPatternStrategy,
): Promise<SavedPatternStrategy[]> {
  const clean = clonePatternStrategy(strategy);
  const existing = strategies();
  const next = existing.some((item) => item.id === clean.id)
    ? existing.map((item) => (item.id === clean.id ? clean : item))
    : [...existing, clean];
  return persistStrategies(next);
}

export async function deletePatternStrategy(id: string): Promise<SavedPatternStrategy[]> {
  return persistStrategies(strategies().filter((item) => item.id !== id));
}

export async function duplicatePatternStrategy(id: string): Promise<SavedPatternStrategy | null> {
  const source = findPatternStrategy(id);
  if (!source) return null;
  const copy: SavedPatternStrategy = {
    ...clonePatternStrategy(source),
    id: `${source.id}-copy-${Date.now().toString(36)}`,
    name: `${source.name} copy`.slice(0, 80),
  };
  await savePatternStrategy(copy);
  return copy;
}

/** Test-only teardown matching the module-store convention. */
export function __resetPatternStrategiesStoreForTests(): void {
  setStrategies([]);
  setLoading(false);
  setSaving(false);
  setError(null);
  revision = null;
  loaded = false;
  loadPromise = null;
}
