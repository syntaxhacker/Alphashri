// @vitest-environment happy-dom
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, cleanup, waitFor } from "@solidjs/testing-library";
import "@testing-library/jest-dom/vitest";
import { PositioningChart } from "./PositioningChart";
import type { PositioningStrikeRow } from "@/utils/positioning";

vi.mock("@/ui", async () => {
  const { mockSolidUi } = await import("@/test-utils/solidUiMock");
  const { typeSize } = await import("@/ui/typography");
  return { ...mockSolidUi(), typeSize };
});

const mocks = vi.hoisted(() => ({
  mockSetChartOption: vi.fn(),
}));

vi.mock("@/utils/loadEcharts", () => ({
  loadEcharts: vi.fn(async () => ({
    init: () => ({
      setOption: mocks.mockSetChartOption,
      resize: vi.fn(),
      dispose: vi.fn(),
      on: vi.fn(),
      off: vi.fn(),
    }),
  })),
}));

const rows: PositioningStrikeRow[] = [
  {
    strike: 23150,
    ce_class: "Short Buildup",
    ce_doi_shares: 1000,
    ce_cr: 400,
    pe_class: "Long Buildup",
    pe_doi_shares: 2000,
    pe_cr: 400,
    net_cr: 800,
  },
];

describe("PositioningChart", () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("reserves enough grid.right for the xAxis name so 'Net Cr' is not clipped", async () => {
    render(() => <PositioningChart rows={rows} />);
    await waitFor(() => expect(mocks.mockSetChartOption).toHaveBeenCalled());
    const opt = mocks.mockSetChartOption.mock.calls[0][0] as Record<string, unknown>;
    const name = (opt.xAxis as { name: string }).name;
    const grid = opt.grid as { right: number; left: number; top: number; bottom: number; containLabel: boolean };
    expect(name).toBe("Net Cr");
    // ~7px per char at the default 12px axis-name size, plus a small gap.
    expect(grid.right).toBeGreaterThanOrEqual(name.length * 7 + 6);
    expect(grid).toMatchObject({ left: 8, top: 8, bottom: 24, containLabel: true });
  });
});
