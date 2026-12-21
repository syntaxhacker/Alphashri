// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { UIProvider } from "@/ui";
import type { UserConfig } from "../../api/userConfigs";
import type { CanvasSize } from "../../components/window/layout";
import type { WindowLayout, WindowState } from "../../components/window/types";
import type { SavedConfigTransport } from "../../state/savedConfig";
import { __resetCatalystStore } from "../../state/catalystStore";
import { setMobileDrawerOpen } from "@/state/ui";
import { fetchSectionScan, type SectionScanResult } from "../../api/sections";
import { defaultSectionsConfig } from "../../state/sections/config";
import { HomePage } from "./HomePage";
import {
  HOME_PANELS,
  normalizeHomeConfig,
  PRESETS,
  presetWindows,
  type HomeWindowConfig,
} from "./homePanels";
import { resetSectionPanels } from "./homeSectionPanels";

// The desk registry defers panel bodies behind Suspense: preload every module
// these tests mount so the boundary settles on the first flush instead of
// racing the dynamic chunk under parallel workers.
await import("../../components/window/panels/marketHeatmap");
await import("../../components/window/panels/optionsChain");
await import("../../components/window/panels/sectorDetail");
await import("../../components/window/panels/sectorHeatmap");
await import("../../components/window/panels/sectorMovers");
await import("../../components/window/panels/sectorTable");

vi.mock("../../api/sections", () => ({ fetchSectionScan: vi.fn() }));

const sectionScan = vi.mocked(fetchSectionScan);

const CANVAS: CanvasSize = { w: 1280, h: 800 };

/** Path + query are the contract: a wrong universe or cap would no longer match. */
const SNAPSHOT_URL = /\/api\/market\/snapshot\?universe=all_equity&limit=4000(?:&format=columns)?$/;
/** The snapshot hub's SSE probe: a 404 keeps the hub poll-only for its lifetime. */
const SNAPSHOT_STREAM_URL = /\/api\/market\/snapshot\/stream\?/;
const CHAIN_URL = /\/api\/options\/chain\//;
/** The options panels now pick an expiry from the real listing instead of a text field. */
const EXPIRIES_URL = /\/api\/(reports\/nifty\/expiries|options\/expiries\/)/;
/** Sector windows are real registered panels now, so they fetch on mount. */
const SECTOR_URL = /\/api\/sector\?market=india$/;
const SECTOR_AMERICA_URL = /\/api\/sector\?market=america$/;
/** A non-india heatmap snapshot (USA desk) may pick another universe. */
const SNAPSHOT_ANY_URL = /\/api\/market\/snapshot\?/;
/** The Monitor is the default surface; the feed always sends the sector explicitly. */
const CATALYST_URL = /\/api\/catalysts\/today\?market=india&sector=all$/;
const CATALYST_AMERICA_URL = /\/api\/catalysts\/today\?market=america&sector=all$/;
const NEWS_URL = /\/api\/news\?limit=50$/;
const NEWS_SOURCES_URL = /\/api\/news\/sources$/;

const MARKET_SNAPSHOT_PAYLOAD = {
  as_of: "2026-11-19T10:00:00+05:30",
  universe: "all_equity",
  total: 0,
  update_mode: "delayed",
  rows: [],
};
const CHAIN_PAYLOAD = { expiry: "2026-11-26", spot: 24000, chain: [] };
const EXPIRIES_PAYLOAD = { expiries: [{ date: "2026-11-26" }, { date: "2026-12-03" }] };
const SECTOR_PAYLOAD = {
  sectors: [],
  top_stock_movers: [],
  last_updated: "2026-11-19T10:00:00+05:30",
  market: "india",
};
const CATALYST_PAYLOAD = {
  as_of: "2026-11-19T11:13:00+05:30",
  market: {
    nifty: { last: 25304.2, change_pct: 0.3 },
    sensex: { last: 82300, change_pct: 0.4 },
    vix: 16.31,
  },
  sector: {
    id: "all",
    label: "MARKET",
    change_pct: 0.3,
    relative_strength_pct: 0.0,
    breadth: { advancing: 1793, declining: 1698, total: 3586 },
  },
  available_sectors: [
    { id: "all", label: "MARKET", count: 3589 },
    { id: "technology-services", label: "TECHNOLOGY SERVICES", count: 195 },
  ],
  rows: [],
  counts: { high: 2, medium: 1, low: 0, total: 3 },
  warnings: [],
};
const NEWS_PAYLOAD = { items: [] };
const NEWS_SOURCES_PAYLOAD = { sources: [] };
const SECTION_SCAN_PAYLOAD: SectionScanResult = {
  market: "india",
  generated_at: "2026-11-25T10:00:00+05:30",
  row_count: 1,
  delayed_rows: 0,
  note: null,
  rows: [{
    symbol: "HDFCBANK",
    name: "HDFC Bank",
    fields: { close: 1700, VWAP: 1690 },
    signals: { "vwap-reclaim": true },
  }],
};

let sectionsPayload: Record<string, unknown> = { v: 1, sections: defaultSectionsConfig().sections };
const SECTION_CONFIG_URL = /\/api\/user-configs\/user\.sections(?:\?|$)/;

function jsonResponse(body: unknown): Response {
  return {
    ok: true,
    status: 200,
    headers: { get: () => null },
    json: () => Promise.resolve(body),
    text: () => Promise.resolve(JSON.stringify(body)),
  } as unknown as Response;
}

