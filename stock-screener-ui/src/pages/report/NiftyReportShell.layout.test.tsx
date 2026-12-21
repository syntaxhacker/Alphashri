// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@solidjs/testing-library";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createSignal } from "solid-js";
import { TYPE_CLASS, UIProvider } from "@/ui";
import { REPORT_FONT } from "./reportTokens";
import { REPORT_STORE_PANEL_KEYS, REPORT_WINDOW_KEYS } from "./reportWindowTypes";

// The shell is a section-order contract here: every heavy section is stubbed
// so the test only sees the order the desk reader meets them in.
const [report, setReport] = createSignal<Record<string, unknown> | null>(null);
const [focus, setFocus] = createSignal(false);
const [desk, setDesk] = createSignal(false);
const [view, setView] = createSignal<"monitor" | "desk">("monitor");
const [updatedAtMs, setUpdatedAtMs] = createSignal<number | null>(null);
const [loadError, setLoadError] = createSignal<string | null>(null);
const [streamError, setStreamError] = createSignal<string | null>(null);
const [selMode, setSelMode] = createSignal<string>("live");
const [selDate, setSelDate] = createSignal<string>("");
const [selHistoryDates, setSelHistoryDates] = createSignal<string[]>([]);

// The windowed desk mounts the real report panel adapters, so the mock must
// answer every accessor they read — not just the ones the monitor shell uses.
const mockStore = {
  data: {
    error: () => loadError(),
    streamError,
    refresh: async () => {},
    report,
    loading: () => false,
    booted: () => true,
    tapeRows: () => [],
    effectiveBursts: () => [],
    tape: () => null,
    oiPoints: () => [],
    flipAt: () => null,
    visibleStrikes: () => [],
    atmStrike: () => null,
    oiScale: () => ({ maxCeOiChange: 0, maxPeOiChange: 0 }),
    oiWalls: () => ({ calls: [], puts: [] }),
    freshness: {
      updatedAtMs,
      nowMs: () => Date.now(),
      wsConnected: () => false,
      wsDownSinceMs: () => null,
      wsDownForMs: () => 0,
      marketClosed: () => true,
      isStale: () => false,
      staleMins: () => 0,
      nextUpdateAtMs: () => null,
      touchNow: () => {},
    },
  },
  // #197's shell reads these three; they were absent from #195's mock, so the
  // shell threw while resolving the replay label before any section painted.
  ui: {
    isDesk: desk,
    isWindowDesk: () => view() === "desk",
    reportView: view,
    setReportView: setView,
    handleReportViewChange: (value: string) => setView(value === "desk" ? "desk" : "monitor"),
    view: () => "chart",
    chartTf: () => "1m",
    chartSize: () => "fill",
    handleChartTf: () => {},
    handleChartSize: () => {},
    openChartFull: () => {},
    deskOpen: () => false,
    setDeskOpen: () => {},
    openMovers: () => {},
    overlayOpen: () => focus(),
    setOverlayOpen: (_key: string, next: boolean) => setFocus(next),
  },
  walls: {
    data: () => null,
    openDrawer: () => {},
  },
  replay: { frameT: () => undefined },
  selection: {
    mode: selMode,
    date: selDate,
    historyDates: selHistoryDates,
    symbol: () => "NIFTY",
    index: () => "nifty",
  },
};

