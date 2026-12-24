// @vitest-environment happy-dom
// Harness first: its vi.mock registrations must run before PatternsPage loads.
import {
  fetchPatternImages,
  fetchPatternMatrix,
  fetchSymbolChart,
  makeHit,
  makeProps,
  r,
  testHooks,
} from "./PatternsPage.appliedHarness";
import { PatternsPage } from "./PatternsPage";
import { __resetPatternMatrixCacheForTests } from "./patternMatrix";

const { afterEach, beforeEach, describe, expect, test, cleanup, fireEvent, screen, waitFor, within, vi } = testHooks;

describe("PatternsPage copy CSV", () => {
  const writeText = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    // The shared per-TF matrix cache outlives a case (same universe/stamp):
    // without a reset, an earlier case's payload replays into the next one.
    __resetPatternMatrixCacheForTests();
    writeText.mockReset();
    writeText.mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    fetchPatternImages.mockResolvedValue({});
    fetchSymbolChart.mockResolvedValue({ symbol: "IRCON", timeframe: "1D", candles: [], overlays: [] });
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  test("Copy CSV copies the result rows and shows a confirmation", async () => {
    const second = makeHit({
      id: 2,
      symbol: "TCS",
      name: "Tata Consultancy Services Ltd.",
      pattern_id: "rising_wedge",
      pattern_name: "Rising Wedge",
    });
    r(() => <PatternsPage {...makeProps({ results: [makeHit(), second], total: 2 })} />);

    fireEvent.click(screen.getByTestId("patterns-overflow"));
    fireEvent.click(await screen.findByTestId("patterns-copy-csv"));

    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    const text = String(writeText.mock.calls[0][0]);
    const [header, ...lines] = text.split("\n");
    expect(header).toContain("Symbol");
    expect(header).toContain("Pattern");
    expect(text).toContain("IRCON");
    expect(text).toContain("TCS");
    expect(lines).toHaveLength(2);

    const toast = await screen.findByTestId("patterns-copy-toast");
    expect(toast).toHaveTextContent("Copied 2 rows");
  });

  test("Download CSV downloads the current rows with a timestamped filename and no BOM", async () => {
    const blobs: Blob[] = [];
    const createObjectURL = vi.fn((blob: Blob): string => {
      blobs.push(blob);
      return "blob:patterns-csv";
    });
    const revokeObjectURL = vi.fn();
    const origCreate = URL.createObjectURL;
    const origRevoke = URL.revokeObjectURL;
    (URL as unknown as Record<string, unknown>).createObjectURL = createObjectURL;
    (URL as unknown as Record<string, unknown>).revokeObjectURL = revokeObjectURL;
    let downloaded = "";
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(function (this: HTMLAnchorElement) {
        downloaded = this.download;
      });
    try {
      r(() => <PatternsPage {...makeProps({ results: [makeHit()], total: 1 })} />);
      fireEvent.click(screen.getByTestId("patterns-overflow"));
      fireEvent.click(await screen.findByTestId("patterns-download-csv"));

      expect(createObjectURL).toHaveBeenCalledTimes(1);
      expect(downloaded).toMatch(/^patterns-list-\d{8}-\d{6}Z\.csv$/);
      const text = await blobs[0].text();
      expect(text.charCodeAt(0)).not.toBe(0xfeff);
      const [header, row] = text.split("\n");
      expect(header.split(",").slice(0, 3)).toEqual(["Symbol", "Pattern", "Score"]);
      expect(row).toContain("IRCON");
      expect(revokeObjectURL).toHaveBeenCalledWith("blob:patterns-csv");
    } finally {
      click.mockRestore();
      (URL as unknown as Record<string, unknown>).createObjectURL = origCreate;
      (URL as unknown as Record<string, unknown>).revokeObjectURL = origRevoke;
    }
  });

  test("Copy symbols copies the result symbols as a comma list", async () => {
    r(() => <PatternsPage {...makeProps()} />);

    fireEvent.click(screen.getByTestId("patterns-overflow"));
    fireEvent.click(await screen.findByTestId("patterns-copy-symbols"));

    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    expect(String(writeText.mock.calls[0][0])).toBe("NSE:IRCON");

    const toast = await screen.findByTestId("patterns-copy-toast");
    expect(toast).toHaveTextContent("Copied 1 symbol");
  });

  // One matrix payload row carrying the given hits (slim server shape).
  const matrixPayload = (tf: string, rows: Array<{ symbol: string; hits: unknown[] }>) => ({
    universe: "nifty500",
    timeframes: [tf],
    rows: rows.map((row) => ({
      symbol: row.symbol,
      name: row.symbol,
      ltp: 110,
      day_change_pct: 1.25,
      timeframes: {
        [tf]: { direction: "bullish", status: "confirmed", count: row.hits.length, confidence: 80, patterns: [], best_id: (row.hits[0] as { id: number }).id },
      },
      hits: row.hits,
      best: row.hits[0],
      hit_count: row.hits.length,
    })),
    data_through: "2026-09-30",
  });

  test("Matrix view Copy CSV exports the matrix rows, not the list feed", async () => {
    const feedTcs = makeHit({ id: 2, symbol: "TCS", timeframe: "1D" });
    // The matrix payload carries IRCON only; TCS is in the list feed but is
    // not a rendered matrix row, so it must not be exported from Matrix.
    fetchPatternMatrix.mockResolvedValue(matrixPayload("1D", [{ symbol: "IRCON", hits: [makeHit()] }]));
    r(() => (
      <PatternsPage
        {...makeProps({ defaultView: "matrix", results: [makeHit(), feedTcs], total: 2 })}
      />
    ));
    expect(await screen.findByTestId("matrix-row-IRCON")).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("patterns-overflow"));
    fireEvent.click(await screen.findByTestId("patterns-copy-csv"));

    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    const text = String(writeText.mock.calls[0][0]);
    const [header, ...lines] = text.split("\n");
    expect(header.split(",")[0]).toBe("Timeframe");
    expect(lines).toHaveLength(1);
    expect(text).toContain("IRCON");
    expect(text).not.toContain("TCS");
    expect(await screen.findByTestId("patterns-copy-toast")).toHaveTextContent("Copied 1 row");
  });

  test("Matrix-All Copy CSV flattens every section in order with Timeframe first", async () => {
    const tfs = [
      { id: "1D", label: "1D", minutes: 1440, native: true, source_tf: null, max_lookback_days: 730, min_bars: 60 },
      { id: "15m", label: "15m", minutes: 15, native: true, source_tf: null, max_lookback_days: 90, min_bars: 60 },
    ] as never;
    const hit1d = makeHit({ id: 11, timeframe: "1D" });
    const hit15Ircon = makeHit({ id: 12, symbol: "IRCON", timeframe: "15m" });
    const hit15Tcs = makeHit({ id: 13, symbol: "TCS", timeframe: "15m" });
    fetchPatternMatrix.mockImplementation((_universe: string, opts: { timeframes?: string[] }) => {
      const tf = opts?.timeframes?.[0] ?? "";
      if (tf === "15m") {
        return Promise.resolve(
          matrixPayload("15m", [
            { symbol: "IRCON", hits: [hit15Ircon] },
            { symbol: "TCS", hits: [hit15Tcs] },
          ]),
        );
      }
      return Promise.resolve(matrixPayload(tf || "1D", [{ symbol: "IRCON", hits: [hit1d] }]));
    });
    r(() => (
      <PatternsPage
        {...makeProps({
          timeframes: tfs,
          timeframe: "1D",
          selectedTimeframes: ["1D"],
          matrixAllTimeframes: true,
          defaultView: "matrix",
          results: [hit1d, hit15Tcs],
          total: 2,
        })}
      />
    ));
    await screen.findByTestId("patterns-tfcol-15m");
    await waitFor(() =>
      expect(
        within(screen.getByTestId("patterns-tfcell-TCS-15m")).getByRole("button"),
      ).toBeInTheDocument(),
    );

    fireEvent.click(screen.getByTestId("patterns-overflow"));
    fireEvent.click(await screen.findByTestId("patterns-copy-csv"));

    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    const text = String(writeText.mock.calls[0][0]);
    const [header, ...lines] = text.split("\n");
    expect(header.split(",")[0]).toBe("Timeframe");
    // Section order follows the registry [1D, 15m]; IRCON appears once per section.
    expect(lines).toHaveLength(3);
    expect(lines[0]).toContain("IRCON");
    expect(lines[1]).toContain("IRCON");
    expect(lines[2]).toContain("TCS");
    expect(lines[0].split(",")[0]).toBe("1D");
    expect(lines[1].split(",")[0]).toBe("15m");
    expect(lines[2].split(",")[0]).toBe("15m");
    expect(await screen.findByTestId("patterns-copy-toast")).toHaveTextContent("Copied 3 rows");

    writeText.mockClear();
    fireEvent.click(screen.getByTestId("patterns-overflow"));
    fireEvent.click(await screen.findByTestId("patterns-copy-symbols"));
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    // Unique symbols in first-occurrence (section) order.
    expect(String(writeText.mock.calls[0][0])).toBe("NSE:IRCON,NSE:TCS");
    expect(await screen.findByTestId("patterns-copy-toast")).toHaveTextContent("Copied 2 symbols");
  });

  // List/Grid with All active render the same TF-columns matrix as Matrix
  // view in place, so Copy must flatten the visible sections (Timeframe
  // first), even when the primary-TF feed contributes nothing.
  const copyAllInView = async (view: "list" | "grid") => {
    const tfs = [
      { id: "1D", label: "1D", minutes: 1440, native: true, source_tf: null, max_lookback_days: 730, min_bars: 60 },
      { id: "15m", label: "15m", minutes: 15, native: true, source_tf: null, max_lookback_days: 90, min_bars: 60 },
    ] as never;
    const hit1d = makeHit({ id: 21, timeframe: "1D" });
    const hit15Tcs = makeHit({ id: 22, symbol: "TCS", timeframe: "15m" });
    const hit15Ircon = makeHit({ id: 23, symbol: "IRCON", timeframe: "15m" });
    fetchPatternMatrix.mockImplementation((_universe: string, opts: { timeframes?: string[] }) => {
      const tf = opts?.timeframes?.[0] ?? "";
      if (tf === "15m") {
        return Promise.resolve(
          matrixPayload("15m", [
            { symbol: "TCS", hits: [hit15Tcs] },
            { symbol: "IRCON", hits: [hit15Ircon] },
          ]),
        );
      }
      return Promise.resolve(matrixPayload(tf || "1D", [{ symbol: "IRCON", hits: [hit1d] }]));
    });
    r(() => (
      <PatternsPage
        {...makeProps({
          timeframes: tfs,
          timeframe: "1D",
          selectedTimeframes: ["1D"],
          matrixAllTimeframes: true,
          defaultView: view,
          // Primary feed empty: every exported row comes from the payloads.
          results: [],
          total: 0,
        })}
      />
    ));
    await screen.findByTestId("patterns-tfcol-15m");
    await waitFor(() =>
      expect(
        within(screen.getByTestId("patterns-tfcell-TCS-15m")).getByRole("button"),
      ).toBeInTheDocument(),
    );

    fireEvent.click(screen.getByTestId("patterns-overflow"));
    // Enabled from the visible sections, though the primary feed is empty.
    expect(await screen.findByTestId("patterns-copy-csv")).not.toHaveAttribute(
      "aria-disabled",
      "true",
    );
    expect(screen.getByTestId("patterns-copy-symbols")).not.toHaveAttribute(
      "aria-disabled",
      "true",
    );
    fireEvent.click(screen.getByTestId("patterns-copy-csv"));

    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    const text = String(writeText.mock.calls[0][0]);
    const [header, ...lines] = text.split("\n");
    expect(header.split(",")[0]).toBe("Timeframe");
    // Section order follows the registry [1D, 15m]; payload row order inside
    // the 15m section is TCS then IRCON.
    expect(lines).toHaveLength(3);
    expect(lines[0].split(",")[0]).toBe("1D");
    expect(lines[0]).toContain("IRCON");
    expect(lines[1].split(",")[0]).toBe("15m");
    expect(lines[1]).toContain("TCS");
    expect(lines[2].split(",")[0]).toBe("15m");
    expect(lines[2]).toContain("IRCON");
    expect(await screen.findByTestId("patterns-copy-toast")).toHaveTextContent("Copied 3 rows");

    writeText.mockClear();
    fireEvent.click(screen.getByTestId("patterns-overflow"));
    fireEvent.click(await screen.findByTestId("patterns-copy-symbols"));
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    // Unique symbols in first-occurrence (section) order.
    expect(String(writeText.mock.calls[0][0])).toBe("NSE:IRCON,NSE:TCS");
    expect(await screen.findByTestId("patterns-copy-toast")).toHaveTextContent("Copied 2 symbols");
  };

  test("List view with All active: Copy CSV exports the visible TF sections, not the empty primary feed", async () => {
    await copyAllInView("list");
  });

  test("Grid view with All active: Copy CSV exports the visible TF sections, not the empty primary feed", async () => {
    await copyAllInView("grid");
  });

  test("copy buttons follow the visible Matrix row count, not the list feed", async () => {
    // Feed has a hit, but the matrix payload renders no rows: the visible
    // set is empty, so Copy must be disabled in Matrix view.
    fetchPatternMatrix.mockResolvedValue({
      universe: "nifty500",
      timeframes: ["1D"],
      rows: [],
      data_through: "2026-09-30",
    });
    r(() => <PatternsPage {...makeProps({ defaultView: "matrix" })} />);
    fireEvent.click(screen.getByTestId("patterns-overflow"));
    expect(await screen.findByTestId("patterns-copy-csv")).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByTestId("patterns-copy-symbols")).toHaveAttribute("aria-disabled", "true");
    expect(writeText).not.toHaveBeenCalled();
  });

  test("copy buttons are disabled when there are no results", async () => {
    r(() => <PatternsPage {...makeProps({ results: [], total: 0 })} />);
    fireEvent.click(screen.getByTestId("patterns-overflow"));
    // Overflow items are menu items: the menu signals disabled items via aria-disabled
    // (pointer-events:none blocks real clicks, same as the old buttons).
    expect(await screen.findByTestId("patterns-copy-csv")).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    expect(await screen.findByTestId("patterns-copy-symbols")).toHaveAttribute(
      "aria-disabled",
      "true",
    );
  });
});
