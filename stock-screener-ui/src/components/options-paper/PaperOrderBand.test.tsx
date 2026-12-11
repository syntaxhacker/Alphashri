// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import type { JSX } from "solid-js";
import { UIProvider } from "@/ui";
import { PaperOrderBand } from "./PaperOrderBand";
import { fetchReplaySessions, placeOptionPaperOrder, previewOptionPaperOrder } from "@/api/optionsPaper";
import { getOptionsPaperState, resetOptionsPaper } from "@/state/optionsPaper";
import { __resetOptionsDock } from "@/state/optionsDock";
import { showSuccess } from "@/ui/notifications";
import type { OptionPaperPosition, OptionReplayResult } from "@/types/optionsPaper";
import type { OrderLegInput } from "./optionOrder.spec";

vi.mock("@/api/optionsPaper", () => ({
  placeOptionPaperOrder: vi.fn(),
  previewOptionPaperOrder: vi.fn(),
  fetchReplaySessions: vi.fn().mockResolvedValue([]),
}));

vi.mock("@/ui/notifications", () => ({ showSuccess: vi.fn(), showError: vi.fn() }));

const routerMocks = vi.hoisted(() => ({ navigate: vi.fn() }));
vi.mock("@solidjs/router", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, useNavigate: () => routerMocks.navigate };
});

const placeMock = vi.mocked(placeOptionPaperOrder);
const previewMock = vi.mocked(previewOptionPaperOrder);
const sessionsMock = vi.mocked(fetchReplaySessions);

/** 2026-11-23 10:00 IST — five NSE sessions back lands on 2026-11-16. */
const NOW = new Date("2026-11-23T04:30:00.000Z");

function pinClock() {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
}

const legs: OrderLegInput[] = [
  { side: "buy", type: "CE", strike: 1420, premium: 12.5, lots: 1, lotSize: 75 },
  { side: "sell", type: "CE", strike: 1450, premium: 6.2, lots: 1, lotSize: 75 },
];

function position(): OptionPaperPosition {
  return {
    id: 7,
    uuid: "pos-7",
    userId: 3,
    source: "live",
    status: "open",
    underlying: "RELIANCE",
    expiry: "2026-11-26",
    name: "Bull call spread",
    entryTs: "2026-11-22T09:15:00+05:30",
    entrySpot: 1417.4,
    lots: 1,
    netDebit: 472.5,
    costsEst: 90,
    maxProfit: 1600,
    maxLoss: 472.5,
    breakevens: [1426],
    realizedPnl: 0,
    closeReason: null,
    closedAt: null,
    notes: "",
    legs: [],
    unrealizedPnl: 120,
    totalPnl: 120,
    markSpot: 1419,
    markTs: null,
    dte: 4,
    createdAt: "2026-11-22T09:15:00+05:30",
    updatedAt: "2026-11-22T09:15:00+05:30",
  };
}

function replay(): OptionReplayResult {
  return {
    positionId: null,
    underlying: "RELIANCE",
    expiry: "2026-11-26",
    source: "replay",
    frames: [],
    legs: [],
    netDebit: 0,
    summary: { realized: 0, unrealized: 0, total: 0, maxDrawdown: 0, costs: 0 },
    coverage: { frames: 0, first: null, last: null, gaps: 0 },
    payoff: { spots: [], expiry: [] },
    breakevens: [],
    maxProfit: 0,
    maxLoss: 0,
    skipped: null,
  };
}

function renderBand(props: Partial<{ legs: OrderLegInput[] }> = {}) {
  const jsx: JSX.Element = (
    <PaperOrderBand
      symbol="reliance"
      expiry="2026-11-26"
      legs={props.legs ?? legs}
      chainLadder={{ spot: 1417.4, strikes: [1400, 1420, 1450] }}
    />
  );
  return render(() => <UIProvider>{jsx}</UIProvider>);
}

