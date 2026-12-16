// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { UIProvider } from "@/ui";
import type { SavedConfigTransport } from "../../state/savedConfig";
import { HomePage } from "./HomePage";

const CANVAS = { w: 1280, h: 800 };

/**
 * Dynamic import keeps every RED failure local to its own test: before the
 * preset API exists the names are simply `undefined` at runtime, rather than
 * breaking collection for the whole file.
 */
const api = () => import("./homePanels");

const overlaps = (a: { x: number; y: number; w: number; h: number },
  b: { x: number; y: number; w: number; h: number }): boolean =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

function jsonResponse(body: unknown): Response {
  return {
    ok: true,
    status: 200,
    headers: { get: () => null },
    json: () => Promise.resolve(body),
    text: () => Promise.resolve(JSON.stringify(body)),
  } as unknown as Response;
}

function makeTransport(savedConfig: Record<string, unknown> = {}) {
  const get = vi.fn<SavedConfigTransport["get"]>().mockResolvedValue({
    scope: "window.home",
    version: 1,
    saved: Object.keys(savedConfig).length > 0,
    updated_at: "rev-0",
    config: savedConfig,
  });
  const put = vi.fn<SavedConfigTransport["put"]>().mockImplementation(async (_scope, cfg) => ({
    scope: "window.home",
    version: 1,
    saved: true,
    updated_at: "rev-1",
    config: cfg as Record<string, unknown>,
  }));
  const del = vi.fn<SavedConfigTransport["del"]>().mockResolvedValue({
    scope: "window.home",
    deleted: true,
  });
  return { transport: { get, put, del }, put };
}

/** The chosen Home market persists in URL + storage; neither may leak between renders. */
const resetMarketSelection = () => {
  localStorage.removeItem("home.market");
  window.history.replaceState(null, "", "/");
};

/** Write the value outside Solid's tracker, then notify both native listeners. */
function selectOption(el: HTMLElement, value: string) {
  const select = el as HTMLSelectElement;
  const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")?.set;
  if (setter) setter.call(select, value);
  else select.value = value;
  select.dispatchEvent(new Event("input", { bubbles: true }));
  select.dispatchEvent(new Event("change", { bubbles: true }));
}

beforeEach(() => {
  resetMarketSelection();
  // Permissive boundary: panels on a preset tab may fetch; an empty payload
  // renders their empty state without leaking a request to localhost.
  vi.stubGlobal("fetch", vi.fn(async () => jsonResponse({ rows: [], sectors: [], chain: [] })));
});

afterEach(() => {
  cleanup();
  resetMarketSelection();
  vi.unstubAllGlobals();
});

