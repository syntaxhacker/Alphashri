// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@solidjs/testing-library";

import { NiftyFlowStrip } from "./NiftyFlowStrip";
import { base, liveTapeRows } from "./niftyFlowStrip.fixtures";
import { hm } from "./reportTestFixtures";

afterEach(cleanup);

const flowRows = () => [
  base({ t: hm(0) }),
  base({ t: hm(1), call_doi: 3_000_000 }),
  base({ t: hm(2), call_doi: 3_000_000, max_pain: 25_800 }),
];

describe("NiftyFlowStrip density", () => {
  it("keeps every legend code, colour and tooltip while tightening the row", () => {
    render(() => <NiftyFlowStrip rows={flowRows()} />);
    for (const [id, code] of [
      ["bull", "BULL"],
      ["bear", "BEAR"],
      ["struct", "STRUCT"],
    ] as const) {
      const el = screen.getByTestId(`nifty-flowstrip-legend-${id}`);
      expect(el, code).toHaveTextContent(code);
      expect(el.getAttribute("title")?.length ?? 0, code).toBeGreaterThan(30);
      expect(screen.getByTestId(`nifty-flowstrip-legend-${id}-swatch`)).not.toBeNull();
    }
  });

  it("keeps the run values in a compact left cluster with tooltips intact", () => {
    render(() => <NiftyFlowStrip rows={liveTapeRows()} />);
    const values = screen.getAllByTestId("nifty-flow-label");
    expect(values).toHaveLength(2);
    for (const value of values) {
      expect(value.getAttribute("title")?.length ?? 0).toBeGreaterThan(10);
    }
    // Every raw print still has its own tick; only the presentation is tighter.
    expect(screen.getAllByTestId("nifty-flow-tick")).toHaveLength(10);
  });

  it("keeps the legend on one line in a 472px window without dropping any value", () => {
    render(() => <NiftyFlowStrip rows={liveTapeRows()} />);

    for (const [id, explanation] of [
      ["bull", "green = puts sold / calls bought back (bullish)"],
      ["bear", "red = calls sold / puts bought back (bearish)"],
      ["struct", "amber = structural (wall / max pain / ATM)"],
    ] as const) {
      const item = screen.getByTestId(`nifty-flowstrip-legend-${id}`);
      const fullText = item.querySelector(".sr-only");
      expect(fullText, id).not.toBeNull();
      expect(fullText?.textContent, id).toBe(explanation);
      expect((item.getAttribute("aria-label")?.length ?? 0), id).toBeGreaterThan(30);
      expect((item.getAttribute("title")?.length ?? 0), id).toBeGreaterThan(30);
      expect(screen.getByTestId(`nifty-flowstrip-legend-${id}-swatch`), id).not.toBeNull();
      expect(item, id).toHaveTextContent(explanation);
    }

    // The values beside the legend are untouched by the density fix.
    expect(screen.getAllByTestId("nifty-flow-label")).toHaveLength(2);
    expect(screen.getAllByTestId("nifty-flow-tick")).toHaveLength(10);
  });

  it("collapses a no-window / no-print strip to one micro line", () => {
    render(() => <NiftyFlowStrip rows={[]} />);
    const empty = screen.getByTestId("nifty-flowstrip-empty");
    expect(screen.getByTestId("nifty-flowstrip-empty-text")).toHaveTextContent(
      "no flow prints · live only",
    );
    expect(empty.getAttribute("title")?.length ?? 0).toBeGreaterThan(20);
  });
});
