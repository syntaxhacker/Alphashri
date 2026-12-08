// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, render, screen } from "@solidjs/testing-library";
import { createSignal, type JSX } from "solid-js";
import { UIProvider } from "@/ui";
import type { ChainTuple } from "./chainTuple";

const [tapeRows, setTapeRows] = createSignal<any[]>([]);

vi.mock("./ReportContext", () => ({
  useNiftyReport: () => ({ data: { tapeRows } }),
}));

const { TopMovingStrikes } = await import("./TopMovingStrikes");

function mount() {
  return render(() => (
    <UIProvider>
      <TopMovingStrikes />
    </UIProvider>
  ) as JSX.Element);
}

function at(min: number): string {
  const total = 9 * 60 + 15 + min;
  const hh = String(Math.floor(total / 60)).padStart(2, "0");
  const mm = String(total % 60).padStart(2, "0");
  return `2026-11-17T${hh}:${mm}:00+05:30`;
}

/** `[ce_ltp, pe_ltp, ce_oi, pe_oi, ce_vol, pe_vol]` — indices 2/3 are the OI legs. */
function tuple(ceOi: number, peOi: number): ChainTuple {
  return [100, 110, ceOi, peOi, 1_000, 2_000];
}

function row(min: number, chain: Record<number, [number, number]>): any {
  const map: Record<string, ChainTuple> = {};
  for (const [strike, [ce, pe]] of Object.entries(chain)) {
    map[strike] = tuple(ce, pe);
  }
  return { t: at(min), spot: 25_000, chain: map };
}

const BASE = 10_000_000;

/**
 * Latest row is min 5 (09:20); the 5m base is min 0 (09:15). The min 3 row
 * carries wild values to prove the base is the ~5m-earlier row, not the
 * previous row. Deltas vs base rank: 25050 (3.0M) > 25100 (2.5M) > 25000
 * (2.0M) > 24950 (1.2M) > 24850 (0.9M) > 24900 (0.8M, cut off).
 */
function fixtureRows(): any[] {
  const base = row(0, {
    24800: [BASE, BASE],
    24850: [BASE, BASE],
    24900: [BASE, BASE],
    24950: [BASE, BASE],
    25000: [BASE, BASE],
    25050: [BASE, BASE],
    25100: [BASE, BASE],
  });
  const mid = row(3, {
    24850: [BASE + 99_000_000, BASE],
    24900: [BASE, BASE + 99_000_000],
    24950: [BASE, BASE],
    25000: [BASE, BASE],
    25050: [BASE, BASE],
    25100: [BASE, BASE],
  });
  const latest = row(5, {
    24800: [BASE - 200_000, BASE],
    24850: [BASE + 900_000, BASE - 900_000],
    24900: [BASE + 800_000, BASE],
    24950: [BASE + 400_000, BASE + 1_200_000],
    25000: [BASE + 2_000_000, BASE - 500_000],
    25050: [BASE - 1_500_000, BASE + 3_000_000],
    25100: [BASE - 2_500_000, BASE + 100_000],
    // Present only in the latest chain: no base to diff against, excluded.
    25200: [BASE + 50_000_000, BASE + 50_000_000],
  });
  return [base, mid, latest];
}

afterEach(() => {
  cleanup();
  setTapeRows([]);
});

describe("TopMovingStrikes", () => {
  test("ranks the top 5 strikes by max |ΔOI| over ~5 minutes", () => {
    setTapeRows(fixtureRows());
    mount();

    expect(screen.getByTestId("top-moving-strikes")).toBeInTheDocument();
    expect(screen.getByTestId("top-moving-strikes-header")).toHaveTextContent(
      "TOP MOVING STRIKES · 5m ΔOI",
    );
    expect(screen.getByTestId("top-moving-strikes")).toHaveTextContent("CE Δ5m");
    expect(screen.getByTestId("top-moving-strikes")).toHaveTextContent("PE Δ5m");

    const ids = Array.from(
      document.querySelectorAll("[data-testid^='top-moving-strike-']"),
    )
      .map((el) => el.getAttribute("data-testid") ?? "")
      .filter((id) => /^top-moving-strike-\d+$/.test(id));
    expect(ids).toEqual([
      "top-moving-strike-25050",
      "top-moving-strike-25100",
      "top-moving-strike-25000",
      "top-moving-strike-24950",
      "top-moving-strike-24850",
    ]);
    expect(screen.queryByTestId("top-moving-strike-24900")).not.toBeInTheDocument();
    expect(screen.queryByTestId("top-moving-strike-25200")).not.toBeInTheDocument();

    // Signed values: 25050 CE −1.5M / PE +3.0M; 25100 CE −2.5M / PE +100K.
    expect(screen.getByTestId("top-moving-strike-25050-ce")).toHaveTextContent("−1.5M");
    expect(screen.getByTestId("top-moving-strike-25050-pe")).toHaveTextContent("+3.0M");
    expect(screen.getByTestId("top-moving-strike-25100-ce")).toHaveTextContent("−2.5M");

    // Bars scale to the panel max (3.0M): 25050 PE is full width, CE half.
    expect(
      screen.getByTestId("top-moving-strike-25050-pe-bar").style.width,
    ).toBe("100%");
    expect(
      screen.getByTestId("top-moving-strike-25050-ce-bar").style.width,
    ).toBe("50%");
    expect(
      screen.getByTestId("top-moving-strike-25050-pe-bar").style.backgroundColor,
    ).toContain("47, 163, 107");

    // Compact height bound: the panel caps at 128px with 6px bars so all
    // five rows fit above the heatmap slot in the fixed-height side column.
    expect(screen.getByTestId("top-moving-strikes").className).toContain("max-h-[128px]");
    expect(screen.getByTestId("top-moving-strikes").className).toContain("overflow-hidden");
    expect(screen.getByTestId("top-moving-strike-25050-pe-bar").style.height).toBe("6px");
  });

  test("with under 5m of tape it diffs against the earliest row and labels the real window", () => {
    setTapeRows([
      row(4, { 25000: [BASE, BASE], 25050: [BASE, BASE] }),
      row(5, {
        25000: [BASE + 1_000_000, BASE],
        25050: [BASE, BASE - 2_000_000],
      }),
    ]);
    mount();

    expect(screen.getByTestId("top-moving-strikes-header")).toHaveTextContent("1m ΔOI");
    expect(screen.getByTestId("top-moving-strike-25050")).toBeInTheDocument();
    expect(screen.getByTestId("top-moving-strike-25050-pe")).toHaveTextContent("−2.0M");
    expect(screen.getByTestId("top-moving-strike-25000-ce")).toHaveTextContent("+1.0M");
  });

  test("renders nothing with fewer than two chain rows", () => {
    setTapeRows([row(5, { 25000: [BASE, BASE] })]);
    mount();
    expect(screen.queryByTestId("top-moving-strikes")).not.toBeInTheDocument();
    cleanup();

    setTapeRows([]);
    mount();
    expect(screen.queryByTestId("top-moving-strikes")).not.toBeInTheDocument();
  });

  test("renders nothing when rows carry no chain", () => {
    setTapeRows([
      { t: at(0), spot: 25_000 },
      { t: at(5), spot: 25_010 },
    ]);
    mount();
    expect(screen.queryByTestId("top-moving-strikes")).not.toBeInTheDocument();
  });
});
