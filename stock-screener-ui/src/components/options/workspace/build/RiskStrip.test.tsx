// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { createDefaultOptionsWorkspaceState, type OptionLeg } from "@/types/optionsWorkspace";
import { createOptionsWorkspace } from "@/state/optionsWorkspace";
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, screen } from "@solidjs/testing-library";
import { renderWithProviders } from "@/test-utils/renderWithProviders";
import { RiskStrip } from "./RiskStrip";
import type { LegGreeks } from "./payoffModel";

const EXP_A = "2026-12-24";

const leg = (
  id: string,
  side: "buy" | "sell",
  right: "C" | "P",
  strike: number,
  entryPrice: number,
): OptionLeg => ({
  id,
  symbol: "NIFTY",
  expiry: EXP_A,
  strike,
  right,
  side,
  qty: 1,
  multiplier: 100,
  entryPrice,
});

const bearPut = [leg("p1", "buy", "P", 110, 6), leg("p2", "sell", "P", 100, 3)];
const creditPut = [leg("c1", "sell", "P", 110, 6), leg("c2", "buy", "P", 100, 3)];
const condor = [
  leg("i1", "sell", "P", 90, 3),
  leg("i2", "buy", "P", 80, 1),
  leg("i3", "sell", "C", 110, 4),
  leg("i4", "buy", "C", 120, 1),
];

function renderStrip(
  legs: OptionLeg[] = bearPut,
  greeksByLeg?: (leg: OptionLeg) => LegGreeks | null | undefined,
) {
  const state = createDefaultOptionsWorkspaceState();
  state.strategy.legs = legs;
  const store = createOptionsWorkspace({ initialState: state, urlEncoded: null, persist: false });
  renderWithProviders(() => (
    <RiskStrip store={store} spot={105} iv={0.15} asOf="2026-11-27" greeksByLeg={greeksByLeg} />
  ));
  return store;
}

afterEach(cleanup);

const value = (id: string) => screen.getByTestId(`${id}-value`).textContent;

describe("RiskStrip", () => {
  it("shows POP, bounded P/L, breakevens and labelled greeks in one strip", () => {
    renderStrip();
    expect(value("risk-pop")).toMatch(/^\d+\.\d%$/);
    expect(value("risk-max-profit")).toBe("+₹700");
    expect(value("risk-max-loss")).toBe("−₹300");
    expect(value("risk-breakevens")).toBe("₹107");
    for (const greek of ["risk-delta", "risk-gamma", "risk-theta", "risk-vega"]) {
      expect(value(greek)).toBe("—");
    }
    expect(screen.getByTestId("risk-disclosure").textContent).toContain("flat vol · r=0");
    expect(screen.getByTestId("risk-strip").className).toContain("border");
    expect(screen.getByTestId("risk-cells").className).toContain("flex-wrap");
  });

  it("credit spread reports credit as max profit and the defined loss", () => {
    renderStrip(creditPut);
    expect(value("risk-max-profit")).toBe("+₹300");
    expect(value("risk-max-loss")).toBe("−₹700");
    expect(value("risk-breakevens")).toBe("₹107");
  });

  it("iron condor reports both breakevens and symmetric bounds", () => {
    renderStrip(condor);
    expect(value("risk-max-profit")).toBe("+₹500");
    expect(value("risk-max-loss")).toBe("−₹500");
    expect(value("risk-breakevens")).toBe("₹85 · ₹115");
  });

  it("prints ∞ on an unbounded tail instead of a clipped chart value", () => {
    renderStrip([leg("l", "buy", "C", 100, 5)]);
    expect(value("risk-max-profit")).toBe("+∞");
    expect(value("risk-max-loss")).toBe("−₹500");
  });

  it("no legs renders — everywhere, never a free zero", () => {
    renderStrip([]);
    for (const id of [
      "risk-pop",
      "risk-max-profit",
      "risk-max-loss",
      "risk-breakevens",
      "risk-delta",
      "risk-gamma",
      "risk-theta",
      "risk-vega",
    ]) {
      expect(value(id)).toBe("—");
    }
  });

  it("unavailable Greeks stay — and a missing component nulls only that cell", () => {
    renderStrip(bearPut, (l) =>
      l.id === "p1"
        ? { delta: 0.4, gamma: 0.02, theta: -1, vega: 2 }
        : { delta: -0.3, gamma: -0.01, vega: 1 },
    );
    expect(value("risk-delta")).toBe("+70.00");
    expect(value("risk-gamma")).toBe("+3.0000");
    expect(value("risk-theta")).toBe("—");
    expect(value("risk-vega")).toBe("+100.00");
  });

  it("follows store what-if changes without owning a control", () => {
    const store = renderStrip();
    const before = value("risk-pop");
    store.setWhatIf({ dteDays: 3, ivPct: 4 });
    expect(value("risk-pop")).not.toBe(before);
    expect(value("risk-pop")).toMatch(/^\d+\.\d%$/);
  });

  it("flags a missing entry price rather than claiming exact bounds", () => {
    renderStrip([{ ...leg("p1", "buy", "P", 110, 6), entryPrice: undefined }]);
    expect(screen.getByTestId("risk-entry-warning")).toHaveTextContent("entry price missing");
  });
});