vi.mock("./ReportContext", () => ({
  ReportProvider: (props: { children?: unknown }) => props.children,
  useNiftyReport: () => mockStore,
}));
vi.mock("./ReportToolbar", () => ({
  ReportToolbar: (props: { presetId?: string; onPresetChange?: (id: string) => void }) => (
    <div data-testid="toolbar-stub">
      <div data-testid="nifty-report-view-toggle" role="group" aria-label="Report view">
        <button
          type="button"
          data-testid="nifty-report-view-monitor"
          aria-pressed={view() === "monitor"}
          onClick={() => mockStore.ui.handleReportViewChange("monitor")}
        >
          MONITOR
        </button>
        <button
          type="button"
          data-testid="nifty-report-view-desk"
          aria-pressed={view() === "desk"}
          onClick={() => mockStore.ui.handleReportViewChange("desk")}
        >
          DESK
        </button>
      </div>
      <select
        data-testid="nifty-report-preset-select"
        aria-label="Report layout preset"
        value={props.presetId ?? ""}
        onChange={(event) => props.onPresetChange?.(event.currentTarget.value)}
      >
        <option value="focus">Focus</option>
        <option value="desk">Desk</option>
        <option value="flow">Flow</option>
        <option value="full">Full desk</option>
      </select>
    </div>
  ),
}));
vi.mock("./ReportKpiHero", () => ({
  ReportKpiHero: () => <div data-testid="nifty-kpi-hero" data-report-section="true" />,
}));
// Mirror the real facade's sibling shape: the stat strip followed by its tail
// sections. A single decision stub would hide the default-order siblings that
// used to paint above the hero and chart.
vi.mock("./ReportDecisionStrip", () => ({
  ReportDecisionStrip: () => (
    <>
      <div data-testid="nifty-stat-strip" data-report-section="true">
        <div data-testid="decision-stub"><button type="button" data-testid="decision-focus" /></div>
      </div>
      <div data-testid="nifty-flow-windows-disclosure" data-open="false">
        <div data-testid="nifty-flow-windows" />
      </div>
      <div data-testid="movers-strip" />
      <div data-testid="nifty-context-rail" />
      <div data-testid="nifty-setup-radar" />
    </>
  ),
}));
vi.mock("./ReportStrips", () => ({
  ReportStrips: () => <div data-testid="strips-stub"><button type="button" data-testid="strips-focus" /></div>,
}));
vi.mock("./ReportWorkspace", () => ({
  ReportWorkspace: () => (
    <div data-testid="workspace-stub">
      <div data-testid="nifty-chart-panel" />
      <button type="button" data-testid="workspace-focus" />
    </div>
  ),
}));
vi.mock("./ReportAnalytics", () => ({
  ReportAnalytics: () => <div data-testid="analytics-stub"><button type="button" data-testid="analytics-focus" /></div>,
}));
vi.mock("./ReportOverlays", () => ({ ReportOverlays: () => null }));
vi.mock("./NiftyFuturesPanel", () => ({
  NiftyFuturesPanel: () => <div data-testid="futures-stub"><button type="button" data-testid="flow-focus" /></div>,
}));
vi.mock("./NiftyItmPeFlow", () => ({
  NiftyItmPeFlowPanel: () => <div data-testid="itm-stub" />,
}));

const { NiftyReportShell } = await import("./NiftyReportShell");
// The desk is a lazy boundary now; warm it during collection so each test's
// first click resolves within the default findBy timeout instead of paying the
// whole module-graph transform inside the assertion window.
await import("./ReportWindowDesk");

function mount() {
  return render(() => (
    <UIProvider>
      <NiftyReportShell />
    </UIProvider>
  ));
}

function sectionOrder(): string[] {
  const root = screen.getByTestId("nifty-report-panel");
  return Array.from(root.querySelectorAll("[data-testid]"))
    .map((el) => el.getAttribute("data-testid") ?? "")
    .filter((id) =>
      ["decision-stub", "workspace-stub", "strips-stub", "analytics-stub"].includes(id),
    );
}

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({
      ok: true,
      status: 200,
      headers: { get: () => null },
      json: () => Promise.resolve({ chain: [], expiries: [], rows: [], sectors: [] }),
      text: () => Promise.resolve("{}"),
    }) as unknown as Response),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  setReport(null);
  setLoadError(null);
  setStreamError(null);
  setFocus(false);
  setDesk(false);
  setView("monitor");
  setUpdatedAtMs(null);
  setSelMode("live");
  setSelDate("");
  setSelHistoryDates([]);
});