/** Write the value outside Solid's tracker, then notify both native listeners. */
function selectOption(el: HTMLElement, value: string) {
  const select = el as HTMLSelectElement;
  const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")?.set;
  if (setter) setter.call(select, value);
  else select.value = value;
  select.dispatchEvent(new Event("input", { bubbles: true }));
  select.dispatchEvent(new Event("change", { bubbles: true }));
}

/**
 * Boundary mock: every HTTP call is intercepted here. An unrecognised URL throws
 * instead of reaching localhost:8765, so a new panel that fetches on mount fails
 * its test rather than silently hitting the network.
 */
function makeFetchMock() {
  const unexpected: string[] = [];
  const mock = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit): Promise<Response> => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (SECTION_CONFIG_URL.test(url)) {
      return jsonResponse({
        scope: "user.sections",
        version: 1,
        saved: true,
        updated_at: "rev-0",
        config: sectionsPayload,
      });
    }
    if (SNAPSHOT_STREAM_URL.test(url)) {
      return {
        ok: false,
        status: 404,
        headers: { get: () => null },
        json: () => Promise.resolve({}),
        text: () => Promise.resolve(""),
      } as unknown as Response;
    }
    if (SNAPSHOT_URL.test(url)) return jsonResponse(MARKET_SNAPSHOT_PAYLOAD);
    if (SNAPSHOT_ANY_URL.test(url)) return jsonResponse(MARKET_SNAPSHOT_PAYLOAD);
    if (EXPIRIES_URL.test(url)) return jsonResponse(EXPIRIES_PAYLOAD);
    if (CHAIN_URL.test(url)) return jsonResponse(CHAIN_PAYLOAD);
    if (SECTOR_URL.test(url)) return jsonResponse(SECTOR_PAYLOAD);
    if (SECTOR_AMERICA_URL.test(url)) return jsonResponse(SECTOR_PAYLOAD);
    if (CATALYST_URL.test(url)) return jsonResponse(CATALYST_PAYLOAD);
    if (CATALYST_AMERICA_URL.test(url)) return jsonResponse(CATALYST_PAYLOAD);
    if (NEWS_SOURCES_URL.test(url)) return jsonResponse(NEWS_SOURCES_PAYLOAD);
    if (NEWS_URL.test(url)) return jsonResponse(NEWS_PAYLOAD);
    unexpected.push(url);
    throw new Error(`Unexpected network request in HomePage unit test: ${url}`);
  });
  return { mock, unexpected };
}

let fetchMock: ReturnType<typeof makeFetchMock>["mock"];
let unexpectedUrls: string[];

beforeEach(() => {
  sectionsPayload = { v: 1, sections: defaultSectionsConfig().sections };
  sectionScan.mockReset();
  sectionScan.mockResolvedValue(SECTION_SCAN_PAYLOAD);
  resetSectionPanels();
  const net = makeFetchMock();
  fetchMock = net.mock;
  unexpectedUrls = net.unexpected;
  vi.stubGlobal("fetch", fetchMock);
  // The snapshot hook persists rows in sessionStorage; start every test cold.
  sessionStorage.clear();
  __resetCatalystStore();
});

function envelope(
  config: Record<string, unknown>,
  saved: boolean,
): UserConfig<Record<string, unknown>> {
  return {
    scope: "window.home",
    version: 1,
    saved,
    updated_at: "rev-0",
    config,
  };
}

const win = (over: Partial<WindowState>): WindowState => ({
  id: "w",
  type: "sector.table",
  title: "CHART",
  x: 24,
  y: 24,
  w: 420,
  h: 260,
  z: 1,
  ...over,
});

function config(layouts: WindowLayout[], active: string): Record<string, unknown> {
  return { v: 1, active, layouts };
}

function makeTransport(saved?: Record<string, unknown>) {
  const get = vi
    .fn<SavedConfigTransport["get"]>()
    .mockResolvedValue(envelope(saved ?? {}, saved != null));
  const put = vi
    .fn<SavedConfigTransport["put"]>()
    .mockImplementation(async (_scope, cfg) => envelope(cfg as Record<string, unknown>, true));
  const del = vi
    .fn<SavedConfigTransport["del"]>()
    .mockResolvedValue({ scope: "window.home", deleted: true });
  return { transport: { get, put, del }, get, put, del };
}

function mountHome(transport: SavedConfigTransport, canvas: CanvasSize = CANVAS) {
  return render(() => (
    <UIProvider>
      <HomePage transport={transport} canvas={canvas} />
    </UIProvider>
  ));
}

/** Monitor is the default surface; desk tests opt in explicitly. */
function goDesk() {
  fireEvent.click(screen.getByTestId("home-view-desk"));
}

const VIEWPORT = { w: window.innerWidth, h: window.innerHeight };
/** Live shell: the viewport is larger than the window canvas (sidebar + toolbar). */
function stubViewport(w: number, h: number) {
  Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: w });
  Object.defineProperty(window, "innerHeight", { configurable: true, writable: true, value: h });
}

const box = (id: string) => screen.getByTestId(`window-${id}`) as HTMLElement;
const left = (id: string) => Number.parseFloat(box(id).style.left);
const requestedUrls = () => fetchMock.mock.calls.map(([url]) => String(url));

