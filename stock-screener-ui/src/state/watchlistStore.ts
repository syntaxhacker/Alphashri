/**
 * Global watchlist store (FRONTEND.md §3.2, BACKEND.md §1.1/§3.1): one
 * user-edited whole-list blob (`notifier.watchlist`) behind load-on-open +
 * save-on-mutation — deliberately separate from `notifierStore` (event
 * stream + transport) so a watchlist failure can never masquerade as a
 * notifications failure. Same module-store idiom: factory initial state,
 * singleton handle, `__resetWatchlistStore` test seam.
 *
 * Transport/types come from the W6 client (`src/api/watchlist.ts`):
 * `fetchWatchlist(signal?)` / `saveWatchlist(items, baseRevision?)` →
 * `{items, revision}` (PUT `{items, base_revision}`, 409
 * `WatchlistConflictError` on a stale revision, server copy refetched by
 * this store when the 409 body carries none). Note W6's canonical PUT
 * rebuild strips unknown item keys, so the store carries no `exchange`
 * field — the backend schema is `{id, symbol, market, alerts}` only.
 *
 * Save protocol (per FRONTEND.md §3.2): apply optimistically → chained
 * whole-list PUT (one in flight, queued promises, sequential snapshots) →
 * adopt the server's canonical items/revision on success. On failure the
 * queue is discarded and the list rolls back to the job's pre-mutation
 * snapshot; a 409 additionally records `conflict` (server copy + the
 * attempted draft in `conflict.draftItems`) for a UI merge prompt.
 */

import { createStore } from "solid-js/store";
import { isAbortError } from "../api/apiError";
import { deepEqual } from "../utils/equality";
import {
  fetchWatchlist as fetchWatchlistApi,
  isWatchlistConflictError,
  resetWatchlistApiCache,
  saveWatchlist as saveWatchlistApi,
  WATCHLIST_MAX_ITEMS,
  type WatchAlertKind,
  type WatchPctParams,
  type WatchPriceParams,
  type WatchSmaParams,
  type WatchlistAlert,
  type WatchlistItem,
  type WatchlistMarket,
  type WatchlistResponse,
  type WatchlistSeverity,
} from "../api/watchlist";

export type {
  WatchAlertKind,
  WatchPctParams,
  WatchPriceParams,
  WatchSmaParams,
  WatchlistAlert,
  WatchlistItem,
  WatchlistMarket,
  WatchlistResponse,
  WatchlistSeverity,
};

/** Dialog-shaped rule input; `id`/`enabled` default when absent. Cast at the boundary — the server validates strictly per kind. */
export interface WatchlistRuleDraft {
  id?: string;
  kind: WatchAlertKind | string;
  enabled?: boolean;
  cooldown_sec?: number | null;
  severity_floor?: WatchlistSeverity | null;
  telegram?: boolean;
  params?: Record<string, unknown>;
}

/** `params` shallow-merges over the stored params; `id` is never patchable. */
export interface WatchlistRulePatch {
  kind?: WatchAlertKind | string;
  enabled?: boolean;
  cooldown_sec?: number | null;
  severity_floor?: WatchlistSeverity | null;
  telegram?: boolean;
  params?: Record<string, unknown>;
}

/** Rule reference accepted by rule actions: the id, or any object carrying it. */
export type WatchlistRuleRef = string | Pick<WatchlistAlert, "id">;

export interface WatchlistAddOptions {
  id?: string;
}

export interface BulkAddItemInput {
  symbol: string;
  market: WatchlistMarket;
  alerts?: WatchlistRuleDraft[];
}

export interface BulkAddResult {
  added: number;
  /** Inputs skipped as already-present (or empty/duplicated within the batch). */
  skipped: number;
  saved: boolean;
  error: string | null;
}

export interface WatchlistConflict {
  /** Server's current list (refetched on 409; BACKEND.md §3.1's 409 body carries no items). */
  serverItems: WatchlistItem[];
  serverRevision: string | null;
  /** Optimistic list the failed save attempted, kept for a UI merge prompt. */
  draftItems: WatchlistItem[];
}

export interface WatchlistState {
  items: WatchlistItem[];
  loading: boolean;
  error: string | null;
  saving: boolean;
  conflict: WatchlistConflict | null;
  lastRevision: string | null;
}