describe("NiftyReportShell section order", () => {
  test("decision → chart → flow → strips → analytics", async () => {
    setReport({
      spot: 25_980,
      futures: { series: [], regime: "neutral" },
      itm_pe_flow: { series: [], top: [] },
    });
    mount();

    await screen.findByTestId("workspace-stub");
    expect(sectionOrder()).toEqual([
      "decision-stub",
      "workspace-stub",
      "strips-stub",
      "analytics-stub",
    ]);
  });

  test("mobile section DOM order is the focus sequence (WCAG 1.3.2 / 2.4.3)", async () => {
    setReport({
      spot: 25_980,
      futures: { series: [], regime: "neutral" },
      itm_pe_flow: { series: [], top: [] },
    });
    mount();
    await screen.findByTestId("workspace-stub");

    // Tab order follows the document when nothing carries a positive tabindex:
    // assert both the section sequence and the focusable sequence in the DOM.
    expect(sectionOrder()).toEqual([
      "decision-stub",
      "workspace-stub",
      "strips-stub",
      "analytics-stub",
    ]);

    const content = screen.getByTestId("nifty-report-content");
    const focusables = Array.from(
      content.querySelectorAll<HTMLElement>("button, [href], input, select, textarea, [tabindex]"),
    );
    expect(
      focusables
        .map((el) => el.getAttribute("data-testid"))
        .filter((id) => id?.endsWith("-focus")),
    ).toEqual(["decision-focus", "workspace-focus", "strips-focus", "analytics-focus"]);
    for (const el of content.querySelectorAll<HTMLElement>("[tabindex]")) {
      expect(Number(el.getAttribute("tabindex"))).toBeLessThanOrEqual(0);
    }
  });

  test("the two analytics panels never render above the chart", async () => {
    setReport({
      spot: 25_980,
      futures: { series: [], regime: "neutral" },
      itm_pe_flow: { series: [], top: [] },
    });
    mount();

    await screen.findByTestId("workspace-stub");
    expect(screen.queryByTestId("nifty-flow-above-chart")).not.toBeInTheDocument();
    expect(screen.queryByTestId("futures-stub")).not.toBeInTheDocument();
    expect(screen.queryByTestId("itm-stub")).not.toBeInTheDocument();
  });

  test("the shell leaves the single decision band to the strip", async () => {
    setReport({ spot: 25_980 });
    mount();

    await screen.findByTestId("workspace-stub");
    expect(screen.queryByTestId("nifty-kpi-hero")).not.toBeInTheDocument();
    expect(screen.getByTestId("decision-stub")).toBeInTheDocument();
  });

  test("the chart focus state is a data attribute on the shell, not an unmount", async () => {
    setReport({ spot: 25_980 });
    mount();

    const panel = screen.getByTestId("nifty-report-panel");
    expect(panel).toHaveAttribute("data-chart-focus", "false");
    setFocus(true);
    expect(panel).toHaveAttribute("data-chart-focus", "true");
    expect(screen.getByTestId("nifty-chart-focus-exit")).toBeInTheDocument();
    expect(screen.getByTestId("workspace-stub")).toBeInTheDocument();
    setFocus(false);
    expect(panel).toHaveAttribute("data-chart-focus", "false");
  });

  test("clicking the chart plot does not open chart focus", async () => {
    setReport({ spot: 25_980 });
    mount();

    const panel = await screen.findByTestId("nifty-report-panel");
    const chart = await screen.findByTestId("nifty-chart-panel");
    expect(panel).toHaveAttribute("data-chart-focus", "false");
    fireEvent.click(chart);
    expect(panel).toHaveAttribute("data-chart-focus", "false");
    expect(screen.queryByTestId("nifty-chart-focus-exit")).not.toBeInTheDocument();
  });

  test("the report content is the single scroll owner in desk mode", async () => {
    setDesk(true);
    setReport({ spot: 25_980 });
    try {
      mount();

      const content = screen.getByTestId("nifty-report-content");
      expect(content.className).toContain("overflow-y-auto");
      expect(content.style.overflowY).toBe("auto");
      expect(content.className).toContain("overflow-x-hidden");
      expect(content.style.overflowX).toBe("hidden");
      // The collapsed walls rail sits in a content-sized bottom track, so the
      // chart row absorbs the slack instead of leaving a dead band above the dock.
      expect(content.className).toContain("min-[1200px]:grid-rows-[auto_minmax(0,1fr)_auto]");
      expect(content.className).not.toContain("minmax(0,30fr)");
      expect(screen.getByTestId("nifty-report-panel").style.overflow).toBe("hidden");
    } finally {
      setDesk(false);
    }
  });
});

