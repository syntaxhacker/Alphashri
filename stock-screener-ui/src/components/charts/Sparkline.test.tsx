// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@solidjs/testing-library";
import { afterEach, describe, expect, test, vi } from "vitest";
import { UIProvider } from "@/ui";
import { Sparkline } from "./Sparkline";
import { Sparkline as ScreenerSparkline } from "@/components/screener/Sparkline";
import { Sparkline as CommonSparkline } from "@/components/common/Sparkline";

afterEach(cleanup);

describe("shared Sparkline", () => {
  test("both legacy paths alias the single implementation", () => {
    expect(ScreenerSparkline).toBe(Sparkline);
    expect(CommonSparkline).toBe(Sparkline);
  });

  test("data prop keeps the screener contract", () => {
    render(() => (
      <UIProvider>
        <Sparkline data={[0.1, 0.3, 0.6, 0.9]} change={19.99} />
      </UIProvider>
    ));
    const spark = screen.getByTestId("sparkline");
    expect(spark).toHaveAttribute("data-positive", "true");
    expect(spark).toHaveAttribute("data-points", "4");
    expect(spark.querySelector("polyline")).toHaveAttribute("stroke", "var(--color-fin-positive)");
  });

  test("values prop keeps the chart contract", () => {
    render(() => (
      <UIProvider>
        <Sparkline values={[1, 2, 3]} width={30} height={8} testId="spark-shared" animate />
      </UIProvider>
    ));
    const svg = screen.getByTestId("spark-shared");
    expect(svg).toHaveAttribute("viewBox", "0 0 30 8");
    expect(svg.querySelector("polyline")).toHaveAttribute("pathLength", "1");
  });
});

describe("ChartSparkline output parity with the previous implementation", () => {
  /** The pre-rewrite algorithm, kept verbatim as the oracle. */
  function legacyPoints(
    values: Array<number | null | undefined>,
    width = 44,
    height = 12,
  ): string | null {
    const c = (values ?? []).map((v) => Number(v)).filter((v) => Number.isFinite(v));
    if (c.length < 2) return null;
    const min = Math.min(...c);
    const max = Math.max(...c);
    const span = max - min || 1;
    const step = width / (c.length - 1);
    return c
      .map(
        (v, i) =>
          `${(i * step).toFixed(1)},${(height - 1 - ((v - min) / span) * (height - 2)).toFixed(1)}`,
      )
      .join(" ");
  }

  const cases: Array<[string, Array<number | null | undefined>]> = [
    ["empty", []],
    ["single point", [5]],
    ["two points", [1, 2]],
    ["NaN gaps", [NaN, 1, NaN, 2, NaN]],
    ["all equal", [7, 7, 7, 7]],
    ["all equal fractional", [0.25, 0.25, 0.25]],
    ["negatives", [-3, -1, -2, -5]],
    ["nulls and undefined", [null, undefined, 4, null, 5]],
    ["infinities", [Infinity, 1, -Infinity, 2]],
    ["flat zero", [0, 0, 0, 0, 0]],
    ["mixed signs", [-10, 0, 10, 5, -5]],
  ];

  for (const [name, values] of cases) {
    test(`matches the legacy geometry: ${name}`, () => {
      const expected = legacyPoints(values);
      const { container } = render(() => (
        <UIProvider>
          <Sparkline values={values} testId={`spark-parity-${name.replace(/\s+/g, "-")}`} />
        </UIProvider>
      ));
      const polyline = container.querySelector("polyline");
      if (expected === null) {
        expect(polyline).toBeNull();
      } else {
        expect(polyline).not.toBeNull();
        expect(polyline!.getAttribute("points")).toBe(expected);
      }
    });
  }
});

describe("ChartSparkline pass count", () => {
  // A length no other array in the render path has, so the spies can attribute
  // every long-array pass to the sparkline itself.
  const DATA_LENGTH = 1237;
  const values = () => Array.from({ length: DATA_LENGTH }, (_, i) => Math.sin(i / 7) * 100);

  test("walks the input once instead of five times", () => {
    const data = values();
    const mapSpy = vi.spyOn(Array.prototype, "map");
    const minSpy = vi.spyOn(Math, "min");
    const maxSpy = vi.spyOn(Math, "max");
    try {
      render(() => (
        <UIProvider>
          <Sparkline values={data} testId="spark-passes" />
        </UIProvider>
      ));

      // Sanity: the chart did render.
      expect(screen.getByTestId("spark-passes").querySelector("polyline")).not.toBeNull();

      const longArrayMaps = mapSpy.mock.calls.filter((_, i) => {
        const self = mapSpy.mock.contexts[i] as unknown;
        return Array.isArray(self) && self.length === DATA_LENGTH;
      });
      // Legacy: source.map(...) + clean.map(...) = 2.
      expect.soft(longArrayMaps).toHaveLength(0);
      // Legacy: Math.min(...clean) + Math.max(...clean) = 1 each.
      expect.soft(minSpy.mock.calls.filter((args) => args.length === DATA_LENGTH)).toHaveLength(0);
      expect.soft(maxSpy.mock.calls.filter((args) => args.length === DATA_LENGTH)).toHaveLength(0);
    } finally {
      mapSpy.mockRestore();
      minSpy.mockRestore();
      maxSpy.mockRestore();
    }
  });
});
