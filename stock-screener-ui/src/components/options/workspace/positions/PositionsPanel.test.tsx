// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, screen, waitFor, within } from "@solidjs/testing-library";
import { renderWithProviders } from "@/test-utils/renderWithProviders";
import { closeOptionPaperPosition, fetchOptionPaperPositions } from "@/api/optionsPaper";
import { getOptionsPaperState, resetOptionsPaper } from "@/state/optionsPaper";
import { formatCurrencyCompact } from "@/utils/ui-helpers";
import type { OptionPaperPosition } from "@/types/optionsPaper";
import { PositionsPanel } from "./PositionsPanel";
import { bookedLabel, netPremiumText, staleMarkCaption } from "./PositionsPanel.columns";

vi.mock("@/api/optionsPaper", () => ({
  fetchOptionPaperPositions: vi.fn(),
  closeOptionPaperPosition: vi.fn(),
  addOptionPaperLeg: vi.fn(),
}));

const toastMocks = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock("@/ui/notifications", () => ({
  showSuccess: toastMocks.success,
  showError: toastMocks.error,
  showNotification: vi.fn(),
  Notifications: () => null,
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
    // Loading fills (and centres in) the flex-1 content area, not the top.
    expect(screen.getByTestId("positions-loading").className).toContain("flex-1");
    expect(screen.getByTestId("positions-loading").className).toContain("justify-center");
    expect(screen.queryByTestId("positions-empty")).not.toBeInTheDocument();
  });

  it("shows the empty state only after a completed fetch returns zero rows", async () => {
    fetchMock.mockResolvedValueOnce([]);
    renderWithProviders(() => <PositionsPanel />);

    expect(await screen.findByTestId("positions-empty")).toBeInTheDocument();
    expect(screen.queryByTestId("positions-loading")).not.toBeInTheDocument();
  });

  it("labels a stale naive IST mark as one nowrap segment in the totals strip and stays silent for a fresh mark", () => {
    const staleDate = new Date(Date.now() - 5 * 60_000);
    const stale = istWallClock(staleDate);
    const { unmount } = renderWithProviders(() => (
      <PositionsPanel positions={[{ ...position(7), markTs: stale }]} />
    ));
    const caption = screen.getByTestId("positions-pnl-as-of");
    // Naive wire time is IST wall-clock: the caption keeps its exact digits in
    // any runner TZ (no double shift through a UTC parse + IST format).
    expect(caption).toHaveTextContent(`Stale · as of ${stale.slice(11, 16)}`);
    // Caption is one nowrap segment inside the totals strip — not inside the
    // P&L header cell, whose numeric column cannot hold it. Single instance.
    expect(caption.className).toContain("whitespace-nowrap");
    expect(caption.className).not.toContain("break-words");
    expect(screen.getAllByTestId("positions-pnl-as-of")).toHaveLength(1);
    expect(screen.getByTestId("positions-totals")).toContainElement(caption);
    const label = screen.getByTestId("positions-pnl-header-label");
    expect(label).toHaveTextContent("P&L");
    expect(label.className).toContain("block");
    expect(label.nextElementSibling).toBeNull();
    expect(label.textContent).not.toContain("Stale");
    unmount();

    // Cross-day mark: date-qualified so a bare clock never reads as today.
    const crossDay = renderWithProviders(() => (
      <PositionsPanel positions={[{ ...position(7), markTs: "2026-11-16T22:27:00" }]} />
    ));
    const crossCaption = screen.getByTestId("positions-pnl-as-of");
    expect(crossCaption).toHaveTextContent("Stale · as of 16 Nov 22:27");
    expect(crossCaption.className).toContain("whitespace-nowrap");
    expect(crossCaption.className).not.toContain("break-words");
    expect(screen.getByTestId("positions-pnl-header-label").nextElementSibling).toBeNull();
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
    expect(staleMarkCaption([row("2026-12-08T15:45:00")], now)).toBe("Stale · as of 15:45");
    expect(staleMarkCaption([row("2026-12-08T15:45:00+05:30")], now)).toBe("Stale · as of 15:45");
    expect(staleMarkCaption([row("2026-12-08T10:15:00Z")], now)).toBe("Stale · as of 15:45");
    // Different IST day vs `now`: date-qualified, in every offset form.
    expect(staleMarkCaption([row("2026-11-16T22:27:00")], now)).toBe("Stale · as of 16 Nov 22:27");
    expect(staleMarkCaption([row("2026-11-16T22:27:00+05:30")], now)).toBe("Stale · as of 16 Nov 22:27");
    expect(staleMarkCaption([row("2026-11-16T16:57:00Z")], now)).toBe("Stale · as of 16 Nov 22:27");
    expect(staleMarkCaption([row("2026-12-08T17:59:30+05:30")], now)).toBeNull();
    expect(staleMarkCaption([row(null)], now)).toBeNull();
    // Aware-IST spellings the backend may emit (no-colon offset, lowercase z,
    // space separator, microsecond fraction) parse as the same instant —
    // never re-shifted by pinning them to +05:30 a second time.
    expect(staleMarkCaption([row("2026-12-08T15:45:00+0530")], now)).toBe("Stale · as of 15:45");
    expect(staleMarkCaption([row("2026-12-08T10:15:00z")], now)).toBe("Stale · as of 15:45");
    expect(staleMarkCaption([row("2026-12-08 15:45:00+05:30")], now)).toBe("Stale · as of 15:45");
    expect(staleMarkCaption([row("2026-12-08T15:45:00.123456+05:30")], now)).toBe(
      "Stale · as of 15:45",
    );
  });

  it("formats the booked identity as #id plus IST date/time, compact without the year", () => {
    const base = position(7);
    // Offset-aware and naive IST both keep the wall-clock digits; Z converts to IST.
    expect(bookedLabel(base)).toBe("#7 · 2026-11-22 09:15");
    expect(bookedLabel({ ...base, entryTs: "2026-11-22T09:15:00" })).toBe("#7 · 2026-11-22 09:15");
    expect(bookedLabel({ ...base, entryTs: "2026-11-22T03:45:00Z" })).toBe("#7 · 2026-11-22 09:15");
    expect(bookedLabel(base, true)).toBe("#7 · 22 Nov 09:15");
    expect(bookedLabel({ ...base, entryTs: "2026-11-22T03:45:00Z" }, true)).toBe("#7 · 22 Nov 09:15");
    // Empty/unparseable entryTs falls back to createdAt, then to the bare id — never a fabricated time.
    expect(bookedLabel({ ...base, entryTs: "" })).toBe("#7 · 2026-11-22 09:15");
    expect(bookedLabel({ ...base, entryTs: "not-a-date", createdAt: "also-not-a-date" })).toBe("#7");
    expect(bookedLabel({ ...base, entryTs: "not-a-date", createdAt: "also-not-a-date" }, true)).toBe("#7");
    expect(bookedLabel({ ...base, entryTs: "2026-11-22T09:15:00+0530" })).toBe("#7 · 2026-11-22 09:15");
  });

  it("shows each leg's fill time in the legs cell title, converted to IST, without changing the visible text", () => {
    const base = position(7);
    const filled = {
      ...base,
      legs: [
        { ...base.legs[0], fillTime: "2026-11-22T09:15:00+05:30", entryCosts: 12.5 },
        { ...base.legs[0], id: 71, strike: 1450, fillTime: "2026-11-22T04:45:00Z" },
      ],
    };
    renderWithProviders(() => <PositionsPanel positions={[filled]} />);

    const cell = screen.getByTestId("positions-legs-7");
    // Visible summary keeps the established shape — the fill detail is
    // tooltip-only, so no totals or layout change.
    expect(cell).toHaveTextContent("2 legs · BUY CE 1,420 / BUY CE 1,450");
    expect(cell.textContent).not.toContain("filled");
    const title = cell.getAttribute("title") ?? "";
    expect(title).toContain("BUY CE 1,420");
    expect(title).toContain("filled 09:15");
    // 04:45Z is 10:15 IST — the tooltip converts, never double-shifts.
    expect(title).toContain("filled 10:15");
    // Booked entry costs ride the same tooltip when the backend sends them.
    expect(title).toContain("₹12.50");
  });

  it("shows #id and booked date/time as a secondary line in every row", () => {
    renderWithProviders(() => (
      <PositionsPanel positions={[position(7), position(9, "closed")]} />
    ));

    const booked = screen.getByTestId("positions-booked-7");
    expect(booked).toHaveTextContent("#7 · 2026-11-22 09:15");
    expect(booked.className).toContain("font-mono");
    expect(booked.className).toContain("tabular-nums");
    expect(screen.getByTestId("positions-row-7")).toContainElement(booked);
    expect(screen.queryByTestId("positions-booked-9")).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId("positions-filter-closed"));
    expect(screen.getByTestId("positions-booked-9")).toHaveTextContent("#9 · 2026-11-22 09:15");
    expect(screen.queryByTestId("positions-booked-7")).not.toBeInTheDocument();
  });

  it("renders one error line when the book cannot load", async () => {
    fetchMock.mockRejectedValueOnce(new Error("Positions unavailable (HTTP 503)"));
    renderWithProviders(() => <PositionsPanel />);
    await waitFor(() => expect(screen.getByTestId("positions-error")).toHaveTextContent("HTTP 503"));
    expect(screen.queryByTestId("positions-table")).not.toBeInTheDocument();
  });

  it("suppresses the empty state on a load error and retries the current filter on demand", async () => {
    fetchMock.mockRejectedValueOnce(new Error("Positions unavailable (HTTP 503)"));
    fetchMock.mockResolvedValueOnce([position(7)]);
    renderWithProviders(() => <PositionsPanel />);

    await waitFor(() => expect(screen.getByTestId("positions-error")).toHaveTextContent("HTTP 503"));
    // The error owns the slot: no stacked "No open positions." empty state.
    expect(screen.queryByTestId("positions-empty")).not.toBeInTheDocument();
    // WorkspaceState's action button has a fixed testid (no override prop).
    const retry = screen.getByTestId("workspace-state-action");
    expect(retry).toHaveTextContent("Retry");
    expect(fetchMock).toHaveBeenCalledTimes(1);

    fireEvent.click(retry);
    expect(await screen.findByTestId("positions-row-7")).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock).toHaveBeenLastCalledWith("open", expect.any(AbortSignal));
    expect(screen.queryByTestId("positions-error")).not.toBeInTheDocument();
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

    // Row CLOSE only asks: nothing closes until the dialog confirms.
    fireEvent.click(screen.getByTestId("positions-close-7"));
    expect(screen.getByTestId("positions-close-confirm")).toBeInTheDocument();
    expect(closeMock).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId("positions-close-confirm-submit"));
    await waitFor(() => expect(closeMock).toHaveBeenCalledWith(7));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(onClose).toHaveBeenCalledWith(expect.objectContaining({ id: 7, underlying: "RELIANCE" }));
    await waitFor(() =>
      expect(toastMocks.success).toHaveBeenCalledWith("Position closed", "Closed #7 · 1 leg · BUY CE 1,420"),
    );
    expect(screen.queryByTestId("positions-close-confirm")).not.toBeInTheDocument();
    expect(getOptionsPaperState().positions[0].status).toBe("closed");
  });

  it("cancels a close from the confirmation dialog (Cancel and Escape) without calling the adapter", () => {
    const onClose = vi.fn();
    closeMock.mockResolvedValue(position(7, "closed"));
    renderWithProviders(() => <PositionsPanel positions={[position(7)]} onClose={onClose} />);

    fireEvent.click(screen.getByTestId("positions-close-7"));
    const dialog = screen.getByTestId("positions-close-confirm");
    expect(dialog).toHaveAttribute("aria-modal", "true");
    expect(screen.getByTestId("positions-close-confirm-identity")).toHaveTextContent("RELIANCE #7");
    expect(screen.getByTestId("positions-close-confirm-identity")).toHaveTextContent("2026-11-26");
    expect(screen.getByTestId("positions-close-confirm-legs")).toHaveTextContent("1 leg · BUY CE 1,420");
    expect(screen.getByTestId("positions-close-confirm-net-premium")).toHaveTextContent(
      `DEBIT ${formatCurrencyCompact(472.5)}`,
    );
    expect(screen.getByTestId("positions-close-confirm-pnl")).toHaveTextContent("+₹52.5");
    for (const testId of ["positions-close-confirm-cancel", "positions-close-confirm-submit"]) {
      const button = screen.getByTestId(testId);
      expect(button.tagName).toBe("BUTTON");
      expect(button).toHaveAttribute("type", "button");
    }
    expect(screen.getByTestId("positions-close-confirm-submit")).toHaveTextContent("Close position");
    expect(screen.getByTestId("positions-close-confirm-cancel")).toHaveTextContent("Cancel");
    expect(closeMock).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId("positions-close-confirm-cancel"));
    expect(screen.queryByTestId("positions-close-confirm")).not.toBeInTheDocument();
    expect(closeMock).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    expect(toastMocks.success).not.toHaveBeenCalled();

    // Reopen and dismiss with Escape: also a no-op.
    fireEvent.click(screen.getByTestId("positions-close-7"));
    expect(screen.getByTestId("positions-close-confirm")).toBeInTheDocument();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByTestId("positions-close-confirm")).not.toBeInTheDocument();
    expect(closeMock).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    // REPLAY is untouched by the close-confirm flow.
    expect(screen.getByTestId("positions-replay-7")).toHaveAttribute(
      "href",
      "/options/replay/7?underlying=RELIANCE&expiry=2026-11-26",
    );
  });

  it("keeps the confirmation open and shows an error toast when the close fails", async () => {
    const onClose = vi.fn();
    closeMock.mockRejectedValueOnce(new Error("Close failed (HTTP 503)"));
    renderWithProviders(() => <PositionsPanel positions={[position(7)]} onClose={onClose} />);

    fireEvent.click(screen.getByTestId("positions-close-7"));
    fireEvent.click(screen.getByTestId("positions-close-confirm-submit"));

    await waitFor(() =>
      expect(toastMocks.error).toHaveBeenCalledWith("Couldn't close position", "Close failed (HTTP 503)"),
    );
    expect(onClose).not.toHaveBeenCalled();
    expect(toastMocks.success).not.toHaveBeenCalled();
    expect(screen.getByTestId("positions-close-confirm")).toBeInTheDocument();
    expect(screen.getByTestId("positions-error")).toHaveTextContent("HTTP 503");
    expect(getOptionsPaperState().positions).toHaveLength(0);

    fireEvent.click(screen.getByTestId("positions-close-confirm-cancel"));
    expect(screen.queryByTestId("positions-close-confirm")).not.toBeInTheDocument();
    expect(closeMock).toHaveBeenCalledTimes(1);
  });

  it("fetches open on mount, closed on first Closed visit, and reuses both lists", async () => {
    fetchMock.mockImplementation((status) =>
      Promise.resolve(status === "closed" ? [position(9, "closed")] : [position(7)]),
    );
    renderWithProviders(() => <PositionsPanel />);

    expect(await screen.findByTestId("positions-row-7")).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith("open", expect.any(AbortSignal));
    expect(screen.getByTestId("positions-filter-open")).toHaveTextContent("Open 1");
    expect(screen.getByTestId("positions-filter-closed")).toHaveTextContent("Closed 0");

    fireEvent.click(screen.getByTestId("positions-filter-closed"));
    expect(await screen.findByTestId("positions-row-9")).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledWith("closed", expect.any(AbortSignal));
    expect(screen.getByTestId("positions-booked-9")).toHaveTextContent("#9 · 2026-11-22 09:15");
    expect(screen.getByTestId("positions-filter-closed")).toHaveTextContent("Closed 1");
    expect(screen.queryByTestId("positions-row-7")).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId("positions-filter-open"));
    expect(screen.getByTestId("positions-row-7")).toBeInTheDocument();
    expect(screen.queryByTestId("positions-row-9")).not.toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("ignores late responses after rapid filter switching", async () => {
    const pending: Array<{
      status: string | undefined;
      signal?: AbortSignal;
      resolve: (rows: OptionPaperPosition[]) => void;
    }> = [];
    fetchMock.mockImplementation(
      (status, signal) =>
        new Promise<OptionPaperPosition[]>((resolve) => {
          pending.push({ status, signal, resolve });
        }),
    );
    renderWithProviders(() => <PositionsPanel />);
    expect(pending.map((call) => call.status)).toEqual(["open"]);

    fireEvent.click(screen.getByTestId("positions-filter-closed"));
    fireEvent.click(screen.getByTestId("positions-filter-open"));
    expect(pending.map((call) => call.status)).toEqual(["open", "closed", "open"]);
    expect(pending[0].signal?.aborted).toBe(true);
    expect(pending[1].signal?.aborted).toBe(true);

    // The stale closed (and initial open) responses land before the live one.
    pending[1].resolve([position(9, "closed")]);
    pending[2].resolve([position(7)]);
    pending[0].resolve([position(8)]);

    expect(await screen.findByTestId("positions-row-7")).toBeInTheDocument();
    expect(screen.queryByTestId("positions-row-9")).not.toBeInTheDocument();
    expect(screen.queryByTestId("positions-row-8")).not.toBeInTheDocument();
    expect(screen.getByTestId("positions-filter-open")).toHaveTextContent("Open 1");
    expect(screen.getByTestId("positions-filter-closed")).toHaveTextContent("Closed 0");
  });

  it("moves a closed row between the cached lists without refetching", async () => {
    fetchMock.mockImplementation((status) =>
      Promise.resolve(
        status === "closed" ? [position(9, "closed")] : [position(7), position(8)],
      ),
    );
    closeMock.mockResolvedValueOnce(position(7, "closed"));
    const onClose = vi.fn();
    renderWithProviders(() => <PositionsPanel onClose={onClose} />);

    expect(await screen.findByTestId("positions-row-7")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("positions-filter-closed"));
    expect(await screen.findByTestId("positions-row-9")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("positions-filter-open"));
    expect(screen.getByTestId("positions-row-7")).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(2);

    fireEvent.click(screen.getByTestId("positions-close-7"));
    fireEvent.click(screen.getByTestId("positions-close-confirm-submit"));
    await waitFor(() =>
      expect(screen.queryByTestId("positions-close-confirm")).not.toBeInTheDocument(),
    );
    expect(screen.queryByTestId("positions-row-7")).not.toBeInTheDocument();
    expect(screen.getByTestId("positions-row-8")).toBeInTheDocument();
    expect(screen.getByTestId("positions-filter-open")).toHaveTextContent("Open 1");
    expect(screen.getByTestId("positions-filter-closed")).toHaveTextContent("Closed 2");
    expect(fetchMock).toHaveBeenCalledTimes(2);

    fireEvent.click(screen.getByTestId("positions-filter-closed"));
    expect(screen.getByTestId("positions-row-7")).toBeInTheDocument();
    expect(screen.getByTestId("positions-booked-7")).toHaveTextContent("#7 · 2026-11-22 09:15");
    expect(fetchMock).toHaveBeenCalledTimes(2);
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

    const table = screen.getByTestId("positions-table");
    expect(table.style.minWidth).toBe("320px");
    // Compact visibility contract: only structure/P&L/ACTION render, sized
    // 148 + 96 + 76 = 320px so the row fits the ≈340px usable panel width
    // at 390px (12px mono: booked 17ch ≈ 122px ≤ 148−24 content).
    const headerWidths = Array.from(table.querySelectorAll<HTMLElement>("thead th")).map(
      (th) => th.style.width,
    );
    expect(headerWidths).toEqual(["148px", "96px", "76px"]);
    const cells = Array.from(
      screen.getByTestId("positions-row-7").querySelectorAll<HTMLElement>("td"),
    );
    expect(cells.map((cell) => cell.style.textAlign)).toEqual(["left", "right", "center"]);
    expect(within(table).queryByText("STATUS")).toBeNull();
    expect(within(table).queryByText("LEGS")).toBeNull();
    // Scoped to the table: the totals strip legitimately labels NET PREM.
    expect(within(table).queryByText("NET PREM")).toBeNull();
    expect(screen.getByText("UNDERLYING")).toBeInTheDocument();
    expect(screen.queryByText("UNDERLYING / EXPIRY")).toBeNull();
    expect(screen.getByTestId("positions-booked-7")).toHaveTextContent("#7 · 22 Nov 09:15");
    // Actions are stacked and unclipable: complete labels, nowrap, no shrink.
    const replay = screen.getByTestId("positions-replay-7");
    const close = screen.getByTestId("positions-close-7");
    expect(replay.textContent?.trim()).toBe("Replay");
    expect(close.textContent?.trim()).toBe("Close");
    for (const action of [replay, close]) {
      expect(action.className).toContain("whitespace-nowrap");
      expect(action.className).toContain("shrink-0");
    }
    expect(replay.parentElement?.className).toContain("flex-col");
    expect(screen.queryByTestId("positions-scroll-hint")).toBeNull();
  });

  it("keeps all six columns on desktop, with ACTION wide enough for both labels", () => {
    renderWithProviders(() => <PositionsPanel positions={[position(7)]} />);

    const headerWidths = Array.from(
      screen.getByTestId("positions-table").querySelectorAll<HTMLElement>("thead th"),
    ).map((th) => th.style.width);
    expect(headerWidths).toEqual(["192px", "82px", "240px", "96px", "96px", "112px"]);
    const table = screen.getByTestId("positions-table");
    expect(within(table).getByText("UNDERLYING / EXPIRY")).toBeInTheDocument();
    expect(within(table).getByText("STATUS")).toBeInTheDocument();
    expect(within(table).getByText("LEGS")).toBeInTheDocument();
    expect(within(table).getByText("NET PREM")).toBeInTheDocument();
    const replay = screen.getByTestId("positions-replay-7");
    const close = screen.getByTestId("positions-close-7");
    expect(replay.className).toContain("whitespace-nowrap");
    expect(replay.className).toContain("shrink-0");
    expect(close.className).toContain("whitespace-nowrap");
    expect(close.className).toContain("shrink-0");
    // Desktop keeps the labels side by side (no stacking).
    expect(replay.parentElement?.className).not.toContain("flex-col");
  });

  it.each([1600, 390])("keeps a bounded scroll class contract at %ipx", (width) => {
    Object.defineProperty(window, "innerWidth", { configurable: true, value: width });
    const { container } = renderWithProviders(() => (
      <PositionsPanel positions={[position(7)]} />
    ));
    const root = screen.getByTestId("workspace-positions");
    const scroll = screen.getByTestId("positions-scroll");

    expect(root.className).toContain("h-full");
    expect(root.className).toContain("min-h-0");
    expect(root.className).toContain("min-w-0");
    // Table wrapper takes the remaining panel height and scrolls internally.
    expect(scroll.className).toContain("flex-1");
    expect(scroll.className).toContain("min-h-0");
    expect(scroll.className).toContain("overflow-x-auto");
    expect(scroll.className).toContain("overflow-y-auto");
    expect(scroll).toHaveAttribute("tabindex", "0");
    for (const node of Array.from(container.querySelectorAll("*"))) {
      const cls = node.getAttribute("class") ?? "";
      for (const banned of ["w-screen", "min-w-screen", "100vw", "overflow-x-scroll"]) {
        expect(cls, `<${node.tagName} class="${cls}">`).not.toContain(banned);
      }
    }
  });

  it("stretches the table to the scrollport height so no strip sits above the totals bar", () => {
    renderWithProviders(() => (
      <PositionsPanel positions={[position(7), position(8)]} />
    ));

    const table = screen.getByTestId("positions-table");
    const tokens = table.className.split(" ");
    // h-full/min-h-full on the <table> itself (TanStackTable bare mode puts
    // className there): the row area fills the flex-1 scrollport instead of
    // leaving an empty strip between the last row and pinned totals.
    expect(tokens).toContain("h-full");
    expect(tokens).toContain("min-h-full");
    // Parent is TanStackTable's own flex-column ScrollArea, whose height is
    // definite (flex-1 chain), so the percentage resolves against it.
    expect(table.parentElement?.className).toContain("paper-tanstack-scroll");
    // Totals stay a shrink-0 sibling after the scroll region: visible
    // without scrolling even when the table overflows internally.
    const totals = screen.getByTestId("positions-totals");
    expect(totals.className).toContain("shrink-0");
    expect(
      screen.getByTestId("positions-scroll").compareDocumentPosition(totals) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("fills the slot: content column is h-full flex-1 and the empty state centres in it", async () => {
    renderWithProviders(() => <PositionsPanel positions={[]} />);

    const content = screen.getByTestId("positions-content");
    for (const cls of ["h-full", "flex-1", "min-h-0", "flex-col"]) {
      expect(content.className).toContain(cls);
    }
    const empty = screen.getByTestId("positions-empty");
    expect(empty).toHaveTextContent("No open positions.");
    expect(empty.className).toContain("flex-1");
    expect(empty.className).toContain("justify-center");
    expect(screen.queryByTestId("positions-scroll")).not.toBeInTheDocument();
    expect(screen.getByTestId("positions-filters").className).toContain("shrink-0");
    expect(screen.queryByTestId("positions-totals")).not.toBeInTheDocument();
  });

  it("totals the visible rows (signs included) and keeps row P&L prominent, NET PREM muted", () => {
    const first = renderWithProviders(() => (
      <PositionsPanel
        positions={[
          position(7),
          { ...position(8), totalPnl: -20, netDebit: 100 },
        ]}
      />
    ));

    const totals = screen.getByTestId("positions-totals");
    expect(totals.className).toContain("flex-wrap");
    // Pinned footer: after the scroll area in DOM order, shrink-0 + border-t.
    expect(totals.className).toContain("shrink-0");
    expect(totals.className).toContain("border-t");
    const scroll = screen.getByTestId("positions-scroll");
    expect(scroll.compareDocumentPosition(totals) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // Status counts live only on the filter tabs — the strip is totals+caption.
    expect(screen.queryByTestId("positions-total-open-count")).not.toBeInTheDocument();
    expect(totals.textContent).not.toContain("OPEN");
    expect(screen.getByTestId("positions-filter-open")).toHaveTextContent("Open 2");
    // +52.5 and −20 sum to +32.5, coloured positive at the body tier.
    const totalPnl = screen.getByTestId("positions-total-pnl");
    expect(totalPnl).toHaveTextContent("+₹32.5");
    expect(totalPnl.className).toContain("text-ui-body");
    expect(totalPnl.className).toContain("text-fin-positive");
    expect(screen.getByTestId("positions-total-debit")).toHaveTextContent(
      netPremiumText({ netDebit: 472.5 + 100 }),
    );

    // Row P&L is body-tier semibold; NET PREM stays muted micro.
    const cells = Array.from(
      screen.getByTestId("positions-row-7").querySelectorAll<HTMLElement>("td"),
    );
    const pnlValue = cells[4].firstElementChild as HTMLElement;
    expect(pnlValue.className).toContain("text-ui-body");
    expect(pnlValue.className).toContain("font-mono");
    expect(pnlValue.style.fontWeight).toBe("600");
    const netPremValue = cells[3].firstElementChild as HTMLElement;
    expect(netPremValue.className).toContain("text-ui-micro");
    expect(netPremValue.style.color).not.toBe("");
    first.unmount();

    // Negative sum flips colour and sign; empty book shows no strip at all.
    const negative = renderWithProviders(() => (
      <PositionsPanel positions={[{ ...position(7), totalPnl: -50 }]} />
    ));
    const negativePnl = screen.getByTestId("positions-total-pnl");
    expect(negativePnl).toHaveTextContent("₹-50");
    expect(negativePnl.className).toContain("text-fin-negative");
    negative.unmount();

    renderWithProviders(() => <PositionsPanel positions={[]} />);
    expect(screen.queryByTestId("positions-totals")).not.toBeInTheDocument();
    expect(screen.queryByTestId("positions-total-pnl")).not.toBeInTheDocument();
  });
});