describe("NiftyReportShell workspace switch", () => {
  test("the chart-first monitor is the default and DESK swaps in the windowed workspace", async () => {
    setReport({
      spot: 25_980,
      futures: { series: [], regime: "neutral" },
      itm_pe_flow: { series: [], top: [] },
    });
    mount();
    await screen.findByTestId("workspace-stub");

    expect(screen.getByTestId("nifty-report-view-monitor")).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByTestId("nifty-report-view-desk")).toHaveAttribute("aria-pressed", "false");
    expect(screen.queryByTestId("report-window-desk")).not.toBeInTheDocument();
    expect(screen.getByTestId("nifty-report-content")).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("nifty-report-view-desk"));
    expect(screen.getByTestId("nifty-report-view-desk")).toHaveAttribute("aria-pressed", "true");
    const desk = await screen.findByTestId("report-window-desk");
    expect(desk).toBeInTheDocument();
    expect(screen.getByTestId("window-manager-canvas")).toBeInTheDocument();
    expect(screen.queryByTestId("nifty-report-content")).not.toBeInTheDocument();

    // The first desk visit opens all six registered report panels. Preset ids
    // are `${type}-${ordinal}`, so match by the registry-owned type prefix.
    for (const key of REPORT_WINDOW_KEYS) {
      expect(await screen.findByTestId(new RegExp(`^window-${key}-\\d+$`))).toBeInTheDocument();
    }
    expect(screen.getAllByRole("region")).toHaveLength(REPORT_WINDOW_KEYS.length);

    fireEvent.click(screen.getByTestId("nifty-report-view-monitor"));
    expect(screen.queryByTestId("report-window-desk")).not.toBeInTheDocument();
    expect(screen.getByTestId("nifty-report-content")).toBeInTheDocument();
    expect(screen.getByTestId("workspace-stub")).toBeInTheDocument();
  });

  test("the shell injects the live report store into store-dependent window panels", async () => {
    // A closed session parks the movers adapter on its named empty state
    // instead of polling a live endpoint; the reason still proves the store
    // reached the adapter rather than its no-store fallback.
    setReport({ spot: 25_980, market: { is_open: false } });
    mount();
    fireEvent.click(screen.getByTestId("nifty-report-view-desk"));

    const realContent: Record<(typeof REPORT_STORE_PANEL_KEYS)[number], string> = {
      chart: "nifty-chart-panel",
      walls: "walls-empty",
      flow: "flow-empty",
      movers: "movers-empty",
    };
    for (const key of REPORT_STORE_PANEL_KEYS) {
      const windowBody = await screen.findByTestId(`report-${key}-window`);
      expect(windowBody, key).toBeInTheDocument();
      expect(await screen.findByTestId(realContent[key]), key).toBeInTheDocument();
      expect(windowBody, key).not.toHaveTextContent(/Report store not connected/i);
    }
    // Standalone panels own their data path: real windows with their own named
    // empty states, never the report-store dependency placeholder.
    for (const key of ["chain", "analytics"]) {
      expect(await screen.findByTestId(`report-${key}-window`)).toBeInTheDocument();
      expect(screen.getByTestId(`report-${key}-window-empty`)).toBeInTheDocument();
    }
  });

  test("an emptied desk is honored and paints the report-window empty state", async () => {
    setReport({ spot: 25_980 });
    mount();
    fireEvent.click(screen.getByTestId("nifty-report-view-desk"));
    await screen.findByTestId("window-manager-canvas");

    for (;;) {
      const close = document.querySelector<HTMLElement>('[data-testid^="window-close-"]');
      if (!close) break;
      fireEvent.click(close);
    }
    expect(await screen.findByTestId("report-window-empty")).toBeInTheDocument();
    expect(screen.getByTestId("report-window-empty")).toHaveAttribute("role", "status");
    expect(screen.queryAllByRole("region")).toHaveLength(0);
  });

  test("the preset picker resolves geometry through the shell before the desk consumes it", async () => {
    setReport({ spot: 25_980 });
    mount();
    fireEvent.click(screen.getByTestId("nifty-report-view-desk"));
    await screen.findByTestId("window-manager-canvas");

    const picker = screen.getByTestId("nifty-report-preset-select") as HTMLSelectElement;
    fireEvent.change(picker, { target: { value: "focus" } });

    expect(screen.getAllByRole("region")).toHaveLength(1);
    expect(screen.getByRole("region", { name: "INDEX CHART" })).toBeInTheDocument();
    expect(picker).toHaveValue("focus");
  });
});

describe("NiftyReportShell KPI strip", () => {
  test("desktop strip layout is untouched (overrides are max-width gated)", async () => {
    setReport({ spot: 25_980 });
    mount();

    const panel = screen.getByTestId("nifty-report-panel");
    const narrowRules = panel.className.split(" ").filter((c) => c.includes("max-[600px]"));
    expect(narrowRules.length).toBeGreaterThan(0);
    for (const rule of narrowRules) expect(rule).toContain("max-[600px]:");
  });
});

