import { describe, expect, it } from "vitest";
import { CATALYST_RADAR_PANEL } from "./panels/catalystRadar";
import { getPanelSpec, WINDOW_PANEL_TYPES, WINDOW_PANELS } from "./panelRegistry";

describe("window panel registry", () => {
  it("(a) resolves the catalyst radar to the shipped panel spec", () => {
    expect(getPanelSpec("catalyst.radar")).toBe(CATALYST_RADAR_PANEL);
    expect(CATALYST_RADAR_PANEL.id).toBe("catalyst.radar");
    expect(WINDOW_PANEL_TYPES.has("catalyst.radar")).toBe(true);
  });

  it("(b) every panel id is dotted and registered exactly once", () => {
    const ids = WINDOW_PANELS.map((spec) => spec.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) {
      expect(id, id).toMatch(/^[a-z0-9]+\.[a-z0-9]+$/);
      expect(getPanelSpec(id)?.id).toBe(id);
    }
  });

  it("(c) the type set mirrors the panel list — no orphan type or panel", () => {
    expect([...WINDOW_PANEL_TYPES].sort()).toEqual(WINDOW_PANELS.map((spec) => spec.id).sort());
  });

  it("(d) an unknown or removed id resolves to undefined instead of a fallback", () => {
    expect(getPanelSpec("catalyst.unknown")).toBeUndefined();
    expect(getPanelSpec("paper.positions")).toBeUndefined();
  });

  it("(e) the four intraday panels register with their shipped meta", () => {
    const expected = [
      {
        id: "screener.intradayboard",
        page: "screener",
        title: "INTRADAY SETUP BOARD",
        size: 1.2,
        minWidth: 380,
        singleton: true,
      },
      {
        id: "sector.intradaytailwind",
        page: "sector",
        title: "INTRADAY SECTOR TAILWIND",
        size: 1,
        minWidth: 360,
        singleton: false,
      },
      {
        id: "patterns.intraday",
        page: "patterns",
        title: "INTRADAY PATTERNS",
        size: 1.2,
        minWidth: 360,
        singleton: true,
      },
      {
        id: "alerts.intraday",
        page: "screener",
        title: "INTRADAY ALERTS",
        size: 1,
        minWidth: 340,
        singleton: true,
      },
    ] as const;
    for (const meta of expected) {
      const spec = getPanelSpec(meta.id);
      expect(spec, meta.id).toMatchObject(meta);
      expect(spec?.requires, meta.id).toEqual([]);
      expect(WINDOW_PANEL_TYPES.has(meta.id), meta.id).toBe(true);
      expect(WINDOW_PANELS.filter((candidate) => candidate.id === meta.id), meta.id).toHaveLength(1);
    }
    // Swing-mirror: the setup board advertises the same synchronous data shape.
    expect(getPanelSpec("screener.intradayboard")?.data?.(() => ({}))).toEqual({
      universe: "all_equity",
      currency: "INR",
    });
  });
});
