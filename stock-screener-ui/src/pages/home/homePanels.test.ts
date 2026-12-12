import { afterEach, describe, expect, it, vi } from "vitest";
import {
  getPanelSpec,
  WINDOW_PANEL_TYPES,
} from "../../components/window/panelRegistry";
import { homeMarketDescriptor } from "@/config/homeMarket";
import type { CanvasSize } from "../../components/window/layout";
import type { WindowState } from "../../components/window/types";
import {
  applyPreset,
  createWindowFor,
  defaultHomeConfig,
  HOME_PANEL_CONTEXT,
  HOME_PANELS,
  HOME_USA_WINDOW_SCOPE,
  HOME_WINDOW_SCOPE,
  homePanelContextFor,
  homeWindowScopeFor,
  isDefaultHomeSeed,
  normalizeHomeConfig,
  PRESETS,
  presetTabName,
  removeLayoutTab,
  presetWindows,
  serializeHomeConfig,
} from "./homePanels";

const overlaps = (a: WindowState, b: WindowState): boolean =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

const areaFraction = (win: WindowState, canvas: CanvasSize): number =>
  (win.w * win.h) / (canvas.w * canvas.h);

const seedWindows = (canvas: CanvasSize): WindowState[] =>
  defaultHomeConfig(canvas).layouts[0].windows;

afterEach(() => vi.unstubAllGlobals());

/**
 * The live app shell is narrower and shorter than the browser viewport (164px
 * sidebar plus the desk toolbar). A no-canvas seed must never inherit it.
 */
const stubViewport = (w: number, h: number) =>
  vi.stubGlobal("window", { innerWidth: w, innerHeight: h });

const CANVASES: CanvasSize[] = [
  { w: 1280, h: 800 },
  { w: 1600, h: 900 },
  { w: 1920, h: 950 },
  { w: 2560, h: 1440 },
];

describe("home picker panels", () => {
  it("(d) lists the real market heatmap as a pickable window", () => {
    expect(HOME_PANELS.map((spec) => spec.id)).toContain("market.heatmap");
    expect(WINDOW_PANEL_TYPES.has("market.heatmap")).toBe(true);
    expect(getPanelSpec("market.heatmap")).toBeDefined();
    expect(createWindowFor("market.heatmap", 1)).toMatchObject({
      type: "market.heatmap",
      title: "MARKET HEATMAP",
    });
  });

  it("(f) registers the catalyst radar without a context requirement", () => {
    expect(getPanelSpec("catalyst.radar")?.title).toBe("CATALYST RADAR");
    expect(HOME_PANELS.find((spec) => spec.id === "catalyst.radar")?.requires).toEqual([]);
    expect(WINDOW_PANEL_TYPES.has("catalyst.radar")).toBe(true);
    expect(createWindowFor("catalyst.radar", 1)).toMatchObject({
      type: "catalyst.radar",
      title: "CATALYST RADAR",
    });
  });

  it("(e) the removed paper.positions panel is no longer pickable", () => {
    expect(HOME_PANELS.map((spec) => spec.id)).not.toContain("paper.positions");
    expect(WINDOW_PANEL_TYPES.has("paper.positions")).toBe(false);
    expect(getPanelSpec("paper.positions")).toBeUndefined();
    expect(createWindowFor("paper.positions", 1)).toBeNull();
  });
});

