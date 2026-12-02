// @vitest-environment node
import { compressToEncodedURIComponent, decompressFromEncodedURIComponent } from "lz-string";
import { describe, expect, it } from "vitest";
import { createDefaultOptionsWorkspaceState, type OptionsWorkspaceState } from "../types/optionsWorkspace";
import {
  decodeOptionsWorkspace,
  encodeOptionsWorkspace,
  normalizeOptionsWorkspaceState,
  readOptionsWorkspaceParam,
  readOptionsWorkspaceParamFromLocation,
  withOptionsWorkspaceParam,
  WORKSPACE_CODEC_VERSION,
  WORKSPACE_URL_PARAM,
} from "./optionsWorkspaceUrl";

function sampleState(): OptionsWorkspaceState {
  return {
    strategy: {
      id: "strategy-1",
      name: "Bull Call Spread",
      underlying: "NIFTY",
      presetId: "bull-call-spread",
      legs: [
        {
          id: "leg-1",
          symbol: "NIFTY",
          expiry: "2026-12-24",
          strike: 24000,
          right: "C",
          side: "buy",
          qty: 2,
          entryPrice: 120.5,
          multiplier: 75,
        },
        {
          id: "leg-2",
          symbol: "NIFTY",
          expiry: "2026-12-24",
          strike: 24200,
          right: "C",
          side: "sell",
          qty: 2,
          multiplier: 75,
        },
      ],
    },
    view: "replay",
    chart: "heatmap",
    whatIf: { dteDays: 7, ivPct: 18.5, rangePct: 4, spot: 24150.25 },
    selection: { legId: "leg-1", strike: 24000 },
  };
}

