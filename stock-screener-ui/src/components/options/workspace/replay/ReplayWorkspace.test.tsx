// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, screen, waitFor } from "@solidjs/testing-library";
import { renderWithProviders } from "@/test-utils/renderWithProviders";
import { previewOptionPaperOrder } from "@/api/optionsPaper";
import { resetOptionsPaper, setPendingOrder } from "@/state/optionsPaper";
import type { OptionReplayResult } from "@/types/optionsPaper";
import { readReplayLink, ReplayWorkspace } from "./ReplayWorkspace";

vi.mock("@/api/optionsPaper", () => ({
  previewOptionPaperOrder: vi.fn(),
  fetchReplayFrames: vi.fn(),
  placeOptionPaperOrder: vi.fn(),
  fetchReplaySessions: vi.fn().mockResolvedValue([]),
}));

const chartStub = { setOption: vi.fn(), resize: vi.fn(), dispose: vi.fn(), on: vi.fn() };
vi.mock("@/utils/loadEcharts", () => ({
  loadEcharts: vi.fn(async () => ({ init: vi.fn(() => chartStub) })),
}));

const routerMocks = vi.hoisted(() => ({ navigate: vi.fn() }));
vi.mock("@solidjs/router", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, useNavigate: () => routerMocks.navigate };
});

const previewMock = vi.mocked(previewOptionPaperOrder);

function replay(): OptionReplayResult {
  return {
    positionId: null,
    underlying: "NIFTY",
    expiry: "2026-11-26",
    source: "replay",
    frames: [
      {
        t: "2026-11-20T09:47:00+05:30",
        spot: 24000,
        marks: { "C-24000": 120 },
        active: {},
        priced: true,
        grossPnl: 0,
        netPnl: -60,
        netDebit: 9000,
        equity: -60,
      },
      {
        t: "2026-11-20T10:47:00+05:30",
        spot: 24050,
        marks: { "C-24000": 140 },
        active: {},
        priced: true,
        grossPnl: 1500,
        netPnl: 1440,
        netDebit: 9000,
        equity: 1440,
      },
    ],
    legs: [{ action: "BUY", opt: "CE", strike: 24000, lots: 1, qty: 75, entryPremium: 120 }],
    netDebit: 9000,
    summary: { realized: 0, unrealized: 1440, total: 1440, maxDrawdown: 60, costs: 60 },
    coverage: {
      frames: 2,
      first: "2026-11-20T09:47:00+05:30",
      last: "2026-11-20T10:47:00+05:30",
      gaps: 0,
    },
    payoff: { spots: [23900, 24000, 24100], expiry: [-9000, -9000, -1500] },
    breakevens: [24120],
    maxProfit: 1500,
    maxLoss: 9000,
    skipped: null,
  };
}

beforeEach(() => {
  resetOptionsPaper();
  vi.clearAllMocks();
  window.history.replaceState({}, "", "/options?view=replay");
});

afterEach(cleanup);

describe("readReplayLink", () => {
  it("reads only a valid underlying and ISO expiry", () => {
    expect(readReplayLink("?underlying=nifty&expiry=2026-11-26")).toEqual({
      underlying: "NIFTY",
      expiry: "2026-11-26",
    });
    expect(readReplayLink("?underlying=NIFTY&expiry=26-11-2026")).toEqual({ underlying: "NIFTY" });
    expect(readReplayLink("")).toEqual({});
  });
});

describe("ReplayWorkspace", () => {
  it("shows the existing empty replay state when no structure is selected", () => {
    renderWithProviders(() => <ReplayWorkspace />);
    expect(screen.getByTestId("workspace-replay")).toBeInTheDocument();
    expect(screen.getByTestId("replay-workspace-underlying")).toHaveTextContent("No structure");
    expect(screen.getByTestId("replay-empty")).toBeInTheDocument();
    expect(previewMock).not.toHaveBeenCalled();
  });

  it("wraps the loaded replay path, matrix and host Greeks without new math", async () => {
    setPendingOrder({
      underlying: "NIFTY",
      expiry: "2026-11-26",
      source: "replay",
      entryTs: "2026-11-20T09:47:00+05:30",
      legs: [{ action: "BUY", opt: "CE", strike: 24000, lots: 1 }],
    });
    previewMock.mockResolvedValueOnce(replay());
    renderWithProviders(() => (
      <ReplayWorkspace greeks={<div data-testid="host-greeks">Net delta</div>} />
    ));

    await waitFor(() => expect(screen.getByTestId("replay-path-chart")).toBeInTheDocument());
    expect(screen.getByTestId("replay-view-tab-matrix")).toBeInTheDocument();
    expect(screen.getByTestId("replay-payoff-workbench")).toBeInTheDocument();
    expect(screen.getByTestId("replay-workspace-greeks")).toHaveTextContent("Net delta");
    expect(screen.queryByTestId("replay-empty")).not.toBeInTheDocument();
  });

  it("cross-links the full replay page with the same structure identity", () => {
    window.history.replaceState({}, "", "/options?underlying=nifty&expiry=2026-11-26");
    renderWithProviders(() => <ReplayWorkspace />);

    fireEvent.click(screen.getByTestId("replay-workspace-full-page"));
    expect(routerMocks.navigate).toHaveBeenCalledWith(
      "/options/replay?underlying=NIFTY&expiry=2026-11-26",
    );
  });

  it("hydrates underlying and expiry from a deep link", () => {
    window.history.replaceState({}, "", "/options?underlying=nifty&expiry=2026-11-26");
    renderWithProviders(() => <ReplayWorkspace />);
    expect(screen.getByTestId("replay-workspace-underlying")).toHaveTextContent("NIFTY");
    expect(screen.getByTestId("replay-workspace-expiry")).toHaveTextContent("2026-11-26");
  });

  it.each([1600, 390])("keeps one bounded scrollport at %ipx", (width) => {
    Object.defineProperty(window, "innerWidth", { configurable: true, value: width });
    const { container } = renderWithProviders(() => <ReplayWorkspace />);
    const root = screen.getByTestId("workspace-replay");

    expect(root.className).toContain("overflow-hidden");
    expect(root.className).toContain("min-h-0");
    expect(root.className).toContain("min-w-0");
    for (const node of Array.from(container.querySelectorAll("*"))) {
      const cls = node.getAttribute("class") ?? "";
      for (const banned of ["w-screen", "min-w-screen", "100vw", "overflow-x-scroll"]) {
        expect(cls, `<${node.tagName} class="${cls}">`).not.toContain(banned);
      }
    }
  });
});