afterEach(() => {
  cleanup();
  resetSectionPanels();
  __resetCatalystStore();
  stubViewport(VIEWPORT.w, VIEWPORT.h);
  vi.unstubAllGlobals();
  expect(unexpectedUrls, `unexpected network calls: ${unexpectedUrls.join(", ")}`).toEqual([]);
});

describe("HOME window desk", () => {
  it("(seed) first visit shows a non-empty Main desk with named layout tabs", async () => {
    const { transport } = makeTransport();
    mountHome(transport);
    goDesk();

    // The empty state only appears after the mocked snapshot fetch has settled.
    await screen.findByTestId("market-heatmap-panel", {}, { timeout: 5000 });
    await screen.findByTestId("market-heatmap-empty", {}, { timeout: 5000 });
    expect(screen.getByTestId("market-heatmap-panel")).toBeInTheDocument();
    // Every desk window is a lazy chunk with its own boundary, so a settled
    // heatmap says nothing about the options window. Await it on its own or the
    // assertion races the dynamic import on a loaded runner.
    expect(await screen.findByTestId("options-chain-window")).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledWith(expect.stringMatching(SNAPSHOT_URL), expect.anything());
    expect(screen.getByTestId("home-layout-tab-main")).toHaveAttribute("aria-selected", "true");
    expect(screen.getByTestId("home-layout-tab-blank")).toBeInTheDocument();
    expect(screen.getByTestId("home-layout-tab-macro")).toBeInTheDocument();
    expect(screen.getByTestId("window-manager-canvas")).toBeInTheDocument();
  });

  it("(canvas) the first-run seed is normalised to the real canvas, not the viewport", async () => {
    stubViewport(1920, 950);
    const canvas = { w: 1740, h: 765 };
    const { transport } = makeTransport();
    mountHome(transport, canvas);
    goDesk();

    await screen.findByTestId("market-heatmap-panel");
    for (const id of ["market.heatmap-1", "options.chain-2"]) {
      const el = box(id);
      const right = Number.parseFloat(el.style.left) + Number.parseFloat(el.style.width);
      const bottom = Number.parseFloat(el.style.top) + Number.parseFloat(el.style.height);
      expect(right, `${id} right edge`).toBeLessThanOrEqual(canvas.w);
      expect(bottom, `${id} bottom edge`).toBeLessThanOrEqual(canvas.h);
    }
  });

  it("(add) the picker adds a window at a cascaded offset and persists it", async () => {
    const { transport, put } = makeTransport();
    mountHome(transport);
    goDesk();

    await screen.findByTestId("market-heatmap-panel");
    const seededX = left("options.chain-2");
    selectOption(screen.getByLabelText("Add window"), "sector.detail");

    await screen.findByTestId("sector-detail-panel");
    expect(left("sector.detail-3") - seededX).toBe(24);

    await waitFor(() => expect(put).toHaveBeenCalled(), { timeout: 2000 });
    const [scope, payload] = put.mock.lastCall!;
    expect(scope).toBe("window.home");
    const saved = payload as unknown as HomeWindowConfig;
    expect(saved.active).toBe("Main");
    expect(saved.layouts[0].windows.map((w) => w.type)).toEqual([
      "market.heatmap",
      "options.chain",
      "sector.detail",
    ]);
  });

  it("(reopen) closing a preset window and reopening it via the picker reuses the freed cell on the measured canvas", async () => {
    // No canvas prop: exactly the real app, where the size arrives from
    // WindowManager's measurement (happy-dom reports 0, so the viewport stub
    // is the measured box). The 1280x800 fallback would size the cascade
    // 666px wide; the measured 1538 box gives the freed cell's 770px.
    const canvas: CanvasSize = { w: 1538, h: 780 };
    stubViewport(canvas.w, canvas.h);
    const intraday = PRESETS.find((preset) => preset.id === "intraday")!;
    const cells = presetWindows(intraday, canvas);
    const types = ["sector.detail", "sector.table", "sector.movers", "market.heatmap"];
    const windows: WindowState[] = cells.map((cell, index) => ({
      ...cell,
      id: `${types[index]}-${index + 1}`,
      type: types[index],
      title: types[index],
    }));
    const { transport, put } = makeTransport(config([{ name: "Main", windows }], "Main"));
    render(() => (
      <UIProvider>
        <HomePage transport={transport} />
      </UIProvider>
    ));
    goDesk();
    await screen.findByTestId("sector-detail-panel");

    fireEvent.click(screen.getByTestId("window-close-sector.detail-1"));
    await waitFor(() => expect(screen.queryByTestId("sector-detail-panel")).not.toBeInTheDocument());

    selectOption(screen.getByLabelText("Add window"), "sector.detail");
    await screen.findByTestId("sector-detail-panel");

    const reopened = box("sector.detail-4");
    const rect = {
      x: Number.parseFloat(reopened.style.left),
      y: Number.parseFloat(reopened.style.top),
      w: Number.parseFloat(reopened.style.width),
      h: Number.parseFloat(reopened.style.height),
    };
    // All four cells: [board TL, tailwind BL, patterns TR, alerts BR].
    expect(rect).toEqual({
      x: cells[0].x,
      y: cells[0].y,
      w: cells[2].x - cells[0].x,
      h: cells[1].y - cells[0].y,
    });
    expect(rect.x + rect.w).toBeLessThanOrEqual(canvas.w);
    expect(rect.y + rect.h).toBeLessThanOrEqual(canvas.h);
    for (const neighbour of windows.slice(1)) {
      const el = box(neighbour.id);
      const other = {
        x: Number.parseFloat(el.style.left),
        y: Number.parseFloat(el.style.top),
        w: Number.parseFloat(el.style.width),
        h: Number.parseFloat(el.style.height),
      };
      const overlaps =
        rect.x < other.x + other.w &&
        other.x < rect.x + rect.w &&
        rect.y < other.y + other.h &&
        other.y < rect.y + rect.h;
      expect(overlaps, neighbour.id).toBe(false);
      // Neighbour rects are the preset cells, untouched by the reopen.
      expect(other).toEqual({ x: neighbour.x, y: neighbour.y, w: neighbour.w, h: neighbour.h });
    }

    await waitFor(() => expect(put).toHaveBeenCalled(), { timeout: 3000 });
    const saved = put.mock.lastCall![1] as unknown as HomeWindowConfig;
    const reopenedSaved = saved.layouts[0].windows.find((w) => w.id === "sector.detail-4")!;
    expect(reopenedSaved).toMatchObject(rect);
  });

  it("(h) named layout tabs persist and restore their windows separately", async () => {
    const { transport, put } = makeTransport(
      config(
        [
          { name: "Main", windows: [win({ id: "chart", type: "sector.table" })] },
          {
            name: "Blank",
            windows: [win({ id: "walls", type: "sector.movers", title: "WALLS" })],
          },
        ],
        "Main",
      ),
    );
    mountHome(transport);
    goDesk();

    await screen.findByTestId("sector-table-panel");
    expect(screen.queryByTestId("sector-movers-panel")).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId("home-layout-tab-blank"));
    expect(screen.getByTestId("sector-movers-panel")).toBeInTheDocument();
    expect(screen.queryByTestId("sector-table-panel")).not.toBeInTheDocument();

    selectOption(screen.getByLabelText("Add window"), "sector.detail");
    await screen.findByTestId("sector-detail-panel");

    fireEvent.click(screen.getByTestId("home-layout-tab-main"));
    expect(screen.getByTestId("sector-table-panel")).toBeInTheDocument();
    expect(screen.queryByTestId("sector-detail-panel")).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId("home-layout-tab-blank"));
    expect(screen.getByTestId("sector-movers-panel")).toBeInTheDocument();
    expect(screen.getByTestId("sector-detail-panel")).toBeInTheDocument();

    await waitFor(() => expect(put).toHaveBeenCalled(), { timeout: 2000 });
    const saved = put.mock.lastCall![1] as unknown as HomeWindowConfig;
    expect(saved.active).toBe("Blank");
    expect(saved.layouts.map((l) => l.name)).toEqual(["Main", "Blank"]);
    expect(saved.layouts[0].windows).toHaveLength(1);
    expect(saved.layouts[1].windows.map((w) => w.type)).toEqual(["sector.movers", "sector.detail"]);
  });

  it("(kbd) layout tabs use roving tabindex with wrapping arrows and automatic activation", async () => {
    const { transport } = makeTransport(
      config(
        [
          { name: "Main", windows: [win({ id: "chart", type: "sector.table" })] },
          { name: "Blank", windows: [win({ id: "walls", type: "sector.movers", title: "WALLS" })] },
          { name: "Macro", windows: [win({ id: "detail", type: "sector.detail" })] },
        ],
        "Main",
      ),
    );
    mountHome(transport);
    goDesk();
    await screen.findByTestId("sector-table-panel");

    // Re-query after every step: switching a layout clones the config
    // (HomePage setConfig), which remounts the tab buttons.
    const tab = (slug: string) => screen.getByTestId(`home-layout-tab-${slug}`);
    // Roving tabindex (shared Tabs pattern): Tab reaches the selected tab only.
    expect(tab("main")).toHaveAttribute("tabindex", "0");
    expect(tab("blank")).toHaveAttribute("tabindex", "-1");
    expect(tab("macro")).toHaveAttribute("tabindex", "-1");

    tab("main").focus();
    fireEvent.keyDown(tab("main"), { key: "ArrowRight" });
    expect(document.activeElement).toBe(tab("blank"));
    expect(tab("blank")).toHaveAttribute("aria-selected", "true");
    expect(tab("blank")).toHaveAttribute("tabindex", "0");
    expect(tab("main")).toHaveAttribute("aria-selected", "false");
    expect(screen.getByTestId("sector-movers-panel")).toBeInTheDocument();

    fireEvent.keyDown(tab("blank"), { key: "ArrowLeft" });
    expect(document.activeElement).toBe(tab("main"));
    expect(tab("main")).toHaveAttribute("aria-selected", "true");

    // Wraps at both ends, like the shared Tabs list.
    fireEvent.keyDown(tab("main"), { key: "ArrowLeft" });
    expect(document.activeElement).toBe(tab("macro"));
    expect(tab("macro")).toHaveAttribute("aria-selected", "true");
    fireEvent.keyDown(tab("macro"), { key: "ArrowRight" });
    expect(document.activeElement).toBe(tab("main"));
    expect(tab("main")).toHaveAttribute("aria-selected", "true");

    fireEvent.keyDown(tab("main"), { key: "End" });
    expect(document.activeElement).toBe(tab("macro"));
    fireEvent.keyDown(tab("macro"), { key: "Home" });
    expect(document.activeElement).toBe(tab("main"));
    expect(tab("main")).toHaveAttribute("aria-selected", "true");
  });

  it("(degrade) saved unknown panel types are dropped and rects are clamped", async () => {
    const { transport } = makeTransport(
      config(
        [
          {
            name: "Main",
            windows: [
              win({ id: "ghost", type: "removed.panel", title: "GONE" }),
              win({
                id: "walls",
                type: "sector.movers",
                title: "WALLS",
                x: 9999,
                y: -9999,
                w: -5,
                h: 0,
              }),
            ],
          },
        ],
        "Main",
      ),
    );
    mountHome(transport);
    goDesk();

    await screen.findByTestId("sector-movers-panel");
    expect(screen.queryByTestId("window-ghost")).not.toBeInTheDocument();
    const el = box("walls");
    expect(Number.parseFloat(el.style.left)).toBeLessThanOrEqual(CANVAS.w - 60);
    expect(el.style.top).toBe("0px");
    expect(Number.parseFloat(el.style.width)).toBeGreaterThanOrEqual(240);
  });

  it("(new screen) 'New screen' creates and switches to a fresh empty workspace", async () => {
    const { transport, put } = makeTransport(
      config([{ name: "Main", windows: [win({ id: "chart", type: "sector.table" })] }], "Main"),
    );
    mountHome(transport);
    goDesk();

    await screen.findByTestId("sector-table-panel");
    fireEvent.click(screen.getByTestId("home-new-screen"));

    expect(screen.getByTestId("home-layout-tab-screen-2")).toHaveAttribute("aria-selected", "true");
    expect(screen.queryByTestId("sector-table-panel")).not.toBeInTheDocument();
    await waitFor(() => expect(put).toHaveBeenCalled(), { timeout: 2000 });
    const saved = put.mock.lastCall![1] as unknown as HomeWindowConfig;
    expect(saved.layouts.map((l) => l.name)).toEqual(["Main", "Screen 2"]);
    expect(saved.active).toBe("Screen 2");
    expect(saved.layouts[1].windows).toEqual([]);
  });

  it("(chrome) toolbar has no free-text context inputs and a plain HOME title", () => {
    const { transport } = makeTransport();
    mountHome(transport);
    goDesk();

    const toolbar = screen.getByTestId("home-toolbar");
    expect(toolbar).toHaveTextContent("HOME");
    expect(toolbar).toHaveTextContent("Monitor");
    expect(toolbar).toHaveTextContent("Desk");
    const withinToolbar = within(toolbar);
    expect(withinToolbar.queryByTestId("home-symbol-input")).not.toBeInTheDocument();
    expect(withinToolbar.queryByTestId("home-expiry-input")).not.toBeInTheDocument();
    expect(withinToolbar.queryByLabelText("Symbol")).not.toBeInTheDocument();
    expect(withinToolbar.queryByLabelText("Expiry")).not.toBeInTheDocument();
    // The controls live in the options-chain window body, not the app chrome.
    // The expiry is a picker fed from the exchange listing, so it carries the
    // same testid but a different element type than the old text field.
    expect(screen.getByTestId("options-chain-window")).toBeInTheDocument();
    expect(screen.getByTestId("options-chain-symbol-input")).toBeInTheDocument();
    expect(screen.getByTestId("options-chain-expiry-input")).toBeInTheDocument();
  });

  it("(chrome) picker, layout tabs, Fit all and Lock stay present and keyboard reachable", () => {
    const { transport } = makeTransport();
    mountHome(transport);
    goDesk();

    expect(screen.getByLabelText("Add window").tagName).toBe("SELECT");
    for (const id of [
      "home-layout-tab-main",
      "home-layout-tab-blank",
      "home-layout-tab-macro",
      "home-new-screen",
    ]) {
      expect(screen.getByTestId(id).tagName).toBe("BUTTON");
    }

    const fitAll = screen.getByTestId("window-fit-all");
    expect(fitAll.tagName).toBe("BUTTON");
    expect(fitAll).toHaveTextContent("Fit all windows");

    const lock = screen.getByTestId("window-lock-toggle");
    expect(lock.tagName).toBe("BUTTON");
    expect(lock).toHaveTextContent("Lock");
  });

  it("(no context) adding a window still renders the panel with no context input", async () => {
    const { transport } = makeTransport();
    mountHome(transport);
    goDesk();

    await screen.findByTestId("market-heatmap-panel");
    const withinToolbar = within(screen.getByTestId("home-toolbar"));
    expect(withinToolbar.queryByTestId("home-symbol-input")).not.toBeInTheDocument();
    expect(withinToolbar.queryByTestId("home-expiry-input")).not.toBeInTheDocument();
    expect(withinToolbar.queryByLabelText("Symbol")).not.toBeInTheDocument();
    expect(withinToolbar.queryByLabelText("Expiry")).not.toBeInTheDocument();
    // No expiry in HOME context: the chain panel stays empty and never fetches.
    expect(requestedUrls().some((url) => CHAIN_URL.test(url))).toBe(false);

    selectOption(screen.getByLabelText("Add window"), "sector.detail");
    await screen.findByTestId("sector-detail-panel");
    expect(screen.getByTestId("sector-detail-select")).toBeInTheDocument();
    expect(screen.getByTestId("sector-detail-panel")).not.toHaveTextContent("2026-11-26");
  });

  it("(registry) HOME panels declare no external context requirements", () => {
    for (const spec of HOME_PANELS) {
      expect(spec.requires, spec.id).toEqual([]);
    }
  });

  it("(picker) the removed report stub panels are no longer offered", async () => {
    const { transport } = makeTransport();
    mountHome(transport);
    goDesk();

    await screen.findByTestId("market-heatmap-panel");
    const optionValues = Array.from(
      (screen.getByLabelText("Add window") as HTMLSelectElement).options,
    ).map((option) => option.value);
    for (const removed of ["report.chart", "report.walls", "report.breadth"]) {
      expect(optionValues, removed).not.toContain(removed);
    }
    // Positive guard so the negative assertion cannot pass on an empty picker.
    expect(optionValues).toContain("sector.table");
    expect(optionValues).toContain("sector.movers");
  });

  it("(degrade) a saved layout naming a removed report stub drops it and keeps the rest", () => {
    const raw = config(
      [
        {
          name: "Main",
          windows: [
            win({ id: "stale-chart", type: "report.chart", title: "CHART" }),
            win({ id: "real", type: "sector.table", title: "SECTOR PERFORMANCE" }),
          ],
        },
      ],
      "Main",
    );

    const normalized = normalizeHomeConfig(raw, CANVAS);
    expect(normalized).not.toBeNull();
    expect(normalized!.layouts[0].windows.map((w) => w.id)).toEqual(["real"]);
    expect(normalized!.layouts[0].windows[0].type).toBe("sector.table");
  });

  it("(sections) user sections enter the picker as section:<id> with their own title", async () => {
    const { transport } = makeTransport();
    mountHome(transport);
    goDesk();

    await screen.findByTestId("market-heatmap-panel");
    await waitFor(() => {
      const options = Array.from(
        (screen.getByLabelText("Add window") as HTMLSelectElement).options,
      );
      const option = options.find((candidate) => candidate.value === "section:vwap-reclaim");
      expect(option?.textContent).toBe("VWAP Reclaim");
    });
  });

  it("(sections) adding a section window mounts SectionTable with the scanned rows", async () => {
    const { transport, put } = makeTransport();
    mountHome(transport);
    goDesk();

    await screen.findByTestId("market-heatmap-panel");
    await waitFor(() =>
      expect(
        Array.from((screen.getByLabelText("Add window") as HTMLSelectElement).options)
          .some((option) => option.value === "section:vwap-reclaim"),
      ).toBe(true),
    );
    selectOption(screen.getByLabelText("Add window"), "section:vwap-reclaim");

    expect(await screen.findByTestId("window-section:vwap-reclaim-3")).toBeInTheDocument();
    await waitFor(
      () => expect(screen.getByTestId("section-window-vwap-reclaim")).toHaveTextContent("HDFCBANK"),
      { timeout: 3000 },
    );
    expect(sectionScan).toHaveBeenCalledWith(
      "india",
      [expect.objectContaining({ id: "vwap-reclaim" })],
      true,
    );
    await waitFor(() => expect(put).toHaveBeenCalled(), { timeout: 2000 });
    const saved = put.mock.lastCall![1] as unknown as HomeWindowConfig;
    expect(saved.layouts[0].windows.at(-1)?.type).toBe("section:vwap-reclaim");
  });

  it("(sections) a deleted section pinned in a saved layout degrades to a named empty state", async () => {
    const { transport } = makeTransport(
      config([
        {
          name: "Main",
          windows: [
            win({ id: "stale", type: "section:gone", title: "OLD SECTION" }),
            win({ id: "real", type: "sector.table", title: "SECTOR PERFORMANCE" }),
          ],
        },
      ], "Main"),
    );
    mountHome(transport);
    goDesk();

    expect(await screen.findByTestId("window-stale")).toBeInTheDocument();
    expect(await screen.findByTestId("section-panel-deleted-gone")).toHaveTextContent(
      "This section was deleted",
    );
    expect(screen.getByTestId("sector-table-panel")).toBeInTheDocument();
    expect(sectionScan).not.toHaveBeenCalled();
  });
});

