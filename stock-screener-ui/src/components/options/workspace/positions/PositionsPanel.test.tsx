// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, screen, waitFor } from "@solidjs/testing-library";
import { renderWithProviders } from "@/test-utils/renderWithProviders";
import { closeOptionPaperPosition, fetchOptionPaperPositions } from "@/api/optionsPaper";
import { getOptionsPaperState, resetOptionsPaper } from "@/state/optionsPaper";
import type { OptionPaperPosition } from "@/types/optionsPaper";
import { PositionsPanel } from "./PositionsPanel";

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
