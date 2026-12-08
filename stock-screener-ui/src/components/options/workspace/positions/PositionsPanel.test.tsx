// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, screen, waitFor } from "@solidjs/testing-library";
import { renderWithProviders } from "@/test-utils/renderWithProviders";
import { closeOptionPaperPosition, fetchOptionPaperPositions } from "@/api/optionsPaper";
import { getOptionsPaperState, resetOptionsPaper } from "@/state/optionsPaper";
import type { OptionPaperPosition } from "@/types/optionsPaper";
import { PositionsPanel } from "./PositionsPanel";
import { staleMarkCaption } from "./PositionsPanel.columns";

vi.mock("@/api/optionsPaper", () => ({
  fetchOptionPaperPositions: vi.fn(),
  closeOptionPaperPosition: vi.fn(),
  addOptionPaperLeg: vi.fn(),
}));

const routerMocks = vi.hoisted(() => ({ navigate: vi.fn() }));
vi.mock("@solidjs/router", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, useNavigate: () => routerMocks.navigate };
});

const fetchMock = vi.mocked(fetchOptionPaperPositions);
const closeMock = vi.mocked(closeOptionPaperPosition);

function position(id: number, status: "open" | "closed" = "open"): OptionPaperPosition {
  return {
    id,
    uuid: `pos-${id}`,
    userId: 3,
    source: "live",
    status,
    underlying: "RELIANCE",
    expiry: "2026-11-26",
    name: "Bull call spread",
    entryTs: "2026-11-22T09:15:00+05:30",
    entrySpot: 1417.4,
    lots: 1,
    netDebit: 472.5,
    costsEst: 60,
    maxProfit: 1600,
    maxLoss: 472.5,
    breakevens: [1426],
    realizedPnl: status === "closed" ? 120 : 0,
    closeReason: status === "closed" ? "manual" : null,
    closedAt: null,
    notes: "",
    legs: [
      {
        id: id * 10,
        positionId: id,
        action: "BUY",
        optType: "CE",
        strike: 1420,
        lots: 1,
        qty: 75,
        instrumentKey: null,
        entryTs: null,
        entryPremium: 12.5,
        markPremium: 13.2,
        markTs: null,
        exitPremium: null,
      },
    ],
    unrealizedPnl: 52.5,
    totalPnl: status === "closed" ? 120 : 52.5,
    markSpot: 1419,
    markTs: null,
    dte: 4,
    createdAt: "2026-11-22T09:15:00+05:30",
    updatedAt: "2026-11-22T09:15:00+05:30",
  };
}

/** Naive IST wall-clock string, exactly as the API emits markTs (no offset). */
function istWallClock(date: Date): string {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  const pick = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
  return `${pick("year")}-${pick("month")}-${pick("day")}T${pick("hour")}:${pick("minute")}:${pick("second")}`;
}