export interface WatchlistStoreHandle {
  store: WatchlistState;
  load: () => Promise<WatchlistItem[] | null>;
  addSymbol: (
    symbol: string,
    market: WatchlistMarket,
    options?: WatchlistAddOptions,
  ) => Promise<boolean>;
  removeSymbol: (id: string) => Promise<boolean>;
  removeItems: (ids: string[]) => Promise<boolean>;
  bulkAdd: (items: BulkAddItemInput[]) => Promise<BulkAddResult>;
  addRule: (itemId: string, ruleDraft: WatchlistRuleDraft) => Promise<boolean>;
  /**
   * Resolves at optimistic apply (not server ack), `false` for a local
   * no-op. A later PUT failure rolls back and sets `error`, which is how
   * callers that close on this signal surface the failure.
   */
  addRuleOptimistic: (itemId: string, ruleDraft: WatchlistRuleDraft) => Promise<boolean>;
  updateRule: (
    itemId: string,
    rule: WatchlistRuleRef,
    patch: WatchlistRulePatch,
  ) => Promise<boolean>;
  updateRuleOptimistic: (
    itemId: string,
    rule: WatchlistRuleRef,
    patch: WatchlistRulePatch,
  ) => Promise<boolean>;
  removeRule: (itemId: string, rule: WatchlistRuleRef) => Promise<boolean>;
  removeRules: (itemId: string, ruleIds: string[]) => Promise<boolean>;
  toggleRuleEnabled: (
    itemId: string,
    rule: WatchlistRuleRef,
    enabled?: boolean,
  ) => Promise<boolean>;
  resolveConflictReload: () => Promise<boolean>;
}

const FALLBACK_LOAD_ERROR = "Failed to load watchlist";
const FALLBACK_SAVE_ERROR = "Failed to save watchlist";

// Factory, not a shared object: `createStore` mutates the object it wraps,
// so reusing one initial object would resurrect mutated scalars on reset.
function createInitialState(): WatchlistState {
  return {
    items: [],
    loading: false,
    error: null,
    saving: false,
    conflict: null,
    lastRevision: null,
  };
}

const [watchlistStore, setWatchlistStore] = createStore<WatchlistState>(createInitialState());
export { watchlistStore };

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

/** Items are plain JSON per the wire contract, so a JSON clone is a safe snapshot. */
function cloneItems(items: readonly WatchlistItem[]): WatchlistItem[] {
  const cloned = JSON.parse(JSON.stringify(items ?? [])) as WatchlistItem[];
  for (const item of cloned) {
    if (!Array.isArray(item.alerts)) item.alerts = [];
  }
  return cloned;
}

/**
 * Adopt a list only when its content differs from what is on screen. A reload
 * or a save's canonical echo usually re-delivers the same list, and replacing
 * the array would wake every items consumer (panel rows, alerts map) for
 * nothing while also churning row identities.
 */
function adoptItems(items: readonly WatchlistItem[]): void {
  const next = cloneItems(items);
  if (deepEqual(next, watchlistStore.items)) return;
  setWatchlistStore("items", next);
}

function responseItems(
  response: WatchlistResponse | null | undefined,
  fallback: readonly WatchlistItem[],
): WatchlistItem[] {
  return Array.isArray(response?.items) ? cloneItems(response.items) : cloneItems(fallback);
}

// ---------------------------------------------------------------------------
// Pure helpers (exported for the panel lane)
// ---------------------------------------------------------------------------

let fallbackIdCounter = 0;

/** Client uuid4 (`crypto.randomUUID`); counter fallback for insecure contexts. */
function newClientId(): string {
  try {
    const id = globalThis.crypto?.randomUUID?.();
    if (id) return id;
  } catch {
    // Insecure context / no crypto: the counter id below is still unique.
  }
  fallbackIdCounter += 1;
  return `${Date.now().toString(36)}-${fallbackIdCounter.toString(36)}-${Math.random().toString(36).slice(2, 10)}`.slice(
    0,
    36,
  );
}

export function newItemId(): string {
  return newClientId();
}

export function newRuleId(): string {
  return newClientId();
}

