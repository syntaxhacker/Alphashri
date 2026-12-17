// @vitest-environment happy-dom
import { compressToEncodedURIComponent } from "lz-string";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createDefaultOptionsWorkspaceState, type OptionsWorkspaceState } from "../types/optionsWorkspace";
import { decodeOptionsWorkspace, encodeOptionsWorkspace } from "../utils/optionsWorkspaceUrl";
import { saveOptionsWorkspace, WORKSPACE_STORAGE_KEY } from "./optionsWorkspaceMigration";
import {
  createOptionsWorkspace,
  WORKSPACE_PERSIST_DEBOUNCE_MS,
  type CreateOptionsWorkspaceOptions,
} from "./optionsWorkspace";

function leg(side: "buy" | "sell" = "buy", strike = 24000) {
  return {
    symbol: "NIFTY",
    expiry: "2026-12-24",
    strike,
    right: "C" as const,
    side,
    qty: 1,
    multiplier: 75,
  };
}

function newStore(overrides: CreateOptionsWorkspaceOptions = {}) {
  return createOptionsWorkspace({ urlEncoded: null, persist: false, ...overrides });
}

function urlState(): OptionsWorkspaceState {
  return {
    ...createDefaultOptionsWorkspaceState(),
    strategy: {
      id: "from-url",
      name: "URL Strategy",
      underlying: "BANKNIFTY",
      legs: [{ ...leg("sell", 50000), id: "url-leg" }],
    },
    view: "analytics",
    chart: "table",
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
});

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("createOptionsWorkspace", () => {
  it("starts from the default workspace when nothing is saved", () => {
    expect(newStore().state()).toEqual(createDefaultOptionsWorkspaceState());
  });

  it("adds legs with stable unique ids and positive quantity", () => {
    const store = newStore();
    store.addLeg(leg());
    store.addLeg(leg("sell", 24100));
    const legs = store.state().strategy.legs;
    expect(legs).toHaveLength(2);
    expect(legs[0].id).toBeTruthy();
    expect(new Set(legs.map((item) => item.id)).size).toBe(2);
    const originalId = legs[0].id;
    store.setWhatIf({ dteDays: 5 });
    expect(store.state().strategy.legs[0].id).toBe(originalId);
    store.addLeg({ ...leg(), qty: -3 });
    expect(store.state().strategy.legs[2].qty).toBe(1);
  });

  it("updates only the targeted leg and never changes its id", () => {
    const store = newStore();
    store.addLeg(leg());
    store.addLeg(leg("sell", 24100));
    const id = store.state().strategy.legs[1].id;
    store.updateLeg(id, { qty: 4, strike: 24200, id: "hijacked" } as never);
    const updated = store.state().strategy.legs[1];
    expect(updated.id).toBe(id);
    expect(updated.qty).toBe(4);
    expect(updated.strike).toBe(24200);
    expect(store.state().strategy.legs[0].qty).toBe(1);
    store.updateLeg("missing", { qty: 9 });
    expect(store.state().strategy.legs.every((item) => item.qty !== 9)).toBe(true);
  });

  it("removes a leg and clears a selection that points at it", () => {
    const store = newStore();
    store.addLeg(leg());
    const id = store.state().strategy.legs[0].id;
    store.setWhatIf({ spot: 24000 });
    store.hydrate(
      encodeOptionsWorkspace({
        ...store.state(),
        selection: { legId: id, strike: 24000 },
      }),
    );
    expect(store.state().selection.legId).toBe(id);
    store.removeLeg(id);
    expect(store.state().strategy.legs).toHaveLength(0);
    expect(store.state().selection).toEqual({});
  });

  it("applies a preset with fresh, unique ids and clamped quantities", () => {
    const store = newStore();
    store.addLeg(leg());
    store.applyPreset({
      name: "Bull Call Spread",
      legs: [leg(), leg("sell", 24200), { ...leg(), qty: 0 }],
    });
    const state = store.state();
    expect(state.strategy.name).toBe("Bull Call Spread");
    expect(state.strategy.presetId).toBe("Bull Call Spread");
    const ids = state.strategy.legs.map((item) => item.id);
    expect(new Set(ids).size).toBe(3);
    expect(ids).not.toContain("leg-1");
    expect(state.strategy.legs.every((item) => item.qty > 0)).toBe(true);
    expect(state.selection).toEqual({});
  });

  it("propagates expiry changes to every leg", () => {
    const store = newStore();
    store.addLeg(leg());
    store.addLeg(leg("sell"));
    store.setExpiry("2026-11-26");
    const state = store.state();
    expect(state.strategy.legs.every((item) => item.symbol === "NIFTY" && item.expiry === "2026-11-26")).toBe(true);
  });

  it("changing underlying clears legs and resets name/selection instead of retagging strikes", () => {
    const store = newStore();
    store.addLeg(leg());
    store.addLeg(leg("sell", 24100));
    const id = store.state().strategy.legs[0].id;
    store.setSelection({ legId: id, strike: 24000 });

    store.setUnderlying("banknifty");

    const state = store.state();
    const defaultName = createDefaultOptionsWorkspaceState().strategy.name;
    expect(state.strategy.underlying).toBe("BANKNIFTY");
    expect(state.strategy.legs).toEqual([]);
    expect(state.strategy.name).toBe(defaultName);
    expect(state.strategy.presetId).toBe(defaultName);
    expect(state.selection).toEqual({});
  });

  it("setting the same underlying preserves legs (no-op switch)", () => {
    const store = newStore();
    store.addLeg(leg());
    const before = store.state().strategy.legs;

    store.setUnderlying("nifty");

    expect(store.state().strategy.underlying).toBe("NIFTY");
    expect(store.state().strategy.legs).toEqual(before);
  });

  it("hydration applies encoded legs atomically, so switch-clearing never drops them", () => {
    const encodedState = createDefaultOptionsWorkspaceState();
    encodedState.strategy.underlying = "BANKNIFTY";
    encodedState.strategy.name = "Encoded Strategy";
    encodedState.strategy.legs = [{ ...leg("sell", 50000), id: "encoded-leg", symbol: "BANKNIFTY" }];
    const store = newStore({ urlEncoded: encodeOptionsWorkspace(encodedState) });

    expect(store.state().strategy.underlying).toBe("BANKNIFTY");
    expect(store.state().strategy.name).toBe("Encoded Strategy");
    expect(store.state().strategy.legs).toHaveLength(1);
    expect(store.state().strategy.legs[0].symbol).toBe("BANKNIFTY");

    // A same-symbol setUnderlying after hydration still keeps them.
    store.setUnderlying("BANKNIFTY");
    expect(store.state().strategy.legs).toHaveLength(1);
  });

  it("sets view, chart and what-if patch without dropping sibling fields", () => {
    const store = newStore();
    store.setView("positions");
    store.setChart("heatmap");
    store.setWhatIf({ ivPct: 22, spot: 24100 });
    expect(store.state().view).toBe("positions");
    expect(store.state().chart).toBe("heatmap");
    expect(store.state().whatIf).toEqual({ dteDays: 30, ivPct: 22, rangePct: 10, spot: 24100 });
  });

  it("sets, merges and clears selection fields", () => {
    const store = newStore();
    store.addLeg(leg());
    const id = store.state().strategy.legs[0].id;
    store.setSelection({ strike: 24000 });
    expect(store.state().selection).toEqual({ strike: 24000 });
    store.setSelection({ legId: id });
    expect(store.state().selection).toEqual({ legId: id, strike: 24000 });
    store.setSelection({ legId: undefined });
    expect(store.state().selection).toEqual({ strike: 24000 });
    store.setSelection({ strike: undefined });
    expect(store.state().selection).toEqual({});
  });

  it("persists and URL-encodes selection, and clears it when its leg is removed", () => {
    const store = createOptionsWorkspace({ urlEncoded: null });
    store.addLeg(leg());
    const id = store.state().strategy.legs[0].id;
    store.setSelection({ legId: id, strike: 24000 });
    // In-memory/serialized state is immediate, localStorage is trailing.
    expect(decodeOptionsWorkspace(store.serialize())?.selection).toEqual({ legId: id, strike: 24000 });
    expect(localStorage.getItem(WORKSPACE_STORAGE_KEY)).toBeNull();
    vi.advanceTimersByTime(WORKSPACE_PERSIST_DEBOUNCE_MS);
    expect(decodeOptionsWorkspace(localStorage.getItem(WORKSPACE_STORAGE_KEY))?.selection).toEqual({
      legId: id,
      strike: 24000,
    });
    store.removeLeg(id);
    expect(store.state().selection).toEqual({});
    expect(decodeOptionsWorkspace(store.serialize())?.selection).toEqual({});
    vi.advanceTimersByTime(WORKSPACE_PERSIST_DEBOUNCE_MS);
    expect(decodeOptionsWorkspace(localStorage.getItem(WORKSPACE_STORAGE_KEY))?.selection).toEqual({});
  });

  it("serializes and hydrates a workspace round-trip", () => {
    const store = newStore();
    store.addLeg(leg());
    store.setView("replay");
    store.setChart("table");
    store.setWhatIf({ ivPct: 19 });
    const encoded = store.serialize();
    const other = newStore();
    expect(other.hydrate(encoded)).toBe(true);
    expect(other.state()).toEqual(store.state());
    expect(decodeOptionsWorkspace(encoded)?.strategy.legs).toHaveLength(1);
  });

  it("ignores invalid payloads and leaves state unchanged", () => {
    const store = newStore();
    store.addLeg(leg());
    const before = store.state();
    expect(store.hydrate(null)).toBe(false);
    expect(store.hydrate("")).toBe(false);
    expect(store.hydrate("garbage")).toBe(false);
    expect(store.state()).toEqual(before);
  });

  it("gives URL state precedence over saved state", () => {
    const saved = createDefaultOptionsWorkspaceState();
    saved.strategy.name = "Saved Strategy";
    const encoded = encodeOptionsWorkspace(urlState());
    const store = newStore({ initialState: saved, urlEncoded: encoded });
    expect(store.state().strategy.name).toBe("URL Strategy");
    expect(store.state().view).toBe("analytics");
    expect(store.state().chart).toBe("table");
  });

  it("reads ?s= from location.search ahead of saved workspace", () => {
    const saved = createDefaultOptionsWorkspaceState();
    saved.strategy.name = "Saved Strategy";
    saveOptionsWorkspace(saved);
    const encoded = encodeOptionsWorkspace(urlState());
    vi.stubGlobal("window", { location: { search: `?s=${encoded}` } });
    expect(createOptionsWorkspace().state().strategy.name).toBe("URL Strategy");

    saveOptionsWorkspace(saved);
    vi.stubGlobal("window", { location: { search: "?s=broken" } });
    expect(createOptionsWorkspace().state().strategy.name).toBe("Saved Strategy");
  });

  it("dedupes ids brought in by a hydrated payload", () => {
    const payload = {
      v: 1,
      s: {
        i: "strategy-1",
        n: "Duplicates",
        y: "NIFTY",
        l: [
          { i: "same", y: "NIFTY", e: "2026-12-24", k: 24000, r: "C", d: "buy", q: 1, m: 75 },
          { i: "same", y: "NIFTY", e: "2026-12-24", k: 24100, r: "P", d: "sell", q: 1, m: 75 },
        ],
      },
      vw: "build",
      c: "payoff",
      w: { d: 30, i: 15, r: 10 },
      x: {},
    };
    const store = newStore();
    expect(store.hydrate(compressToEncodedURIComponent(JSON.stringify(payload)))).toBe(true);
    const ids = store.state().strategy.legs.map((item) => item.id);
    expect(ids[0]).toBe("same");
    expect(ids[1]).toBe("same-2");
  });

  it("persists mutations when persistence is enabled and clears on demand", () => {
    const store = createOptionsWorkspace({ urlEncoded: null });
    store.addLeg(leg());
    expect(localStorage.getItem(WORKSPACE_STORAGE_KEY)).toBeNull();
    vi.advanceTimersByTime(WORKSPACE_PERSIST_DEBOUNCE_MS);
    const raw = localStorage.getItem(WORKSPACE_STORAGE_KEY);
    expect(raw).not.toBeNull();
    expect(decodeOptionsWorkspace(raw)?.strategy.legs).toHaveLength(1);
    store.clear();
    expect(localStorage.getItem(WORKSPACE_STORAGE_KEY)).toBeNull();
    // Cancelling clear's pending write must not let a queued save resurrect it.
    vi.advanceTimersByTime(WORKSPACE_PERSIST_DEBOUNCE_MS * 2);
    expect(localStorage.getItem(WORKSPACE_STORAGE_KEY)).toBeNull();
    expect(store.state()).toEqual(createDefaultOptionsWorkspaceState());
  });

  it("trailing-debounces rapid mutations into one localStorage write", () => {
    const store = createOptionsWorkspace({ urlEncoded: null });
    const setItem = vi.spyOn(localStorage, "setItem");
    const workspaceWrites = () =>
      setItem.mock.calls.filter(([key]) => key === WORKSPACE_STORAGE_KEY);
    store.setWhatIf({ ivPct: 20 });
    vi.advanceTimersByTime(100);
    store.setWhatIf({ ivPct: 21 });
    vi.advanceTimersByTime(100);
    store.setWhatIf({ ivPct: 22 });
    expect(workspaceWrites()).toHaveLength(0);
    vi.advanceTimersByTime(WORKSPACE_PERSIST_DEBOUNCE_MS - 1);
    expect(workspaceWrites()).toHaveLength(0);
    vi.advanceTimersByTime(1);
    expect(workspaceWrites()).toHaveLength(1);
    expect(decodeOptionsWorkspace(localStorage.getItem(WORKSPACE_STORAGE_KEY))?.whatIf.ivPct).toBe(22);
  });

  it("does not require window or localStorage", () => {
    vi.stubGlobal("window", undefined);
    vi.stubGlobal("localStorage", undefined);
    const store = createOptionsWorkspace();
    expect(() => store.addLeg(leg())).not.toThrow();
    expect(store.state().strategy.legs).toHaveLength(1);
    expect(store.hydrate(encodeOptionsWorkspace(urlState()))).toBe(true);
    expect(store.state().strategy.underlying).toBe("BANKNIFTY");
    expect(decodeOptionsWorkspace(store.serialize())).not.toBeNull();
  });
});
