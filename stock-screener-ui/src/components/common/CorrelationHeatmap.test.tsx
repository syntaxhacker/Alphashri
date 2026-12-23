// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { JSX } from "solid-js";
import { render, screen, cleanup } from "@solidjs/testing-library";
import "@testing-library/jest-dom/vitest";
import { UIProvider } from "@/ui";
import { CorrelationHeatmap } from "./CorrelationHeatmap";

const mockEcharts = {
  init: vi.fn().mockReturnValue({
    setOption: vi.fn(),
    dispose: vi.fn(),
    resize: vi.fn(),
  }),
  setOption: vi.fn(),
  dispose: vi.fn(),
};

beforeEach(() => {
  vi.clearAllMocks();
  (window as any).echarts = mockEcharts;
});

afterEach(() => {
  cleanup();
  delete (window as any).echarts;
});

function renderWithProvider(ui: JSX.Element) {
  return render(() => (<UIProvider>{ui}</UIProvider>));
}

async function capturedOption(): Promise<any> {
  await vi.waitFor(() => expect(mockEcharts.init).toHaveBeenCalled());
  const instance = (mockEcharts.init as any).mock.results[0].value;
  await vi.waitFor(() => expect(instance.setOption).toHaveBeenCalled());
  return instance.setOption.mock.calls[0][0];
}

describe("CorrelationHeatmap", () => {
  it("renders ECharts heatmap with matrix data", () => {
    const matrix = [
      [1.0, 0.5],
      [0.5, 1.0],
    ];
    renderWithProvider(
      <CorrelationHeatmap matrix={matrix} symbols={["AAPL", "MSFT"]} testId="correlation-heatmap" />,
    );
    expect(screen.getByTestId("correlation-heatmap")).toBeInTheDocument();
  });

  it("does not show loading when isLoading is false", () => {
    renderWithProvider(
      <CorrelationHeatmap matrix={[]} symbols={[]} isLoading={false} />,
    );
    expect(screen.queryByText("Loading correlation data...")).not.toBeInTheDocument();
  });

  it("shows loading state", () => {
    renderWithProvider(
      <CorrelationHeatmap matrix={[]} symbols={[]} isLoading />,
    );
    expect(screen.getByText("Loading correlation data...")).toBeInTheDocument();
  });

  it("shows no data message when no data", () => {
    renderWithProvider(
      <CorrelationHeatmap matrix={[]} symbols={[]} />,
    );
    expect(screen.getByText("No correlation data available")).toBeInTheDocument();
  });

  it("renders null cells as empty N/A cells — no NaN, no 0 fill", async () => {
    const matrix: (number | null)[][] = [
      [1, null],
      [null, 1],
    ];
    renderWithProvider(
      <CorrelationHeatmap matrix={matrix} symbols={["A", "B"]} testId="correlation-heatmap" />,
    );
    const option = await capturedOption();
    const data = option.series[0].data;
    expect(data).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ value: [1, 0, null] }),
        expect.objectContaining({ value: [0, 1, null] }),
      ]),
    );
    for (const item of data) {
      const v = item.value[2];
      expect(typeof v === "number" && Number.isNaN(v)).toBe(false);
      if (v === null) {
        expect(item.itemStyle?.color).toBe("transparent");
      }
      const label = option.series[0].label.formatter({ data: item });
      expect(label).not.toContain("NaN");
      expect(label).not.toContain("%");
    }
    expect(option.series[0].label.formatter({ data: data[1] })).toBe("N/A");
    expect(option.series[0].label.formatter({ data: data[0] })).toBe("1.00");
  });

  it("formats cells and tooltip as coefficients (toFixed(2), no percent)", async () => {
    const matrix = [
      [1, 0.87],
      [0.87, 1],
    ];
    renderWithProvider(
      <CorrelationHeatmap matrix={matrix} symbols={["A", "B"]} testId="correlation-heatmap" />,
    );
    const option = await capturedOption();
    expect(option.series[0].label.formatter({ data: { value: [1, 0, 0.87] } })).toBe("0.87");
    expect(option.tooltip.formatter({ data: { value: [1, 0, 0.87] } })).toBe(
      "A × B<br/>Correlation: 0.87",
    );
    expect(option.tooltip.formatter({ data: { value: [0, 1, null] } })).toBe(
      "B × A<br/>Correlation: N/A",
    );
  });

  it("escapes symbol names in the tooltip", async () => {
    const payload = `<img src=x onerror="alert(1)">`;
    renderWithProvider(
      <CorrelationHeatmap matrix={[[1]]} symbols={[payload]} testId="correlation-heatmap" />,
    );
    const option = await capturedOption();
    const html = option.tooltip.formatter({ data: { value: [0, 0, 0.5] } });
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;img");
  });

});