beforeEach(() => {
  resetOptionsPaper();
  __resetOptionsDock();
  vi.resetAllMocks();
  placeMock.mockResolvedValue({ dryRun: false, position: position(), replay: null });
  previewMock.mockResolvedValue(replay());
  sessionsMock.mockResolvedValue([]);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("PaperOrderBand", () => {
  it("renders the order controls, quote and margin warning", () => {
    renderBand();
    expect(screen.getByTestId("paper-order-band")).toBeInTheDocument();
    expect(screen.getByTestId("paper-order-type")).toHaveTextContent("MARKET");
    expect(screen.getByTestId("paper-order-type")).toHaveTextContent("LIVE LTP");
    expect(screen.getByTestId("paper-order-type-source")).toHaveTextContent("· LIVE LTP");
    expect(screen.getByTestId("paper-order-lots")).toBeInTheDocument();
    expect(screen.getByTestId("paper-order-slippage")).toBeInTheDocument();
    expect(screen.getByTestId("paper-order-debit")).toHaveTextContent("NET DEBIT");
    expect(screen.getByTestId("paper-order-costs")).toHaveTextContent("ENTRY COSTS");
    expect(screen.getByTestId("paper-order-margin-warning")).toBeInTheDocument();
    expect(screen.getByTestId("paper-order-place")).toBeInTheDocument();
    expect(screen.getByTestId("paper-order-replay")).toBeInTheDocument();
  });

  it("uses a compact weighted controls grid with unclipped TYPE and 30px right-aligned actions", () => {
    renderBand();
    expect(screen.getByTestId("dock-section-paper-order")).toBeInTheDocument();
    expect(screen.getByTestId("paper-order-band").textContent).toContain("No real funds");

    const controls = screen.getByTestId("paper-order-controls");
    expect(controls.className).toContain("grid-cols-2");
    expect(controls.className).toContain("sm:grid-cols-[1.35fr_0.8fr_0.8fr_1fr]");
    expect(controls.className).toContain("gap-2");
    expect(screen.getByTestId("paper-order-lots-field").className).toContain("gap-0.5");

    const typeField = screen.getByTestId("paper-order-type");
    expect(typeField.className).toContain("h-[30px]");
    expect(typeField.className).toContain("overflow-hidden");
    expect(screen.getByTestId("paper-order-type-source").className).toContain("truncate");

    const summary = screen.getByTestId("paper-order-summary");
    expect(summary.style.gap).toBe("8px");
    expect(summary.className).toContain("border-fin-border-subtle");
    expect(summary.className).toContain("pt-1");
    expect(screen.getByTestId("paper-order-debit").className).toContain("font-mono");
    expect(screen.getByTestId("paper-order-debit").className).toContain("tabular-nums");
    const marginWarning = screen.getByTestId("paper-order-margin-warning");
    expect(marginWarning.style.fontSize).toBe("12px");
    // The warning copy must wrap at 390px instead of clipping off-canvas: the
    // shrink-0 badge sizes to max-content unless capped to the row width.
    expect(marginWarning.style.whiteSpace).toBe("normal");
    expect(marginWarning.style.maxWidth).toBe("100%");
    expect(marginWarning.style.minWidth).toBe("0");

    const actions = screen.getByTestId("paper-order-actions");
    expect(actions.className).toContain("justify-end");
    expect(actions.className).toContain("gap-2");
    // Mobile bottom-sheet: actions pin to the dock viewport bottom while the
    // controls/summary scroll; desktop keeps the plain right-aligned row.
    expect(actions.className).toContain("max-sm:sticky");
    expect(actions.className).toContain("max-sm:bottom-0");
    expect(actions.className).toContain("max-sm:z-10");
    expect(actions.className).toContain("max-sm:border-t");
    expect(actions.className).toContain("max-sm:border-fin-border-subtle");
    expect(actions.className).toContain("max-sm:bg-fin-surface");
    const place = screen.getByTestId("paper-order-place");
    expect(place.className).toContain("h-[30px]");
    expect(place.className).not.toContain("w-full");
    expect(place.className).toContain("sm:min-w-[170px]");
    expect(place).toHaveTextContent("PLACE PAPER TRADE");
    const replayButton = screen.getByTestId("paper-order-replay");
    expect(replayButton.className).toContain("h-[30px]");
    expect(replayButton.className).not.toContain("w-full");
    expect(replayButton.className).toContain("sm:min-w-[160px]");
    expect(replayButton).toHaveTextContent("REPLAY THIS STRUCTURE");
  });

  it("omits the margin warning for a buy-only structure", () => {
    renderBand({ legs: [legs[0]] });
    expect(screen.queryByTestId("paper-order-margin-warning")).not.toBeInTheDocument();
  });

  it("warns about undefined risk for synthetic legs with no preset active", () => {
    renderBand({
      legs: [
        { side: "buy", type: "CE", strike: 1420, premium: 12.5, lots: 1, lotSize: 75 },
        { side: "sell", type: "PE", strike: 1420, premium: 11.1, lots: 1, lotSize: 75 },
      ],
    });
    const warning = screen.getByTestId("paper-order-margin-warning");
    expect(warning).toHaveTextContent("Undefined-risk structure — margin + stop-loss discipline required");
    expect(warning).not.toHaveTextContent("defined-risk structure, loss capped");
  });

  it("shows defined-risk copy for a bull put credit spread", () => {
    renderBand({
      legs: [
        { side: "sell", type: "PE", strike: 1420, premium: 18.4, lots: 1, lotSize: 75 },
        { side: "buy", type: "PE", strike: 1380, premium: 9.1, lots: 1, lotSize: 75 },
      ],
    });
    const warning = screen.getByTestId("paper-order-margin-warning");
    expect(warning).toHaveTextContent("SELL legs need margin — defined-risk structure, loss capped");
    expect(warning).not.toHaveTextContent("Undefined-risk structure");
  });

  it("shows defined-risk copy for a bear call credit spread", () => {
    renderBand({
      legs: [
        { side: "sell", type: "CE", strike: 1420, premium: 12.5, lots: 1, lotSize: 75 },
        { side: "buy", type: "CE", strike: 1450, premium: 6.2, lots: 1, lotSize: 75 },
      ],
    });
    const warning = screen.getByTestId("paper-order-margin-warning");
    expect(warning).toHaveTextContent("SELL legs need margin — defined-risk structure, loss capped");
    expect(warning).not.toHaveTextContent("Undefined-risk structure");
  });

  it("warns about undefined risk for a naked short put", () => {
    renderBand({
      legs: [{ side: "sell", type: "PE", strike: 1420, premium: 18.4, lots: 1, lotSize: 75 }],
    });
    const warning = screen.getByTestId("paper-order-margin-warning");
    expect(warning).toHaveTextContent("Undefined-risk structure — margin + stop-loss discipline required");
    expect(warning).not.toHaveTextContent("defined-risk structure, loss capped");
  });

  it("shows the confirm preview and posts nothing until it is confirmed", async () => {
    renderBand();
    fireEvent.input(screen.getByTestId("paper-order-lots-input"), { target: { value: "3" } });
    fireEvent.input(screen.getByTestId("paper-order-slippage-input"), { target: { value: "2" } });
    fireEvent.click(screen.getByTestId("paper-order-place"));

    const dialog = await screen.findByTestId("paper-order-confirm");
    expect(dialog).toHaveTextContent("Confirm paper order");
    expect(screen.getByTestId("paper-order-confirm-identity")).toHaveTextContent("RELIANCE · 2026-11-26");
    const legsSummary = screen.getByTestId("paper-order-confirm-legs");
    expect(legsSummary).toHaveTextContent("BUY CE 1420 @ ₹12.50 × 3 lots");
    expect(legsSummary).toHaveTextContent("SELL CE 1450 @ ₹6.20 × 3 lots");
    expect(screen.getByTestId("paper-order-confirm-debit")).toHaveTextContent("NET DEBIT");
    expect(screen.getByTestId("paper-order-confirm-costs")).toHaveTextContent("ENTRY COSTS");
    expect(screen.getByTestId("paper-order-confirm-slippage")).toHaveTextContent("SLIPPAGE 2 ticks");
    expect(placeMock).not.toHaveBeenCalled();

    await fireEvent.click(screen.getByTestId("paper-order-confirm-cancel"));
    await waitFor(() => expect(screen.queryByTestId("paper-order-confirm")).not.toBeInTheDocument());
    expect(placeMock).not.toHaveBeenCalled();
  });

  it("places a live order, upserts the position and toasts", async () => {
    renderBand();
    fireEvent.input(screen.getByTestId("paper-order-lots-input"), { target: { value: "3" } });
    fireEvent.click(screen.getByTestId("paper-order-place"));
    await screen.findByTestId("paper-order-confirm");
    await fireEvent.click(screen.getByTestId("paper-order-confirm-submit"));

    await waitFor(() => expect(placeMock).toHaveBeenCalledTimes(1));
    expect(placeMock.mock.calls[0][0]).toMatchObject({
      underlying: "RELIANCE",
      expiry: "2026-11-26",
      source: "live",
      legs: [
        { action: "BUY", opt: "CE", strike: 1420, premium: 12.5, lots: 3 },
        { action: "SELL", opt: "CE", strike: 1450, premium: 6.2, lots: 3 },
      ],
    });
    await waitFor(() => expect(getOptionsPaperState().positions).toHaveLength(1));
    expect(showSuccess).toHaveBeenCalled();
  });

  it("renders an API failure in the confirm dialog without placing", async () => {
    placeMock.mockRejectedValueOnce(new Error("Failed to place paper order (HTTP 422): bad leg"));
    renderBand();
    fireEvent.click(screen.getByTestId("paper-order-place"));
    await screen.findByTestId("paper-order-confirm");
    await fireEvent.click(screen.getByTestId("paper-order-confirm-submit"));

    await waitFor(() =>
      expect(screen.getByTestId("paper-order-confirm-error")).toHaveTextContent("HTTP 422"),
    );
    expect(placeMock).toHaveBeenCalledTimes(1);
    expect(getOptionsPaperState().positions).toHaveLength(0);
  });

  it("shows validation errors without posting", async () => {
    renderBand({ legs: [] });
    fireEvent.click(screen.getByTestId("paper-order-place"));

    await waitFor(() =>
      expect(screen.getByTestId("paper-order-error")).toHaveTextContent("Select at least one leg"),
    );
    expect(screen.queryByTestId("paper-order-confirm")).not.toBeInTheDocument();
    expect(placeMock).not.toHaveBeenCalled();
  });

  it("previews a backdated replay and navigates with only the identity params", async () => {
    sessionsMock.mockResolvedValueOnce([
      { underlying: "RELIANCE", expiry: "2026-11-26", date: "2026-11-20", source: "snapshot", frames: 12 },
    ]);
    renderBand();
    fireEvent.click(screen.getByTestId("paper-order-replay"));

    await waitFor(() => expect(previewMock).toHaveBeenCalledTimes(1));
    const request = previewMock.mock.calls[0][0];
    expect(request).toMatchObject({ source: "replay", underlying: "RELIANCE" });
    expect(request.entryTs).toMatch(/T09:15:00\+05:30$/);
    await waitFor(() =>
      expect(routerMocks.navigate).toHaveBeenCalledWith(
        "/options/replay?underlying=RELIANCE&expiry=2026-11-26",
      ),
    );
  });

  it("uses the nearest recorded session date inside the recorded window", async () => {
    pinClock();
    sessionsMock.mockResolvedValueOnce([
      { underlying: "RELIANCE", expiry: "2026-11-26", date: "2026-11-17", source: "snapshot", frames: 20 },
    ]);
    renderBand();
    fireEvent.click(screen.getByTestId("paper-order-replay"));

    await waitFor(() => expect(previewMock).toHaveBeenCalledTimes(1));
    // Naive five-session date is 2026-11-16; the only recording is 2026-11-17.
    expect(previewMock.mock.calls[0][0].entryTs).toBe("2026-11-17T09:15:00+05:30");
    await waitFor(() => expect(routerMocks.navigate).toHaveBeenCalled());
  });

  it("lets the ticket override the replay entry time on the chosen session", async () => {
    pinClock();
    sessionsMock.mockResolvedValueOnce([
      { underlying: "RELIANCE", expiry: "2026-11-26", date: "2026-11-17", source: "snapshot", frames: 20 },
    ]);
    renderBand();

    const entry = screen.getByTestId("paper-order-entry-time");
    expect(entry).toHaveValue("09:15");
    fireEvent.input(entry, { target: { value: "10:05" } });
    fireEvent.click(screen.getByTestId("paper-order-replay"));

    await waitFor(() => expect(previewMock).toHaveBeenCalledTimes(1));
    expect(previewMock.mock.calls[0][0].entryTs).toBe("2026-11-17T10:05:00+05:30");
  });

  it("blocks a doomed preview with actionable guidance when no chain is recorded", async () => {
    pinClock();
    sessionsMock.mockResolvedValueOnce([]);
    renderBand();
    fireEvent.click(screen.getByTestId("paper-order-replay"));

    await waitFor(() => expect(fetchReplaySessions).toHaveBeenCalledTimes(1));
    const errorBox = await screen.findByTestId("paper-order-error");
    expect(errorBox).toHaveTextContent("No recorded history for RELIANCE");
    expect(errorBox).toHaveTextContent("Place a live paper trade or pick another symbol");
    expect(errorBox.textContent?.length ?? 0).toBeLessThan(120);
    // No doomed fallback submission, no raw HTTP dump, no navigation.
    expect(previewMock).not.toHaveBeenCalled();
    expect(routerMocks.navigate).not.toHaveBeenCalled();
    expect(errorBox).not.toHaveTextContent("HTTP 400");
  });

  it("counts other recorded symbols without dumping them when only other underlyings have chains", async () => {
    pinClock();
    const others = ["NIFTY", "BANKNIFTY", "RELIANCE-X", "NIFTY"];
    sessionsMock.mockResolvedValueOnce(
      others.map((underlying) => ({
        underlying,
        expiry: "2026-11-26",
        date: "2026-11-20",
        source: "snapshot" as const,
        frames: 10,
      })),
    );
    renderBand();
    fireEvent.click(screen.getByTestId("paper-order-replay"));

    const errorBox = await screen.findByTestId("paper-order-error");
    expect(errorBox).toHaveTextContent("No recorded history for RELIANCE");
    expect(errorBox).toHaveTextContent("3 other symbols have it");
    // The individual symbols are summarised by count, never listed.
    expect(errorBox).not.toHaveTextContent("BANKNIFTY");
    expect(errorBox).not.toHaveTextContent("RELIANCE-X");
    expect(previewMock).not.toHaveBeenCalled();
    expect(routerMocks.navigate).not.toHaveBeenCalled();
  });

  it("still previews with the fallback when session discovery fails", async () => {
    pinClock();
    sessionsMock.mockRejectedValueOnce(new Error("Failed to fetch replay sessions (HTTP 500)"));
    renderBand();
    fireEvent.click(screen.getByTestId("paper-order-replay"));

    await waitFor(() => expect(previewMock).toHaveBeenCalledTimes(1));
    expect(previewMock.mock.calls[0][0].entryTs).toBe("2026-11-16T09:15:00+05:30");
    await waitFor(() => expect(routerMocks.navigate).toHaveBeenCalled());
    expect(screen.queryByTestId("paper-order-error")).not.toBeInTheDocument();
  });

  it("surfaces a readable inline error when the preview returns HTTP 400", async () => {
    sessionsMock.mockResolvedValueOnce([
      { underlying: "RELIANCE", expiry: "2026-11-26", date: "2026-11-20", source: "snapshot", frames: 12 },
    ]);
    previewMock.mockRejectedValueOnce(
      new Error(
        "Failed to preview option paper order (HTTP 400): entryTs: no chain snapshot for RELIANCE 2026-11-23 at 2026-11-16T09:15:00+05:30",
      ),
    );
    renderBand();
    fireEvent.click(screen.getByTestId("paper-order-replay"));

    await waitFor(() =>
      expect(screen.getByTestId("paper-order-error")).toHaveTextContent("HTTP 400"),
    );
    expect(screen.getByTestId("paper-order-error")).toHaveTextContent("no chain snapshot");
    expect(routerMocks.navigate).not.toHaveBeenCalled();
  });

  it("disables both actions while a request is in flight", async () => {
    let resolve!: (value: Awaited<ReturnType<typeof placeOptionPaperOrder>>) => void;
    placeMock.mockReturnValueOnce(new Promise((done) => { resolve = done; }));
    renderBand();
    fireEvent.click(screen.getByTestId("paper-order-place"));
    await screen.findByTestId("paper-order-confirm");
    await fireEvent.click(screen.getByTestId("paper-order-confirm-submit"));

    await screen.findByTestId("paper-order-loading");
    expect(screen.getByTestId("paper-order-place")).toBeDisabled();
    expect(screen.getByTestId("paper-order-replay")).toBeDisabled();
    expect(screen.getByTestId("paper-order-confirm-submit")).toBeDisabled();
    expect(screen.getByTestId("paper-order-confirm-cancel")).toBeDisabled();

    resolve({ dryRun: false, position: position(), replay: null });
    await waitFor(() => expect(screen.getByTestId("paper-order-place")).not.toBeDisabled());
    await waitFor(() => expect(screen.queryByTestId("paper-order-confirm")).not.toBeInTheDocument());
  });
});
