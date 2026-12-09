// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { createSignal, Show } from "solid-js";

import type { ArmedAlert } from "./niftyReportStore.types";
import type { NiftyArmingEvent, NiftyBlast } from "@/api/reportNifty";
import type { MarketAlert } from "@/components/notifications/MarketAlertCard";
import type { OiPoint } from "./niftyFlowRead";
import type { PreMoveScore } from "./niftyPreMove";
import { NEGATIVE, POSITIVE } from "@/ui/palette";
import { ReportAlertPanel } from "./ReportAlertPanel";

const now = (offset = 0) => Date.now() + offset;

const harness = vi.hoisted(() => ({ store: {} as Record<string, unknown> }));
const fetchArmingMock = vi.hoisted(() => vi.fn());
const fetchBlastsMock = vi.hoisted(() => vi.fn());
vi.mock("./ReportContext", () => ({ useNiftyReport: () => harness.store }));
vi.mock("@/api/reportNifty", () => ({
  fetchNiftyArmingHistory: fetchArmingMock,
  fetchNiftyBlasts: fetchBlastsMock,
}));
vi.mock("@/components/notifications/MarketAlertCard", () => ({
  formatAlertTime: (ts: number) => `[${new Date(ts).toISOString()}]`,
  formatAlertHm: (ts: number) => new Date(ts).toISOString().slice(11, 16),
}));

const panelOpen = createSignal(false);
const arming = createSignal<ArmedAlert[]>([]);
const trail = createSignal<MarketAlert[]>([]);
const blasts = createSignal<NiftyBlast[]>([]);
const mode = createSignal<"live" | "eod">("live");
const date = createSignal("");
const symbol = createSignal<string>("NIFTY");
const oiPoints = createSignal<OiPoint[]>([]);
const tapeRows = createSignal<Array<Record<string, unknown>>>([]);
const preMove = createSignal<PreMoveScore>({
  score: 0,
  max: 11,
  state: "quiet",
  reasons: [],
  components: [],
});
const preMoveDown = createSignal<PreMoveScore>({
  score: 0,
  max: 11,
  state: "quiet",
  reasons: [],
  components: [],
});

function mountStore() {
  harness.store = {
    data: {
      oiPoints: () => oiPoints[0](),
      tapeRows: () => tapeRows[0](),
      preMove: () => preMove[0](),
      preMoveDown: () => preMoveDown[0](),
    },
    selection: {
      mode: () => mode[0](),
      date: () => date[0](),
      symbol: () => symbol[0](),
    },
    alerts: {
      armingTrail: () => arming[0](),
      displayedTrail: () => [...trail[0]()].sort((a, b) => b.ts - a.ts).slice(0, 5),
      criticalOnly: () => false,
      toggleCriticalOnly: () => {},
      soundMuted: () => false,
      toggleSound: () => {},
      clearTrail: () => trail[1]([]),
      clearArmingTrail: () => arming[1]([]),
      blastTrail: () => blasts[0](),
      clearBlastTrail: () => blasts[1]([]),
      alertsPanelOpen: () => panelOpen[0](),
      setAlertsPanelOpen: (next: boolean) => panelOpen[1](next),
    },
  };
}

/** Today's date in IST, computed independently of the component. */
const todayIST = () =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date());

function renderPanel(opened = true) {
  panelOpen[1](opened);
  mountStore();
  render(() => (
    <Show when={panelOpen[0]()}>
      <ReportAlertPanel onClose={() => panelOpen[1](false)} />
    </Show>
  ));
  mountStore();
}

