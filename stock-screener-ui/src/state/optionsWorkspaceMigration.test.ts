// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createDefaultOptionsWorkspaceState } from "../types/optionsWorkspace";
import { decodeOptionsWorkspace, encodeOptionsWorkspace } from "../utils/optionsWorkspaceUrl";
import {
  clearSavedOptionsWorkspace,
  isOptionsWorkspaceMigrated,
  LEGACY_STORAGE_KEYS,
  loadInitialOptionsWorkspace,
  loadSavedOptionsWorkspace,
  MIGRATION_MARKER_KEY,
  migrateLegacyWorkspace,
  saveOptionsWorkspace,
  WORKSPACE_STORAGE_KEY,
} from "./optionsWorkspaceMigration";

const dockLeg = {
  key: "2026-12-24|CE|24000",
  side: "buy",
  type: "CE",
  strike: 24000,
  premium: 120.5,
  lots: 2,
  lotSize: 75,
  expiry: "2026-12-24",
};

const builderLeg = {
  legId: "sim-leg-1",
  action: "BUY",
  optionType: "PE",
  strike: 23500,
  qty: 3,
  entry: 88,
};

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("optionsWorkspaceMigration", () => {
  it("maps legacy dock legs and keeps the old keys", () => {
    localStorage.setItem(LEGACY_STORAGE_KEYS.dockLegsIndex, JSON.stringify(["nifty"]));
    localStorage.setItem(LEGACY_STORAGE_KEYS.dockLegsPrefix + "NIFTY", JSON.stringify([dockLeg]));

    const migrated = migrateLegacyWorkspace();
    expect(migrated).not.toBeNull();
    const strategy = (migrated as NonNullable<typeof migrated>).strategy;
    expect(strategy.underlying).toBe("NIFTY");
    expect(strategy.legs).toHaveLength(1);
    expect(strategy.legs[0]).toMatchObject({
      id: dockLeg.key,
      symbol: "NIFTY",
      expiry: "2026-12-24",
      strike: 24000,
      right: "C",
      side: "buy",
      qty: 2,
      entryPrice: 120.5,
      multiplier: 75,
    });
    expect(localStorage.getItem(LEGACY_STORAGE_KEYS.dockLegsPrefix + "NIFTY")).not.toBeNull();
    expect(localStorage.getItem(MIGRATION_MARKER_KEY)).toBe("1");
    expect(isOptionsWorkspaceMigrated()).toBe(true);
    expect(migrateLegacyWorkspace()).toBeNull();
  });

  it("dedupes legacy ids", () => {
    localStorage.setItem(
      LEGACY_STORAGE_KEYS.dockLegsPrefix + "NIFTY",
      JSON.stringify([dockLeg, { ...dockLeg, strike: 24100, key: dockLeg.key }]),
    );
    const migrated = migrateLegacyWorkspace();
    const ids = (migrated as NonNullable<typeof migrated>).strategy.legs.map((leg) => leg.id);
    expect(ids).toEqual([dockLeg.key, `${dockLeg.key}-2`]);
  });

  it("maps a saved simulator strategy", () => {
    localStorage.setItem(
      LEGACY_STORAGE_KEYS.simulator,
      JSON.stringify([
        {
          id: "sim-1",
          name: "Simulated Put",
          underlying: "BANKNIFTY",
          expiry: "2026-12-17",
          legs: [builderLeg],
          createdAt: "2026-11-01T00:00:00.000Z",
        },
      ]),
    );
    const migrated = migrateLegacyWorkspace();
    const strategy = (migrated as NonNullable<typeof migrated>).strategy;
    expect(strategy.name).toBe("Simulated Put");
    expect(strategy.presetId).toBe("sim-1");
    expect(strategy.underlying).toBe("BANKNIFTY");
    expect(strategy.legs[0]).toMatchObject({
      id: "sim-leg-1",
      symbol: "BANKNIFTY",
      expiry: "2026-12-17",
      strike: 23500,
      right: "P",
      side: "buy",
      qty: 3,
      entryPrice: 88,
      multiplier: 1,
    });
  });

  it("maps premium paper setups", () => {
    localStorage.setItem(
      LEGACY_STORAGE_KEYS.premiumSetups,
      JSON.stringify([
        {
          id: "setup-1",
          templateId: "bull-call-spread",
          name: "My Spread",
          underlying: "NIFTY",
          legs: [
            { ...builderLeg, legId: "setup-leg-1", optionType: "CE", action: "BUY" },
            { ...builderLeg, legId: "setup-leg-2", strike: 24200, action: "SELL" },
          ],
          createdAt: "2026-11-01T00:00:00.000Z",
          closedAt: null,
        },
      ]),
    );
    const strategy = (migrateLegacyWorkspace() as NonNullable<ReturnType<typeof migrateLegacyWorkspace>>).strategy;
    expect(strategy.name).toBe("My Spread");
    expect(strategy.presetId).toBe("bull-call-spread");
    expect(strategy.legs.map((leg) => [leg.right, leg.side])).toEqual([
      ["C", "buy"],
      ["P", "sell"],
    ]);
  });

  it("falls back to premium paper trades", () => {
    localStorage.setItem(
      LEGACY_STORAGE_KEYS.premiumTrades,
      JSON.stringify([
        {
          id: "trade-1",
          date: "2026-11-26",
          underlying: "NIFTY",
          side: "CE",
          strike: 24000,
          qty: 1,
          entry: 100,
          exit: null,
          note: "",
          conviction: "MEDIUM",
          plan: "",
          review: "",
        },
      ]),
    );
    const strategy = (migrateLegacyWorkspace() as NonNullable<ReturnType<typeof migrateLegacyWorkspace>>).strategy;
    expect(strategy.name).toBe("Paper Trades");
    expect(strategy.legs[0]).toMatchObject({
      id: "trade-1",
      right: "C",
      side: "buy",
      qty: 1,
      entryPrice: 100,
      multiplier: 1,
    });
  });

  it("prefers a saved workspace over legacy storage", () => {
    const saved = createDefaultOptionsWorkspaceState();
    saved.strategy.name = "Current Workspace";
    saveOptionsWorkspace(saved);
    localStorage.setItem(LEGACY_STORAGE_KEYS.dockLegsPrefix + "NIFTY", JSON.stringify([dockLeg]));

    const initial = loadInitialOptionsWorkspace();
    expect(initial.strategy.name).toBe("Current Workspace");
    expect(initial.strategy.legs).toHaveLength(0);
    expect(localStorage.getItem(LEGACY_STORAGE_KEYS.dockLegsPrefix + "NIFTY")).not.toBeNull();
    expect(isOptionsWorkspaceMigrated()).toBe(true);
    expect(loadSavedOptionsWorkspace()?.strategy.name).toBe("Current Workspace");
    clearSavedOptionsWorkspace();
    expect(localStorage.getItem(WORKSPACE_STORAGE_KEY)).toBeNull();
  });

  it("round-trips the saved workspace through the URL codec", () => {
    const state = createDefaultOptionsWorkspaceState();
    state.strategy.legs = [
      { id: "saved-leg", symbol: "NIFTY", expiry: "2026-12-24", strike: 24000, right: "C", side: "buy", qty: 1, multiplier: 75 },
    ];
    saveOptionsWorkspace(state);
    expect(decodeOptionsWorkspace(localStorage.getItem(WORKSPACE_STORAGE_KEY))).toEqual(state);
    expect(encodeOptionsWorkspace(state)).toBe(localStorage.getItem(WORKSPACE_STORAGE_KEY));
  });

  it("survives malformed legacy payloads without throwing", () => {
    for (const key of Object.values(LEGACY_STORAGE_KEYS)) localStorage.setItem(key, "not-json{{{");
    expect(() => migrateLegacyWorkspace()).not.toThrow();
    expect(migrateLegacyWorkspace()).toBeNull();
    expect(isOptionsWorkspaceMigrated()).toBe(true);
    expect(loadInitialOptionsWorkspace()).toEqual(createDefaultOptionsWorkspaceState());
  });

  it("is safe when localStorage is unavailable or throws", () => {
    vi.stubGlobal("localStorage", {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
      removeItem: () => {
        throw new Error("blocked");
      },
      length: 0,
      key: () => null,
    });
    expect(() => migrateLegacyWorkspace()).not.toThrow();
    expect(migrateLegacyWorkspace()).toBeNull();
    expect(() => saveOptionsWorkspace(createDefaultOptionsWorkspaceState())).not.toThrow();
    expect(loadInitialOptionsWorkspace()).toEqual(createDefaultOptionsWorkspaceState());

    vi.stubGlobal("localStorage", undefined);
    expect(() => migrateLegacyWorkspace()).not.toThrow();
    expect(loadSavedOptionsWorkspace()).toBeNull();
  });
});