describe("HOME monitor", () => {
  it("(targets) home chrome controls are at least 24px tall", async () => {
    const { transport } = makeTransport();
    mountHome(transport);

    expect(Number.parseFloat(screen.getByTestId("home-view-monitor").style.height)).toBeGreaterThanOrEqual(24);
    expect(Number.parseFloat(screen.getByTestId("home-view-desk").style.height)).toBeGreaterThanOrEqual(24);

    goDesk();
    expect(await screen.findByTestId("home-layout-tabs")).toBeInTheDocument();
    expect(screen.getByTestId("home-layout-tab-main").className).toContain("min-h-6");
    expect(screen.getByTestId("home-preset-menu-trigger").className).toContain("min-h-6");
    expect(screen.getByTestId("home-new-screen").className).toContain("min-h-6");
  });

  it("(default) Monitor is the first surface: pulse bar, session plan, no window manager", async () => {
    const { transport } = makeTransport();
    mountHome(transport);

    expect(screen.getByTestId("home-monitor-view")).toBeInTheDocument();
    expect(screen.getByTestId("home-pulse-bar")).toBeInTheDocument();
    expect(screen.getByTestId("home-session-plan")).toBeInTheDocument();
    expect(screen.getByTestId("home-view-monitor")).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByTestId("home-view-desk")).toHaveAttribute("aria-pressed", "false");
    expect(screen.queryByTestId("window-manager-canvas")).not.toBeInTheDocument();
    expect(screen.queryByTestId("home-layout-tabs")).not.toBeInTheDocument();

    // The page frame never scrolls; the monitor grid is the scroll owner.
    const page = screen.getByTestId("home-page");
    expect(page).toHaveClass("h-full", "min-h-0", "flex-col", "overflow-hidden");
    const monitor = screen.getByTestId("home-monitor-view");
    expect(monitor).toHaveClass("min-h-0", "flex-1", "overflow-y-auto");
    expect(monitor).toHaveAttribute("role", "region");

    await waitFor(() =>
      expect(screen.getByTestId("pulse-refresh")).toHaveTextContent("CONNECTED"),
    );
  });

  it("(toggle) Desk mounts the window manager and Monitor unmounts it", async () => {
    const { transport } = makeTransport();
    mountHome(transport);
    goDesk();

    expect(await screen.findByTestId("window-manager-canvas")).toBeInTheDocument();
    expect(screen.getByTestId("home-layout-tabs")).toBeInTheDocument();
    expect(screen.queryByTestId("home-monitor-view")).not.toBeInTheDocument();
    expect(screen.queryByTestId("home-pulse-bar")).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId("home-view-monitor"));
    expect(screen.getByTestId("home-monitor-view")).toBeInTheDocument();
    expect(screen.queryByTestId("window-manager-canvas")).not.toBeInTheDocument();
  });

  it("(preserve) toggling to Monitor and back keeps the saved desk and writes nothing", async () => {
    const saved = config(
      [{ name: "Main", windows: [win({ id: "chart", type: "sector.table" })] }],
      "Main",
    );
    const { transport, put } = makeTransport(saved);
    mountHome(transport);
    goDesk();

    expect(await screen.findByTestId("sector-table-panel")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("home-view-monitor"));
    expect(screen.queryByTestId("sector-table-panel")).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId("home-view-desk"));
    expect(await screen.findByTestId("sector-table-panel")).toBeInTheDocument();
    expect(put).not.toHaveBeenCalled();
  });

  it("(no writes) Monitor does not persist a window layout it never rendered", async () => {
    const { transport, put } = makeTransport();
    mountHome(transport);

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        expect.stringMatching(CATALYST_URL),
        expect.anything(),
      ),
    );
    expect(put).not.toHaveBeenCalled();
  });
});

