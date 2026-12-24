// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render } from "solid-js/web";
import { fireEvent } from "@solidjs/testing-library";
import type { ScreenerData, Stock } from "../types";

const { mockShowToast, mockRecordSurge } = vi.hoisted(() => ({
  mockShowToast: vi.fn(),
  mockRecordSurge: vi.fn(),
}));

vi.mock("solid-notifications", () => ({
  showToast: mockShowToast,
}));

vi.mock("../api/notifications", () => ({
  recordSurge: mockRecordSurge,
}));

vi.mock("../api/holidays_api", () => ({
  fetchHolidays: vi.fn(),
  fetchHolidayCheck: vi.fn(),
}));

const dock = vi.hoisted(() => ({ open: vi.fn() }));

vi.mock("../components/common/symbolDockContext", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../components/common/symbolDockContext")>()),
  useSymbolDock: () => ({
    open: dock.open,
    preview: vi.fn(),
    endPreview: vi.fn(),
    close: vi.fn(),
    setOutlet: vi.fn(),
    pinned: false,
  }),
}));

import { fetchHolidays } from "../api/holidays_api";
import { loadHolidays, resetHolidays } from "../state/holidays";
import { __notifiedSurgeCount, checkPriceSurges, clearSurgeCache } from "./surgeNotifications";

const mockedFetchHolidays = vi.mocked(fetchHolidays);

/** Render the JSX toast content so the assertions read real text. */
function toastText(content: unknown): string {
  const container = document.createElement("div");
  document.body.appendChild(container);
  render(() => content as never, container);
  const text = container.textContent ?? "";
  container.remove();
  return text;
}

/** Minimal `Stock` that satisfies the required columns read by surge checks. */
function makeStock(overrides: Record<string, any> = {}): Stock {
  return {
    symbol: "TEST",
    score: 50,
    tv_price: 100,
    upstox_price: 100,
    broker_diff: 0,
    high_52w: 120,
    to_52w_high: 16.7,
    recent_return_5d: 1.2,
    perf_w: 0.5,
    sector: "Test",
    touched_52w: false,
    ...overrides,
  };
}

function makeSurgeData(
  screener: string,
  approaching: Record<string, any>[] = [],
  touched: Record<string, any>[] = [],
): ScreenerData {
  return {
    screener,
    provider: "upstox",
    mode: "intraday",
    last_updated: new Date().toISOString(),
    approaching: approaching.map((o) => makeStock(o)),
    touched: touched.map((o) => makeStock(o)),
  };
}

