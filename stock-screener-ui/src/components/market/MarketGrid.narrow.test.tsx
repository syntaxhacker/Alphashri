// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@solidjs/testing-library";
import { afterEach, describe, expect, it, vi } from "vitest";
import { UIProvider } from "@/ui";
import type { MarketRow } from "../../types/marketScreener";
import { MarketGrid } from "./MarketScreenerPanel";
import { buildMarketColumns } from "./marketColumns";

vi.mock("../common/useTablePrefs", () => ({
  useTablePrefs: () => ({
    prefs: () => ({ sorting: [], order: [], hidden: [] }),
    setSorting: () => {},
    setColumnPrefs: () => {},
    status: () => "ready",
    error: () => null,
    hydrated: () => true,
    retry: () => {},
  }),
}));

const row: MarketRow = {
  symbol: "RELIANCE",
  name: "Reliance Industries",
  sector: "Energy",
  exchange: "NSE",
  close: 1412.5,
  change: 1.2,
  relativeVolume: 1.8,
  marketCapCr: 1900000,
  capTier: "large",
  rsi: 62,
  adx: 28,
  pos52w: 0.82,
  fno: true,
  etf: false,
} as MarketRow;

function headers() {
  return [...document.querySelectorAll("thead th")].map((th) => ({
    id: th.id.replace("paper-tanstack-header-", ""),
    text: (th.textContent ?? "").trim(),
    width: Number.parseFloat(th.style.width),
  }));
}

afterEach(cleanup);

// Mobile-trimmed (Step 6): only the 1600px dense arm survives.
describe("MarketGrid (wide arm)", () => {
  it("keeps the 1600px table dense, ordered and 1000px wide", () => {
    const columns = buildMarketColumns();
    render(() => (
      <UIProvider>
        <MarketGrid
          data={[row]}
          columns={columns}
          narrow={false}
          hasActiveFilters={false}
          onResetFilters={() => {}}
          onRowClick={() => {}}
          getRowStyle={() => undefined}
          getRowTestId={(r) => `market-row-${r.symbol}`}
        />
      </UIProvider>
    ));

    expect(document.querySelector('[data-market-narrow="true"]')).toBeNull();
    expect(headers()[0].id).toBe("symbol");
    expect(headers().find((col) => col.id === "day_change")?.text).toBe("DAY %");
    expect(screen.getByTestId("market-grid").style.minWidth).toBe("1000px");
  });
});