describe("HOME panel settings persistence", () => {
  const metric = () =>
    screen.getByTestId("market-heatmap-metric").querySelector("select") as HTMLSelectElement;

  it("(e) rapid metric changes produce one debounced save, not one per change", async () => {
    const { transport, put } = makeTransport();
    mountHome(transport);
    goDesk();
    await screen.findByTestId("market-heatmap-panel");

    const before = put.mock.calls.length;
    fireEvent.input(metric(), { target: { value: "rsi" } });
    fireEvent.input(metric(), { target: { value: "pe_ratio" } });
    fireEvent.input(metric(), { target: { value: "pb_ratio" } });

    await waitFor(() => expect(put.mock.calls.length).toBe(before + 1), { timeout: 2500 });
    const saved = put.mock.lastCall![1] as unknown as HomeWindowConfig;
    expect(saved.layouts[0].windows[0].settings?.sizeBy).toBe("pb_ratio");
  });

  it("(f) each tab keeps its own heatmap settings across a tab switch", async () => {
    const saved = config(
      [
        {
          name: "Main",
          windows: [
            {
              ...win({ id: "hm-main", type: "market.heatmap", title: "HEATMAP" }),
              settings: { sizeBy: "rsi" },
            },
          ],
        },
        {
          name: "Blank",
          windows: [
            {
              ...win({ id: "hm-blank", type: "market.heatmap", title: "HEATMAP 2" }),
              settings: { sizeBy: "pe_ratio" },
            },
          ],
        },
      ],
      "Main",
    );
    const { transport } = makeTransport(saved);
    mountHome(transport);
    goDesk();

    await screen.findByTestId("market-heatmap-panel");
    expect(metric().value).toBe("rsi");

    fireEvent.click(screen.getByTestId("home-layout-tab-blank"));
    await waitFor(() => expect(metric().value).toBe("pe_ratio"));

    fireEvent.click(screen.getByTestId("home-layout-tab-main"));
    await waitFor(() => expect(metric().value).toBe("rsi"));
  });
});

