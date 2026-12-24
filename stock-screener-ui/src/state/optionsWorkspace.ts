import { createStore, reconcile, unwrap } from "solid-js/store";
import {
  createDefaultOptionsWorkspaceState,
  type OptionLeg,
  type OptionsChart,
  type OptionsSelection,
  type OptionsView,
  type OptionsWhatIf,
  type OptionsWorkspaceState,
  type OptionsWorkspaceStore,
} from "../types/optionsWorkspace";
import {
  decodeOptionsWorkspace,
  encodeOptionsWorkspace,
  normalizeOptionsWorkspaceState,
  readOptionsWorkspaceParamFromLocation,
} from "../utils/optionsWorkspaceUrl";
import {
  clearSavedOptionsWorkspace,
  loadInitialOptionsWorkspace,
  markOptionsWorkspaceMigrated,
  saveOptionsWorkspace,
} from "./optionsWorkspaceMigration";
import { onSessionReset } from "./session";

export interface CreateOptionsWorkspaceOptions {
  /** Seed state; defaults to saved workspace, then one-time legacy migration. */
  initialState?: OptionsWorkspaceState;
  /** Encoded `?s=` payload. `undefined` reads `location.search`; `null` skips it. */
  urlEncoded?: string | null;
  persist?: boolean;
}

/** Trailing localStorage persistence delay; in-memory state updates immediately. */
export const WORKSPACE_PERSIST_DEBOUNCE_MS = 300;

let idSeq = 0;

function nextLegId(used: Set<string>): string {
  let id: string;
  do {
    id = `leg-${++idSeq}`;
  } while (used.has(id));
  used.add(id);
  return id;
}

export function createOptionsWorkspace(options: CreateOptionsWorkspaceOptions = {}): OptionsWorkspaceStore {
  const initial = normalizeOptionsWorkspaceState(options.initialState ?? loadInitialOptionsWorkspace());
  const [state, setState] = createStore<OptionsWorkspaceState>(initial);

  let persistTimer: ReturnType<typeof setTimeout> | null = null;

  function schedulePersist(): void {
    if (options.persist === false) return;
    if (persistTimer !== null) clearTimeout(persistTimer);
    persistTimer = setTimeout(() => {
      persistTimer = null;
      saveOptionsWorkspace(unwrap(state));
    }, WORKSPACE_PERSIST_DEBOUNCE_MS);
  }

  function cancelPersist(): void {
    if (persistTimer !== null) {
      clearTimeout(persistTimer);
      persistTimer = null;
    }
  }

  function commit(next: OptionsWorkspaceState): void {
    setState(reconcile(normalizeOptionsWorkspaceState(next)));
    schedulePersist();
  }

  function mutate(update: (current: OptionsWorkspaceState) => OptionsWorkspaceState): void {
    commit(update(unwrap(state)));
  }

  function hydrate(encoded: string | null): boolean {
    const decoded = decodeOptionsWorkspace(encoded);
    if (!decoded) return false;
    setState(reconcile(decoded));
    markOptionsWorkspaceMigrated();
    schedulePersist();
    return true;
  }

  function setUnderlying(symbol: string): void {
    const underlying = symbol.toUpperCase();
    // Same underlying is a no-op: legs belong to it and stay untouched.
    if (underlying === unwrap(state).strategy.underlying) return;
    // A different underlying starts a clean structure (the applyPreset reset
    // outcome) instead of retagging strikes from the previous underlying.
    const defaultName = createDefaultOptionsWorkspaceState().strategy.name;
    mutate((current) => ({
      ...current,
      strategy: {
        ...current.strategy,
        name: defaultName,
        presetId: defaultName,
        underlying,
        legs: [],
      },
      selection: {},
    }));
  }

  function setExpiry(expiry: string): void {
    mutate((current) => ({
      ...current,
      strategy: {
        ...current.strategy,
        legs: current.strategy.legs.map((leg) => ({ ...leg, expiry })),
      },
    }));
  }

  function setView(view: OptionsView): void {
    mutate((current) => ({ ...current, view }));
  }

  function setChart(chart: OptionsChart): void {
    mutate((current) => ({ ...current, chart }));
  }

  function setWhatIf(patch: Partial<OptionsWhatIf>): void {
    mutate((current) => ({ ...current, whatIf: { ...current.whatIf, ...patch } }));
  }

  function setSelection(patch: Partial<OptionsSelection>): void {
    mutate((current) => ({ ...current, selection: { ...current.selection, ...patch } }));
  }

  function addLeg(leg: Omit<OptionLeg, "id">): void {
    mutate((current) => {
      const used = new Set(current.strategy.legs.map((existing) => existing.id));
      const nextLeg: OptionLeg = { ...leg, id: nextLegId(used) };
      return {
        ...current,
        strategy: { ...current.strategy, legs: [...current.strategy.legs, nextLeg] },
      };
    });
  }

  function updateLeg(id: string, patch: Partial<Omit<OptionLeg, "id">>): void {
    mutate((current) => ({
      ...current,
      strategy: {
        ...current.strategy,
        legs: current.strategy.legs.map((leg) => (leg.id === id ? { ...leg, ...patch, id: leg.id } : leg)),
      },
    }));
  }

  function removeLeg(id: string): void {
    mutate((current) => ({
      ...current,
      strategy: { ...current.strategy, legs: current.strategy.legs.filter((leg) => leg.id !== id) },
      selection: current.selection.legId === id ? {} : current.selection,
    }));
  }

  function applyPreset(input: { name: string; legs: Array<Omit<OptionLeg, "id">> }): void {
    mutate((current) => {
      const used = new Set<string>();
      const legs = input.legs.map((leg) => ({ ...leg, id: nextLegId(used) }));
      return {
        ...current,
        strategy: {
          ...current.strategy,
          name: input.name,
          presetId: input.name,
          legs,
        },
        selection: {},
      };
    });
  }

  function serialize(): string {
    return encodeOptionsWorkspace(unwrap(state));
  }

  function clear(): void {
    cancelPersist();
    setState(reconcile(createDefaultOptionsWorkspaceState()));
    clearSavedOptionsWorkspace();
  }

  const url = options.urlEncoded === undefined ? readOptionsWorkspaceParamFromLocation() : options.urlEncoded;
  if (url) hydrate(url);

  return {
    state: () => state,
    setUnderlying,
    setExpiry,
    setView,
    setChart,
    setWhatIf,
    setSelection,
    addLeg,
    updateLeg,
    removeLeg,
    applyPreset,
    serialize,
    hydrate,
    clear,
  };
}

/** One workspace per app; panels project this store instead of owning leg state. */
export const optionsWorkspace = createOptionsWorkspace();

// The workspace is a per-user draft: a logout must not leave the previous
// account's legs (or its persisted copy) for the next login.
onSessionReset(() => optionsWorkspace.clear());

export type { OptionsWorkspaceStore };
