// @vitest-environment happy-dom
// Harness first: its vi.mock registrations must run before PatternsPage loads.
import {
  fetchPatternMatrix,
  makeProps,
  r,
  resetHarness,
  testHooks,
} from "./PatternsPage.mainHarness";
import { PatternsPage } from "./PatternsPage";
import capturedMatrix from "./__fixtures__/matrix-nse-fo-1D.json";
import type { PatternMatrixResponse } from "@/types/chartPatterns";

const { afterEach, beforeEach, describe, expect, test, cleanup, fireEvent, screen, waitFor, within } =
  testHooks;

const TFS = [
  { id: "5m", label: "5m", minutes: 5, native: true, source_tf: null, max_lookback_days: 90, min_bars: 60 },
  { id: "1D", label: "1D", minutes: 1440, native: true, source_tf: null, max_lookback_days: 730, min_bars: 60 },
  { id: "15m", label: "15m", minutes: 15, native: true, source_tf: null, max_lookback_days: 90, min_bars: 60 },
] as never;

/**
 * Verbatim `GET /api/chart-patterns/matrix` response captured from the running
 * backend on 2026-12-22 (269,788 bytes, 218 `nse_fo` 1D rows, data_through
 * 2026-12-22):
 *
 *   TOKEN=$(curl -s -X POST http://127.0.0.1:8765/api/auth/login \
 *     -H 'Content-Type: application/json' \
 *     -d '{"email":"qa@test.com","password":"qa123"}' | jq -r .access_token)
 *   curl -s 'http://127.0.0.1:8765/api/chart-patterns/matrix?universe=nse_fo&limit=1000&timeframes=1D' \
 *     -H "Authorization: Bearer $TOKEN"
 *
 * Do not hand-edit the fixture: its whole value is being the backend's row
 * shape (slim hits, `timeframes` cells, `best`) rather than the shape the
 * client assumes.
 */
const MATRIX = capturedMatrix as unknown as PatternMatrixResponse;

function emptyPayload(tf: string): PatternMatrixResponse {
  return { universe: "nse_fo", timeframes: [tf], rows: [], data_through: null };
}

describe("PatternsPage Matrix-All: captured /matrix payload contract", () => {
  beforeEach(resetHarness);
  afterEach(() => cleanup());

  test("every mounted row of the captured nse_fo 1D payload paints its hit chip", async () => {
    fetchPatternMatrix.mockImplementation((_universe: string, opts: { timeframes?: string[] }) => {
      const tf = opts?.timeframes?.[0] ?? "";
      return Promise.resolve(tf === "1D" ? MATRIX : emptyPayload(tf));
    });
    r(() => (
      <PatternsPage
        {...makeProps({
          defaultView: "matrix",
          timeframes: TFS,
          timeframe: "1D",
          selectedTimeframes: ["1D"],
          universe: "nse_fo",
          universes: [{ id: "nse_fo", label: "NSE F&O", count: MATRIX.rows.length }],
          // Empty feed, no restrictive filter: the All sections browse the
          // matrix payload directly, so the capture is the only data source.
          results: [],
          total: 0,
          summary: null,
          matrixAllTimeframes: true,
        } as never)}
      />
    ));

    // Only 1D carries hits in the capture; its header counts every payload symbol.
    await waitFor(() =>
      expect(screen.getByTestId("patterns-tfcol-1D")).toHaveTextContent(`1D · ${MATRIX.rows.length}`),
    );
    expect(screen.queryAllByTestId(/^patterns-matrix-all-error-/)).toHaveLength(0);
    expect(fetchPatternMatrix).toHaveBeenCalledWith(
      "nse_fo",
      expect.objectContaining({ timeframes: ["1D"] }),
    );

    // Mount the rest of the rows so the assertion covers the whole fixture,
    // not just the first row window.
    while (screen.queryByTestId("patterns-tfcol-show-more")) {
      fireEvent.click(screen.getByTestId("patterns-tfcol-show-more"));
    }
    const renderedRows = screen.queryAllByTestId(/^patterns-tfcol-row-/);
    expect(renderedRows).toHaveLength(MATRIX.rows.length);
    expect(new Set(renderedRows.map((el) => el.getAttribute("data-testid")))).toEqual(
      new Set(MATRIX.rows.map((row) => `patterns-tfcol-row-${row.symbol}`)),
    );

    const bySymbol = new Map(MATRIX.rows.map((row) => [row.symbol, row]));
    for (const rowEl of renderedRows) {
      const symbol = rowEl.getAttribute("data-testid")!.replace("patterns-tfcol-row-", "");
      const payloadRow = bySymbol.get(symbol);
      expect(payloadRow, `fixture row ${symbol}`).toBeDefined();
      const cell = within(screen.getByTestId(`patterns-tfcell-${symbol}-1D`));
      const chips = cell.getAllByRole("button");
      // A payload hit must render as a chip - never the empty dot or the
      // errored-column dash.
      expect(chips.length, `${symbol} chips`).toBeGreaterThan(0);
      const labels = chips.map((chip) => chip.getAttribute("aria-label") ?? "");
      for (const chip of chips) expect(chip).toHaveAttribute("data-tf-chip", "true");
      for (const hit of payloadRow!.hits) {
        expect(
          labels.some((label) => label.includes(hit.pattern_name)),
          `${symbol}: ${hit.pattern_name} among ${labels.join(" | ")}`,
        ).toBe(true);
      }
      expect(rowEl.textContent ?? "").not.toContain("—");
    }
  }, 60_000);
});