describe("NiftyReportShell shared-scale contract", () => {
  test("the replay banner uses the shared type floor, not the legacy 11px step", async () => {
    setReport({ spot: 25_980 });
    const liveMode = mockStore.selection.mode;
    mockStore.selection.mode = () => "eod";
    try {
      mount();
      const banner = await screen.findByTestId("nifty-replay-mode-banner");
      expect(banner.className).toContain(TYPE_CLASS.micro);
      expect(banner.className).not.toContain("text-[11px]");
    } finally {
      mockStore.selection.mode = liveMode;
    }
  });

  test("shell radii come from the terminal vocabulary, never an arbitrary 8/12", () => {
    const source = readFileSync(
      join(process.cwd(), "src/pages/report/NiftyReportShell.tsx"),
      "utf8",
    );
    expect(source).toContain("REPORT_RADIUS.xs");
    expect(source).not.toContain('"border-radius": "8px"');
    expect(source).not.toContain('"border-radius": "12px"');
  });
});

describe("NiftyReportShell composition", () => {
  test("the shell leaves the decision strip's primary call and disclosures alone", async () => {
    setReport({ spot: 25_980 });
    mount();
    await screen.findByTestId("workspace-stub");

    const cls = screen.getByTestId("nifty-report-panel").className;
    // The decision strip renders the default-visible hero verdict; the shell
    // must not force its secondary "MORE STATS" disclosure open, hide its
    // toggle, or duplicate the call in another band.
    expect(cls).not.toContain("nifty-verdict-disclosure']_[data-testid='nifty-live-tape-content']]:flex!");
    expect(cls).not.toContain("nifty-verdict-disclosure']_[data-testid='nifty-live-tape-toggle']]:hidden!");
    expect(cls).not.toContain("nifty-flow-windows-disclosure']_[data-testid='nifty-live-tape-content']]:flex!");
  });

  test("DOM order is hero → decision → chart → strips → analytics", async () => {
    setReport({
      spot: 25_980,
      futures: { series: [], regime: "neutral" },
      itm_pe_flow: { series: [], top: [] },
    });
    mount();
    await screen.findByTestId("workspace-stub");

    expect(sectionOrder()).toEqual([
      "decision-stub",
      "workspace-stub",
      "strips-stub",
      "analytics-stub",
    ]);
  });
});

describe("NiftyReportShell focus order", () => {
  function mountFull() {
    setReport({
      spot: 25_980,
      futures: { series: [], regime: "neutral" },
      itm_pe_flow: { series: [], top: [] },
    });
    mount();
  }

  test("focus follows the unchanged DOM sequence; no positive tabindex shortcut", async () => {
    mountFull();
    await screen.findByTestId("workspace-stub");

    const panel = screen.getByTestId("nifty-report-panel");
    const positive = Array.from(panel.querySelectorAll("[tabindex]")).filter(
      (el) => Number(el.getAttribute("tabindex")) > 0,
    );
    expect(positive).toEqual([]);

    const ids = Array.from(panel.querySelectorAll("[data-testid]")).map(
      (el) => el.getAttribute("data-testid") ?? "",
    );
    expect(ids.indexOf("decision-stub")).toBeLessThan(
      ids.indexOf("nifty-flow-windows-disclosure"),
    );
    expect(ids.indexOf("nifty-flow-windows-disclosure")).toBeLessThan(ids.indexOf("movers-strip"));
    expect(ids.indexOf("movers-strip")).toBeLessThan(ids.indexOf("nifty-context-rail"));
    expect(ids.indexOf("nifty-context-rail")).toBeLessThan(ids.indexOf("workspace-stub"));
  });
});