describe("HOME layout presets — data", () => {
  it("(a) each preset yields the expected panel ids", async () => {
    const { PRESETS, presetWindows } = await api();
    const expected: Record<string, string[]> = {
      trading: ["market.heatmap", "options.chain", "options.positioning"],
      research: ["patterns.results", "sector.rotation", "sector.correlation"],
      macro: ["sector.heatmap", "sector.table", "news.feed"],
      monitor: ["catalyst.radar", "market.heatmap", "sector.heatmap", "news.feed"],
      "usa-monitor": ["catalyst.radar", "market.heatmap", "sector.heatmap", "sector.table"],
      minimal: ["market.heatmap"],
      swing: ["patterns.results", "sector.rotation", "screener.setupboard"],
      intraday: ["screener.intradayboard", "sector.intradaytailwind", "patterns.intraday", "alerts.intraday"],
    };
    expect(PRESETS.map((preset) => preset.id)).toEqual(Object.keys(expected));
    for (const preset of PRESETS) {
      expect(presetWindows(preset, CANVAS).map((w) => w.type), preset.id).toEqual(expected[preset.id]);
    }
    // Market gating: monitor and intraday are India-only (monitor's news.feed
    // is not USA-capable; intraday panels have no USA pattern universe),
    // usa-monitor is USA-only, and every other preset serves both markets.
    const marketsById = Object.fromEntries(PRESETS.map((preset) => [preset.id, preset.markets]));
    expect(marketsById).toEqual({
      trading: undefined,
      research: undefined,
      macro: undefined,
      monitor: ["india"],
      "usa-monitor": ["usa"],
      minimal: undefined,
      swing: undefined,
      intraday: ["india"],
    });
  });

  it("(b) every preset rect fits its canvas at 1280, 1920 and 2560", async () => {
    const { PRESETS, presetWindows } = await api();
    for (const width of [1280, 1920, 2560]) {
      const canvas = { w: width, h: width === 2560 ? 1440 : 800 };
      for (const preset of PRESETS) {
        for (const win of presetWindows(preset, canvas)) {
          const label = `${preset.id} @ ${width} (${win.type})`;
          expect(win.x, label).toBeGreaterThanOrEqual(0);
          expect(win.y, label).toBeGreaterThanOrEqual(0);
          expect(win.x + win.w, label).toBeLessThanOrEqual(canvas.w);
          expect(win.y + win.h, label).toBeLessThanOrEqual(canvas.h);
        }
      }
    }
  });

  it("(c) no two windows within a preset overlap", async () => {
    const { PRESETS, presetWindows } = await api();
    for (const width of [1280, 1920, 2560]) {
      const canvas = { w: width, h: width === 2560 ? 1440 : 800 };
      for (const preset of PRESETS) {
        const windows = presetWindows(preset, canvas);
        for (let i = 0; i < windows.length; i += 1) {
          for (let j = i + 1; j < windows.length; j += 1) {
            expect(overlaps(windows[i], windows[j]), `${preset.id} @ ${width}: ${windows[i].type} / ${windows[j].type}`)
              .toBe(false);
          }
        }
      }
    }
  });

  it("(d) applying a preset is scoped to one tab — every existing tab stays byte-identical", async () => {
    const { PRESETS, applyPreset, defaultHomeConfig, normalizeHomeConfig, serializeHomeConfig } = await api();
    const original = defaultHomeConfig(CANVAS);
    const before = JSON.parse(JSON.stringify(original.layouts));
    const research = PRESETS.find((preset) => preset.id === "research")!;
    const next = applyPreset(original, research, CANVAS);

    expect(next.layouts.map((layout) => layout.name)).toEqual(["Main", "Blank", "Macro", "Research"]);
    expect(next.layouts.slice(0, 3)).toEqual(before);
    expect(next.active).toBe("Research");
    expect(next.layouts[3].windows.map((w) => w.type)).toEqual([
      "patterns.results", "sector.rotation", "sector.correlation",
    ]);
    expect(normalizeHomeConfig(serializeHomeConfig(next), CANVAS)).toEqual(next);
  });

  it("(d2) applying USA Monitor on a USA desk seeds sector.table not news.feed, other tabs byte-identical", async () => {
    const { PRESETS, applyPreset, defaultHomeConfig, normalizeHomeConfig, serializeHomeConfig } = await api();
    const original = defaultHomeConfig(CANVAS, "usa");
    const before = JSON.parse(JSON.stringify(original.layouts));
    const usaMonitor = PRESETS.find((preset) => preset.id === "usa-monitor")!;
    const next = applyPreset(original, usaMonitor, CANVAS);

    expect(next.layouts.map((layout) => layout.name)).toEqual(["Main", "Blank", "Macro", "USA Monitor"]);
    expect(next.layouts.slice(0, 3)).toEqual(before);
    expect(next.active).toBe("USA Monitor");
    expect(next.layouts[3].windows.map((w) => w.type)).toEqual([
      "catalyst.radar", "market.heatmap", "sector.heatmap", "sector.table",
    ]);
    expect(next.layouts[3].windows.some((w) => w.type === "news.feed")).toBe(false);
    expect(normalizeHomeConfig(serializeHomeConfig(next), CANVAS)).toEqual(next);
  });

  it("(d3) applying Intraday creates one new tab — every existing tab stays byte-identical", async () => {
    const { PRESETS, applyPreset, defaultHomeConfig, normalizeHomeConfig, serializeHomeConfig } = await api();
    const original = defaultHomeConfig(CANVAS);
    const before = JSON.parse(JSON.stringify(original.layouts));
    const intraday = PRESETS.find((preset) => preset.id === "intraday")!;
    const next = applyPreset(original, intraday, CANVAS);

    expect(next.layouts.map((layout) => layout.name)).toEqual(["Main", "Blank", "Macro", "Intraday"]);
    expect(next.layouts.slice(0, 3)).toEqual(before);
    expect(next.active).toBe("Intraday");
    expect(next.layouts[3].windows.map((w) => w.type)).toEqual([
      "screener.intradayboard", "sector.intradaytailwind", "patterns.intraday", "alerts.intraday",
    ]);
    expect(normalizeHomeConfig(serializeHomeConfig(next), CANVAS)).toEqual(next);
  });

  it("(e) a preset naming a removed panel drops it through the normalizer", async () => {
    const { applyPreset, defaultHomeConfig } = await api();
    const ghostPreset = {
      id: "ghost",
      label: "Ghost",
      columns: [{ width: 1, rows: [0.5, 0.5] }],
      cells: [
        { panel: "removed.panel", column: 0, row: 0 },
        { panel: "market.heatmap", column: 0, row: 1 },
      ],
    };
    const next = applyPreset(defaultHomeConfig(CANVAS), ghostPreset, CANVAS);
    const tab = next.layouts.find((layout) => layout.name === "Ghost")!;
    expect(tab.windows.map((w) => w.type)).toEqual(["market.heatmap"]);
    expect(tab.windows.every((w) => Number.isFinite(w.x) && w.w > 0 && w.h > 0)).toBe(true);
  });
});