describe("optionsWorkspaceUrl", () => {
  it("round-trips a full workspace exactly", () => {
    const state = sampleState();
    const encoded = encodeOptionsWorkspace(state);
    expect(decodeOptionsWorkspace(encoded)).toEqual(state);
  });

  it("round-trips an empty/default workspace", () => {
    const state = createDefaultOptionsWorkspaceState();
    expect(decodeOptionsWorkspace(encodeOptionsWorkspace(state))).toEqual(state);
  });

  it("uses compact keys, a version field and lz-string compression", () => {
    const state = sampleState();
    const encoded = encodeOptionsWorkspace(state);
    const payload = JSON.parse(decompressFromEncodedURIComponent(encoded) ?? "null") as Record<string, any>;
    expect(payload.v).toBe(WORKSPACE_CODEC_VERSION);
    expect(payload.s.l[0]).toMatchObject({ i: "leg-1", k: 24000, r: "C", d: "buy", q: 2, m: 75 });
    expect(payload.s.l[0]).not.toHaveProperty("strike");
    expect(payload).not.toHaveProperty("strategy");
    expect(encoded.length).toBeLessThan(JSON.stringify(state).length);
  });

  it("returns null for empty, malformed or undecodable input", () => {
    expect(decodeOptionsWorkspace(null)).toBeNull();
    expect(decodeOptionsWorkspace(undefined)).toBeNull();
    expect(decodeOptionsWorkspace("")).toBeNull();
    expect(decodeOptionsWorkspace("   ")).toBeNull();
    expect(decodeOptionsWorkspace("not-a-compressed-payload")).toBeNull();
    expect(decodeOptionsWorkspace(compressToEncodedURIComponent("{not json"))).toBeNull();
    expect(decodeOptionsWorkspace(compressToEncodedURIComponent("null"))).toBeNull();
    expect(decodeOptionsWorkspace(compressToEncodedURIComponent("[]"))).toBeNull();
  });

  it("rejects an unknown version and invalid enum values safely", () => {
    const payload = JSON.parse(
      decompressFromEncodedURIComponent(encodeOptionsWorkspace(sampleState())) ?? "null",
    ) as Record<string, any>;
    expect(decodeOptionsWorkspace(compressToEncodedURIComponent(JSON.stringify({ ...payload, v: 999 })))).toBeNull();
    expect(decodeOptionsWorkspace(compressToEncodedURIComponent(JSON.stringify({ ...payload, v: "1" })))).toBeNull();
    expect(decodeOptionsWorkspace(compressToEncodedURIComponent(JSON.stringify({ ...payload, vw: "watch" })))).toBeNull();
    expect(decodeOptionsWorkspace(compressToEncodedURIComponent(JSON.stringify({ ...payload, c: "candle" })))).toBeNull();
    expect(decodeOptionsWorkspace(compressToEncodedURIComponent(JSON.stringify({ ...payload, s: { ...payload.s, l: "nope" } })))).toBeNull();
  });

  it("normalizes duplicate ids, non-positive quantities and stale selections", () => {
    const state = sampleState();
    state.strategy.legs[1].id = "leg-1";
    state.strategy.legs[0].qty = 0;
    state.whatIf.dteDays = -5;
    state.selection.legId = "missing-leg";
    const decoded = decodeOptionsWorkspace(encodeOptionsWorkspace(state));
    expect(decoded).not.toBeNull();
    const ids = (decoded as OptionsWorkspaceState).strategy.legs.map((leg) => leg.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect((decoded as OptionsWorkspaceState).strategy.legs[0].qty).toBe(1);
    expect((decoded as OptionsWorkspaceState).whatIf.dteDays).toBe(0);
    expect((decoded as OptionsWorkspaceState).selection.legId).toBeUndefined();
  });

  it("normalizes arbitrary objects without throwing", () => {
    expect(normalizeOptionsWorkspaceState(null)).toEqual(createDefaultOptionsWorkspaceState());
    const normalized = normalizeOptionsWorkspaceState({
      strategy: {
        underlying: "banknifty",
        legs: [
          { id: "a", symbol: "banknifty", strike: 50000, right: "P", side: "sell", qty: -2, multiplier: 0 },
          { id: "a", symbol: "banknifty", strike: 50100, right: "C", side: "buy", qty: 1, multiplier: 1 },
          { id: "bad", strike: 1, right: "X", side: "buy", qty: 1, multiplier: 1 },
        ],
      },
      view: "unknown",
    });
    expect(normalized.strategy.underlying).toBe("BANKNIFTY");
    expect(normalized.strategy.legs).toHaveLength(2);
    expect(normalized.strategy.legs[0].qty).toBe(1);
    expect(normalized.strategy.legs[0].multiplier).toBe(1);
    expect(new Set(normalized.strategy.legs.map((leg) => leg.id)).size).toBe(2);
    expect(normalized.view).toBe("build");
  });

  it("reads and writes the ?s= parameter", () => {
    const encoded = encodeOptionsWorkspace(sampleState());
    expect(readOptionsWorkspaceParam(`?tab=build&${WORKSPACE_URL_PARAM}=${encoded}`)).toBe(encoded);
    expect(readOptionsWorkspaceParam(new URLSearchParams({ [WORKSPACE_URL_PARAM]: encoded }))).toBe(encoded);
    expect(readOptionsWorkspaceParam("?tab=build")).toBeNull();
    expect(readOptionsWorkspaceParam(null)).toBeNull();
    expect(withOptionsWorkspaceParam("?tab=build", encoded)).toContain(`${WORKSPACE_URL_PARAM}=`);
    expect(withOptionsWorkspaceParam("?tab=build", encoded)).toContain("tab=build");
    expect(withOptionsWorkspaceParam(`?tab=build&${WORKSPACE_URL_PARAM}=${encoded}`, null)).toBe("?tab=build");
  });

  it("is SSR-safe when window is absent", () => {
    expect(typeof window).toBe("undefined");
    expect(readOptionsWorkspaceParamFromLocation()).toBeNull();
    const state = decodeOptionsWorkspace(encodeOptionsWorkspace(sampleState()));
    expect(state?.strategy.underlying).toBe("NIFTY");
  });
});