/** Dedupe key: case-insensitive symbol within a market (`india:RELIANCE`). */
export function symbolKey(item: Pick<WatchlistItem, "symbol" | "market">): string {
  return `${item.market.trim().toLowerCase()}:${item.symbol.trim().toUpperCase()}`;
}

const summaryNumber = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 2 });

function formatSummaryNumber(value: number): string {
  return summaryNumber.format(value);
}

function pctMoveSummary(windowLabel: string, params: WatchPctParams): string {
  const directionLabel =
    params.direction === "up" ? "Up" : params.direction === "down" ? "Down" : "Any-direction";
  return params.threshold_pct != null
    ? `${directionLabel} ${windowLabel} move ≥ ${formatSummaryNumber(params.threshold_pct)}%`
    : `${directionLabel} ${windowLabel} move ≥ catalog %`;
}

/**
 * One-line human label for a rule row (FRONTEND.md §2.5 expander copy).
 * `currency` is the entry descriptor's symbol (₹/$) when the panel has it;
 * thresholds render without one otherwise — never a guessed currency.
 */
export function ruleSummary(rule: WatchlistAlert, currency?: string): string {
  const cur = currency ?? "";
  switch (rule.kind) {
    case "price_above":
    case "price_below":
    case "price_crosses": {
      const threshold = formatSummaryNumber(rule.params.threshold);
      if (rule.kind === "price_above") return `Price crosses above ${cur}${threshold}`;
      if (rule.kind === "price_below") return `Price crosses below ${cur}${threshold}`;
      return `Price crosses ${cur}${threshold} · either direction`;
    }
    case "pct_move_1m":
      return pctMoveSummary("1m", rule.params);
    case "pct_move_5m":
      return pctMoveSummary("5m", rule.params);
    case "pct_move_day":
      return pctMoveSummary("1D", rule.params);
    case "sma_cross": {
      const period = rule.params.period ?? 20;
      const timeframe = rule.params.timeframe ?? "1D";
      const directionLabel = rule.params.direction === "below" ? "below" : "above";
      return `Price crosses ${directionLabel} SMA${period} · ${timeframe}`;
    }
    default:
      return `Alert (${(rule as { kind: string }).kind})`;
  }
}

function ruleIdOf(rule: WatchlistRuleRef): string {
  return typeof rule === "string" ? rule : rule.id;
}

// ---------------------------------------------------------------------------
// Serialised optimistic save chain
// ---------------------------------------------------------------------------

interface SaveJob {
  /** Full-list snapshot captured when this mutation applied (sequential PUT bodies). */
  snapshot: WatchlistItem[];
  /** Full list before this mutation; failure rolls back to exactly this. */
  rollbackSnapshot: WatchlistItem[];
  resolve: (ok: boolean) => void;
}

const saveQueue: SaveJob[] = [];
let saveDraining = false;

let generation = 0;
let loadInFlight: Promise<WatchlistItem[] | null> | null = null;
let loadController: AbortController | null = null;

function isConflictError(error: unknown): boolean {
  if (isWatchlistConflictError(error)) return true;
  if (error === null || typeof error !== "object") return false;
  const row = error as { status?: unknown; code?: unknown };
  return row.status === 409 || row.code === "watchlist_conflict";
}

/** `WatchlistConflictError` fields (duck-typed so mocked/plain 409s also read). */
function conflictRevisionOf(error: unknown): string | null {
  const row = asRecord(error);
  if (row === null) return null;
  for (const key of ["serverRevision", "revision"] as const) {
    const value = row[key];
    if (typeof value === "string" && value !== "") return value;
  }
  const context = asRecord(row.detailContext);
  const contextRevision = context?.revision;
  return typeof contextRevision === "string" && contextRevision !== "" ? contextRevision : null;
}

function conflictServerItemsOf(error: unknown): WatchlistItem[] | null {
  const row = asRecord(error);
  if (row === null) return null;
  for (const key of ["serverItems", "items", "server_items", "current_items"] as const) {
    const candidate = row[key];
    if (Array.isArray(candidate)) return cloneItems(candidate as WatchlistItem[]);
  }
  return null;
}

/**
 * Build the conflict record for a 409: server items ride the error when the
 * client carries them, else they are refetched — BACKEND.md §3.1's 409 body
 * carries only the current revision. If the refetch also fails, fall back
 * to the rollback snapshot so resolving can never silently empty the list;
 * the next save re-checks the revision regardless.
 */
