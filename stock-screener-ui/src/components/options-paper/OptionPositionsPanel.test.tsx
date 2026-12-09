// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import { UIProvider } from "@/ui";
import { OptionPositionsPanel } from "./OptionPositionsPanel";
import { fetchOptionPaperPositions } from "@/api/optionsPaper";
import { getOptionsPaperState, resetOptionsPaper, setSelectedPosition } from "@/state/optionsPaper";
import type { OptionPaperPosition } from "@/types/optionsPaper";

vi.mock("@/api/optionsPaper", () => ({
  fetchOptionPaperPositions: vi.fn(),
  addOptionPaperLeg: vi.fn(),
}));
const routerMocks = vi.hoisted(() => ({ navigate: vi.fn() }));
vi.mock("@solidjs/router", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, useNavigate: () => routerMocks.navigate };
});

const fetchMock = vi.mocked(fetchOptionPaperPositions);

function position(id: number, overrides: Partial<OptionPaperPosition> = {}): OptionPaperPosition {
  return {
    id,
    uuid: `pos-${id}`,
    userId: 3,
    source: id === 2 ? "replay" : "live",
    status: "open",
    underlying: id === 2 ? "IRFC" : "RELIANCE",
    expiry: "2026-11-26",
    name: "Bull call spread",
    entryTs: "2026-11-17T09:15:00+05:30",
    entrySpot: 83,
    lots: 1,
    netDebit: 420,
    costsEst: 90,
    maxProfit: 1500,
    maxLoss: 420,
    breakevens: [84],
    realizedPnl: 0,
    closeReason: null,
    closedAt: null,
    notes: "",
    legs: [
      {
        id: id * 10,
        positionId: id,
        action: "BUY",
        optType: "CE",
        strike: 82.5,
        lots: 1,
        qty: 75,
        instrumentKey: "NSE_FO|82.5CE",
        entryPremium: 6,
        markPremium: 7,
        markTs: null,
        exitPremium: null,
      },
    ],
    unrealizedPnl: 75,
    totalPnl: 75,
    markSpot: 84,
    markTs: null,
    dte: 4,
    createdAt: "2026-11-17T09:15:00+05:30",
    updatedAt: "2026-11-22T09:15:00+05:30",
    ...overrides,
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

function renderPanel() {
  return render(() => (
    <UIProvider>
      <OptionPositionsPanel />
    </UIProvider>
  ));
}

beforeEach(() => {
  resetOptionsPaper();
  vi.clearAllMocks();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/** happy-dom has no layout; the narrow breakpoint is the only thing stubbed. */
function stubCompact() {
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
}

describe("OptionPositionsPanel", () => {
  it("renders an empty state when the book has no positions", async () => {
    fetchMock.mockResolvedValueOnce([]);
    renderPanel();

    expect(await screen.findByTestId("option-positions-empty")).toHaveTextContent(
      "No option positions",
    );
  });

  it("lists positions with book badges and navigates on row click and keyboard activation", async () => {
    fetchMock.mockResolvedValueOnce([position(1), position(2)]);
    renderPanel();

    const first = await screen.findByTestId("option-positions-row-1");
    expect(first).toHaveTextContent("RELIANCE");
    expect(screen.getByTestId("option-positions-row-2")).toHaveTextContent("REPLAY");
    expect(screen.getByTestId("option-positions-table")).toBeInTheDocument();

    // TanStackTable makes an onRowClick row focusable, clickable and pointer-cursored.
    expect(first).toHaveAttribute("tabindex", "0");
    expect(first).toHaveAttribute("data-clickable", "true");
    expect((first as HTMLElement).style.cursor).toBe("pointer");

    fireEvent.click(first);
    expect(getOptionsPaperState().selectedPositionId).toBe(1);
    expect(first).toHaveClass("row-selected");
    expect(routerMocks.navigate).toHaveBeenCalledTimes(1);
    expect(routerMocks.navigate).toHaveBeenCalledWith("/options/replay/1");

    fireEvent.keyDown(first, { key: "Enter" });
    expect(routerMocks.navigate).toHaveBeenLastCalledWith("/options/replay/1");

    fireEvent.keyDown(screen.getByTestId("option-positions-row-2"), { key: " " });
    expect(getOptionsPaperState().selectedPositionId).toBe(2);
    expect(routerMocks.navigate).toHaveBeenLastCalledWith("/options/replay/2");
  });

  it("renders a fetch failure inline", async () => {
    fetchMock.mockRejectedValueOnce(new Error("Failed to fetch option positions (HTTP 500)"));
    renderPanel();

    await waitFor(() =>
      expect(screen.getByTestId("option-positions-error")).toHaveTextContent("HTTP 500"),
    );
  });

  it("renders a loading state while the book is fetched", async () => {
    fetchMock.mockReturnValueOnce(new Promise(() => undefined));
    renderPanel();

    expect(await screen.findByTestId("option-positions-loading")).toHaveTextContent(
      "Loading option positions…",
    );
    expect(screen.queryByTestId("option-positions-empty")).not.toBeInTheDocument();
  });

  it("shows the empty state only after a completed fetch returns zero rows", async () => {
    fetchMock.mockResolvedValueOnce([]);
    renderPanel();

    expect(await screen.findByTestId("option-positions-empty")).toBeInTheDocument();
    expect(screen.queryByTestId("option-positions-loading")).not.toBeInTheDocument();
  });

  it("labels a stale naive IST mark under the P&L header and stays silent for a fresh mark", async () => {
    const stale = istWallClock(new Date(Date.now() - 5 * 60_000));
    fetchMock.mockResolvedValueOnce([position(1, { markTs: stale })]);
    renderPanel();
    await screen.findByTestId("option-positions-row-1");
    const caption = screen.getByTestId("option-positions-pnl-as-of");
    // Naive wire time is IST wall-clock: caption keeps its exact digits in any
    // runner TZ (no double shift through a UTC parse + IST format).
    expect(caption).toHaveTextContent(`as of ${stale.slice(11, 16)}`);
    // Caption stacks on its own block line below the block P&L label, and
    // wraps inside its cell (no nowrap overflow into the next header).
    expect(caption.className).toContain("block");
    expect(caption.className).toContain("break-words");
    expect(caption.className).not.toContain("whitespace-nowrap");
    const label = screen.getByTestId("option-positions-pnl-header-label");
    expect(label).toHaveTextContent("P&L");
    expect(label.className).toContain("block");
    expect(label.nextElementSibling).toBe(caption);

    // Cross-day mark: date-qualified so a bare clock never reads as today.
    cleanup();
    resetOptionsPaper();
    fetchMock.mockResolvedValueOnce([position(1, { markTs: "2026-11-16T22:27:00" })]);
    renderPanel();
    await screen.findByTestId("option-positions-row-1");
    const crossCaption = screen.getByTestId("option-positions-pnl-as-of");
    expect(crossCaption).toHaveTextContent("as of 16 Nov 22:27");
    expect(crossCaption.className).toContain("block");
    expect(crossCaption.className).toContain("break-words");
    expect(crossCaption.className).not.toContain("whitespace-nowrap");
    expect(screen.getByTestId("option-positions-pnl-header-label").nextElementSibling).toBe(
      crossCaption,
    );

    cleanup();
    resetOptionsPaper();
    fetchMock.mockResolvedValueOnce([position(1, { markTs: istWallClock(new Date()) })]);
    renderPanel();
    await screen.findByTestId("option-positions-row-1");
    expect(screen.queryByTestId("option-positions-pnl-as-of")).not.toBeInTheDocument();
    expect(screen.getByTestId("option-positions-pnl-header-label").nextElementSibling).toBeNull();
  });

  it("signposts horizontal scrolling at narrow widths and labels the table", async () => {
    stubCompact();
    fetchMock.mockResolvedValueOnce([position(1)]);
    renderPanel();

    await screen.findByTestId("option-positions-row-1");
    const hint = screen.getByTestId("option-positions-scroll-hint");
    expect(hint).toHaveTextContent("Scroll horizontally");
    expect(hint.className).toContain("sm:hidden");
    expect(screen.getByTestId("option-positions-table")).toHaveAccessibleName(
      "Option paper positions",
    );
  });

  it("renders a titled header and a standard-density bare table with an 11px scroll chip", async () => {
    stubCompact();
    fetchMock.mockResolvedValueOnce([position(1)]);
    renderPanel();

    await screen.findByTestId("option-positions-row-1");
    const header = screen.getByTestId("option-positions-header");
    expect(header.className).toContain("border-fin-border-subtle");
    const title = within(header).getByText("PAPER BOOK");
    expect(title.className).toContain("text-ui-heading");
    expect(title.style.fontSize).toBe("");

    const wrap = screen.getByTestId("option-positions-table-wrap");
    expect(wrap.className).not.toContain("[&_td]");
    expect(wrap.className).not.toContain("[&_th]");

    // Compact viewport keeps structure (left), status (center) and P&L (right).
    const cells = Array.from(
      screen.getByTestId("option-positions-row-1").querySelectorAll<HTMLElement>("td"),
    );
    expect(cells.map((cell) => cell.style.textAlign)).toEqual(["left", "center", "right"]);
    expect(
      screen.getByTestId("option-positions-table").closest(".paper-tanstack-container"),
    ).toBeNull();

    const hint = screen.getByTestId("option-positions-scroll-hint");
    expect(within(hint).getByText(/Scroll horizontally/).className).toContain("text-ui-micro");
    expect(hint).toHaveTextContent("↔");
  });

  it("keeps the P&L column on screen at 390px", async () => {
    stubCompact();
    fetchMock.mockResolvedValueOnce([position(1)]);
    renderPanel();

    await screen.findByTestId("option-positions-row-1");
    expect(screen.getByTestId("option-positions-table").style.minWidth).toBe("300px");
    expect(screen.getByText("P&L")).toBeInTheDocument();
    expect(screen.queryByText("LEGS")).toBeNull();
    expect(screen.queryByText("MARK")).toBeNull();
  });

  it("keeps server order with checklist alignment and non-sortable headers", async () => {
    fetchMock.mockResolvedValueOnce([
      position(1, { totalPnl: -50 }),
      position(2, { totalPnl: 75 }),
    ]);
    renderPanel();

    const first = await screen.findByTestId("option-positions-row-1");
    const table = screen.getByTestId("option-positions-table");
    const headers = within(table).getAllByRole("columnheader");

    // TABLE_CHECKLIST: text left, badge columns center, numbers right —
    // explicit meta.align, mirrored on the header and the cell wrapper.
    const headerAlign = Object.fromEntries(
      headers.map((header) => [header.textContent?.trim(), header.style.textAlign]),
    );
    expect(headerAlign).toMatchObject({
      "UNDERLYING / EXPIRY": "left",
      BOOK: "center",
      STATUS: "center",
      LEGS: "left",
      "NET PREM": "right",
      MARK: "right",
      "P&L": "right",
      DTE: "right",
    });
    const cellClasses = [...first.querySelectorAll("td")].map((cell) => cell.className);
    expect(cellClasses[0]).toContain("text-left");
    expect(cellClasses[1]).toContain("text-center");
    expect(cellClasses[2]).toContain("text-center");
    expect(cellClasses[3]).toContain("text-left");
    expect(cellClasses[4]).toContain("text-right");
    expect(cellClasses[6]).toContain("text-right");

    // A positions book stays in server order: headers are labels, not sort
    // controls (sibling positions panels pass enableSorting={false}).
    for (const header of headers) {
      expect(header).not.toHaveAttribute("aria-sort");
      expect(header).not.toHaveAttribute("tabindex");
    }
    const pnlHeader = headers.find((header) => header.textContent?.trim() === "P&L");
    fireEvent.click(pnlHeader!);
    const rowIds = [...table.querySelectorAll('[data-testid^="option-positions-row-"]')].map(
      (row) => row.getAttribute("data-testid"),
    );
    expect(rowIds).toEqual(["option-positions-row-1", "option-positions-row-2"]);
  });

  it("opens the add-leg dialog for the selected position", async () => {
    fetchMock.mockResolvedValueOnce([position(1)]);
    renderPanel();

    fireEvent.click(await screen.findByTestId("option-positions-row-1"));
    fireEvent.click(screen.getByTestId("option-positions-add-leg"));

    expect(screen.getByTestId("add-leg-dialog")).toBeInTheDocument();
    expect(screen.getByTestId("add-leg-existing")).toHaveTextContent("BUY CE 82.5");
  });

  it("disables ADD LEG without a selection and for a full structure", async () => {
    fetchMock.mockResolvedValueOnce([position(1)]);
    renderPanel();
    await screen.findByTestId("option-positions-row-1");
    const button = screen.getByTestId("option-positions-add-leg");

    setSelectedPosition(null);
    expect(button).toBeDisabled();
  });

  it("disables ADD LEG when the selected position already has four legs", async () => {
    const base = position(1).legs[0];
    const full = position(1, {
      legs: [0, 1, 2, 3].map((index) => ({ ...base, id: index + 1, strike: 80 + index })),
    });
    fetchMock.mockResolvedValueOnce([full]);
    renderPanel();

    await screen.findByTestId("option-positions-row-1");
    expect(screen.getByTestId("option-positions-add-leg")).toBeDisabled();
  });
});