describe("ReportAlertPanel", () => {
  beforeEach(() => {
    window.localStorage.clear();
    fetchArmingMock.mockResolvedValue({ date: "", count: 0, events: [] });
    fetchBlastsMock.mockResolvedValue([]);
  });

  afterEach(() => {
    cleanup();
    window.localStorage.clear();
    vi.useRealTimers();
    panelOpen[1](false);
    arming[1]([]);
    trail[1]([]);
    blasts[1]([]);
    mode[1]("live");
    date[1]("");
    symbol[1]("NIFTY");
    oiPoints[1]([]);
    tapeRows[1]([]);
    preMove[1]({ score: 0, max: 11, state: "quiet", reasons: [], components: [] });
    preMoveDown[1]({ score: 0, max: 11, state: "quiet", reasons: [], components: [] });
    vi.clearAllMocks();
  });

  test("renders the fixed dialog with header, count and close button", () => {
    renderPanel();

    const panel = screen.getByTestId("report-alert-panel");
    expect(panel).toHaveAttribute("role", "dialog");
    expect(panel).toHaveAttribute("aria-label", "Index Report alert log");
    expect(panel.className).toContain("bg-fin-surface");
    expect(panel.style.zIndex).toBe("1500");
    expect(screen.getByTestId("report-alert-header")).toHaveTextContent("Alert log");
    expect(screen.getByTestId("report-alert-count")).toHaveTextContent("0 total");
    expect(screen.getByTestId("report-alert-close")).toBeInTheDocument();
    expect(document.activeElement).toBe(panel);

    expect(screen.getByTestId("report-alert-sound")).toBeInTheDocument();
    expect(screen.getByTestId("report-alert-critical")).toBeInTheDocument();
    expect(screen.getByTestId("report-alert-clear")).toBeInTheDocument();
    expect(screen.getByTestId("report-alert-note")).toHaveTextContent(
      "Session log — arming, fast moves and OI bursts for this report session.",
    );
    expect(screen.getByTestId("report-alert-section-arming-label")).toHaveTextContent("Setup arming");
    expect(screen.getByTestId("report-alert-arming-source")).toHaveTextContent("Live session");
    expect(screen.getByTestId("report-alert-arming-empty")).toHaveTextContent(
      "No arming events yet",
    );
    // Live mode now reads today's backend arming log so a reload keeps the day.
    expect(fetchArmingMock).toHaveBeenCalledWith(todayIST(), 200, expect.any(AbortSignal));
    expect(screen.getByTestId("report-alert-section-oi-label")).toHaveTextContent("OI bursts");
    expect(screen.getByTestId("report-alert-oi-empty")).toHaveTextContent("No OI bursts yet");
    expect(screen.getByTestId("report-alert-log-wrap")).toBeInTheDocument();
    expect(screen.getByTestId("report-alert-oi-empty")).toHaveTextContent(
      "No OI bursts yet",
    );
    expect(screen.queryByTestId("report-alert-list")).toBeNull();
    expect(screen.getByTestId("report-alert-section-fast-label")).toHaveTextContent("Fast moves");
    expect(screen.getByTestId("report-alert-fast-empty")).toHaveTextContent(
      "No fast-move blasts yet",
    );
  });

  test("lists arming events newest-first with time, score and reasons", () => {
    const tB = now(60_000);
    const tA = now(0);
    arming[1]([
      { id: "b", t: tB, score: 9, max: 11, reasons: ["pressure up", "puts sold"] },
      { id: "a", t: tA, score: 3, max: 11, reasons: ["puts sold"] },
    ]);
    renderPanel();

    const rows = screen.getAllByTestId("report-alert-arming-row");
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveTextContent("9 / 11");
    expect(rows[0]).toHaveTextContent("pressure up · puts sold");
    expect(rows[1]).toHaveTextContent("3 / 11");
    expect(rows[1]).toHaveTextContent("puts sold");

    const times = screen.getAllByTestId("report-alert-arming-time");
    expect(times).toHaveLength(2);
    expect(times[0]).toHaveTextContent(`[${new Date(tB).toISOString()}]`);
    expect(times[1]).toHaveTextContent(`[${new Date(tA).toISOString()}]`);
    expect(screen.queryByTestId("report-alert-arming-empty")).toBeNull();
  });

  test("renders the live flow: spot sparkline, 10s strip, flowchart and PRE line", () => {
    oiPoints[1]([
      { t: "2026-11-18T10:00:00+05:30", ce: 1_000_000, pe: 900_000, spot: 24_480 },
      { t: "2026-11-18T10:00:10+05:30", ce: 1_010_000, pe: 895_000, spot: 24_492.5 },
      { t: "2026-11-18T10:00:20+05:30", ce: 1_020_000, pe: 890_000, spot: 24_518.5 },
    ]);
    tapeRows[1]([
      { t: "2026-11-18T10:00:00+05:30", call_doi: 1_000_000, put_doi: 900_000, net_gex: 12 },
      { t: "2026-11-18T10:01:00+05:30", call_doi: 1_200_000, put_doi: 880_000, net_gex: -8 },
    ]);
    preMove[1]({
      score: 1,
      max: 11,
      state: "quiet",
      reasons: ["puts sold"],
      components: [
        { key: "put-writing", label: "puts sold", points: 1, detail: "18/30 of the last 5 min" },
      ],
    });

    renderPanel();

    expect(screen.getByTestId("report-alert-flow")).toBeInTheDocument();
    const spark = screen.getByTestId("report-alert-sparkline");
    expect(spark).toHaveAttribute("viewBox", "0 0 100 34");
    expect(spark.getAttribute("aria-label")).toContain("Spot 24,518.5");
    expect(spark.querySelector("title")?.textContent).toContain("10:00:00 → 10:00:20 IST");
    expect(screen.getByTestId("report-alert-spot-last")).toHaveTextContent("24,518.5");
    expect(screen.getByTestId("report-alert-spot-change")).toHaveTextContent("+38.5");
    expect(screen.getByTestId("nifty-10s-strip")).toBeInTheDocument();
    expect(screen.getByTestId("nifty-flowchart")).toBeInTheDocument();

    const pre = screen.getByTestId("report-alert-premove");
    expect(pre).toHaveAttribute("data-state", "quiet");
    expect(pre).toHaveTextContent("PRE 1/11 QUIET · needs 5 · puts sold +1");
    expect(pre.getAttribute("title")).toContain("+1 puts sold — 18/30");
  });

  test("live flow shows honest empty states when the feeds have no points", () => {
    renderPanel();

    expect(screen.getByTestId("report-alert-flow")).toBeInTheDocument();
    expect(screen.getByTestId("report-alert-flow-empty")).toHaveTextContent(
      "Waiting for 10s spot flow…",
    );
    expect(screen.queryByTestId("report-alert-sparkline")).toBeNull();
    expect(screen.queryByTestId("nifty-10s-strip")).toBeNull();
    expect(screen.getByTestId("nifty-flowchart-empty")).toBeInTheDocument();
    expect(screen.getByTestId("report-alert-premove")).toHaveTextContent(
      "PRE 0/11 QUIET · needs 6 · no qualifying components",
    );
    expect(screen.getByTestId("report-alert-premove-down")).toHaveTextContent(
      "PRE-DOWN 0/11 QUIET · needs 6 · no qualifying components",
    );
  });

  test("PRE-DOWN line: quiet shows needs math and components", () => {
    preMoveDown[1]({
      score: 1,
      max: 11,
      state: "quiet",
      reasons: ["puts bought"],
      components: [
        { key: "puts-bid", label: "puts bid", points: 1, detail: "premium 2.0% over implied" },
      ],
    });
    renderPanel();

    const line = screen.getByTestId("report-alert-premove-down");
    expect(line).toHaveAttribute("data-state", "quiet");
    expect(line).toHaveTextContent("PRE-DOWN 1/11 QUIET · needs 5 · puts bid +1");
    expect(line.getAttribute("title")).toContain("+1 puts bid — premium 2.0%");
  });

  test("PRE-DOWN line: watch shows needs 6-score in warning state", () => {
    preMoveDown[1]({
      score: 4,
      max: 11,
      state: "watch",
      reasons: ["puts bought", "calls sold"],
      components: [
        { key: "put-buying", label: "puts bought", points: 2, detail: "12/30 of the last 5 min" },
        { key: "calls-sold", label: "calls sold", points: 2, detail: "CE OI +0.60M / 2m, premium fell" },
      ],
    });
    renderPanel();

    const line = screen.getByTestId("report-alert-premove-down");
    expect(line).toHaveAttribute("data-state", "watch");
    expect(line).toHaveTextContent(
      "PRE-DOWN 4/11 WATCH · needs 2 · puts bought +2, calls sold +2",
    );
  });

  test("PRE-DOWN line: armed shows components without a 'needs' clause", () => {
    preMoveDown[1]({
      score: 6,
      max: 11,
      state: "armed",
      reasons: ["puts bought", "puts bid"],
      components: [
        { key: "put-buying", label: "puts bought", points: 2, detail: "12/30 of the last 5 min" },
        { key: "puts-bid", label: "puts bid", points: 1, detail: "premium 2.0% over implied" },
      ],
    });
    renderPanel();

    const line = screen.getByTestId("report-alert-premove-down");
    expect(line).toHaveAttribute("data-state", "armed");
    expect(line).toHaveTextContent("PRE-DOWN 6/11 ARMED · puts bought +2, puts bid +1");
    expect(line.textContent).not.toContain("needs");
  });

  test("arming rows carry a side tag: backend down row DOWN, legacy up row UP", async () => {
    const today = todayIST();
    fetchArmingMock.mockResolvedValue({
      date: today,
      count: 2,
      events: [
        {
          id: `arm:${today}:09:45`,
          date: today,
          t: `${today}T09:45:00+05:30`,
          score: 4,
          max: 11,
          reasons: ["puts sold"],
          spot: 24_400,
          phase: "live",
        },
        {
          id: `arm:${today}:10:30:down`,
          date: today,
          t: `${today}T10:30:00+05:30`,
          score: 8,
          max: 11,
          reasons: ["puts bought"],
          spot: 24_512,
          phase: "live",
          side: "down",
        },
      ],
    });

    renderPanel();

    const rows = await screen.findAllByTestId("report-alert-arming-row");
    expect(rows).toHaveLength(2);
    const tags = screen.getAllByTestId("report-alert-arming-side");
    expect(tags).toHaveLength(2);
    // Newest first: the down event leads.
    expect(tags[0]).toHaveTextContent("DOWN");
    expect(tags[1]).toHaveTextContent("UP");
    expect(rows[0]).toHaveTextContent("puts bought");
  });

  test("ignition badge renders only on flagged arming rows", async () => {
    const today = todayIST();
    const base = {
      date: today,
      score: 7,
      max: 11,
      reasons: ["puts sold"],
      spot: 24_480,
      phase: "live",
    };
    const events = [
      { ...base, id: "arm:ign", t: `${today}T10:00:00+05:30`, ignition: true },
      { ...base, id: "arm:plain", t: `${today}T09:45:00+05:30` },
    ] as Array<NiftyArmingEvent & { ignition?: boolean }>;
    fetchArmingMock.mockResolvedValue({ date: today, count: events.length, events });

    renderPanel();

    const rows = await screen.findAllByTestId("report-alert-arming-row");
    expect(rows).toHaveLength(2);
    const badges = screen.getAllByTestId("report-alert-arming-ignition");
    expect(badges).toHaveLength(1);
    expect(badges[0]).toHaveTextContent("IGNITION");
    // Newest first: the flagged 10:00 row leads and carries the badge.
    expect(rows[0]).toHaveTextContent("IGNITION");
    expect(rows[1]).not.toHaveTextContent("IGNITION");
  });

  test("side-aware merge: a memory down row within 30s of a backend UP row still renders", async () => {
    const today = todayIST();
    const backendT = `${today}T10:00:00+05:30`;
    const backendMs = Date.parse(backendT);
    fetchArmingMock.mockResolvedValue({
      date: today,
      count: 1,
      events: [
        {
          id: "arm:be-up",
          date: today,
          t: backendT,
          score: 7,
          max: 11,
          reasons: ["backend up"],
          spot: 24_480,
          phase: "live",
        },
      ],
    });
    arming[1]([
      // 10s after the backend UP event, but opposite side: a distinct setup.
      { id: "mem-down", t: backendMs + 10_000, score: 8, max: 11, reasons: ["memory down"], side: "down" },
    ]);

    renderPanel();

    await waitFor(() => {
      expect(screen.getAllByTestId("report-alert-arming-row")).toHaveLength(2);
    });
    const tags = screen.getAllByTestId("report-alert-arming-side").map((t) => t.textContent);
    expect(tags).toContain("DOWN");
    expect(tags).toContain("UP");
    expect(screen.getByTestId("report-alert-arming-list")).toHaveTextContent("memory down");
  });

  test("renders OI bursts as compact vertical rows with severity badge, symbol, title and IST time", () => {
    const tB = now(60_000);
    const critical: MarketAlert = {
      id: "c",
      kind: "oi_burst",
      severity: "critical",
      symbol: "NIFTY",
      title: "CE unwind",
      detail: "OI −2.5M",
      ts: tB,
    };
    const info: MarketAlert = { ...critical, id: "i", severity: "info", symbol: "RELIANCE", title: "watch" };
    trail[1]([critical, info]);
    renderPanel();

    const rows = screen.getAllByTestId("report-alert-list-row");
    expect(rows).toHaveLength(2);
    // Newest first: critical (newer) is the head row. Badge text is uppercased
    // by CSS (text-transform), so DOM text content keeps the source casing.
    expect(rows[0]).toHaveTextContent("Critical");
    expect(rows[0]).toHaveTextContent("NIFTY");
    expect(rows[0]).toHaveTextContent("CE unwind");
    expect(rows[0]).toHaveTextContent("OI −2.5M");
    expect(screen.getAllByTestId("report-alert-list-severity")[0]).toHaveTextContent("Critical");
    expect(rows[1]).toHaveTextContent("Info");
    expect(rows[1]).toHaveTextContent("RELIANCE");
    expect(rows[1]).toHaveTextContent("watch");
    expect(screen.queryByTestId("report-alert-oi-empty")).toBeNull();

    const severities = screen.getAllByTestId("report-alert-list-severity");
    expect(severities).toHaveLength(2);
    expect(severities[0]).toHaveTextContent("Critical");
    expect(severities[1]).toHaveTextContent("Info");
  });

  test("EOD loads the recorded arming log and labels the source", async () => {
    mode[1]("eod");
    date[1]("2026-11-18");
    const events: NiftyArmingEvent[] = [
      {
        id: "arm:2026-11-18:10:00",
        date: "2026-11-18",
        t: "2026-11-18T10:00:00+05:30",
        score: 6,
        max: 11,
        reasons: ["puts sold"],
        spot: 24_480,
        phase: "historical",
      },
      {
        id: "arm:2026-11-18:11:30",
        date: "2026-11-18",
        t: "2026-11-18T11:30:00+05:30",
        score: 8,
        max: 11,
        reasons: ["pressure up", "puts sold"],
        spot: 24_512,
        phase: "historical",
      },
    ];
    fetchArmingMock.mockResolvedValue({
      date: "2026-11-18",
      count: events.length,
      events,
    });

    renderPanel();

    const rows = await screen.findAllByTestId("report-alert-arming-row");
    expect(rows).toHaveLength(2);
    // Newest first: the 11:30 event is the head row.
    expect(rows[0]).toHaveTextContent("8 / 11");
    expect(rows[0]).toHaveTextContent("pressure up · puts sold");
    expect(rows[1]).toHaveTextContent("6 / 11");
    expect(screen.getByTestId("report-alert-arming-source")).toHaveTextContent(
      "Recorded 2026-11-18",
    );
    expect(fetchArmingMock).toHaveBeenCalledWith(
      "2026-11-18",
      200,
      expect.any(AbortSignal),
    );
    expect(screen.queryByTestId("report-alert-arming-empty")).toBeNull();
  });

  test("EOD with no recorded events shows an honest empty state", async () => {
    mode[1]("eod");
    date[1]("2026-11-18");
    fetchArmingMock.mockResolvedValue({ date: "2026-11-18", count: 0, events: [] });

    renderPanel();

    await waitFor(() => {
      expect(screen.queryByTestId("report-alert-arming-loading")).toBeNull();
    });
    expect(screen.getByTestId("report-alert-arming-empty")).toHaveTextContent(
      "No arming events recorded",
    );
    expect(screen.getByTestId("report-alert-arming-source")).toHaveTextContent(
      "Recorded 2026-11-18",
    );
  });

  test("renders fast-move blasts as rows with severity, kind, label, detail and time", () => {
    blasts[1]([
      {
        kind: "spot",
        t: `${todayIST()}T11:30:00Z`,
        side: null,
        delta: 18.5,
        label: "SPOT ↑ +18.5 pts / 10s",
        detail: "24,500.0 → 24,518.5",
        severity: "critical",
        bias: "bull",
      },
      {
        kind: "oi",
        t: `${todayIST()}T11:25:00+05:30`,
        side: "PE",
        delta: 2.4,
        label: "PE OI +2.4M / 10s",
        detail: "22,700 PE build",
        severity: "warning",
        bias: "bull",
      },
    ]);

    renderPanel();

    const rows = screen.getAllByTestId("report-alert-fast-row");
    expect(rows).toHaveLength(2);
    expect(rows[0]).toHaveTextContent("Critical");
    expect(rows[0]).toHaveTextContent("SPOT");
    expect(rows[0]).toHaveTextContent("SPOT ↑ +18.5 pts / 10s");
    expect(rows[0]).toHaveTextContent("24,500.0 → 24,518.5");
    expect(rows[0]).toHaveTextContent("11:30");
    expect(rows[1]).toHaveTextContent("Warning");
    expect(rows[1]).toHaveTextContent("OI · PE");
    expect(rows[1]).toHaveTextContent("PE OI +2.4M / 10s");
    expect(screen.queryByTestId("report-alert-fast-empty")).toBeNull();
  });

  test("clear all empties arming, OI bursts and fast moves", () => {
    arming[1]([{ id: "a", t: now(), score: 5, max: 11, reasons: ["puts sold"] }]);
    trail[1]([
      {
        id: "x",
        kind: "oi_burst",
        severity: "critical",
        symbol: "NIFTY",
        title: "t",
        detail: "d",
        ts: now(),
      },
    ]);
    blasts[1]([
      {
        kind: "volume",
        t: `${todayIST()}T11:30:00+05:30`,
        side: "CE",
        delta: 12,
        label: "CE VOL 12M / 10s",
        detail: "22,700 CE",
        severity: "alert",
        bias: "bull",
      },
    ]);
    renderPanel();

    expect(screen.getByTestId("report-alert-arming-row")).toBeInTheDocument();
    expect(screen.getByTestId("report-alert-list-row")).toBeInTheDocument();
    expect(screen.getByTestId("report-alert-fast-row")).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("report-alert-clear"));
    expect(arming[0]()).toEqual([]);
    expect(trail[0]()).toEqual([]);
    expect(blasts[0]()).toEqual([]);
    expect(screen.getByTestId("report-alert-arming-empty")).toHaveTextContent(
      "No arming events yet",
    );
    expect(screen.getByTestId("report-alert-oi-empty")).toHaveTextContent("No OI bursts yet");
    expect(screen.getByTestId("report-alert-fast-empty")).toHaveTextContent(
      "No fast-move blasts yet",
    );
  });

  test("Escape closes the panel", () => {
    renderPanel();
    const panel = screen.getByTestId("report-alert-panel");
    fireEvent.keyDown(panel, { key: "Escape" });
    expect(panelOpen[0]()).toBe(false);
    expect(screen.queryByTestId("report-alert-panel")).toBeNull();
  });

  test("opens href alerts in a new tab", () => {
    const openSpy = vi.spyOn(window, "open").mockImplementation(() => null as unknown as Window);
    trail[1]([
      {
        id: "c",
        kind: "oi_burst",
        severity: "critical",
        symbol: "NIFTY",
        title: "CE unwind",
        detail: "d",
        ts: now(),
        href: "https://tradingview.com/symbols/NSE-NIFTY/",
      },
    ]);
    renderPanel();

    fireEvent.click(screen.getByTestId("report-alert-list-row"));
    expect(openSpy).toHaveBeenCalledWith(
      "https://tradingview.com/symbols/NSE-NIFTY/",
      "_blank",
      "noopener",
    );
    openSpy.mockRestore();
  });

  test("PRE line: armed shows components without a 'needs' clause", () => {
    preMove[1]({
      score: 6,
      max: 11,
      state: "armed",
      components: [{ key: "call-build", label: "calls bought", points: 2, detail: "CE OI +0.50M / 2m" }],
    });
    renderPanel();

    expect(screen.getByTestId("report-alert-premove")).toHaveTextContent(
      "PRE 6/11 ARMED · calls bought +2",
    );
  });

  test("filter buttons show/hide sections, keep the flow pulse and update the count", () => {
    const t = now();
    arming[1]([{ id: "a", t, score: 5, max: 11, reasons: ["puts sold"] }]);
    trail[1]([
      {
        id: "x",
        kind: "oi_burst",
        severity: "critical",
        symbol: "NIFTY",
        title: "CE unwind",
        detail: "OI −2.5M",
        ts: t,
      },
    ]);
    blasts[1]([
      {
        kind: "oi",
        t: `${todayIST()}T11:30:00+05:30`,
        side: "PE",
        delta: 2.4,
        label: "PE OI +2.4M / 10s",
        detail: "22,700 PE build",
        severity: "warning",
        bias: "bull",
      },
    ]);
    renderPanel();

    expect(screen.getByTestId("report-alert-filter-all")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(screen.getByTestId("report-alert-count")).toHaveTextContent("3 total");
    expect(screen.getByTestId("report-alert-section-arming")).toBeInTheDocument();
    expect(screen.getByTestId("report-alert-section-oi")).toBeInTheDocument();
    expect(screen.getByTestId("report-alert-section-fast")).toBeInTheDocument();
    expect(screen.getByTestId("report-alert-flow")).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("report-alert-filter-arming"));
    expect(screen.getByTestId("report-alert-filter-arming")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(screen.getByTestId("report-alert-filter-all")).toHaveAttribute(
      "aria-pressed",
      "false",
    );
    expect(screen.getByTestId("report-alert-section-arming")).toBeInTheDocument();
    expect(screen.queryByTestId("report-alert-section-oi")).toBeNull();
    expect(screen.queryByTestId("report-alert-section-fast")).toBeNull();
    expect(screen.getByTestId("report-alert-flow")).toBeInTheDocument();
    expect(screen.getByTestId("report-alert-count")).toHaveTextContent("1 total");

    fireEvent.click(screen.getByTestId("report-alert-filter-oi"));
    expect(screen.queryByTestId("report-alert-section-arming")).toBeNull();
    expect(screen.getByTestId("report-alert-section-oi")).toBeInTheDocument();
    expect(screen.queryByTestId("report-alert-section-fast")).toBeNull();
    expect(screen.getByTestId("report-alert-flow")).toBeInTheDocument();
    expect(screen.getByTestId("report-alert-count")).toHaveTextContent("1 total");

    fireEvent.click(screen.getByTestId("report-alert-filter-fast"));
    expect(screen.queryByTestId("report-alert-section-arming")).toBeNull();
    expect(screen.queryByTestId("report-alert-section-oi")).toBeNull();
    expect(screen.getByTestId("report-alert-section-fast")).toBeInTheDocument();
    expect(screen.getByTestId("report-alert-flow")).toBeInTheDocument();
    expect(screen.getByTestId("report-alert-count")).toHaveTextContent("1 total");
  });

  test("EOD loads full-day blasts, merges and dedupes with the local trail", async () => {
    mode[1]("eod");
    date[1]("2026-11-18");
    const local: NiftyBlast = {
      kind: "oi",
      t: "2026-11-18T11:30:00+05:30",
      side: "PE",
      delta: 2.4,
      label: "PE OI +2.4M / 10s",
      detail: "22,700 PE build",
      severity: "warning",
      bias: "bull",
    };
    const recorded: NiftyBlast = {
      kind: "oi",
      t: "2026-11-18T10:15:00+05:30",
      side: "CE",
      delta: 5,
      label: "CE OI +5M / 10s",
      detail: "22,700 CE build",
      severity: "alert",
      bias: "bull",
    };
    blasts[1]([local]);
    fetchBlastsMock.mockResolvedValue([recorded, { ...local, label: "duplicate" }]);

    renderPanel();

    await waitFor(() => {
      expect(screen.getAllByTestId("report-alert-fast-row")).toHaveLength(2);
    });
    const rows = screen.getAllByTestId("report-alert-fast-row");
    expect(rows[0]).toHaveTextContent("PE OI +2.4M / 10s");
    expect(rows[1]).toHaveTextContent("CE OI +5M / 10s");
    expect(screen.getByTestId("report-alert-source")).toHaveTextContent(
      "Recorded 2026-11-18",
    );
    expect(fetchBlastsMock).toHaveBeenCalledWith(
      1440,
      200,
      expect.any(AbortSignal),
      "2026-11-18",
    );
  });

  test("live mode keeps the 30-minute trail and fetches today's full-session blasts", () => {
    blasts[1]([
      {
        kind: "spot",
        t: `${todayIST()}T11:30:00Z`,
        side: null,
        delta: 18.5,
        label: "SPOT ↑ +18.5 pts / 10s",
        detail: "24,500.0 → 24,518.5",
        severity: "critical",
        bias: "bull",
      },
    ]);
    renderPanel();

    // Full session so far: lookback is minutes since 09:15 IST (min 1).
    const lookback = fetchBlastsMock.mock.calls[0][0];
    expect(typeof lookback).toBe("number");
    expect(lookback).toBeGreaterThanOrEqual(1);
    expect(fetchBlastsMock).toHaveBeenCalledWith(
      lookback,
      200,
      expect.any(AbortSignal),
      todayIST(),
    );
    expect(screen.getByTestId("report-alert-source")).toHaveTextContent("Live session");
    expect(screen.getByTestId("report-alert-fast-row")).toBeInTheDocument();
    expect(screen.getByTestId("report-alert-fast-row")).toHaveTextContent(
      "SPOT ↑ +18.5 pts / 10s",
    );
  });

  test("live mode renders today's backend arming rows after the fetch resolves", async () => {
    const today = todayIST();
    const events: NiftyArmingEvent[] = [
      {
        id: "arm:be-1",
        date: today,
        t: `${today}T09:45:00+05:30`,
        score: 4,
        max: 11,
        reasons: ["puts sold"],
        spot: 24_400,
        phase: "live",
      },
      {
        id: "arm:be-2",
        date: today,
        t: `${today}T10:30:00+05:30`,
        score: 8,
        max: 11,
        reasons: ["pressure up", "puts sold"],
        spot: 24_512,
        phase: "live",
      },
    ];
    fetchArmingMock.mockResolvedValue({ date: today, count: events.length, events });

    renderPanel();

    const rows = await screen.findAllByTestId("report-alert-arming-row");
    expect(rows).toHaveLength(2);
    // Newest first, backend rows mapped like EOD rows, still "Live session".
    expect(rows[0]).toHaveTextContent("8 / 11");
    expect(rows[0]).toHaveTextContent("pressure up · puts sold");
    expect(rows[1]).toHaveTextContent("4 / 11");
    expect(screen.getByTestId("report-alert-arming-source")).toHaveTextContent("Live session");
    expect(fetchArmingMock).toHaveBeenCalledWith(today, 200, expect.any(AbortSignal));
    // Header counts the merged rows actually displayed.
    await waitFor(() => expect(screen.getByTestId("report-alert-count")).toHaveTextContent("2 total"));
    expect(screen.getByTestId("report-alert-count").getAttribute("title")).toBe(
      "Arming events: 2 · Fast moves: 0 · OI bursts: 0",
    );
  });

  test("live arming merge drops an in-memory near-duplicate (<=30s) but keeps distinct rows", async () => {
    const today = todayIST();
    const backendT = `${today}T10:00:00+05:30`;
    const backendMs = Date.parse(backendT);
    fetchArmingMock.mockResolvedValue({
      date: today,
      count: 1,
      events: [
        {
          id: "arm:be-dup",
          date: today,
          t: backendT,
          score: 7,
          max: 11,
          reasons: ["backend row"],
          spot: 24_480,
          phase: "live",
        },
      ],
    });
    arming[1]([
      // 20s after the backend event: the same setup seen in the browser.
      { id: "mem-dup", t: backendMs + 20_000, score: 99, max: 11, reasons: ["duplicate"] },
      // 10 minutes before: a genuinely distinct event.
      { id: "mem-distinct", t: backendMs - 10 * 60_000, score: 3, max: 11, reasons: ["distinct"] },
    ]);

    renderPanel();

    // In-memory rows paint before the fetch resolves; wait for the settled merge.
    await waitFor(() => {
      const current = screen.getAllByTestId("report-alert-arming-row");
      expect(current).toHaveLength(2);
      expect(current[0]).toHaveTextContent("7 / 11");
    });
    const rows = screen.getAllByTestId("report-alert-arming-row");
    expect(rows[0]).toHaveTextContent("backend row");
    expect(rows[1]).toHaveTextContent("3 / 11");
    expect(rows[1]).toHaveTextContent("distinct");
    const list = screen.getByTestId("report-alert-arming-list");
    expect(list).not.toHaveTextContent("duplicate");
    expect(list).not.toHaveTextContent("99 / 11");
  });

  test("live mode merges full-session backend blasts with the local trail, deduped", async () => {
    const today = todayIST();
    const local: NiftyBlast = {
      kind: "spot",
      t: `${today}T11:30:00+05:30`,
      side: null,
      delta: 18.5,
      label: "SPOT ↑ +18.5 pts / 10s",
      detail: "24,500.0 → 24,518.5",
      severity: "critical",
      bias: "bull",
    };
    const recorded: NiftyBlast = {
      kind: "oi",
      t: `${today}T09:40:00+05:30`,
      side: "CE",
      delta: 5,
      label: "CE OI +5M / 10s",
      detail: "22,700 CE build",
      severity: "alert",
      bias: "bull",
    };
    blasts[1]([local]);
    fetchBlastsMock.mockResolvedValue([recorded, { ...local, label: "duplicate" }]);

    renderPanel();

    await waitFor(() => {
      expect(screen.getAllByTestId("report-alert-fast-row")).toHaveLength(2);
    });
    const rows = screen.getAllByTestId("report-alert-fast-row");
    expect(rows[0]).toHaveTextContent("SPOT ↑ +18.5 pts / 10s");
    expect(rows[1]).toHaveTextContent("CE OI +5M / 10s");
    expect(screen.getByTestId("report-alert-source")).toHaveTextContent("Live session");
    const lookback = fetchBlastsMock.mock.calls[0][0];
    expect(lookback).toBeGreaterThanOrEqual(1);
    expect(fetchBlastsMock).toHaveBeenCalledWith(
      lookback,
      200,
      expect.any(AbortSignal),
      today,
    );
  });

  test("clear-all is a persisted view-clear: backend rows stay hidden after remount", async () => {
    const today = todayIST();
    // Recorded rows predate the clear, so stamp them in the past relative to
    // now: a fixed clock time (e.g. 09:30 IST) is future-dated on pre-market
    // runs and would read as a new row arriving after the clear.
    fetchArmingMock.mockResolvedValue({
      date: today,
      count: 1,
      events: [
        {
          id: "arm:be-old",
          date: today,
          t: new Date(now(-120_000)).toISOString(),
          score: 6,
          max: 11,
          reasons: ["puts sold"],
          spot: 24_400,
          phase: "live",
        },
      ],
    });
    fetchBlastsMock.mockResolvedValue([
      {
        kind: "oi",
        t: new Date(now(-60_000)).toISOString(),
        side: "PE",
        delta: 2.4,
        label: "PE OI +2.4M / 10s",
        detail: "22,700 PE build",
        severity: "warning",
        bias: "bull",
      },
    ]);

    renderPanel();
    const armingRows = await screen.findAllByTestId("report-alert-arming-row");
    expect(armingRows).toHaveLength(1);
    await waitFor(() => expect(screen.getAllByTestId("report-alert-fast-row")).toHaveLength(1));

    fireEvent.click(screen.getByTestId("report-alert-clear"));
    expect(screen.getByTestId("report-alert-arming-empty")).toHaveTextContent("No arming events yet");
    expect(screen.getByTestId("report-alert-fast-empty")).toHaveTextContent("No fast-move blasts yet");
    // The clear marker survives in storage keyed by symbol+date (flip-style key).
    const storedKeys = Array.from({ length: window.localStorage.length }, (_, i) =>
      window.localStorage.key(i),
    );
    expect(storedKeys.some((k) => k?.startsWith("nifty.alertCleared."))).toBe(true);

    // Remount: the backend still returns both rows, the persisted marker hides them.
    cleanup();
    renderPanel();
    await waitFor(() => expect(fetchArmingMock.mock.calls.length).toBeGreaterThanOrEqual(2));
    await Promise.resolve();
    await Promise.resolve();
    expect(screen.getByTestId("report-alert-arming-empty")).toHaveTextContent("No arming events yet");
    expect(screen.getByTestId("report-alert-fast-empty")).toHaveTextContent("No fast-move blasts yet");
    expect(screen.queryByTestId("report-alert-arming-row")).toBeNull();
    expect(screen.queryByTestId("report-alert-fast-row")).toBeNull();
    // Header counts derive from the filtered rows, so the hidden backend
    // rows must not resurrect in the count either.
    await waitFor(() => expect(screen.getByTestId("report-alert-count")).toHaveTextContent("0 total"));
    expect(screen.getByTestId("report-alert-count").getAttribute("title")).toBe(
      "Arming events: 0 · Fast moves: 0 · OI bursts: 0",
    );

    // Rows recorded after the clear are new alerts, not resurrections: the
    // marker hides only what existed at clear time.
    fetchArmingMock.mockResolvedValue({
      date: today,
      count: 1,
      events: [
        {
          id: "arm:be-new",
          date: today,
          t: new Date(now(60_000)).toISOString(),
          score: 6,
          max: 11,
          reasons: ["puts sold"],
          spot: 24_400,
          phase: "live",
        },
      ],
    });
    fetchBlastsMock.mockResolvedValue([
      {
        kind: "oi",
        t: new Date(now(120_000)).toISOString(),
        side: "PE",
        delta: 2.4,
        label: "PE OI +2.4M / 10s",
        detail: "22,700 PE build",
        severity: "warning",
        bias: "bull",
      },
    ]);
    cleanup();
    renderPanel();
    const freshArming = await screen.findAllByTestId("report-alert-arming-row");
    expect(freshArming).toHaveLength(1);
    expect(freshArming[0]).toHaveTextContent("puts sold");
    const freshFast = await screen.findAllByTestId("report-alert-fast-row");
    expect(freshFast).toHaveLength(1);
    await waitFor(() => expect(screen.getByTestId("report-alert-count")).toHaveTextContent("2 total"));
  });

  test("live history fetch failure falls back to in-memory rows only", async () => {
    fetchArmingMock.mockRejectedValue(new Error("arming down"));
    fetchBlastsMock.mockRejectedValue(new Error("blasts down"));
    arming[1]([{ id: "mem-1", t: now(), score: 5, max: 11, reasons: ["puts sold"] }]);
    blasts[1]([
      {
        kind: "spot",
        t: `${todayIST()}T11:30:00Z`,
        side: null,
        delta: 18.5,
        label: "SPOT ↑ +18.5 pts / 10s",
        detail: "24,500.0 → 24,518.5",
        severity: "critical",
        bias: "bull",
      },
    ]);

    renderPanel();

    const rows = await screen.findAllByTestId("report-alert-arming-row");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toHaveTextContent("5 / 11");
    expect(screen.getByTestId("report-alert-fast-row")).toBeInTheDocument();
    expect(screen.getByTestId("report-alert-fast-row")).toHaveTextContent("SPOT ↑ +18.5 pts / 10s");
  });

  test("live history fetch aborts when the selected date changes", () => {
    renderPanel();

    const firstArmingSignal = fetchArmingMock.mock.calls[0][2];
    const firstBlastSignal = fetchBlastsMock.mock.calls[0][2];
    expect(firstArmingSignal.aborted).toBe(false);
    expect(firstBlastSignal.aborted).toBe(false);

    date[1]("2026-11-18");
    expect(firstArmingSignal.aborted).toBe(true);
    expect(firstBlastSignal.aborted).toBe(true);
    expect(fetchArmingMock).toHaveBeenLastCalledWith(
      todayIST(),
      200,
      expect.any(AbortSignal),
    );
  });

  test("live history polls again after 60 seconds", () => {
    vi.useFakeTimers();
    try {
      renderPanel();
      expect(fetchArmingMock).toHaveBeenCalledTimes(1);
      expect(fetchBlastsMock).toHaveBeenCalledTimes(1);
      vi.advanceTimersByTime(60_000);
      expect(fetchArmingMock).toHaveBeenCalledTimes(2);
      expect(fetchBlastsMock).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  test("live mode on a generic underlying (SENSEX) never fetches NIFTY history and shows in-memory rows only", async () => {
    symbol[1]("SENSEX");
    const today = todayIST();
    // The backend arming file/blasts are NIFTY-only: even a populated response
    // must never be requested, let alone merged into SENSEX's drawer.
    fetchArmingMock.mockResolvedValue({
      date: today,
      count: 1,
      events: [
        {
          id: "arm:nifty-leak",
          date: today,
          t: `${today}T09:30:00+05:30`,
          score: 99,
          max: 11,
          reasons: ["nifty backend row"],
          spot: 24_400,
          phase: "live",
        },
      ],
    });
    fetchBlastsMock.mockResolvedValue([
      {
        kind: "oi",
        t: `${today}T09:35:00+05:30`,
        side: "PE",
        delta: 9,
        label: "NIFTY BLAST MUST NOT APPEAR",
        detail: "leaked nifty blast",
        severity: "critical",
        bias: "bull",
      },
    ]);
    arming[1]([{ id: "mem-sensex", t: now(), score: 5, max: 11, reasons: ["sensex memory"] }]);
    blasts[1]([
      {
        kind: "spot",
        t: `${todayIST()}T11:30:00Z`,
        side: null,
        delta: 18.5,
        label: "LOCAL BLAST",
        detail: "24,500.0 → 24,518.5",
        severity: "critical",
        bias: "bull",
      },
    ]);

    renderPanel();

    const rows = await screen.findAllByTestId("report-alert-arming-row");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toHaveTextContent("5 / 11");
    expect(rows[0]).toHaveTextContent("sensex memory");
    expect(screen.getByTestId("report-alert-fast-row")).toHaveTextContent("LOCAL BLAST");
    expect(fetchArmingMock).not.toHaveBeenCalled();
    expect(fetchBlastsMock).not.toHaveBeenCalled();
    // Counts derive from the in-memory rows actually displayed.
    expect(screen.getByTestId("report-alert-count")).toHaveTextContent("2 total");
  });

  test("aborts the blast request and re-fetches when the date changes", () => {
    mode[1]("eod");
    date[1]("2026-11-18");
    fetchBlastsMock.mockResolvedValue([]);
    renderPanel();

    const firstSignal = fetchBlastsMock.mock.calls[0][2];
    expect(fetchBlastsMock).toHaveBeenCalledWith(
      1440,
      200,
      firstSignal,
      "2026-11-18",
    );
    expect(firstSignal.aborted).toBe(false);

    date[1]("2026-11-19");
    expect(firstSignal.aborted).toBe(true);
    expect(fetchBlastsMock).toHaveBeenLastCalledWith(
      1440,
      200,
      expect.any(AbortSignal),
      "2026-11-19",
    );
  });

  test("root is a fixed flex column that hides overflow; one body region scrolls", () => {
    renderPanel();

    const panel = screen.getByTestId("report-alert-panel");
    const panelClasses = panel.className.split(/\s+/);
    expect(panelClasses).toContain("flex-col");
    expect(panelClasses).toContain("overflow-hidden");
    expect(panelClasses).not.toContain("overflow-y-auto");

    const body = screen.getByTestId("report-alert-body");
    const bodyClasses = body.className.split(/\s+/);
    expect(bodyClasses).toContain("flex-1");
    expect(bodyClasses).toContain("min-h-0");
    expect(bodyClasses).toContain("overflow-y-auto");
    expect(body).toHaveAttribute("role", "region");
    expect(body).toHaveAttribute("aria-label", "Alert log entries");
    expect(body).toHaveAttribute("tabindex", "0");
    expect(body.parentElement).toBe(panel);

    for (const id of ["report-alert-header", "report-alert-controls", "report-alert-flow"]) {
      const el = screen.getByTestId(id);
      expect(body.contains(el)).toBe(false);
      expect(el.className.split(/\s+/)).toContain("flex-shrink-0");
    }

    for (const id of [
      "report-alert-section-arming",
      "report-alert-section-oi",
      "report-alert-section-fast",
      "report-alert-log-wrap",
      "report-alert-fast-wrap",
    ]) {
      expect(body.contains(screen.getByTestId(id))).toBe(true);
    }
  });

  // jsdom cannot layout, so the short-viewport scroller is asserted at the class-hook level.
  test("short viewports let the flow block shrink and scroll internally; normal heights keep the body scroller", () => {
    renderPanel();

    const flowClasses = screen.getByTestId("report-alert-flow").className.split(/\s+/);
    expect(flowClasses).toContain("[@media(max-height:560px)]:shrink!");
    expect(flowClasses).toContain("[@media(max-height:560px)]:min-h-0!");
    expect(flowClasses).toContain("[@media(max-height:560px)]:overflow-y-auto!");
    // At normal heights the base classes are untouched: pinned flow, no flow scroller.
    expect(flowClasses).toContain("flex-shrink-0");
    expect(flowClasses).not.toContain("overflow-y-auto");
    expect(flowClasses).not.toContain("min-h-0");

    for (const id of ["report-alert-header", "report-alert-controls"]) {
      expect(screen.getByTestId(id).className).not.toContain("max-height:560px");
    }

    const bodyClasses = screen.getByTestId("report-alert-body").className.split(/\s+/);
    expect(bodyClasses).toContain("flex-1");
    expect(bodyClasses).toContain("min-h-0");
    expect(bodyClasses).toContain("overflow-y-auto");
  });

  test("OI and fast-move wraps are plain lists, not nested scroll traps", () => {
    renderPanel();

    for (const id of ["report-alert-log-wrap", "report-alert-fast-wrap"]) {
      const classes = screen.getByTestId(id).className.split(/\s+/);
      expect(classes).not.toContain("max-h-[40vh]");
      expect(classes).not.toContain("overflow-y-auto");
    }
  });

  test("selected filters and the critical toggle carry a visible pressed fill", () => {
    renderPanel();

    expect(screen.getByTestId("report-alert-filter-row").className).toContain(
      "[&_[aria-pressed='true']]:bg-fin-primary!",
    );
    expect(screen.getByTestId("report-alert-critical").className).toContain(
      "[&[aria-pressed='true']]:bg-fin-primary!",
    );
  });

  test("mobile drawer starts below the 44px app nav and spans the viewport", () => {
    const original = window.innerWidth;
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 390 });
    try {
      renderPanel();
      const panel = screen.getByTestId("report-alert-panel");
      expect(panel.style.top).toBe("44px");
      expect(panel.style.height).toBe("calc(100dvh - 44px)");
      expect(panel.style.width).toBe("100vw");
      expect(panel.style.maxWidth).toBe("100vw");
      expect(panel.style.paddingTop).toBe("");
    } finally {
      Object.defineProperty(window, "innerWidth", { configurable: true, value: original });
    }
  });

  test("EOD header counts recorded arming and full-day fast moves, not the live trail", async () => {
    mode[1]("eod");
    date[1]("2026-11-18");
    fetchArmingMock.mockResolvedValue({
      date: "2026-11-18",
      count: 2,
      events: [
        {
          id: "arm:2026-11-18:10:00",
          date: "2026-11-18",
          t: "2026-11-18T10:00:00+05:30",
          score: 6,
          max: 11,
          reasons: ["puts sold"],
          spot: 24_480,
          phase: "historical",
        },
        {
          id: "arm:2026-11-18:11:30",
          date: "2026-11-18",
          t: "2026-11-18T11:30:00+05:30",
          score: 8,
          max: 11,
          reasons: ["pressure up"],
          spot: 24_512,
          phase: "historical",
        },
      ],
    });
    fetchBlastsMock.mockResolvedValue([
      {
        kind: "oi",
        t: "2026-11-18T15:29:00+05:30",
        side: "PE",
        delta: 2.24,
        label: "PUT OI -2.24M / 13s",
        detail: "put OI moved -2.24M in 13s",
        severity: "critical",
        bias: "bull",
      },
    ]);

    renderPanel();

    await screen.findAllByTestId("report-alert-arming-row");
    await waitFor(() =>
      expect(screen.getByTestId("report-alert-count")).toHaveTextContent("3 total"),
    );
    expect(screen.getByTestId("report-alert-count").getAttribute("title")).toBe(
      "Arming events: 2 · Fast moves: 1 · OI bursts: 0",
    );
  });

  test("10s strip is allowed to wrap so the drawer never clips its read", () => {
    oiPoints[1]([
      { t: "2026-11-18T10:00:00+05:30", ce: 1_000_000, pe: 900_000, spot: 24_480 },
      { t: "2026-11-18T10:00:10+05:30", ce: 1_010_000, pe: 895_000, spot: 24_492.5 },
    ]);
    renderPanel();

    const wrap = screen.getByTestId("report-alert-strip-fit");
    expect(wrap.className).toContain("[&_[data-testid='nifty-10s-strip']]:flex-wrap!");
    expect(wrap.contains(screen.getByTestId("nifty-10s-strip"))).toBe(true);
  });

  test("a single tape row cannot render a full-width flow regime bar", () => {
    tapeRows[1]([
      { t: "2026-11-18T10:00:00+05:30", call_doi: 0, put_doi: 0, net_gex: 12 },
    ]);
    renderPanel();

    expect(screen.queryByTestId("nifty-flowchart")).toBeNull();
    expect(screen.getByTestId("report-alert-flow-no-tape")).toHaveTextContent(
      "Not enough tape for a flow line",
    );
  });

  test("live mode drops yesterday's memory arming and local blast rows, keeping today's backend rows", async () => {
    const today = todayIST();
    const yesterdayMs = Date.parse(`${today}T12:00:00+05:30`) - 86_400_000;
    fetchArmingMock.mockResolvedValue({
      date: today,
      count: 1,
      events: [
        {
          id: "arm:today-be",
          date: today,
          t: `${today}T10:00:00+05:30`,
          score: 7,
          max: 11,
          reasons: ["backend today"],
          spot: 24_480,
          phase: "live",
        },
      ],
    });
    fetchBlastsMock.mockResolvedValue([
      {
        kind: "oi",
        t: `${today}T10:05:00+05:30`,
        side: "PE",
        delta: 2.4,
        label: "BACKEND BLAST TODAY",
        detail: "today backend blast",
        severity: "warning",
        bias: "bull",
      },
    ]);
    arming[1]([
      { id: "mem-yesterday", t: yesterdayMs, score: 9, max: 11, reasons: ["yesterday memory"] },
      {
        id: "mem-today",
        t: Date.parse(`${today}T09:45:00+05:30`),
        score: 5,
        max: 11,
        reasons: ["today memory"],
      },
    ]);
    blasts[1]([
      {
        kind: "oi",
        t: new Date(yesterdayMs).toISOString(),
        side: "CE",
        delta: 9,
        label: "YESTERDAY LOCAL BLAST",
        detail: "stale local blast",
        severity: "critical",
        bias: "bull",
      },
    ]);

    renderPanel();

    await waitFor(() => {
      expect(screen.getAllByTestId("report-alert-arming-row")).toHaveLength(2);
    });
    const armingList = screen.getByTestId("report-alert-arming-list");
    expect(armingList).toHaveTextContent("backend today");
    expect(armingList).toHaveTextContent("today memory");
    expect(armingList).not.toHaveTextContent("yesterday memory");

    await waitFor(() => {
      expect(screen.getAllByTestId("report-alert-fast-row")).toHaveLength(1);
    });
    const fastList = screen.getByTestId("report-alert-fast-list");
    expect(fastList).toHaveTextContent("BACKEND BLAST TODAY");
    expect(fastList).not.toHaveTextContent("YESTERDAY LOCAL BLAST");
  });

  test("EOD mode still renders the selected date's local blast row", async () => {
    mode[1]("eod");
    date[1]("2026-11-18");
    const local: NiftyBlast = {
      kind: "oi",
      t: "2026-11-18T11:30:00+05:30",
      side: "PE",
      delta: 2.4,
      label: "EOD LOCAL BLAST",
      detail: "selected date local blast",
      severity: "warning",
      bias: "bull",
    };
    const recorded: NiftyBlast = {
      kind: "oi",
      t: "2026-11-18T10:15:00+05:30",
      side: "CE",
      delta: 5,
      label: "EOD RECORDED BLAST",
      detail: "selected date recorded blast",
      severity: "alert",
      bias: "bull",
    };
    blasts[1]([local]);
    fetchBlastsMock.mockResolvedValue([recorded]);

    renderPanel();

    await waitFor(() => {
      expect(screen.getAllByTestId("report-alert-fast-row")).toHaveLength(2);
    });
    const fastList = screen.getByTestId("report-alert-fast-list");
    expect(fastList).toHaveTextContent("EOD LOCAL BLAST");
    expect(fastList).toHaveTextContent("EOD RECORDED BLAST");
  });

  test("Escape returns focus to the element that opened the drawer", () => {
    const trigger = document.createElement("button");
    trigger.textContent = "ALERTS";
    document.body.appendChild(trigger);
    trigger.focus();

    renderPanel();
    fireEvent.keyDown(screen.getByTestId("report-alert-panel"), { key: "Escape" });

    expect(document.activeElement).toBe(trigger);
    trigger.remove();
  });

  test("live backend arming rows show spot-at-alert and the directional outcome vs the latest spot", async () => {
    const today = todayIST();
    fetchArmingMock.mockResolvedValue({
      date: today,
      count: 3,
      events: [
        {
          id: "arm:up",
          date: today,
          t: `${today}T09:45:00+05:30`,
          score: 7,
          max: 11,
          reasons: ["puts sold"],
          spot: 26_000,
          phase: "live",
        },
        {
          id: "arm:down-favourable",
          date: today,
          t: `${today}T10:30:00+05:30`,
          score: 8,
          max: 11,
          reasons: ["puts bought"],
          spot: 26_024,
          phase: "live",
          side: "down",
        },
        {
          id: "arm:down-adverse",
          date: today,
          t: `${today}T11:15:00+05:30`,
          score: 8,
          max: 11,
          reasons: ["calls bought"],
          spot: 26_000,
          phase: "live",
          side: "down",
        },
      ],
    });
    oiPoints[1]([
      { t: `${today}T11:20:00+05:30`, ce: 1, pe: 1, spot: 26_012 },
    ]);

    renderPanel();

    const rows = await screen.findAllByTestId("report-alert-arming-row");
    expect(rows).toHaveLength(3);
    const spots = screen
      .getAllByTestId("report-alert-arming-spot")
      .map((el) => el.textContent?.trim());
    // Newest first: down-adverse @26,000, down-favourable @26,024, up @26,000.
    expect(spots).toEqual(["· @ 26,000", "· @ 26,024", "· @ 26,000"]);
    const outcomeEls = screen.getAllByTestId("report-alert-arming-outcome");
    const outcomes = outcomeEls.map((el) => el.textContent?.trim());
    // Latest spot 26,012: down row that fell 12 from 26,024 reads +12, the
    // down row at 26,000 rising against it reads -12, up row rose 12 reads +12.
    // Line 1 now carries the bare signed outcome (no leading "· ").
    expect(outcomes).toEqual(["-12", "+12", "+12"]);
    // Outcome colour follows the sign: adverse red, favourable green.
    expect(outcomeEls[0]).toHaveStyle({ color: NEGATIVE });
    expect(outcomeEls[1]).toHaveStyle({ color: POSITIVE });
    expect(outcomeEls[2]).toHaveStyle({ color: POSITIVE });
    // Outcome lives on line 1, outside the score element; the score keeps
    // only "{score} / {max}" + spot.
    const scores = screen.getAllByTestId("report-alert-arming-score");
    expect(scores.map((el) => el.textContent?.trim())).toEqual([
      "8 / 11 · @ 26,000",
      "8 / 11 · @ 26,024",
      "7 / 11 · @ 26,000",
    ]);
    scores.forEach((scoreEl, i) => {
      expect(scoreEl.contains(outcomeEls[i])).toBe(false);
      expect(scoreEl).not.toHaveTextContent(outcomes[i] ?? "");
    });
  });

  test("live memory arming row shows its spot; a row without spot renders exactly as before", () => {
    const tWithSpot = now(60_000);
    const tWithout = now(0);
    arming[1]([
      { id: "with", t: tWithSpot, score: 9, max: 11, reasons: ["pressure up"], spot: 26_095 },
      { id: "without", t: tWithout, score: 3, max: 11, reasons: ["puts sold"] },
    ]);
    oiPoints[1]([
      { t: `${todayIST()}T11:20:00+05:30`, ce: 1, pe: 1, spot: 26_095 },
    ]);

    renderPanel();

    const rows = screen.getAllByTestId("report-alert-arming-row");
    expect(rows).toHaveLength(2);
    expect(screen.getAllByTestId("report-alert-arming-spot")).toHaveLength(1);
    expect(rows[0]).toHaveTextContent("· @ 26,095");
    // Flat vs the latest spot: signed +0 on line 1, coloured positive (>= 0),
    // and outside the score element (which keeps score + spot only).
    const outcomeEls = screen.getAllByTestId("report-alert-arming-outcome");
    expect(outcomeEls).toHaveLength(1);
    expect(outcomeEls[0].textContent?.trim()).toBe("+0");
    expect(outcomeEls[0]).toHaveStyle({ color: POSITIVE });
    const scoreEls = screen.getAllByTestId("report-alert-arming-score");
    expect(scoreEls[0].contains(outcomeEls[0])).toBe(false);
    expect(scoreEls[0].textContent?.trim()).toBe("9 / 11 · @ 26,095");
    // No spot: no spot/outcome span and no "@" anywhere in the row.
    expect(rows[1]).not.toHaveTextContent("@");
    expect(rows[1]).toHaveTextContent("3 / 11");
    expect(rows[1].querySelector('[data-testid="report-alert-arming-outcome"]')).toBeNull();
    expect(rows[1].querySelector('[data-testid="report-alert-arming-spot"]')).toBeNull();
    expect(scoreEls[0]).toHaveTextContent("9 / 11");
  });

  test("arming reasons render the full string untruncated so they can wrap", () => {
    const full = "pressure up · puts sold aggressively into strength · call unwinding";
    arming[1]([
      {
        id: "long-reasons",
        t: now(),
        score: 9,
        max: 11,
        reasons: ["pressure up", "puts sold aggressively into strength", "call unwinding"],
      },
    ]);
    renderPanel();

    const reasons = screen.getByTestId("report-alert-arming-reasons");
    expect(reasons.textContent?.trim()).toBe(full);
    expect(reasons).toHaveAttribute("title", full);
    expect(reasons.className).toContain("whitespace-normal");
    expect(reasons.className).toContain("break-words");
    expect(reasons.className).toContain("flex-1");
    expect(reasons.className.split(/\s+/)).not.toContain("truncate");
    // The Text truncate prop paints inline nowrap/ellipsis; neither may return.
    expect(reasons.style.whiteSpace).not.toBe("nowrap");
    expect(reasons.style.textOverflow).not.toBe("ellipsis");
  });

  test("EOD arming rows show spot-at-alert only, never the live outcome", async () => {
    mode[1]("eod");
    date[1]("2026-11-18");
    fetchArmingMock.mockResolvedValue({
      date: "2026-11-18",
      count: 1,
      events: [
        {
          id: "arm:eod",
          date: "2026-11-18",
          t: "2026-11-18T10:00:00+05:30",
          score: 6,
          max: 11,
          reasons: ["puts sold"],
          spot: 24_480,
          phase: "historical",
        },
      ],
    });
    oiPoints[1]([
      { t: "2026-11-18T10:05:00+05:30", ce: 1, pe: 1, spot: 24_500 },
    ]);

    renderPanel();

    const rows = await screen.findAllByTestId("report-alert-arming-row");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toHaveTextContent("· @ 24,480");
    expect(screen.getByTestId("report-alert-arming-spot")).toHaveTextContent("· @ 24,480");
    // EOD keeps the spot on the score line but never renders an outcome span.
    expect(screen.getByTestId("report-alert-arming-score").textContent?.trim()).toBe(
      "6 / 11 · @ 24,480",
    );
    expect(screen.queryAllByTestId("report-alert-arming-outcome")).toHaveLength(0);
    expect(rows[0].querySelector('[data-testid="report-alert-arming-outcome"]')).toBeNull();
  });
});