async function buildConflict(
  error: unknown,
  draftItems: WatchlistItem[],
  rollbackSnapshot: WatchlistItem[],
): Promise<WatchlistConflict> {
  const draft = cloneItems(draftItems);
  const errorRevision = conflictRevisionOf(error);
  const carriedItems = conflictServerItemsOf(error);
  if (carriedItems !== null) {
    return {
      serverItems: carriedItems,
      serverRevision: errorRevision ?? watchlistStore.lastRevision,
      draftItems: draft,
    };
  }
  try {
    const response = await fetchWatchlistApi();
    return {
      serverItems: responseItems(response, rollbackSnapshot),
      serverRevision: response?.revision ?? errorRevision,
      draftItems: draft,
    };
  } catch {
    return {
      serverItems: cloneItems(rollbackSnapshot),
      serverRevision: errorRevision,
      draftItems: draft,
    };
  }
}

async function drainSaveQueue(): Promise<void> {
  if (saveDraining) return;
  saveDraining = true;
  const gen = generation;
  try {
    while (saveQueue.length > 0) {
      const job = saveQueue[0];
      const baseRevision = watchlistStore.lastRevision;
      let savedItems: WatchlistItem[];
      let savedRevision: string | null;
      try {
        const response = await saveWatchlistApi(cloneItems(job.snapshot), baseRevision);
        if (gen !== generation) {
          job.resolve(false);
          break;
        }
        savedItems = responseItems(response, job.snapshot);
        savedRevision = response?.revision ?? baseRevision;
      } catch (error) {
        if (gen !== generation) {
          job.resolve(false);
          break;
        }
        // First failure discards the whole queue: later jobs' snapshots
        // contain this job's change, so none of them may PUT after a rollback.
        const discarded = saveQueue.splice(0, saveQueue.length);
        adoptItems(job.rollbackSnapshot);
        if (isConflictError(error)) {
          const conflict = await buildConflict(error, job.snapshot, job.rollbackSnapshot);
          if (gen !== generation) {
            for (const dropped of discarded) dropped.resolve(false);
            break;
          }
          setWatchlistStore("conflict", conflict);
          setWatchlistStore("error", null);
        } else if (!isAbortError(error)) {
          setWatchlistStore("error", errorMessage(error, FALLBACK_SAVE_ERROR));
        }
        for (const dropped of discarded) dropped.resolve(false);
        break;
      }

      saveQueue.shift();
      setWatchlistStore("lastRevision", savedRevision);
      setWatchlistStore("error", null);
      setWatchlistStore("conflict", null);
      if (saveQueue.length === 0) {
        adoptItems(savedItems);
      } else {
        // Later optimistic mutations are already on screen — adopting the
        // canonical copy here would clobber them. Their full-list snapshots
        // still PUT next (re-canonicalised server-side); only the next job's
        // rollback target moves to this canonical state.
        saveQueue[0].rollbackSnapshot = cloneItems(savedItems);
      }
      job.resolve(true);
    }
  } finally {
    saveDraining = false;
    if (gen === generation && saveQueue.length === 0) {
      setWatchlistStore("saving", false);
    }
    // A reset mid-flight strands jobs enqueued after it in this stale loop;
    // restart the drain under the current generation for exactly those.
    if (saveQueue.length > 0) void drainSaveQueue();
  }
}

function enqueueSave(rollbackSnapshot: WatchlistItem[]): Promise<boolean> {
  const snapshot = cloneItems(watchlistStore.items);
  let resolveJob!: (ok: boolean) => void;
  const promise = new Promise<boolean>((resolve) => {
    resolveJob = resolve;
  });
  saveQueue.push({ snapshot, rollbackSnapshot, resolve: resolveJob });
  void drainSaveQueue();
  return promise;
}

/** Optimistic apply + chained PUT. Resolves `true` only on server acceptance. */
function commitMutation(nextItems: WatchlistItem[]): Promise<boolean> {
  const rollbackSnapshot = cloneItems(watchlistStore.items);
  setWatchlistStore("items", nextItems);
  setWatchlistStore("error", null);
  setWatchlistStore("saving", true);
  return enqueueSave(rollbackSnapshot);
}