describe("NiftyReportShell spacing rhythm", () => {
  test("toolbar, replay band and KPI hero use deliberate 8/12 spacings", async () => {
    setReport({
      spot: 25_980,
      futures: { series: [], regime: "neutral" },
      itm_pe_flow: { series: [], top: [] },
    });
    const liveMode = mockStore.selection.mode;
    mockStore.selection.mode = () => "eod";
    try {
      mount();

      const toolbarWrap = screen
        .getByTestId("toolbar-stub")
        .closest("[data-report-section]") as HTMLElement;
      expect(toolbarWrap.className).toContain("pb-2"); // 8px below the toolbar hairline

      const banner = screen.getByTestId("nifty-replay-mode-banner");
      expect(banner.className).toContain("px-3");
      expect(banner.className).toContain("gap-x-2");
      expect(banner.style.height).toBe("24px");

      expect(screen.queryByTestId("nifty-kpi-hero")).not.toBeInTheDocument();
      expect(screen.queryByTestId("nifty-flow-above-chart")).not.toBeInTheDocument();
    } finally {
      mockStore.selection.mode = liveMode;
    }
  });

  test("the replay band is a 16px title over a 12px note, not equal-weight micro text", async () => {
    setReport({ spot: 25_980 });
    const liveMode = mockStore.selection.mode;
    mockStore.selection.mode = () => "eod";
    try {
      mount();
      const banner = screen.getByTestId("nifty-replay-mode-banner");
      const [title, note] = Array.from(banner.children) as HTMLElement[];
      expect(title.style.fontSize).toBe(`${REPORT_FONT.value}px`);
      expect(title.style.fontWeight).toBe("800");
      expect(note.style.fontSize).toBe(`${REPORT_FONT.micro}px`);
      expect(note.style.color).not.toBe(title.style.color);
    } finally {
      mockStore.selection.mode = liveMode;
    }
  });

  test("the replay strip is 24px with time and one active note, no empty placeholders", async () => {
    setReport({ spot: 25_980 });
    const liveMode = mockStore.selection.mode;
    mockStore.selection.mode = () => "eod";
    try {
      mount();
      const banner = screen.getByTestId("nifty-replay-mode-banner");
      expect(banner.style.height).toBe("24px");
      expect(banner.style.minHeight).toBe("24px");
      expect(banner.textContent).not.toContain("Not captured in replay");
      expect(banner.children).toHaveLength(2);
      expect(banner.textContent).toMatch(/REPLAY/);
    } finally {
      mockStore.selection.mode = liveMode;
    }
  });

  test("the shell does not paint a second KPI hero above the strip", async () => {
    setReport({ spot: 25_980 });
    mount();
    await screen.findByTestId("workspace-stub");
    expect(screen.queryByTestId("nifty-kpi-hero")).not.toBeInTheDocument();
  });
});

describe("NiftyReportShell no-payload reason", () => {
  // 2026-11-25 15:55Z = 21:25 IST on the 25th — the same clock the toolbar
  // prints as `SNAPSHOT 21:25` when the feed is closed.
  const SNAPSHOT_MS = Date.parse("2026-11-25T15:55:00Z");

  const TITLE = "No report for this selection";

  function reasonBand(text: string) {
    const empty = screen.getByTestId("nifty-report-empty");
    const reason = screen.getByTestId("nifty-report-empty-reason");
    expect(empty).toBeInTheDocument();
    expect(reason).toHaveTextContent(text);
    // D5: the reason is a separate line of copy, never a second printing of
    // the title. Both the snapshot and no-snapshot branches must read as a
    // title plus one distinct explanation.
    const title = empty.children[0] as HTMLElement;
    expect(title).toHaveTextContent(TITLE);
    expect(reason.textContent).not.toBe(title.textContent);
    expect(reason.textContent).not.toContain(TITLE);
    expect(reason).toHaveClass("text-ui-micro");
    expect(reason.className).toContain("whitespace-normal");
    expect(reason.className).not.toContain("border");
    // One hairline rail on the band (happy-dom serialises the shorthand as
    // longhands), nothing on the other edges or its children: no nested card.
    expect(empty.style.borderLeftWidth).toBe("2px");
    expect(empty.style.borderLeftStyle).toBe("solid");
    expect(empty.style.borderLeftColor).not.toBe("");
    for (const edge of ["Top", "Right", "Bottom"]) {
      expect(empty.style[`border${edge}Width` as keyof typeof empty.style]).toBe("");
    }
    expect(empty.children).toHaveLength(2);
    for (const child of Array.from(empty.children) as HTMLElement[]) {
      expect(child.getAttribute("style") ?? "").not.toContain("border");
    }
    return { empty, reason };
  }

  test("names the recorded snapshot's session/as-of at 1600", () => {
    setUpdatedAtMs(SNAPSHOT_MS);
    mount();

    const { empty } = reasonBand(
      "Snapshot 21:25 · 2026-11-25 — no live report for this selection",
    );
    expect(empty.className).toContain("px-3");
  });

  test("states a distinct failure reason when no snapshot is available at 1600", () => {
    setUpdatedAtMs(null);
    mount();

    const { empty } = reasonBand("The report request failed. Retry or pick another selection.");
    expect(empty.className).toContain("px-3");
  });

  test("EOD for today with no report yet names today plus the last available date, not a failure", () => {
    const today = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
    setSelMode("eod");
    setSelDate(today);
    setSelHistoryDates(["2026-12-11"]);
    setUpdatedAtMs(null);
    mount();

    const { empty } = reasonBand("No EOD report for today yet. Last available: 2026-12-11.");
    expect(empty.className).toContain("px-3");
    expect(screen.queryByTestId("nifty-report-error")).toBeNull();
  });

  test("EOD for a past missing date names that date, not a failure", () => {
    setSelMode("eod");
    setSelDate("2026-10-11");
    setSelHistoryDates(["2026-10-09"]);
    setUpdatedAtMs(null);
    mount();

    reasonBand("No EOD report for 2026-10-11. Last available: 2026-10-09.");
    expect(screen.queryByTestId("nifty-report-error")).toBeNull();
  });

});

