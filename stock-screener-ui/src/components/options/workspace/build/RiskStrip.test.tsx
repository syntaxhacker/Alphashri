// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { createDefaultOptionsWorkspaceState, type OptionLeg } from "@/types/optionsWorkspace";
import { createOptionsWorkspace } from "@/state/optionsWorkspace";
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, screen } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { renderWithProviders } from "@/test-utils/renderWithProviders";
import { RiskStrip } from "./RiskStrip";
import * as palette from "@/ui/palette";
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
  variant?: "strip" | "grid",
  hideHeroStats?: boolean,
) {
  const state = createDefaultOptionsWorkspaceState();
  state.strategy.legs = legs;
  const store = createOptionsWorkspace({ initialState: state, urlEncoded: null, persist: false });
  renderWithProviders(() => (
    <RiskStrip
      store={store}
      spot={105}
      iv={0.15}
      asOf="2026-11-27"
      greeksByLeg={greeksByLeg}
      variant={variant}
      hideHeroStats={hideHeroStats}
    />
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
    // Null greeks are omitted entirely, never a dash cell.
    for (const greek of ["risk-delta", "risk-gamma", "risk-theta", "risk-vega"]) {
      expect(screen.queryByTestId(greek)).toBeNull();
    }
    expect(screen.getByTestId("risk-cells").children).toHaveLength(4);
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
    cleanup();
    renderStrip([leg("s", "sell", "C", 100, 5)]);
    expect(value("risk-max-profit")).toBe("+₹500");
    expect(value("risk-max-loss")).toBe("−∞");
  });

  it("no legs renders nothing — no dash cells and no strip", () => {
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
      expect(screen.queryByTestId(id)).toBeNull();
    }
    expect(screen.queryByTestId("risk-strip")).toBeNull();
    expect(screen.queryByTestId("risk-cells")).toBeNull();
  });

  it("a missing Greek component omits only that cell", () => {
    renderStrip(bearPut, (l) =>
      l.id === "p1"
        ? { delta: 0.4, gamma: 0.02, theta: -1, vega: 2 }
        : { delta: -0.3, gamma: -0.01, vega: 1 },
    );
    expect(value("risk-delta")).toBe("+70.00");
    expect(value("risk-gamma")).toBe("+3.0000");
    expect(screen.queryByTestId("risk-theta")).toBeNull();
    expect(value("risk-vega")).toBe("+100.00");
  });

  it("follows store what-if changes without owning a control", () => {
    const store = renderStrip();
    const before = value("risk-pop");
    store.setWhatIf({ dteDays: 3, ivPct: 4 });
    expect(value("risk-pop")).not.toBe(before);
    expect(value("risk-pop")).toMatch(/^\d+\.\d%$/);
  });

  it("grid variant renders the present values in a hairline grid (2 cols below 640px, 4 at/above)", () => {
    renderStrip(bearPut, undefined, "grid");
    const cells = screen.getByTestId("risk-cells");
    expect(cells.className.split(/\s+/)).toContain("grid");
    expect(cells.className).toContain("grid-cols-2");
    expect(cells.className).toContain("min-[640px]:grid-cols-4");
    // No gap-track hairlines: cells carry their own borders on a surface track.
    expect(cells.className).not.toContain("gap-px");
    expect(screen.getByTestId("risk-pop").className.split(/\s+/)).toContain("border-r");
    expect(screen.getByTestId("risk-pop").className.split(/\s+/)).toContain("border-b");
    // Null greek cells are omitted; the grid reflows around the four present.
    expect(cells.children).toHaveLength(4);
    // Same computed values and testids as the strip fixture above.
    expect(value("risk-pop")).toMatch(/^\d+\.\d%$/);
    expect(value("risk-max-profit")).toBe("+₹700");
    expect(value("risk-max-loss")).toBe("−₹300");
    expect(value("risk-breakevens")).toBe("₹107");
    for (const greek of ["risk-delta", "risk-gamma", "risk-theta", "risk-vega"]) {
      expect(screen.queryByTestId(greek)).toBeNull();
    }
    // Grid presentation: padded cells, title-sized values, label-sized breakeven.
    const popCell = screen.getByTestId("risk-pop");
    expect(popCell.className).toContain("px-3");
    expect(popCell.className).toContain("py-2");
    expect(screen.getByTestId("risk-pop-value").className).toContain("text-ui-title");
    expect(screen.getByTestId("risk-breakevens-value").className).toContain("text-ui-label");
    expect(popCell.querySelector("span")?.className).toContain("text-ui-micro");
    // Labels wrap instead of truncating, so the full label renders at 390px.
    expect(popCell.querySelector("span")?.className).not.toContain("truncate");
    expect(popCell.querySelector("span")?.className).toContain("break-words");
    expect(popCell.querySelector("span")?.className).toContain("leading-tight");
    // The footer sits inside a card, so the grid root carries no outer border.
    expect(screen.getByTestId("risk-strip").className).not.toContain("border");
    // n3: a full 4-cell row never spans — no inline grid-column, no col-span.
    for (const id of ["risk-pop", "risk-max-profit", "risk-max-loss", "risk-breakevens"]) {
      expect(screen.getByTestId(id).getAttribute("style") ?? "", id).not.toContain("grid-column");
      expect(screen.getByTestId(id).className.split(/\s+/), id).not.toContain("col-span-full");
    }
  });

  it("grid labels never truncate at 390px: every label wraps on the 2-column layout", () => {
    renderStrip(bearPut, undefined, "grid");
    const cells = screen.getByTestId("risk-cells");
    expect(cells.className.split(/\s+/)).toContain("grid");
    expect(cells.className).toContain("grid-cols-2");
    expect(cells.className).toContain("min-[640px]:grid-cols-4");
    for (const id of ["risk-pop", "risk-max-profit", "risk-max-loss", "risk-breakevens"]) {
      const label = screen.getByTestId(id).querySelector("span");
      expect(label?.className).not.toContain("truncate");
      expect(label?.className).toContain("break-words");
      expect(label?.className).toContain("leading-tight");
      expect(label?.className).toContain("text-ui-micro");
    }
  });

  it("strip variant stays the default flex band with its border", () => {
    renderStrip();
    expect(screen.getByTestId("risk-cells").className).toContain("flex-wrap");
    expect(screen.getByTestId("risk-cells").className).not.toContain("grid-cols-4");
    expect(screen.getByTestId("risk-cells").className).not.toContain("grid-cols-2");
    // The standalone strip keeps its own truncating label path (unchanged by D3).
    expect(screen.getByTestId("risk-pop").querySelector("span")?.className).toContain("truncate");
    expect(screen.getByTestId("risk-strip").className).toContain("border");
    expect(screen.getByTestId("risk-pop-value").className).not.toContain("text-ui-title");
    // n3 span mechanism is grid-only: strip cells never carry it.
    expect(screen.getByTestId("risk-pop").className.split(/\s+/)).not.toContain("col-span-full");
    expect(screen.getByTestId("risk-pop").getAttribute("style") ?? "").not.toContain("grid-column");
  });

  it("long money values truncate in-cell with the full value as the cell title", () => {
    renderStrip([{ ...leg("big", "buy", "P", 110, 167.74), qty: 10 }], undefined, "grid");
    expect(value("risk-max-loss")).toBe("−₹167,740");
    const cell = screen.getByTestId("risk-max-loss");
    expect(cell.className).toContain("min-w-0");
    expect(cell).toHaveAttribute("title", "−₹167,740");
    expect(screen.getByTestId("risk-max-loss-value").className).toContain("truncate");
  });

  it("grid hideHeroStats omits POP/max cells but keeps breakeven, greeks and disclosure", () => {
    renderStrip(
      bearPut,
      (l) =>
        l.id === "p1"
          ? { delta: 0.4, gamma: 0.02, theta: -1, vega: 2 }
          : { delta: -0.3, gamma: -0.01, vega: 1 },
      "grid",
      true,
    );
    // Hero-carried stats are absent entirely, value nodes included.
    for (const id of ["risk-pop", "risk-max-profit", "risk-max-loss"]) {
      expect(screen.queryByTestId(id)).toBeNull();
      expect(screen.queryByTestId(`${id}-value`)).toBeNull();
    }
    expect(value("risk-breakevens")).toBe("₹107");
    expect(value("risk-delta")).toBe("+70.00");
    expect(value("risk-gamma")).toBe("+3.0000");
    expect(value("risk-vega")).toBe("+100.00");
    expect(screen.queryByTestId("risk-theta")).toBeNull();
    expect(screen.getByTestId("risk-cells").children).toHaveLength(4);
    expect(screen.getByTestId("risk-disclosure").textContent).toContain("flat vol · r=0");
  });

  it("hideHeroStats renders nothing when only the hero stats had values", () => {
    // Offsetting same-strike legs: payoff is identically zero, so there is no
    // breakeven and no greek — only the (hidden) POP/max cells had values.
    const flat = [leg("f1", "buy", "P", 110, 6), leg("f2", "sell", "P", 110, 6)];
    renderStrip(flat, undefined, "grid");
    expect(screen.getByTestId("risk-max-profit")).toBeInTheDocument();
    cleanup();
    renderStrip(flat, undefined, "grid", true);
    expect(screen.queryByTestId("risk-strip")).toBeNull();
    expect(screen.queryByTestId("risk-cells")).toBeNull();
    expect(screen.queryByTestId("risk-disclosure")).toBeNull();
  });

  it("hideHeroStats leaves the default grid and the strip variant unchanged", () => {
    renderStrip(bearPut, undefined, "grid", false);
    expect(value("risk-max-profit")).toBe("+₹700");
    expect(value("risk-max-loss")).toBe("−₹300");
    expect(value("risk-pop")).toMatch(/^\d+\.\d%$/);
    cleanup();

    renderStrip(bearPut, undefined, "strip", true);
    expect(value("risk-max-profit")).toBe("+₹700");
    expect(value("risk-max-loss")).toBe("−₹300");
    expect(value("risk-pop")).toMatch(/^\d+\.\d%$/);
    expect(screen.getByTestId("risk-strip").className).toContain("border");
    expect(screen.getByTestId("risk-cells").children).toHaveLength(4);
  });

  it("grid orphan row has no grey filler: container paints panel surface, cells carry hairlines", () => {
    // Deduped grid with every stat present: breakeven + Δ/Γ/Θ/Ν = 5 cells, so
    // the last row holds a lone Ν beside three empty tracks. Those tracks must
    // show the panel surface, never the border-toned filler a `gap-px` track
    // background paints — and there is no filler element at all.
    renderStrip(
      bearPut,
      (l) =>
        l.id === "p1"
          ? { delta: 0.4, gamma: 0.02, theta: -1, vega: 2 }
          : { delta: -0.3, gamma: -0.01, theta: -0.5, vega: 1 },
      "grid",
      true,
    );
    const cells = screen.getByTestId("risk-cells");
    expect(cells.children).toHaveLength(5);
    expect(screen.getByTestId("risk-vega")).toBeInTheDocument();
    expect(cells.getAttribute("style") ?? "").toContain(palette.OPTIONS_SURFACE);
    expect(cells.getAttribute("style") ?? "").not.toContain(palette.OPTIONS_BORDER);
    // Hairlines now live on the cells themselves (right + bottom edges).
    expect(screen.getByTestId("risk-vega").className.split(/\s+/)).toContain("border-r");
    expect(screen.getByTestId("risk-vega").className.split(/\s+/)).toContain("border-b");
    // n3 (final mechanism): display:grid track (2 cols <640px, 4 at/above) and
    // the orphan cell spans via INLINE grid-column (no utility generation
    // dependency — the class-only spans kept failing in pixels).
    expect(cells.className.split(/\s+/)).toContain("grid");
    expect(cells.className).toContain("grid-cols-2");
    expect(cells.className).toContain("min-[640px]:grid-cols-4");
    const vegaStyle = screen.getByTestId("risk-vega").getAttribute("style") ?? "";
    expect(vegaStyle).toContain("grid-column: 1 / -1");
    expect(screen.getByTestId("risk-vega").className.split(/\s+/)).toContain("col-span-full");
    expect(screen.getByTestId("risk-breakevens").getAttribute("style") ?? "").not.toContain("grid-column");
    // n2 pixel legibility: the spanned orphan paints the raised surface so the
    // full-width row reads as a full row at a glance (a left-aligned label on
    // the panel surface reads as a quarter-width orphan); siblings keep it.
    expect(vegaStyle).toContain(palette.OPTIONS_RAISED);
    const beStyle = screen.getByTestId("risk-breakevens").getAttribute("style") ?? "";
    expect(beStyle).toContain(palette.OPTIONS_SURFACE);
    expect(beStyle).not.toContain(palette.OPTIONS_RAISED);
  });

  it("inline orphan span follows late-arriving greeks: breakeven unspans, vega spans", () => {
    // Real-app sequence: legs/breakeven render first, greeks arrive with the
    // chain frame. The inline grid-column must move with the orphan — a style
    // frozen at mount is the n3 pixel defect (keyed remount on span flip).
    const state = createDefaultOptionsWorkspaceState();
    state.strategy.legs = bearPut;
    const store = createOptionsWorkspace({ initialState: state, urlEncoded: null, persist: false });
    const [greeksReady, setGreeksReady] = createSignal(false);
    renderWithProviders(() => (
      <RiskStrip
        store={store}
        spot={105}
        iv={0.15}
        asOf="2026-11-27"
        variant="grid"
        hideHeroStats
        greeksByLeg={(l) =>
          greeksReady()
            ? l.id === "p1"
              ? { delta: 0.4, gamma: 0.02, theta: -1, vega: 2 }
              : { delta: -0.3, gamma: -0.01, theta: -0.5, vega: 1 }
            : null
        }
      />
    ));
    // Mount: only breakeven rendered (count 1) — it spans via inline style.
    expect(screen.getByTestId("risk-cells").className.split(/\s+/)).toContain("grid");
    expect(screen.getByTestId("risk-breakevens").getAttribute("style") ?? "").toContain("grid-column: 1 / -1");
    // n2: the raised spanned surface follows the span, not the cell identity.
    expect(screen.getByTestId("risk-breakevens").getAttribute("style") ?? "").toContain(palette.OPTIONS_RAISED);
    expect(screen.queryByTestId("risk-vega")).toBeNull();

    setGreeksReady(true);

    // Count 5: breakeven's inline span is gone (remounted), vega spans the row.
    expect(screen.getByTestId("risk-cells").children).toHaveLength(5);
    expect(screen.getByTestId("risk-breakevens").getAttribute("style") ?? "").not.toContain("grid-column");
    expect(screen.getByTestId("risk-breakevens").getAttribute("style") ?? "").not.toContain(palette.OPTIONS_RAISED);
    expect(screen.getByTestId("risk-vega").getAttribute("style") ?? "").toContain("grid-column: 1 / -1");
    expect(screen.getByTestId("risk-vega").getAttribute("style") ?? "").toContain(palette.OPTIONS_RAISED);
    expect(screen.getByTestId("risk-vega").className.split(/\s+/)).toContain("col-span-full");
  });

  it("flags a missing entry price rather than claiming exact bounds", () => {
    renderStrip([{ ...leg("p1", "buy", "P", 110, 6), entryPrice: undefined }]);
    expect(screen.getByTestId("risk-entry-warning")).toHaveTextContent("entry price missing");
  });
});