function draftItems(): WatchlistItem[] {
  return cloneItems(watchlistStore.items);
}

// ---------------------------------------------------------------------------
// Actions (exported individually and via the handle, notifierStore idiom)
// ---------------------------------------------------------------------------

/** GET the whole list and adopt its revision; concurrent callers share the read. */
export function loadWatchlist(): Promise<WatchlistItem[] | null> {
  if (loadInFlight !== null) return loadInFlight;
  const gen = generation;
  const controller = new AbortController();
  loadController = controller;
  setWatchlistStore("loading", true);
  const task = (async (): Promise<WatchlistItem[] | null> => {
    try {
      const response = await fetchWatchlistApi(controller.signal);
      if (gen !== generation) return null;
      if (!response || !Array.isArray(response.items)) {
        throw new Error("Watchlist payload is malformed: items must be an array");
      }
      adoptItems(response.items);
      setWatchlistStore("lastRevision", response.revision ?? null);
      setWatchlistStore("error", null);
      setWatchlistStore("conflict", null);
      return cloneItems(watchlistStore.items);
    } catch (error) {
      if (gen !== generation || isAbortError(error)) return null;
      setWatchlistStore("error", errorMessage(error, FALLBACK_LOAD_ERROR));
      return null;
    } finally {
      if (gen === generation) {
        setWatchlistStore("loading", false);
        if (loadController === controller) loadController = null;
      }
    }
  })();
  loadInFlight = task;
  void task.finally(() => {
    if (loadInFlight === task) loadInFlight = null;
  });
  return task;
}

/**
 * Optimistically append a symbol (client-generated id, `alerts: []`) and PUT.
 * A case-insensitive `(symbol, market)` duplicate is a local no-op: no PUT,
 * `false`, and an `error` string for the panel's inline message.
 */
export function addSymbol(
  symbol: string,
  market: WatchlistMarket,
  options?: WatchlistAddOptions,
): Promise<boolean> {
  const cleanSymbol = symbol.trim().toUpperCase();
  if (cleanSymbol === "") {
    setWatchlistStore("error", "Symbol is required");
    return Promise.resolve(false);
  }
  const key = symbolKey({ symbol: cleanSymbol, market });
  if (watchlistStore.items.some((item) => symbolKey(item) === key)) {
    setWatchlistStore("error", `${cleanSymbol} already in watchlist`);
    return Promise.resolve(false);
  }
  const item: WatchlistItem = {
    id: options?.id ?? newItemId(),
    symbol: cleanSymbol,
    market,
    alerts: [],
  };
  return commitMutation([...draftItems(), item]);
}

/**
 * Append several symbols in one optimistic apply + one queued PUT.
 * Already-present (and intra-batch duplicate) symbols are skipped, not
 * errors. A batch that would exceed the item cap is refused whole — no
 * PUT, `error` set — mirroring the panel's at-cap refusal instead of
 * silently truncating the user's selection.
 */
export async function bulkAdd(items: BulkAddItemInput[]): Promise<BulkAddResult> {
  const existing = draftItems();
  const known = new Set(existing.map((item) => symbolKey(item)));
  const fresh: WatchlistItem[] = [];
  let skipped = 0;
  for (const input of items) {
    const cleanSymbol = input.symbol.trim().toUpperCase();
    const key = cleanSymbol ? symbolKey({ symbol: cleanSymbol, market: input.market }) : null;
    if (!key || known.has(key)) {
      skipped += 1;
      continue;
    }
    known.add(key);
    fresh.push({
      id: newItemId(),
      symbol: cleanSymbol,
      market: input.market,
      alerts: (input.alerts ?? []).map(
        (draft) =>
          ({
            id: draft.id ?? newRuleId(),
            kind: draft.kind,
            enabled: draft.enabled ?? true,
            cooldown_sec: draft.cooldown_sec ?? null,
            severity_floor: draft.severity_floor ?? null,
            telegram: draft.telegram ?? false,
            params: { ...draft.params },
          }) as unknown as WatchlistAlert,
      ),
    });
  }
  if (fresh.length === 0) return { added: 0, skipped, saved: true, error: null };
  if (existing.length + fresh.length > WATCHLIST_MAX_ITEMS) {
    const error = `Adding ${fresh.length} symbols would exceed the ${WATCHLIST_MAX_ITEMS} symbol limit`;
    setWatchlistStore("error", error);
    return { added: 0, skipped, saved: false, error };
  }
  const saved = await commitMutation([...existing, ...fresh]);
  if (!saved) return { added: 0, skipped, saved: false, error: watchlistStore.error };
  return { added: fresh.length, skipped, saved: true, error: null };
}