describe("HOME bands yield to the open mobile drawer", () => {
  const rect = (top: number, bottom: number, left: number, right: number): DOMRect => ({
    top, bottom, left, right,
    width: right - left, height: bottom - top, x: left, y: top,
    toJSON: () => ({}),
  }) as DOMRect;
  const intersects = (a: DOMRect, b: DOMRect) =>
    a.top < b.top + b.height && a.top + a.height > b.top &&
    a.left < b.left + b.width && a.left + a.width > b.left;

  // Measured on a real 390 fixture with the drawer open. The tape cannot be
  // pushed below the catalyst band, so those bands must disappear instead.
  const tape = rect(168.39, 224.39, 8, 168);
  const toolbar = rect(60, 80, 16, 374);
  const pulse = rect(88, 174, 16, 374);
  const catalyst = rect(182, 542, 165, 320);

  afterEach(() => setMobileDrawerOpen(false));

  it("removes pulse + catalyst while the drawer is open and restores them on close", async () => {
    const { transport } = makeTransport();
    setMobileDrawerOpen(true);
    mountHome(transport);

    await waitFor(() => {
      expect(screen.queryByTestId("home-pulse-bar")).not.toBeInTheDocument();
      expect(screen.queryByTestId("monitor-region-catalyst")).not.toBeInTheDocument();
    });
    expect(screen.getByTestId("home-toolbar")).toBeInTheDocument();

    // Only the toolbar has a rect while the drawer is open: no tape overlap.
    expect(intersects(tape, toolbar)).toBe(false);
    for (const band of [pulse, catalyst]) {
      expect(intersects(tape, band)).toBe(true, "fixture rects must overlap before suppression");
    }

    setMobileDrawerOpen(false);
    await waitFor(() => {
      expect(screen.getByTestId("home-pulse-bar")).toBeInTheDocument();
      expect(screen.getByTestId("monitor-region-catalyst")).toBeInTheDocument();
    });
  });
});