describe("HOME layout presets — chrome", () => {
  it("(f) the preset menu is keyboard reachable and applies a desk without touching other tabs", async () => {
    const { transport, put } = makeTransport();
    render(() => (
      <UIProvider>
        <HomePage transport={transport} canvas={CANVAS} />
      </UIProvider>
    ));
    fireEvent.click(await screen.findByTestId("home-view-desk"));

    const trigger = await screen.findByTestId("home-preset-menu-trigger");
    expect(trigger.tagName).toBe("BUTTON");
    expect(trigger).toHaveAttribute("aria-label", "Layout presets");
    trigger.focus();
    expect(document.activeElement).toBe(trigger);

    // Enter on a button is a click; both the trigger and the menu item handle click.
    fireEvent.click(trigger);
    const research = await screen.findByTestId("home-preset-research");
    expect(research).toHaveAttribute("role", "menuitem");
    research.focus();
    fireEvent.click(research);

    await waitFor(() => {
      const saved = put.mock.lastCall?.[1] as unknown as { active?: string } | undefined;
      expect(saved?.active).toBe("Research");
    }, { timeout: 2000 });

    const saved = put.mock.lastCall![1] as unknown as {
      active: string;
      layouts: { name: string; windows: { type: string }[] }[];
    };
    expect(saved.layouts.find((layout) => layout.name === "Research")!.windows.map((w) => w.type))
      .toEqual(["patterns.results", "sector.rotation", "sector.correlation"]);
    expect(saved.layouts.find((layout) => layout.name === "Main")!.windows.map((w) => w.type))
      .toEqual(["market.heatmap", "options.chain"]);
  });

  it("(g) the India preset menu shows Monitor and the shared presets, never USA Monitor", async () => {
    const { transport } = makeTransport();
    render(() => (
      <UIProvider>
        <HomePage transport={transport} canvas={CANVAS} />
      </UIProvider>
    ));
    fireEvent.click(await screen.findByTestId("home-view-desk"));
    fireEvent.click(await screen.findByTestId("home-preset-menu-trigger"));

    expect(await screen.findByTestId("home-preset-monitor")).toBeInTheDocument();
    expect(screen.queryByTestId("home-preset-usa-monitor")).toBeNull();
    for (const id of ["trading", "research", "macro", "minimal", "swing", "intraday"]) {
      expect(screen.getByTestId(`home-preset-${id}`), id).toBeInTheDocument();
    }
  });

  it("(h) the USA preset menu shows USA Monitor not Monitor, and applying it saves sector.table not news.feed", async () => {
    const { transport, put } = makeTransport();
    render(() => (
      <UIProvider>
        <HomePage transport={transport} canvas={CANVAS} />
      </UIProvider>
    ));
    fireEvent.click(await screen.findByTestId("home-view-desk"));
    selectOption(screen.getByLabelText("Home market"), "usa");
    // The fresh USA desk is the USA Monitor seed, so its last frame is sector.table-4.
    expect(await screen.findByTestId("window-sector.table-4", {}, { timeout: 3000 })).toBeInTheDocument();

    fireEvent.click(await screen.findByTestId("home-preset-menu-trigger"));
    const usaMonitor = await screen.findByTestId("home-preset-usa-monitor");
    expect(screen.queryByTestId("home-preset-monitor")).toBeNull();
    // Intraday is India-only: its panels have no USA pattern universe.
    expect(screen.queryByTestId("home-preset-intraday")).toBeNull();
    for (const id of ["trading", "research", "macro", "minimal", "swing"]) {
      expect(screen.getByTestId(`home-preset-${id}`), id).toBeInTheDocument();
    }
    fireEvent.click(usaMonitor);

    await waitFor(() => {
      const saved = put.mock.lastCall?.[1] as unknown as { active?: string } | undefined;
      expect(saved?.active).toBe("USA Monitor");
    }, { timeout: 2000 });

    expect(put.mock.lastCall![0]).toBe("window.home.usa");
    const saved = put.mock.lastCall![1] as unknown as {
      active: string;
      layouts: { name: string; windows: { type: string }[] }[];
    };
    const applied = saved.layouts.find((layout) => layout.name === "USA Monitor")!;
    expect(applied.windows.map((w) => w.type)).toEqual([
      "catalyst.radar", "market.heatmap", "sector.heatmap", "sector.table",
    ]);
    expect(applied.windows.some((w) => w.type === "news.feed")).toBe(false);
    // Other tabs stay as they were: Main keeps the USA seed, the rest stay empty.
    expect(saved.layouts.find((layout) => layout.name === "Main")!.windows.map((w) => w.type))
      .toEqual(["catalyst.radar", "market.heatmap", "sector.heatmap", "sector.table"]);
    expect(saved.layouts.find((layout) => layout.name === "Blank")!.windows).toEqual([]);
    expect(saved.layouts.find((layout) => layout.name === "Macro")!.windows).toEqual([]);
  });

  it("(i) each tab has a real × button when >1 tab; clicking an inactive tab's × deletes it without activating it, persists, and focuses the active tab", async () => {
    const { transport, put } = makeTransport();
    render(() => (
      <UIProvider>
        <HomePage transport={transport} canvas={CANVAS} />
      </UIProvider>
    ));
    fireEvent.click(await screen.findByTestId("home-view-desk"));

    const mainClose = screen.getByTestId("home-layout-tab-main-close");
    const blankClose = screen.getByTestId("home-layout-tab-blank-close");
    expect(screen.getByTestId("home-layout-tab-macro-close")).toBeInTheDocument();
    expect(blankClose.tagName).toBe("BUTTON");
    expect(blankClose).toHaveAttribute("aria-label", "Close Blank layout");
    // Decorative SVG, not a text glyph: a one-char text node is what axe's
    // label-content-name-mismatch cannot judge (permanent incomplete).
    expect(blankClose.querySelector("svg")).not.toBeNull();
    expect(blankClose).toHaveTextContent("");
    // Inactive × rests hidden until hover/focus; the active tab's × stays visible.
    expect(blankClose.className).toContain("opacity-0");
    expect(blankClose.className).toContain("group-hover:opacity-100");
    expect(blankClose.className).toContain("focus-visible:opacity-100");
    expect(mainClose.className).toContain("opacity-100");
    expect(screen.getByTestId("home-layout-tab-main")).toHaveAttribute("aria-selected", "true");

    // Keyboard: a real button is focusable (Tab reachable) and a click is Enter/Space.
    blankClose.focus();
    expect(document.activeElement).toBe(blankClose);
    fireEvent.click(blankClose);

    // The inactive tab never became active on its way out: Main stays selected.
    expect(screen.queryByTestId("home-layout-tab-blank")).toBeNull();
    expect(screen.queryByTestId("home-layout-tab-blank-close")).toBeNull();
    expect(screen.getByTestId("home-layout-tab-main")).toHaveAttribute("aria-selected", "true");
    expect(screen.getByTestId("home-layout-tab-macro")).toHaveAttribute("aria-selected", "false");
    // Focus lands on the (still) active tab, not <body> under the unmounted ×.
    expect(document.activeElement).toBe(screen.getByTestId("home-layout-tab-main"));

    await waitFor(() => {
      const saved = put.mock.lastCall?.[1] as unknown as { active?: string } | undefined;
      expect(saved?.active).toBe("Main");
    }, { timeout: 2000 });
    const saved = put.mock.lastCall![1] as unknown as {
      active: string;
      layouts: { name: string }[];
    };
    expect(saved.layouts.map((layout) => layout.name)).toEqual(["Main", "Macro"]);
    expect(saved.active).toBe("Main");
  });

  it("(j) clicking the active tab's × deletes it, falls back to the first remaining tab, focuses it, and persists", async () => {
    const { transport, put } = makeTransport();
    render(() => (
      <UIProvider>
        <HomePage transport={transport} canvas={CANVAS} />
      </UIProvider>
    ));
    fireEvent.click(await screen.findByTestId("home-view-desk"));

    fireEvent.click(screen.getByTestId("home-layout-tab-main-close"));

    expect(screen.queryByTestId("home-layout-tab-main")).toBeNull();
    expect(screen.getByTestId("home-layout-tab-blank")).toHaveAttribute("aria-selected", "true");
    expect(document.activeElement).toBe(screen.getByTestId("home-layout-tab-blank"));

    await waitFor(() => {
      const saved = put.mock.lastCall?.[1] as unknown as { active?: string } | undefined;
      expect(saved?.active).toBe("Blank");
    }, { timeout: 2000 });
    const saved = put.mock.lastCall![1] as unknown as {
      active: string;
      layouts: { name: string }[];
    };
    expect(saved.layouts.map((layout) => layout.name)).toEqual(["Blank", "Macro"]);
    expect(saved.active).toBe("Blank");
  });

  it("(k) the only tab renders no × — the last layout cannot be deleted from the chrome", async () => {
    const { transport } = makeTransport({
      v: 1,
      active: "Main",
      layouts: [{
        name: "Main",
        windows: [{
          id: "market.heatmap-1",
          type: "market.heatmap",
          title: "MARKET HEATMAP",
          x: 8, y: 8, w: 420, h: 260, z: 1,
        }],
      }],
    });
    render(() => (
      <UIProvider>
        <HomePage transport={transport} canvas={CANVAS} />
      </UIProvider>
    ));
    fireEvent.click(await screen.findByTestId("home-view-desk"));

    // Hydration settles from the 3-tab default seed to the saved single tab.
    await waitFor(() => {
      expect(screen.getByTestId("home-layout-tab-main")).toBeInTheDocument();
      expect(screen.queryByTestId("home-layout-tab-main-close")).toBeNull();
      expect(screen.queryByTestId("home-layout-tab-blank")).toBeNull();
    }, { timeout: 2000 });
  });
});