export function removeSymbol(id: string): Promise<boolean> {
  const items = draftItems();
  const index = items.findIndex((item) => item.id === id);
  if (index < 0) return Promise.resolve(false);
  items.splice(index, 1);
  return commitMutation(items);
}

/**
 * Remove several items in one optimistic apply + one queued PUT (same
 * rollback semantics as `removeRules`). An empty list is a no-op resolving
 * `true` without a PUT; no matching ids resolve `false`.
 */
export function removeItems(ids: string[]): Promise<boolean> {
  if (ids.length === 0) return Promise.resolve(true);
  const items = draftItems();
  const remove = new Set(ids);
  const next = items.filter((item) => !remove.has(item.id));
  if (next.length === items.length) return Promise.resolve(false);
  return commitMutation(next);
}

interface MutationOutcome {
  applied: boolean;
  saved: Promise<boolean>;
}

function addRuleOutcome(itemId: string, ruleDraft: WatchlistRuleDraft): MutationOutcome {
  const items = draftItems();
  const item = items.find((candidate) => candidate.id === itemId);
  if (item === undefined) return { applied: false, saved: Promise.resolve(false) };
  const rule = {
    id: ruleDraft.id ?? newRuleId(),
    kind: ruleDraft.kind,
    enabled: ruleDraft.enabled ?? true,
    cooldown_sec: ruleDraft.cooldown_sec ?? null,
    severity_floor: ruleDraft.severity_floor ?? null,
    telegram: ruleDraft.telegram ?? false,
    params: { ...ruleDraft.params },
  } as unknown as WatchlistAlert;
  item.alerts = [...(item.alerts ?? []), rule];
  return { applied: true, saved: commitMutation(items) };
}

export function addRule(itemId: string, ruleDraft: WatchlistRuleDraft): Promise<boolean> {
  return addRuleOutcome(itemId, ruleDraft).saved;
}

// commitMutation applies synchronously, so `applied` is already settled here.
export function addRuleOptimistic(
  itemId: string,
  ruleDraft: WatchlistRuleDraft,
): Promise<boolean> {
  return Promise.resolve(addRuleOutcome(itemId, ruleDraft).applied);
}

function updateRuleOutcome(
  itemId: string,
  rule: WatchlistRuleRef,
  patch: WatchlistRulePatch,
): MutationOutcome {
  const items = draftItems();
  const item = items.find((candidate) => candidate.id === itemId);
  if (item === undefined) return { applied: false, saved: Promise.resolve(false) };
  const ruleId = ruleIdOf(rule);
  const index = item.alerts.findIndex((candidate) => candidate.id === ruleId);
  if (index < 0) return { applied: false, saved: Promise.resolve(false) };
  const current = item.alerts[index];
  const updated = {
    ...current,
    ...patch,
    id: current.id,
    params: { ...(current.params as Record<string, unknown>), ...patch.params },
  } as unknown as WatchlistAlert;
  item.alerts[index] = updated;
  return { applied: true, saved: commitMutation(items) };
}

export function updateRule(
  itemId: string,
  rule: WatchlistRuleRef,
  patch: WatchlistRulePatch,
): Promise<boolean> {
  return updateRuleOutcome(itemId, rule, patch).saved;
}

export function updateRuleOptimistic(
  itemId: string,
  rule: WatchlistRuleRef,
  patch: WatchlistRulePatch,
): Promise<boolean> {
  return Promise.resolve(updateRuleOutcome(itemId, rule, patch).applied);
}