describe("monitor desk preset", () => {
  const monitor = () => PRESETS.find((preset) => preset.id === "monitor");
  const MONITOR_TYPES = ["catalyst.radar", "market.heatmap", "sector.heatmap", "news.feed"];

  it("(a) exists as a desk layout over radar, price/sector and news", () => {
    expect(monitor()?.label).toBe("Monitor");
    expect(monitor()?.cells.map((cell) => cell.panel)).toEqual(MONITOR_TYPES);
    expect(MONITOR_TYPES.every((type) => getPanelSpec(type) !== undefined)).toBe(true);
  });

  it("(b) resolves every cell to a real, non-overlapping window on each canvas", () => {
    const preset = monitor();
    expect(preset).toBeDefined();
    for (const canvas of CANVASES) {
      const windows = presetWindows(preset!, canvas);
      expect(windows.map((win) => win.type), `types at ${canvas.w}`).toEqual(MONITOR_TYPES);
      for (const win of windows) {
        expect(win.x, `${win.type} x at ${canvas.w}`).toBeGreaterThanOrEqual(0);
        expect(win.y, `${win.type} y at ${canvas.w}`).toBeGreaterThanOrEqual(0);
        expect(win.x + win.w, `${win.type} right edge at ${canvas.w}`).toBeLessThanOrEqual(canvas.w);
        expect(win.y + win.h, `${win.type} bottom edge at ${canvas.h}`).toBeLessThanOrEqual(canvas.h);
      }
      for (let i = 0; i < windows.length; i += 1) {
        for (let j = i + 1; j < windows.length; j += 1) {
          expect(overlaps(windows[i], windows[j]), `${windows[i].type} / ${windows[j].type} at ${canvas.w}`)
            .toBe(false);
        }
      }
    }
  });

  it("(c) preset ids are unique so a saved tab name maps to one layout", () => {
    const ids = PRESETS.map((preset) => preset.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(new Set(PRESETS.map((preset) => preset.label)).size).toBe(PRESETS.length);
  });

  it("(d) monitor and intraday are india-only, usa-monitor is usa-only; other presets serve every market", () => {
    expect(monitor()?.markets).toEqual(["india"]);
    expect(PRESETS.find((preset) => preset.id === "intraday")?.markets).toEqual(["india"]);
    const usaMonitor = PRESETS.find((preset) => preset.id === "usa-monitor");
    expect(usaMonitor?.label).toBe("USA Monitor");
    expect(usaMonitor?.markets).toEqual(["usa"]);
    expect(usaMonitor?.cells.map((cell) => cell.panel)).toEqual([
      "catalyst.radar",
      "market.heatmap",
      "sector.heatmap",
      "sector.table",
    ]);
    for (const preset of PRESETS) {
      if (preset.id === "monitor" || preset.id === "usa-monitor" || preset.id === "intraday") continue;
      expect(preset.markets, preset.id).toBeUndefined();
    }
  });
});

describe("swing desk preset", () => {
  const swing = () => PRESETS.find((preset) => preset.id === "swing");
  const SWING_TYPES = ["patterns.results", "sector.rotation", "screener.setupboard"];
  const SWING_CANVASES: CanvasSize[] = [
    { w: 1280, h: 800 },
    { w: 2560, h: 1440 },
  ];

  it("(a) exists for both markets with the trigger/regime/setup-board cells", () => {
    const preset = swing();
    expect(preset?.label).toBe("Swing");
    // Absent `markets` is the both-markets contract (india + usa).
    expect(preset?.markets).toBeUndefined();
    for (const market of ["india", "usa"] as const) {
      expect(preset?.markets === undefined || preset.markets.includes(market), market).toBe(true);
    }
    expect(preset?.columns).toEqual([
      { width: 0.5, rows: [1] },
      { width: 0.5, rows: [0.5, 0.5] },
    ]);
    expect(preset?.cells).toEqual([
      { panel: "patterns.results", column: 0, row: 0 },
      { panel: "sector.rotation", column: 1, row: 0 },
      { panel: "screener.setupboard", column: 1, row: 1 },
    ]);
    for (const type of SWING_TYPES) {
      expect(getPanelSpec(type), type).toBeDefined();
    }
  });

  it("(b) resolves to 3 non-overlapping in-canvas windows at 1280x800 and 2560x1440", () => {
    const preset = swing();
    expect(preset).toBeDefined();
    for (const canvas of SWING_CANVASES) {
      const windows = presetWindows(preset!, canvas);
      expect(windows, `window count at ${canvas.w}`).toHaveLength(3);
      expect(windows.map((win) => win.type), `types at ${canvas.w}`).toEqual(SWING_TYPES);
      for (const win of windows) {
        expect(win.title, `${win.type} title at ${canvas.w}`).toBe(getPanelSpec(win.type)?.title);
        expect(win.w, `${win.type} w at ${canvas.w}`).toBeGreaterThan(0);
        expect(win.h, `${win.type} h at ${canvas.w}`).toBeGreaterThan(0);
        expect(win.x, `${win.type} x at ${canvas.w}`).toBeGreaterThanOrEqual(0);
        expect(win.y, `${win.type} y at ${canvas.w}`).toBeGreaterThanOrEqual(0);
        // In-canvas at both sizes means the clamp in presetWindows is a no-op here.
        expect(win.x + win.w, `${win.type} right edge at ${canvas.w}`).toBeLessThanOrEqual(canvas.w);
        expect(win.y + win.h, `${win.type} bottom edge at ${canvas.h}`).toBeLessThanOrEqual(canvas.h);
      }
      for (let i = 0; i < windows.length; i += 1) {
        for (let j = i + 1; j < windows.length; j += 1) {
          expect(overlaps(windows[i], windows[j]), `${windows[i].type} / ${windows[j].type} at ${canvas.w}`)
            .toBe(false);
        }
      }
    }
  });
});

describe("intraday desk preset", () => {
  const intraday = () => PRESETS.find((preset) => preset.id === "intraday");
  const INTRADAY_TYPES = [
    "screener.intradayboard",
    "sector.intradaytailwind",
    "patterns.intraday",
    "alerts.intraday",
  ];
  const INTRADAY_CANVASES: CanvasSize[] = [
    { w: 1280, h: 800 },
    { w: 2560, h: 1440 },
  ];

  it("(a) exists india-only with the board/tailwind/patterns/alerts cells", () => {
    const preset = intraday();
    expect(preset?.label).toBe("Intraday");
    expect(preset?.markets).toEqual(["india"]);
    expect(preset?.columns).toEqual([
      { width: 0.5, rows: [0.6, 0.4] },
      { width: 0.5, rows: [0.6, 0.4] },
    ]);
    expect(preset?.cells).toEqual([
      { panel: "screener.intradayboard", column: 0, row: 0 },
      { panel: "sector.intradaytailwind", column: 0, row: 1 },
      { panel: "patterns.intraday", column: 1, row: 0 },
      { panel: "alerts.intraday", column: 1, row: 1 },
    ]);
    for (const type of INTRADAY_TYPES) {
      expect(getPanelSpec(type), type).toBeDefined();
      expect(HOME_PANELS.find((spec) => spec.id === type)?.requires, type).toEqual([]);
    }
  });

  it("(b) resolves to 4 non-overlapping in-canvas windows at 1280x800 and 2560x1440", () => {
    const preset = intraday();
    expect(preset).toBeDefined();
    for (const canvas of INTRADAY_CANVASES) {
      const windows = presetWindows(preset!, canvas);
      expect(windows, `window count at ${canvas.w}`).toHaveLength(4);
      expect(windows.map((win) => win.type), `types at ${canvas.w}`).toEqual(INTRADAY_TYPES);
      for (const win of windows) {
        expect(win.title, `${win.type} title at ${canvas.w}`).toBe(getPanelSpec(win.type)?.title);
        expect(win.w, `${win.type} w at ${canvas.w}`).toBeGreaterThan(0);
        expect(win.h, `${win.type} h at ${canvas.w}`).toBeGreaterThan(0);
        expect(win.x, `${win.type} x at ${canvas.w}`).toBeGreaterThanOrEqual(0);
        expect(win.y, `${win.type} y at ${canvas.w}`).toBeGreaterThanOrEqual(0);
        // In-canvas at both sizes means the clamp in presetWindows is a no-op here.
        expect(win.x + win.w, `${win.type} right edge at ${canvas.w}`).toBeLessThanOrEqual(canvas.w);
        expect(win.y + win.h, `${win.type} bottom edge at ${canvas.h}`).toBeLessThanOrEqual(canvas.h);
      }
      for (let i = 0; i < windows.length; i += 1) {
        for (let j = i + 1; j < windows.length; j += 1) {
          expect(overlaps(windows[i], windows[j]), `${windows[i].type} / ${windows[j].type} at ${canvas.w}`)
            .toBe(false);
        }
      }
    }
  });
});

describe("home default desk seed", () => {
  it("(a) the no-canvas seed fits entirely inside canvases of 1280..2560 widths", () => {
    stubViewport(1920, 950);
    const windows = defaultHomeConfig().layouts[0].windows;
    for (const canvas of CANVASES) {
      for (const win of windows) {
        expect(win.x + win.w, `${win.type} right edge at canvas ${canvas.w}`)
          .toBeLessThanOrEqual(canvas.w);
        expect(win.y + win.h, `${win.type} bottom edge at canvas ${canvas.h}`)
          .toBeLessThanOrEqual(canvas.h);
      }
    }
  });

  it("(a) a seed built from a measured canvas also fits it exactly", () => {
    for (const canvas of [...CANVASES, { w: 1740, h: 765 }]) {
      for (const win of seedWindows(canvas)) {
        expect(win.x + win.w, `${win.type} right edge at ${canvas.w}`).toBeLessThanOrEqual(canvas.w);
        expect(win.y + win.h, `${win.type} bottom edge at ${canvas.h}`).toBeLessThanOrEqual(canvas.h);
      }
    }
  });

  it("(a) the first-run seed never overlaps at 1280, 1920 or 2560 canvas widths", () => {
    for (const w of [1280, 1920, 2560]) {
      const canvas = { w, h: w === 2560 ? 1440 : 800 };
      const [heatmap, options] = seedWindows(canvas);
      expect(overlaps(heatmap, options), `overlap at ${w}`).toBe(false);
    }
  });

  it("(b) every seeded window fills at least ~35% of the canvas", () => {
    for (const w of [1280, 1920, 2560]) {
      const canvas = { w, h: w === 2560 ? 1440 : 800 };
      for (const win of seedWindows(canvas)) {
        expect(areaFraction(win, canvas), `${win.type} at ${w}`).toBeGreaterThanOrEqual(0.35);
      }
    }
  });

  it("(c) the seed is byte-stable after a serialize/normalize round-trip", () => {
    const canvas = { w: 1280, h: 800 };
    const original = defaultHomeConfig(canvas);
    const roundTrip = normalizeHomeConfig(serializeHomeConfig(original), canvas);
    expect(roundTrip).toEqual(original);
  });

  it("(d) below 1200 the seed still yields valid, non-inverted rects", () => {
    for (const w of [1000, 800]) {
      const canvas = { w, h: 800 };
      for (const win of seedWindows(canvas)) {
        expect(Number.isFinite(win.x), `x at ${w}`).toBe(true);
        expect(Number.isFinite(win.y), `y at ${w}`).toBe(true);
        expect(win.w, `w at ${w}`).toBeGreaterThan(0);
        expect(win.h, `h at ${w}`).toBeGreaterThan(0);
        expect(win.x + win.w, `right edge at ${w}`).toBeGreaterThan(0);
      }
    }
  });
});

describe("home saved-layout degradation", () => {
  it("(e) a saved layout with the removed paper.positions window drops it and keeps the rest", () => {
    const saved = JSON.stringify({
      v: 1,
      active: "Main",
      layouts: [
        {
          name: "Main",
          windows: [
            {
              id: "paper.positions-1",
              type: "paper.positions",
              title: "PAPER POSITIONS",
              x: 8, y: 8, w: 420, h: 260, z: 1,
            },
            {
              id: "market.heatmap-1",
              type: "market.heatmap",
              title: "MARKET HEATMAP",
              x: 500, y: 8, w: 620, h: 500, z: 2,
            },
            {
              id: "options.chain-1",
              type: "options.chain",
              title: "OPTIONS CHAIN",
              x: 8, y: 300, w: 420, h: 400, z: 3,
            },
          ],
        },
      ],
    });

    const normalized = normalizeHomeConfig(saved);

    expect(normalized).not.toBeNull();
    const windows = normalized!.layouts[0].windows;
    expect(windows.map((win) => win.type)).toEqual(["market.heatmap", "options.chain"]);
    expect(windows.every((win) => WINDOW_PANEL_TYPES.has(win.type))).toBe(true);
  });
});

describe("home window panel settings", () => {
  const CANVAS: CanvasSize = { w: 1280, h: 800 };

  it("(a) a window's panel settings survive a serialize -> parse round-trip", () => {
    const base = defaultHomeConfig(CANVAS);
    const settings = { sizeBy: "rsi", colorBy: "pe_ratio", universe: "nifty50" };
    base.layouts[0].windows[0] = { ...base.layouts[0].windows[0], settings } as WindowState;

    const wire = serializeHomeConfig(base);
    const roundTrip = normalizeHomeConfig(wire, CANVAS);

    expect(roundTrip).not.toBeNull();
    expect(roundTrip!.layouts[0].windows[0].settings).toEqual(settings);
    // Geometry still round-trips byte-exact alongside the bag.
    expect(roundTrip).toEqual(base);
  });

  it("(b) an old saved layout with no settings loads unchanged", () => {
    const base = defaultHomeConfig(CANVAS);
    const wire = serializeHomeConfig(base) as {
      layouts: { windows: Record<string, unknown>[] }[];
    };
    const windowsOnWire = wire.layouts[0].windows;
    expect(windowsOnWire.every((w) => !("settings" in w))).toBe(true);

    const parsed = normalizeHomeConfig(wire, CANVAS);
    expect(parsed).toEqual(base);
    expect(parsed!.layouts[0].windows.every((w) => w.settings === undefined)).toBe(true);
  });

  it("(c) a malformed settings bag is dropped while the window is kept", () => {
    const raw = {
      v: 1,
      active: "Main",
      layouts: [{
        name: "Main",
        windows: [
          {
            id: "hm-string", type: "market.heatmap", title: "HEATMAP",
            x: 10, y: 10, w: 500, h: 400, z: 1,
            settings: "not-an-object",
          },
          {
            id: "hm-json", type: "market.heatmap", title: "HEATMAP 2",
            x: 10, y: 10, w: 500, h: 400, z: 2,
            settings: { ok: 1, fn: () => 1, nested: { nan: Number.NaN, keep: "yes" } },
          },
        ],
      }],
    };

    const parsed = normalizeHomeConfig(raw, CANVAS);
    expect(parsed).not.toBeNull();
    expect(parsed!.layouts[0].windows).toHaveLength(2);
    // The non-object bag is dropped whole; the window itself survives.
    expect(parsed!.layouts[0].windows[0].settings).toBeUndefined();
    // Non-JSON values (function, NaN) are stripped; the rest survives.
    expect(parsed!.layouts[0].windows[1].settings).toEqual({ ok: 1, nested: { keep: "yes" } });
  });
});

describe("home market contexts and scopes", () => {
  it("(context) india context stays the legacy HOME_PANEL_CONTEXT", () => {
    expect(HOME_PANEL_CONTEXT).toEqual({ symbol: "NIFTY", market: "india", timeframe: "1m" });
    expect(homePanelContextFor("india")).toEqual(HOME_PANEL_CONTEXT);
  });

  it("(context) usa context carries the API market and the descriptor symbol", () => {
    const context = homePanelContextFor("usa");
    expect(context.market).toBe("america");
    expect(context.symbol).toBe(homeMarketDescriptor("usa").defaultSymbol);
    expect(context.timeframe).toBe("1m");
  });

  it("(scope) india keeps the legacy scope byte-identical; usa gets its own", () => {
    expect(HOME_WINDOW_SCOPE).toBe("window.home");
    expect(homeWindowScopeFor("india")).toBe("window.home");
    expect(HOME_USA_WINDOW_SCOPE).toBe("window.home.usa");
    expect(homeWindowScopeFor("usa")).toBe(HOME_USA_WINDOW_SCOPE);
  });
});

describe("home usa default desk seed", () => {
  const CANVAS: CanvasSize = { w: 1280, h: 800 };

  it("(seed) usa seeds the USA Monitor preset and no options.chain or news.feed", () => {
    const windows = defaultHomeConfig(CANVAS, "usa").layouts[0].windows;
    expect(windows.map((win) => win.type)).toEqual([
      "catalyst.radar",
      "market.heatmap",
      "sector.heatmap",
      "sector.table",
    ]);
    expect(windows.some((win) => win.type.startsWith("options."))).toBe(false);
    expect(windows.some((win) => win.type === "news.feed")).toBe(false);
    for (const win of windows) {
      expect(win.title, win.type).toBe(getPanelSpec(win.type)?.title);
    }
    const usaMonitor = PRESETS.find((preset) => preset.id === "usa-monitor")!;
    expect(windows).toEqual(presetWindows(usaMonitor, CANVAS));
  });

  it("(seed) the india default call is unchanged (heatmap + options.chain)", () => {
    const windows = defaultHomeConfig(CANVAS).layouts[0].windows;
    expect(windows.map((win) => win.type)).toEqual(["market.heatmap", "options.chain"]);
  });

  it("(seed) usa seed fits every canvas, never overlaps, and round-trips byte-stable", () => {
    for (const canvas of CANVASES) {
      const windows = defaultHomeConfig(canvas, "usa").layouts[0].windows;
      for (const win of windows) {
        expect(win.x, `${win.type} x at ${canvas.w}`).toBeGreaterThanOrEqual(0);
        expect(win.y, `${win.type} y at ${canvas.w}`).toBeGreaterThanOrEqual(0);
        expect(win.x + win.w, `${win.type} right edge at ${canvas.w}`).toBeLessThanOrEqual(canvas.w);
        expect(win.y + win.h, `${win.type} bottom edge at ${canvas.h}`).toBeLessThanOrEqual(canvas.h);
      }
      for (let i = 0; i < windows.length; i += 1) {
        for (let j = i + 1; j < windows.length; j += 1) {
          expect(overlaps(windows[i], windows[j]), `${windows[i].type} / ${windows[j].type} at ${canvas.w}`)
            .toBe(false);
        }
      }
    }
    const original = defaultHomeConfig(CANVAS, "usa");
    expect(normalizeHomeConfig(serializeHomeConfig(original), CANVAS)).toEqual(original);
  });

  it("(reseed) isDefaultHomeSeed recognises each market's own seed only", () => {
    expect(isDefaultHomeSeed(defaultHomeConfig(undefined, "usa"), "usa")).toBe(true);
    expect(isDefaultHomeSeed(defaultHomeConfig(undefined, "usa"))).toBe(false);
    expect(isDefaultHomeSeed(defaultHomeConfig())).toBe(true);
  });
});

describe("home layout tab removal", () => {
  const CANVAS: CanvasSize = { w: 1280, h: 800 };

  it("(a) removes an inactive middle tab, keeping active and the other layouts (settings included) untouched", () => {
    const original = defaultHomeConfig(CANVAS);
    original.layouts[0].windows[0] = {
      ...original.layouts[0].windows[0],
      settings: { sizeBy: "rsi" },
    } as WindowState;
    const beforeMain = JSON.parse(JSON.stringify(original.layouts[0]));
    const beforeMacro = JSON.parse(JSON.stringify(original.layouts[2]));

    const next = removeLayoutTab(original, "Blank");

    expect(next.layouts.map((layout) => layout.name)).toEqual(["Main", "Macro"]);
    expect(next.active).toBe("Main");
    expect(next.layouts[0]).toEqual(beforeMain);
    expect(next.layouts[1]).toEqual(beforeMacro);
    expect(next.layouts[0].windows[0].settings).toEqual({ sizeBy: "rsi" });
    // Pure: the input config is not mutated.
    expect(original.layouts.map((layout) => layout.name)).toEqual(["Main", "Blank", "Macro"]);
    expect(normalizeHomeConfig(serializeHomeConfig(next), CANVAS)).toEqual(next);
  });

  it("(b) removing the active middle tab falls back to the previous layout", () => {
    const original = { ...defaultHomeConfig(CANVAS), active: "Blank" };
    const next = removeLayoutTab(original, "Blank");
    expect(next.layouts.map((layout) => layout.name)).toEqual(["Main", "Macro"]);
    expect(next.active).toBe("Main");
    expect(normalizeHomeConfig(serializeHomeConfig(next), CANVAS)).toEqual(next);
  });

  it("(c) removing the active first tab falls back to the first remaining layout", () => {
    const original = defaultHomeConfig(CANVAS);
    const next = removeLayoutTab(original, "Main");
    expect(next.layouts.map((layout) => layout.name)).toEqual(["Blank", "Macro"]);
    expect(next.active).toBe("Blank");
  });

  it("(d) removing the active last tab falls back to the previous layout", () => {
    const original = { ...defaultHomeConfig(CANVAS), active: "Macro" };
    const next = removeLayoutTab(original, "Macro");
    expect(next.layouts.map((layout) => layout.name)).toEqual(["Main", "Blank"]);
    expect(next.active).toBe("Blank");
  });

  it("(e) removing the last remaining tab is a no-op — a desk never drops below one layout", () => {
    const single = { layouts: [{ name: "Main", windows: [] }], active: "Main" };
    expect(removeLayoutTab(single, "Main")).toBe(single);
  });

  it("(f) an unknown name returns the config unchanged", () => {
    const original = defaultHomeConfig(CANVAS);
    expect(removeLayoutTab(original, "No such layout")).toBe(original);
  });
});

describe("home preset tab naming", () => {
  const layoutsNamed = (...names: string[]) => names.map((name) => ({ name, windows: [] }));

  it("(family) Swing 2..7 without Swing names the next tab Swing 8", () => {
    const names = ["Main", "Swing 2", "Swing 3", "Swing 4", "Swing 5", "Swing 6", "Swing 7"];
    expect(presetTabName("Swing", layoutsNamed(...names))).toBe("Swing 8");
  });

  it("(family) any family member pushes past the maximum, gaps included", () => {
    expect(presetTabName("Swing", layoutsNamed("Swing"))).toBe("Swing 2");
    expect(presetTabName("Swing", layoutsNamed("Swing", "Swing 3"))).toBe("Swing 4");
    expect(presetTabName("Swing", layoutsNamed("Swing 10", "Swing 2"))).toBe("Swing 11");
    expect(presetTabName("Swing", layoutsNamed("swing"))).toBe("Swing 2");
  });

  it("(free) no family member keeps the bare base name", () => {
    expect(presetTabName("Intraday", layoutsNamed("Main"))).toBe("Intraday");
    expect(presetTabName("Swing", layoutsNamed("Main", "Blank", "Macro"))).toBe("Swing");
    // A merely similar name is not family.
    expect(presetTabName("Swing", layoutsNamed("Swinger", "Swingers 2"))).toBe("Swing");
  });

  it("(apply) applyPreset uses the family name and preset cells stay untouched", () => {
    const swing = PRESETS.find((preset) => preset.id === "swing")!;
    const base = defaultHomeConfig({ w: 1280, h: 800 });
    const withFamily: typeof base = {
      ...base,
      layouts: [
        ...base.layouts,
        ...["Swing 2", "Swing 3"].map((name) => ({ name, windows: [] })),
      ],
    };
    const next = applyPreset(withFamily, swing, { w: 1280, h: 800 });
    const applied = next.layouts[next.layouts.length - 1];
    expect(applied.name).toBe("Swing 4");
    expect(next.active).toBe("Swing 4");
    // Preset-applied windows keep their explicit grid cells verbatim.
    const rects = (w: WindowState) => ({ x: w.x, y: w.y, w: w.w, h: w.h });
    expect(applied.windows.map(rects)).toEqual(
      presetWindows(swing, { w: 1280, h: 800 }).map(rects),
    );
  });
});

describe("home picker placement over existing windows", () => {
  const CANVAS: CanvasSize = { w: 1280, h: 800 };
  const existingWin = (over: Partial<WindowState> = {}): WindowState => ({
    id: "market.heatmap-1",
    type: "market.heatmap",
    title: "MARKET HEATMAP",
    x: 56,
    y: 56,
    w: 666,
    h: 656,
    z: 1,
    ...over,
  });

  it("(reopen) a reopened panel does not cascade over its neighbour's header", () => {
    // The neighbour sits exactly on cascade slot 2 (56,56); the plain cascade
    // would reopen at (56,56) and intercept every click on its 56..84 header.
    const created = createWindowFor("sector.detail", 3, CANVAS, 1, [existingWin()]);
    expect(created).not.toBeNull();
    expect({ x: created!.x, y: created!.y }).not.toEqual({ x: 56, y: 56 });
    expect(created!.y).toBeGreaterThanOrEqual(84);
    expect(created!.x + created!.w).toBeLessThanOrEqual(CANVAS.w);
    expect(created!.y + created!.h).toBeLessThanOrEqual(CANVAS.h);
    expect(created!.z).toBe(2);
  });

  it("(empty) without existing windows the cascade slot is unchanged", () => {
    const created = createWindowFor("sector.detail", 3, CANVAS, 1);
    expect(created).toMatchObject({ x: 56, y: 56 });
  });

  it("(reopen-preset) reopening the closed Intraday board reuses its freed cell", () => {
    // The live failure: Intraday preset at the measured desk size, board
    // closed, then reopened from the picker. The cascade size (52%x82%) is
    // taller than the freed cell, so the old search fell through to the
    // beyond-right clamp and parked the window mostly off-canvas.
    const canvas: CanvasSize = { w: 1538, h: 780 };
    const intraday = PRESETS.find((preset) => preset.id === "intraday")!;
    const cells = presetWindows(intraday, canvas);
    const freed = cells.find((w) => w.type === "screener.intradayboard")!;
    const existing = cells.filter((w) => w.type !== "screener.intradayboard");

    const created = createWindowFor("screener.intradayboard", 4, canvas, 3, existing);

    expect(created).not.toBeNull();
    expect(created!.x).toBe(freed.x);
    expect(created!.y).toBe(freed.y);
    expect(created!.x + created!.w).toBeLessThanOrEqual(canvas.w);
    expect(created!.y + created!.h).toBeLessThanOrEqual(canvas.h);
    for (const neighbour of existing) {
      expect(overlaps(neighbour, created!), neighbour.type).toBe(false);
    }
    // Untouched preset cells keep their explicit rects.
    expect(existing).toEqual(cells.filter((w) => w.type !== "screener.intradayboard"));
  });

  it("(maximized) a maximized neighbour counts as full-canvas, never its restore rect", () => {
    const created = createWindowFor("sector.detail", 2, CANVAS, 1, [
      existingWin({ x: 8, y: 8, w: 240, h: 120, maximized: true }),
    ]);
    expect(created).not.toBeNull();
    // The full-canvas header strip stays clear and the rect stays on-canvas.
    expect(created!.y).toBeGreaterThanOrEqual(28);
    expect(created!.x + created!.w).toBeLessThanOrEqual(CANVAS.w);
    expect(created!.y + created!.h).toBeLessThanOrEqual(CANVAS.h);
  });
});
