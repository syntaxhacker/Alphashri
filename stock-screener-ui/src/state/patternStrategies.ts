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
// A forced reload can overlap an older one: only the newest may publish.
let loadGeneration = 0;
// Last server-confirmed list. A failed save rolls back to this, never to a
// newer optimistic value that a queued save still owns.
let persistedStrategies: SavedPatternStrategy[] = [];

interface SaveWaiter {
  resolve: (value: SavedPatternStrategy[]) => void;
  reject: (reason: unknown) => void;
}

// One PUT at a time. Saves made while one is in flight are coalesced into the
// newest list, so a second write can never race the first with the same
// revision (409) or roll it back after it succeeded.
let saveDrain: Promise<void> | null = null;
let queuedSave: { next: SavedPatternStrategy[]; waiters: SaveWaiter[] } | null = null;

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
  const generation = ++loadGeneration;
  setLoading(true);
  setError(null);
  const request = (async () => {
    try {
      const envelope = await getUserConfig<PatternStrategiesPayload>(PATTERN_STRATEGIES_SCOPE);
      if (generation !== loadGeneration) return strategies();
      const normalized = normalizePatternStrategiesPayload(envelope.config);
      revision = envelope.updated_at ?? null;
      persistedStrategies = normalized;
      setStrategies(normalized);
      loaded = true;
      return normalized;
    } catch (err) {
      if (generation !== loadGeneration) return strategies();
      setError(err instanceof Error ? err.message : "Failed to load saved pattern strategies");
      return strategies();
    } finally {
      if (generation === loadGeneration) setLoading(false);
    }
  })();
  loadPromise = request;
  void request.finally(() => {
    if (loadPromise === request) loadPromise = null;
  });
  return request;
}

async function putStrategies(next: SavedPatternStrategy[]): Promise<SavedPatternStrategy[]> {
  try {
    const envelope = await putUserConfig<PatternStrategiesPayload>(
      PATTERN_STRATEGIES_SCOPE,
      { v: PATTERN_STRATEGIES_VERSION, strategies: next },
      { version: PATTERN_STRATEGIES_VERSION, ifMatch: revision },
    );
    const normalized = normalizePatternStrategiesPayload(envelope.config);
    revision = envelope.updated_at ?? revision;
    loaded = true;
    persistedStrategies = normalized;
    // A newer save is queued behind this one: its optimistic list is what the
    // user sees, so this older canonical copy must not replace it.
    if (!queuedSave) setStrategies(normalized);
    return normalized;
  } catch (err) {
    // Only the newest save may roll back or surface an error; an older failure
    // must not clobber a newer optimistic (or already saved) list.
    if (!queuedSave) {
      setStrategies(persistedStrategies);
      const message = err instanceof Error ? err.message : "Failed to save pattern strategies";
      setError(message);
    }
    throw err;
  }
}

async function drainSaves(): Promise<void> {
  while (queuedSave) {
    const job = queuedSave;
    queuedSave = null;
    try {
      const result = await putStrategies(job.next);
      for (const waiter of job.waiters) waiter.resolve(result);
    } catch (err) {
      for (const waiter of job.waiters) waiter.reject(err);
    }
  }
}

function persistStrategies(next: SavedPatternStrategy[]): Promise<SavedPatternStrategy[]> {
  setStrategies(next);
  setError(null);
  const result = new Promise<SavedPatternStrategy[]>((resolve, reject) => {
    if (queuedSave) {
      // Newest value wins: every caller keeps its promise, only the last list ships.
      queuedSave.next = next;
      queuedSave.waiters.push({ resolve, reject });
    } else {
      queuedSave = { next, waiters: [{ resolve, reject }] };
    }
  });
  if (!saveDrain) {
    setSaving(true);
    saveDrain = drainSaves().finally(() => {
      saveDrain = null;
      setSaving(false);
    });
  }
  return result;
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
  loadGeneration = 0;
  persistedStrategies = [];
  saveDrain = null;
  queuedSave = null;
}