/** Removing the last rule keeps the symbol item with `alerts: []` (schema-legal). */
export function removeRule(itemId: string, rule: WatchlistRuleRef): Promise<boolean> {
  const items = draftItems();
  const item = items.find((candidate) => candidate.id === itemId);
  if (item === undefined) return Promise.resolve(false);
  const ruleId = ruleIdOf(rule);
  const alerts = (item.alerts ?? []).filter((candidate) => candidate.id !== ruleId);
  if (alerts.length === item.alerts.length) return Promise.resolve(false);
  item.alerts = alerts;
  return commitMutation(items);
}

/**
 * Remove several rules in one optimistic apply + one queued PUT (same
 * rollback semantics as `removeRule`). An empty list is a no-op resolving
 * `true` without a PUT; unknown item / no matching ids resolve `false`.
 */
export function removeRules(itemId: string, ruleIds: string[]): Promise<boolean> {
  if (ruleIds.length === 0) return Promise.resolve(true);
  const items = draftItems();
  const item = items.find((candidate) => candidate.id === itemId);
  if (item === undefined) return Promise.resolve(false);
  const ids = new Set(ruleIds);
  const alerts = (item.alerts ?? []).filter((candidate) => !ids.has(candidate.id));
  if (alerts.length === item.alerts.length) return Promise.resolve(false);
  item.alerts = alerts;
  return commitMutation(items);
}

/** Flip a rule's `enabled`, or set it explicitly when `enabled` is given. */
export function toggleRuleEnabled(
  itemId: string,
  rule: WatchlistRuleRef,
  enabled?: boolean,
): Promise<boolean> {
  const items = draftItems();
  const item = items.find((candidate) => candidate.id === itemId);
  if (item === undefined) return Promise.resolve(false);
  const ruleId = ruleIdOf(rule);
  const target = item.alerts.find((candidate) => candidate.id === ruleId);
  if (target === undefined) return Promise.resolve(false);
  const nextEnabled = enabled ?? !target.enabled;
  if (nextEnabled === target.enabled) return Promise.resolve(false);
  target.enabled = nextEnabled;
  return commitMutation(items);
}

/**
 * Discard the local draft and reload from the server: a fresh GET wins, and
 * when that GET fails the conflict's already-refetched server copy is
 * adopted instead (with `error` set). Resolves `true` whenever a conflict
 * was cleared, `false` when there was none (or after a reset).
 */
export async function resolveConflictReload(): Promise<boolean> {
  const conflict = watchlistStore.conflict;
  if (conflict === null) return false;
  const gen = generation;
  setWatchlistStore("loading", true);
  try {
    const response = await fetchWatchlistApi();
    if (gen !== generation) return false;
    adoptItems(responseItems(response, conflict.serverItems));
    setWatchlistStore("lastRevision", response?.revision ?? conflict.serverRevision);
    setWatchlistStore("conflict", null);
    setWatchlistStore("error", null);
    return true;
  } catch (error) {
    if (gen !== generation) return false;
    adoptItems(conflict.serverItems);
    setWatchlistStore("lastRevision", conflict.serverRevision);
    setWatchlistStore("conflict", null);
    if (!isAbortError(error)) {
      setWatchlistStore("error", errorMessage(error, FALLBACK_LOAD_ERROR));
    }
    return true;
  } finally {
    if (gen === generation) setWatchlistStore("loading", false);
  }
}

const HANDLE: WatchlistStoreHandle = {
  store: watchlistStore,
  load: loadWatchlist,
  addSymbol,
  removeSymbol,
  removeItems,
  bulkAdd,
  addRule,
  addRuleOptimistic,
  updateRule,
  updateRuleOptimistic,
  removeRule,
  removeRules,
  toggleRuleEnabled,
  resolveConflictReload,
};

/**
 * Consumer entry point (notifierStore handle idiom). No lifecycle to
 * refcount here — the store has no transport or polling of its own
 * (FRONTEND.md §3.2: load-on-open is the panel's call), so every caller
 * shares the one handle.
 */
export function useWatchlistStore(): WatchlistStoreHandle {
  return HANDLE;
}

/** Test-only teardown, matching the store's `__resetX` convention. */
export function __resetWatchlistStore(): void {
  generation += 1;
  loadController?.abort();
  loadController = null;
  loadInFlight = null;
  const discarded = saveQueue.splice(0, saveQueue.length);
  for (const job of discarded) job.resolve(false);
  resetWatchlistApiCache();
  setWatchlistStore(createInitialState());
}