describe("checkPriceSurges", () => {
  beforeEach(async () => {
    // Pin the clock to a weekday inside IST market hours (09:30 IST) so the
    // canonical isMarketOpenNow() gate in state/holidays opens, with an
    // empty holiday calendar loaded (no trading holidays).
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-08-05T04:00:00Z")); // Wed 09:30 IST
    vi.clearAllMocks();
    mockRecordSurge.mockResolvedValue({ accepted: true, duplicate: false });
    mockedFetchHolidays.mockResolvedValue([]);
    resetHolidays();
    await loadHolidays();
    clearSurgeCache();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("shows notification for stock above surge threshold after an accepted record", async () => {
    const data = makeSurgeData("intraday_5m", [{ symbol: "RELIANCE", move_5m: 4.2, upstox_price: 2850 }]);
    await checkPriceSurges(data, "intraday_5m", "5-Min Movers");

    expect(mockRecordSurge).toHaveBeenCalledTimes(1);
    expect(mockShowToast).toHaveBeenCalledTimes(1);
    // Toast only after the POST verdict — never before it.
    expect(mockRecordSurge.mock.invocationCallOrder[0]).toBeLessThan(mockShowToast.mock.invocationCallOrder[0]);
    const [content, options] = mockShowToast.mock.calls[0] as [unknown, { type: string; duration: number }];
    const text = toastText(content);
    expect(text).toContain("RELIANCE");
    expect(text).toContain("+4.2%");
    expect(options.type).toBe("success");
    expect(options.duration).toBe(8000);
  });

  it("prunes cooldown entries once the 5m window expires so the cache stays bounded", async () => {
    for (const symbol of ["A", "B", "C"]) {
      await checkPriceSurges(
        makeSurgeData("intraday_5m", [{ symbol, move_5m: 4.2 }]),
        "intraday_5m",
        "5-Min Movers",
      );
    }
    expect(__notifiedSurgeCount()).toBe(3);

    vi.advanceTimersByTime(5 * 60 * 1000 + 1);

    await checkPriceSurges(
      makeSurgeData("intraday_5m", [{ symbol: "D", move_5m: 4.2 }]),
      "intraday_5m",
      "5-Min Movers",
    );
    // The three expired entries were dropped; only the fresh one remains.
    expect(__notifiedSurgeCount()).toBe(1);
  });

  it("skips stock below threshold without recording", async () => {
    const data = makeSurgeData("intraday_5m", [{ symbol: "RELIANCE", move_5m: 2.1 }]);
    await checkPriceSurges(data, "intraday_5m", "5-Min Movers");

    expect(mockShowToast).not.toHaveBeenCalled();
    expect(mockRecordSurge).not.toHaveBeenCalled();
  });

  it("uses day_change for unknown screener profile", async () => {
    const data = makeSurgeData("trending", [{ symbol: "TCS", day_change: 6.0 }]);
    await checkPriceSurges(data, "trending", "Trending");

    expect(mockShowToast).toHaveBeenCalledTimes(1);
    const text = toastText(mockShowToast.mock.calls[0][0]);
    expect(text).toContain("TCS");
    expect(text).toContain("+6.0%");
  });

  it("mutes 52W High surge toasts without muting other screeners", async () => {
    const week52 = makeSurgeData("52w_high", [{ symbol: "GALAPREC", day_change: 5.38 }]);
    await checkPriceSurges(week52, "52w_high", "52W High");
    expect(mockShowToast).not.toHaveBeenCalled();
    expect(mockRecordSurge).not.toHaveBeenCalled();

    const trending = makeSurgeData("trending", [{ symbol: "TCS", day_change: 6.0 }]);
    await checkPriceSurges(trending, "trending", "Trending");
    expect(mockShowToast).toHaveBeenCalledTimes(1);
  });

  it("uses default threshold of 5 for unknown profiless", async () => {
    const data = makeSurgeData("trending", [{ symbol: "TCS", day_change: 4.9 }]);
    await checkPriceSurges(data, "trending", "Trending");

    expect(mockShowToast).not.toHaveBeenCalled();
  });

  it("respects cooldown per symbol+direction", async () => {
    const data = makeSurgeData("intraday_5m", [{ symbol: "INFY", move_5m: 5.0 }]);

    await checkPriceSurges(data, "intraday_5m", "5-Min Movers");
    expect(mockShowToast).toHaveBeenCalledTimes(1);
    expect(mockRecordSurge).toHaveBeenCalledTimes(1);

    await checkPriceSurges(data, "intraday_5m", "5-Min Movers");
    expect(mockShowToast).toHaveBeenCalledTimes(1);
    expect(mockRecordSurge).toHaveBeenCalledTimes(1);
  });

  it("records again after the cooldown window expires", async () => {
    const data = makeSurgeData("intraday_5m", [{ symbol: "INFY", move_5m: 5.0 }]);

    await checkPriceSurges(data, "intraday_5m", "5-Min Movers");
    expect(mockRecordSurge).toHaveBeenCalledTimes(1);
    expect(mockShowToast).toHaveBeenCalledTimes(1);

    // Immediate repeat is still inside SURGE_COOLDOWN_MS (5 * 60 * 1000).
    await checkPriceSurges(data, "intraday_5m", "5-Min Movers");
    expect(mockRecordSurge).toHaveBeenCalledTimes(1);
    expect(mockShowToast).toHaveBeenCalledTimes(1);

    // Past the window (still inside market hours) the same surge records again.
    vi.advanceTimersByTime(5 * 60 * 1000 + 1);
    await checkPriceSurges(data, "intraday_5m", "5-Min Movers");
    expect(mockRecordSurge).toHaveBeenCalledTimes(2);
    expect(mockShowToast).toHaveBeenCalledTimes(2);
  });

  it("keys cooldown by direction so an opposite surge still toasts", async () => {
    const up = makeSurgeData("intraday_5m", [{ symbol: "INFY", move_5m: 5.0 }]);
    const down = makeSurgeData("intraday_5m", [{ symbol: "INFY", move_5m: -5.0 }]);

    await checkPriceSurges(up, "intraday_5m", "5-Min Movers");
    expect(mockShowToast).toHaveBeenCalledTimes(1);

    await checkPriceSurges(down, "intraday_5m", "5-Min Movers");
    expect(mockShowToast).toHaveBeenCalledTimes(2);
    expect(mockRecordSurge).toHaveBeenCalledTimes(2);
    expect(toastText(mockShowToast.mock.calls[1][0])).toContain("-5.0%");

    // The original up-surge is still inside its own cooldown window.
    await checkPriceSurges(up, "intraday_5m", "5-Min Movers");
    expect(mockShowToast).toHaveBeenCalledTimes(2);
    expect(mockRecordSurge).toHaveBeenCalledTimes(2);
  });

  it("shows red notification for negative surges", async () => {
    const data = makeSurgeData("intraday_5m", [{ symbol: "WIPRO", move_5m: -4.1 }]);
    await checkPriceSurges(data, "intraday_5m", "5-Min Movers");

    expect(mockShowToast).toHaveBeenCalledTimes(1);
    const [content, options] = mockShowToast.mock.calls[0] as [unknown, { type: string }];
    const text = toastText(content);
    expect(text).toContain("WIPRO");
    expect(text).toContain("-4.1%");
    expect(options.type).toBe("error");
  });

  it("handles multiple surging stocks", async () => {
    const data = makeSurgeData("intraday_5m", [
      { symbol: "A", move_5m: 5.0 },
      { symbol: "B", move_5m: 6.0 },
    ]);
    await checkPriceSurges(data, "intraday_5m", "5-Min Movers");

    expect(mockShowToast).toHaveBeenCalledTimes(2);
  });

  it("checks stocks in both sections", async () => {
    const data = makeSurgeData("intraday_10m", [],
      [{ symbol: "HDFC", move_10m: 4.5 }],
    );
    await checkPriceSurges(data, "intraday_10m", "10-Min Movers");

    expect(mockShowToast).toHaveBeenCalledTimes(1);
    expect(toastText(mockShowToast.mock.calls[0][0])).toContain("HDFC");
  });

  it("does nothing with empty data", async () => {
    const data = makeSurgeData("trending");
    await checkPriceSurges(data, "trending", "Trending");
    expect(mockShowToast).not.toHaveBeenCalled();
    expect(mockRecordSurge).not.toHaveBeenCalled();
  });

  it("includes price in message when available", async () => {
    const data = makeSurgeData("intraday_5m", [{ symbol: "SBIN", move_5m: 5.0, upstox_price: 750 }]);
    await checkPriceSurges(data, "intraday_5m", "5-Min Movers");

    expect(toastText(mockShowToast.mock.calls[0][0])).toContain("₹750");
  });

  it("includes screener label in message", async () => {
    const data = makeSurgeData("intraday_5m", [{ symbol: "AXIS", move_5m: 4.0 }]);
    await checkPriceSurges(data, "intraday_5m", "5-Min Movers");

    expect(toastText(mockShowToast.mock.calls[0][0])).toContain("5-Min Movers");
  });

  it("renders the toast as a real button that opens the dock without a reload", async () => {
    const data = makeSurgeData("intraday_5m", [{ symbol: "RELIANCE", move_5m: 4.2 }]);
    await checkPriceSurges(data, "intraday_5m", "5-Min Movers");

    const container = document.createElement("div");
    document.body.appendChild(container);
    render(() => mockShowToast.mock.calls[0][0] as never, container);
    const button = container.querySelector<HTMLButtonElement>("button[data-surge-symbol]")!;

    expect(button.tagName).toBe("BUTTON");
    expect(button).not.toHaveAttribute("aria-label");
    expect(button.textContent).toContain("RELIANCE");
    expect(button.textContent).toContain("5-Min Movers");

    const hrefBefore = window.location.href;
    await fireEvent.click(button);
    expect(dock.open).toHaveBeenCalledWith("RELIANCE");
    expect(window.location.href).toBe(hrefBefore);
    container.remove();
  });

  it("activates the toast button with Enter and Space", async () => {
    const data = makeSurgeData("intraday_5m", [{ symbol: "INFY", move_5m: 5.0 }]);
    await checkPriceSurges(data, "intraday_5m", "5-Min Movers");

    const container = document.createElement("div");
    document.body.appendChild(container);
    render(() => mockShowToast.mock.calls[0][0] as never, container);
    const button = container.querySelector<HTMLButtonElement>("button[data-surge-symbol]")!;

    await fireEvent.keyDown(button, { key: "Enter" });
    expect(dock.open).toHaveBeenCalledWith("INFY");
    dock.open.mockClear();
    await fireEvent.keyDown(button, { key: " " });
    expect(dock.open).toHaveBeenCalledWith("INFY");
    container.remove();
  });

  it("no longer delegates surge clicks at document level", async () => {
    expect(document.head.querySelector("[data-surge-init]")).toBeNull();
    const decoy = document.createElement("div");
    decoy.setAttribute("data-surge-symbol", "DECOY");
    document.body.appendChild(decoy);
    await fireEvent.click(decoy);
    expect(dock.open).not.toHaveBeenCalled();
    decoy.remove();
  });

  it("does nothing on a weekday trading holiday inside the IST window", async () => {
    // Monday 2026-01-26 (Republic Day) at 09:30 IST — inside the window a
    // weekday-only gate would wrongly open; the holiday calendar closes it.
    mockedFetchHolidays.mockResolvedValue([
      { date: "2026-01-26", description: "Republic Day", type: "trading" },
    ]);
    resetHolidays();
    await loadHolidays();
    vi.setSystemTime(new Date("2026-01-26T04:00:00Z")); // Mon 09:30 IST
    mockRecordSurge.mockClear();

    const data = makeSurgeData("intraday_5m", [{ symbol: "RELIANCE", move_5m: 4.2 }]);
    await checkPriceSurges(data, "intraday_5m", "5-Min Movers");

    expect(mockRecordSurge).not.toHaveBeenCalled();
    expect(mockShowToast).not.toHaveBeenCalled();
  });

  it("shows no toast on a 400 market-closed rejection and allows retry on the next poll", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const data = makeSurgeData("intraday_5m", [{ symbol: "RELIANCE", move_5m: 4.2 }]);
    mockRecordSurge.mockRejectedValueOnce(Object.assign(new Error("market closed"), { status: 400 }));

    await checkPriceSurges(data, "intraday_5m", "5-Min Movers");
    expect(mockShowToast).not.toHaveBeenCalled();
    expect(mockRecordSurge).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toContain("400");
    expect(String(warn.mock.calls[0][0])).toContain("RELIANCE:up");

    // No cooldown was burned, so the next poll retries the record.
    mockRecordSurge.mockResolvedValue({ accepted: true, duplicate: false });
    await checkPriceSurges(data, "intraday_5m", "5-Min Movers");
    expect(mockRecordSurge).toHaveBeenCalledTimes(2);
    expect(mockShowToast).toHaveBeenCalledTimes(1);
  });

  it("toasts on duplicate:true and sets the cooldown", async () => {
    const data = makeSurgeData("intraday_5m", [{ symbol: "RELIANCE", move_5m: 4.2 }]);
    mockRecordSurge.mockResolvedValue({ accepted: false, duplicate: true });

    await checkPriceSurges(data, "intraday_5m", "5-Min Movers");
    expect(mockShowToast).toHaveBeenCalledTimes(1);
    expect(mockRecordSurge).toHaveBeenCalledTimes(1);

    await checkPriceSurges(data, "intraday_5m", "5-Min Movers");
    expect(mockShowToast).toHaveBeenCalledTimes(1);
    expect(mockRecordSurge).toHaveBeenCalledTimes(1);
  });

  it("shows no toast when the backend neither accepts nor reports a duplicate, and allows retry", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const data = makeSurgeData("intraday_5m", [{ symbol: "RELIANCE", move_5m: 4.2 }]);
    mockRecordSurge.mockResolvedValue({ accepted: false, duplicate: false });

    await checkPriceSurges(data, "intraday_5m", "5-Min Movers");
    expect(mockShowToast).not.toHaveBeenCalled();

    mockRecordSurge.mockResolvedValue({ accepted: true, duplicate: false });
    await checkPriceSurges(data, "intraday_5m", "5-Min Movers");
    expect(mockRecordSurge).toHaveBeenCalledTimes(2);
    expect(mockShowToast).toHaveBeenCalledTimes(1);
  });

  it("continues with the next stock when showToast throws, resolving without rejection", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const data = makeSurgeData("intraday_5m", [
      { symbol: "A", move_5m: 5.0 },
      { symbol: "B", move_5m: 6.0 },
    ]);
    mockShowToast.mockImplementationOnce(() => {
      throw new Error("toast boom");
    });

    await expect(checkPriceSurges(data, "intraday_5m", "5-Min Movers")).resolves.toBeUndefined();

    // First toast threw, second stock still recorded and toasted.
    expect(mockRecordSurge).toHaveBeenCalledTimes(2);
    expect(mockShowToast).toHaveBeenCalledTimes(2);
    expect(toastText(mockShowToast.mock.calls[1][0])).toContain("B");
    const toastWarns = warn.mock.calls.filter((c) => String(c[0]).includes("toast failed for A:up"));
    expect(toastWarns).toHaveLength(1);
    expect(toastWarns[0][1]).toBeInstanceOf(Error);

    // A's cooldown stays burned (backend already recorded it) — no re-POST/re-toast next poll.
    const again = makeSurgeData("intraday_5m", [{ symbol: "A", move_5m: 5.0 }]);
    await checkPriceSurges(again, "intraday_5m", "5-Min Movers");
    expect(mockRecordSurge).toHaveBeenCalledTimes(2);
    expect(mockShowToast).toHaveBeenCalledTimes(2);
  });
});