describe("NiftyReportShell error and loading states", () => {
  test("a load failure shows one fixed-copy banner, no empty-state duplicate, detail only in console", () => {
    const detail = "evidence fixture: Nifty report feed down";
    const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    setLoadError(detail);
    try {
      mount();

      const banner = screen.getByTestId("nifty-report-error");
      expect(banner).toBeInTheDocument();
      expect(screen.getByTestId("nifty-report-error-message")).toHaveTextContent(
        "The report could not be loaded. Try again.",
      );
      // Raw detail is diagnostics: nowhere in the rendered copy...
      expect(document.body.textContent).not.toContain(detail);
      expect(document.body.textContent).not.toContain("evidence fixture");
      // ...and exactly one failure message: no empty state beneath the banner.
      expect(screen.queryByTestId("nifty-report-empty")).toBeNull();
      expect(screen.queryByTestId("nifty-report-loading")).toBeNull();
      expect(screen.getByTestId("nifty-report-error-retry")).toBeInTheDocument();
      // ...while the detail reaches the console.
      expect(consoleSpy).toHaveBeenCalledWith(expect.stringContaining("[nifty-report]"), detail);
    } finally {
      consoleSpy.mockRestore();
    }
  });

  test("a stream error shows its message in the stream banner, clear of the load banner", () => {
    mount();

    expect(screen.queryByTestId("report-stream-error")).toBeNull();
    setStreamError("websocket closed by server (1008: policy violation)");
    const banner = screen.getByTestId("report-stream-error");
    expect(banner).toHaveAttribute("role", "alert");
    expect(banner).toHaveTextContent("websocket closed by server (1008: policy violation)");
    expect(screen.queryByTestId("nifty-report-error")).toBeNull();

    // Empty string passes through the memo but is falsy for the Show gate.
    setStreamError("");
    expect(screen.queryByTestId("report-stream-error")).toBeNull();

    setStreamError(null);
    expect(screen.queryByTestId("report-stream-error")).toBeNull();
  });

  test("without a load error the empty state still owns the no-payload reason", () => {
    setUpdatedAtMs(null);
    mount();

    expect(screen.queryByTestId("nifty-report-error")).toBeNull();
    expect(screen.getByTestId("nifty-report-empty-reason")).toHaveTextContent(
      "The report request failed. Retry or pick another selection.",
    );
  });

  test("the loading block is centred and inset with a legible label and a real spinner", () => {
    const liveLoading = mockStore.data.loading;
    (mockStore.data as { loading: () => boolean }).loading = () => true;
    try {
      mount();

      const loading = screen.getByTestId("nifty-report-loading");
      expect(loading).toBeInTheDocument();
      expect(loading).toHaveAttribute("role", "status");
      // Centred column with a phone inset — the spinner keeps its own size
      // instead of stretching to the row edge.
      expect(loading.className).toContain("items-center");
      expect(loading.className).toContain("justify-center");
      expect(loading.className).toContain("px-4");
      const spinner = screen.getByRole("progressbar");
      expect(spinner).toBeInTheDocument();
      expect(spinner.parentElement).toBe(loading);
      const label = within(loading).getByText("Loading index report");
      expect(label).toBeInTheDocument();
      expect(screen.queryByTestId("nifty-report-empty")).toBeNull();
      expect(screen.queryByTestId("nifty-report-error")).toBeNull();
    } finally {
      (mockStore.data as { loading: () => boolean }).loading = liveLoading;
    }
  });
});