describe("HOME market switcher", () => {
  // The chosen market persists in URL + storage; neither may leak into other
  // tests (the shell reads both on mount).
  const resetMarketSelection = () => {
    localStorage.removeItem("home.market");
    window.history.replaceState(null, "", "/");
  };
  beforeEach(resetMarketSelection);
  afterEach(resetMarketSelection);

  // @/ui Select puts data-testid on the wrapper div; the native select is
  // reached by its aria-label, like the panel picker tests above.
  const marketSelect = () => screen.getByLabelText("Home market") as HTMLSelectElement;

  it("(default) market dropdown defaults to INDIA and catalysts ask for india", async () => {
    const { transport } = makeTransport();
    mountHome(transport);

    expect(screen.getByTestId("home-market-select")).toBeInTheDocument();
    expect(marketSelect().value).toBe("india");
    const values = Array.from(marketSelect().options).map((option) => option.value);
    expect(values).toEqual(expect.arrayContaining(["india", "usa"]));
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(expect.stringMatching(CATALYST_URL), expect.anything()),
    );
  });

  it("(url) ?market=usa initialises the USA market", () => {
    window.history.replaceState(null, "", "/?market=usa");
    const { transport } = makeTransport();
    mountHome(transport);

    expect(marketSelect().value).toBe("usa");
  });

  it("(select) selecting USA persists URL + localStorage and refetches catalysts for america", async () => {
    const { transport } = makeTransport();
    mountHome(transport);
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(expect.stringMatching(CATALYST_URL), expect.anything()),
    );

    selectOption(marketSelect(), "usa");

    expect(localStorage.getItem("home.market")).toBe("usa");
    expect(new URLSearchParams(window.location.search).get("market")).toBe("usa");
    expect(screen.getByTestId("home-live")).toHaveTextContent("USA market selected");
    await waitFor(
      () =>
        expect(fetchMock).toHaveBeenCalledWith(
          expect.stringMatching(CATALYST_AMERICA_URL),
          expect.anything(),
        ),
      { timeout: 3000 },
    );
  });

  it("(desk) USA desk seeds the USA Monitor preset under the usa scope, with no options chain", async () => {
    const { transport, put } = makeTransport();
    mountHome(transport);
    goDesk();
    await screen.findByTestId("market-heatmap-panel", {}, { timeout: 5000 });

    selectOption(marketSelect(), "usa");

    // deskKey carries the market, so the frames rebuild on the switch. The
    // fresh USA seed is the USA Monitor preset: radar, heatmap, sector
    // heatmap and sector table (never the India-only news.feed).
    await screen.findByTestId("window-catalyst.radar-1");
    await screen.findByTestId("window-market.heatmap-2");
    await screen.findByTestId("window-sector.heatmap-3");
    await screen.findByTestId("window-sector.table-4");
    expect(screen.queryByTestId("window-options.chain-2")).not.toBeInTheDocument();
    expect(screen.queryByTestId("options-chain-window")).not.toBeInTheDocument();
    expect(screen.queryByTestId("window-news.feed-4")).not.toBeInTheDocument();
    // The heatmap follows the USA ctx universe.
    await waitFor(
      () => expect(requestedUrls().some((url) => url.includes("universe=us"))).toBe(true),
      { timeout: 3000 },
    );

    // The picker offers no options panels on a market without options.
    const pickerValues = Array.from(
      (screen.getByLabelText("Add window") as HTMLSelectElement).options,
    ).map((option) => option.value);
    expect(pickerValues.some((value) => value.startsWith("options."))).toBe(false);
    expect(pickerValues).toContain("sector.table");

    // The preset menu offers USA Monitor, not the India Monitor.
    fireEvent.click(await screen.findByTestId("home-preset-menu-trigger"));
    expect(await screen.findByTestId("home-preset-usa-monitor")).toBeInTheDocument();
    expect(screen.queryByTestId("home-preset-monitor")).toBeNull();

    selectOption(screen.getByLabelText("Add window"), "sector.detail");
    await screen.findByTestId("sector-detail-panel");
    await waitFor(() => {
      const saved = put.mock.lastCall?.[1] as unknown as HomeWindowConfig | undefined;
      expect(saved?.layouts[0].windows.map((w) => w.type)).toContain("sector.detail");
    }, { timeout: 3000 });
    const [scope, payload] = put.mock.lastCall!;
    expect(scope).toBe("window.home.usa");
    const saved = payload as unknown as HomeWindowConfig;
    expect(saved.layouts[0].windows.map((w) => w.type)).toEqual([
      "catalyst.radar",
      "market.heatmap",
      "sector.heatmap",
      "sector.table",
      "sector.detail",
    ]);
  });
});