beforeEach(() => {
  resetOptionsPaper();
  vi.clearAllMocks();
  fetchMock.mockResolvedValue([]);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("PositionsPanel", () => {
  it("renders one empty line when the book has no open positions", async () => {
    renderWithProviders(() => <PositionsPanel />);
    await waitFor(() => expect(screen.getByTestId("positions-empty")).toHaveTextContent("No open positions."));
    expect(screen.queryByTestId("positions-table")).not.toBeInTheDocument();
    expect(screen.getByTestId("positions-empty").textContent?.length ?? 0).toBeLessThan(40);
  });

  it("shows loading, not the empty state, while the first fetch is pending", async () => {
    fetchMock.mockReturnValueOnce(new Promise(() => undefined));
    renderWithProviders(() => <PositionsPanel />);

    expect(await screen.findByTestId("positions-loading")).toHaveTextContent("Loading positions…");
    expect(screen.queryByTestId("positions-empty")).not.toBeInTheDocument();
  });

  it("shows the empty state only after a completed fetch returns zero rows", async () => {
    fetchMock.mockResolvedValueOnce([]);
    renderWithProviders(() => <PositionsPanel />);

    expect(await screen.findByTestId("positions-empty")).toBeInTheDocument();
    expect(screen.queryByTestId("positions-loading")).not.toBeInTheDocument();
  });

  it("labels a stale naive IST mark under the P&L header and stays silent for a fresh mark", () => {
    const staleDate = new Date(Date.now() - 5 * 60_000);
    const stale = istWallClock(staleDate);
    const { unmount } = renderWithProviders(() => (
      <PositionsPanel positions={[{ ...position(7), markTs: stale }]} />
    ));
    const caption = screen.getByTestId("positions-pnl-as-of");
    // Naive wire time is IST wall-clock: the caption keeps its exact digits in
    // any runner TZ (no double shift through a UTC parse + IST format).
    expect(caption).toHaveTextContent(`as of ${stale.slice(11, 16)}`);
    // Caption stacks on its own block line below the block P&L label, and
    // wraps inside its cell (no nowrap overflow into the next header).
    expect(caption.className).toContain("block");
    expect(caption.className).toContain("break-words");
    expect(caption.className).not.toContain("whitespace-nowrap");
    const label = screen.getByTestId("positions-pnl-header-label");
    expect(label).toHaveTextContent("P&L");
    expect(label.className).toContain("block");
    expect(label.nextElementSibling).toBe(caption);
    unmount();

    // Cross-day mark: date-qualified so a bare clock never reads as today.
    const crossDay = renderWithProviders(() => (
      <PositionsPanel positions={[{ ...position(7), markTs: "2026-11-16T22:27:00" }]} />
    ));
    const crossCaption = screen.getByTestId("positions-pnl-as-of");
    expect(crossCaption).toHaveTextContent("as of 16 Nov 22:27");
    expect(crossCaption.className).toContain("block");
    expect(crossCaption.className).toContain("break-words");
    expect(crossCaption.className).not.toContain("whitespace-nowrap");
    expect(screen.getByTestId("positions-pnl-header-label").nextElementSibling).toBe(crossCaption);
    crossDay.unmount();

    renderWithProviders(() => (
      <PositionsPanel positions={[{ ...position(7), markTs: istWallClock(new Date()) }]} />
    ));
    expect(screen.queryByTestId("positions-pnl-as-of")).not.toBeInTheDocument();
    // Without a stale mark the label keeps its block line and no caption follows.
    expect(screen.getByTestId("positions-pnl-header-label").nextElementSibling).toBeNull();
  });

  it("parses markTs offsets consistently: naive is IST wall-clock, +05:30 and Z convert", () => {
    const now = Date.parse("2026-12-08T18:00:00+05:30");
    const row = (markTs: string | null) => ({ ...position(7), markTs });
    expect(staleMarkCaption([row("2026-12-08T15:45:00")], now)).toBe("as of 15:45");
    expect(staleMarkCaption([row("2026-12-08T15:45:00+05:30")], now)).toBe("as of 15:45");
    expect(staleMarkCaption([row("2026-12-08T10:15:00Z")], now)).toBe("as of 15:45");
    // Different IST day vs `now`: date-qualified, in every offset form.
    expect(staleMarkCaption([row("2026-11-16T22:27:00")], now)).toBe("as of 16 Nov 22:27");
    expect(staleMarkCaption([row("2026-11-16T22:27:00+05:30")], now)).toBe("as of 16 Nov 22:27");
    expect(staleMarkCaption([row("2026-11-16T16:57:00Z")], now)).toBe("as of 16 Nov 22:27");
    expect(staleMarkCaption([row("2026-12-08T17:59:30+05:30")], now)).toBeNull();
    expect(staleMarkCaption([row(null)], now)).toBeNull();
  });

  it("renders one error line when the book cannot load", async () => {
    fetchMock.mockRejectedValueOnce(new Error("Positions unavailable (HTTP 503)"));
    renderWithProviders(() => <PositionsPanel />);
    await waitFor(() => expect(screen.getByTestId("positions-error")).toHaveTextContent("HTTP 503"));
    expect(screen.queryByTestId("positions-table")).not.toBeInTheDocument();
  });

  it("filters open and closed rows and keeps a real replay link", () => {
    renderWithProviders(() => (
      <PositionsPanel positions={[position(7), position(9, "closed")]} />
    ));

    expect(screen.getByTestId("positions-table")).toBeInTheDocument();
    expect(screen.getByTestId("positions-row-7")).toBeInTheDocument();
    expect(screen.queryByTestId("positions-row-9")).not.toBeInTheDocument();
    const link = screen.getByTestId("positions-replay-7") as HTMLAnchorElement;
    expect(link).toHaveAttribute("href", "/options/replay/7?underlying=RELIANCE&expiry=2026-11-26");

    fireEvent.click(screen.getByTestId("positions-filter-closed"));
    expect(screen.getByTestId("positions-row-9")).toBeInTheDocument();
    expect(screen.queryByTestId("positions-row-7")).not.toBeInTheDocument();
    expect(screen.queryByTestId("positions-close-9")).not.toBeInTheDocument();
  });

  it("navigates to the single-position replay on row click and keyboard activation", () => {
    renderWithProviders(() => (
      <PositionsPanel positions={[position(7), position(9)]} />
    ));

    const row = screen.getByTestId("positions-row-7") as HTMLElement;
    // TanStackTable makes an onRowClick row focusable, clickable and pointer-cursored.
    expect(row).toHaveAttribute("tabindex", "0");
    expect(row).toHaveAttribute("data-clickable", "true");
    expect(row.style.cursor).toBe("pointer");

    fireEvent.click(row);
    expect(getOptionsPaperState().selectedPositionId).toBe(7);
    expect(row).toHaveClass("row-selected");
    expect(routerMocks.navigate).toHaveBeenCalledTimes(1);
    expect(routerMocks.navigate).toHaveBeenCalledWith("/options/replay/7");

    fireEvent.keyDown(row, { key: "Enter" });
    expect(routerMocks.navigate).toHaveBeenLastCalledWith("/options/replay/7");

    fireEvent.keyDown(screen.getByTestId("positions-row-9"), { key: " " });
    expect(getOptionsPaperState().selectedPositionId).toBe(9);
    expect(routerMocks.navigate).toHaveBeenLastCalledWith("/options/replay/9");
  });

  it("uses the shared TanStackTable density and keeps column alignment", () => {
    const { container } = renderWithProviders(() => (
      <PositionsPanel positions={[position(7)]} />
    ));

    for (const node of Array.from(container.querySelectorAll("*"))) {
      const cls = node.getAttribute("class") ?? "";
      expect(cls, `<${node.tagName} class="${cls}">`).not.toContain("[&_td]");
      expect(cls, `<${node.tagName} class="${cls}">`).not.toContain("[&_th]");
    }

    const cells = Array.from(
      screen.getByTestId("positions-row-7").querySelectorAll<HTMLElement>("td"),
    );
    expect(cells.map((cell) => cell.style.textAlign)).toEqual([
      "left",
      "center",
      "left",
      "right",
      "right",
      "center",
    ]);
  });

  it("closes a position through the shared adapter and selects a row for add-leg", async () => {
    const onAddLeg = vi.fn();
    const onClose = vi.fn();
    closeMock.mockResolvedValueOnce(position(7, "closed"));
    renderWithProviders(() => (
      <PositionsPanel positions={[position(7)]} onAddLeg={onAddLeg} onClose={onClose} />
    ));

    fireEvent.click(screen.getByTestId("positions-row-7"));
    fireEvent.click(screen.getByTestId("positions-add-leg"));
    expect(onAddLeg).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("add-leg-dialog")).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("positions-close-7"));
    await waitFor(() => expect(closeMock).toHaveBeenCalledWith(7));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(getOptionsPaperState().positions[0].status).toBe("closed");
  });

  it("keeps P&L and the replay/close action on screen at 390px", () => {
    vi.stubGlobal(
      "matchMedia",
      vi.fn().mockImplementation((query: string) => ({
        matches: query.includes("max-width: 639px"),
        media: query,
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    );
    renderWithProviders(() => <PositionsPanel positions={[position(7)]} />);

    expect(screen.getByTestId("positions-table").style.minWidth).toBe("320px");
    expect(screen.getByTestId("positions-replay-7")).toBeInTheDocument();
    expect(screen.getByTestId("positions-close-7")).toBeInTheDocument();
    expect(screen.queryByText("LEGS")).toBeNull();
    expect(screen.queryByText("NET DEBIT")).toBeNull();
    expect(screen.queryByTestId("positions-scroll-hint")).toBeNull();
  });

  it.each([1600, 390])("keeps a bounded scroll class contract at %ipx", (width) => {
    Object.defineProperty(window, "innerWidth", { configurable: true, value: width });
    const { container } = renderWithProviders(() => (
      <PositionsPanel positions={[position(7)]} />
    ));
    const root = screen.getByTestId("workspace-positions");
    const scroll = screen.getByTestId("positions-scroll");

    expect(root.className).toContain("min-h-0");
    expect(root.className).toContain("min-w-0");
    expect(scroll.className).toContain("overflow-x-auto");
    expect(scroll).toHaveAttribute("tabindex", "0");
    for (const node of Array.from(container.querySelectorAll("*"))) {
      const cls = node.getAttribute("class") ?? "";
      for (const banned of ["w-screen", "min-w-screen", "100vw", "overflow-x-scroll"]) {
        expect(cls, `<${node.tagName} class="${cls}">`).not.toContain(banned);
      }
    }
  });
});
