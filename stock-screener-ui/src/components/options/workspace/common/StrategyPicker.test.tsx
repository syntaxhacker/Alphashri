// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { createSignal } from "solid-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, screen, waitFor } from "@solidjs/testing-library";
import { renderWithProviders } from "@/test-utils/renderWithProviders";
import { OPTIONS_MUTED } from "@/ui/palette";
import type { ChainRow } from "@/utils/optionsStrategies";
import { StrategyPicker, type StrategyPickerStore } from "./StrategyPicker";

afterEach(cleanup);

const EXPIRY = "2026-11-27";

function chain(): ChainRow[] {
  const rows: ChainRow[] = [];
  for (let strike = 24400; strike <= 25200; strike += 50) {
    rows.push({
      strike,
      ce: { ltp: Math.max(10, 300 - (strike - 24800) / 4), oi: 1000, iv: 15 },
      pe: { ltp: Math.max(10, 300 + (strike - 24800) / 4), oi: 1000, iv: 16 },
    });
  }
  return rows;
}

function renderPicker(store: StrategyPickerStore) {
  return renderWithProviders(() => (
    <StrategyPicker
      store={store}
      symbol="NIFTY"
      expiry={EXPIRY}
      spot={24800}
      rows={chain()}
      lotSize={75}
      data-testid="picker"
    />
  ));
}

describe("StrategyPicker", () => {
  it("applies a searched preset as canonical legs with name, side, qty and multiplier", () => {
    const store: StrategyPickerStore = { applyPreset: vi.fn() };
    renderPicker(store);

    fireEvent.click(screen.getByTestId("strategy-long_call"));

    expect(store.applyPreset).toHaveBeenCalledTimes(1);
    const input = vi.mocked(store.applyPreset).mock.calls[0][0];
    expect(input.name).toBe("Long call");
    expect(input.legs).toHaveLength(1);
    expect(input.legs[0]).toMatchObject({
      symbol: "NIFTY",
      expiry: EXPIRY,
      strike: 24800,
      right: "C",
      side: "buy",
      qty: 1,
      multiplier: 75,
    });
    expect(typeof input.legs[0].entryPrice).toBe("number");
  });

  it("builds a four-leg condor out of the chain when the preset is selected", () => {
    const store: StrategyPickerStore = { applyPreset: vi.fn() };
    renderPicker(store);

    fireEvent.click(screen.getByTestId("strategy-iron_condor"));

    const input = vi.mocked(store.applyPreset).mock.calls[0][0];
    expect(input.name).toBe("Iron condor");
    expect(input.legs).toHaveLength(4);
    expect(input.legs.filter((leg) => leg.right === "C")).toHaveLength(2);
    expect(input.legs.filter((leg) => leg.right === "P")).toHaveLength(2);
    expect(input.legs.filter((leg) => leg.side === "sell")).toHaveLength(2);
    expect(input.legs.filter((leg) => leg.side === "buy")).toHaveLength(2);
  });

  it("carries premium templates that are not duplicates of the dock presets", () => {
    const store: StrategyPickerStore = { applyPreset: vi.fn() };
    renderPicker(store);

    expect(screen.getByTestId("strategy-long-strangle")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("strategy-long-strangle"));

    const input = vi.mocked(store.applyPreset).mock.calls[0][0];
    expect(input.name).toBe("Long strangle");
    expect(input.legs).toHaveLength(2);
    // Templates carry `entry: 0`; the applied legs must be priced from the
    // listed chain or MAX LOSS / BREAKEVEN render as ₹0 / +∞.
    expect(input.legs.every((leg) => typeof leg.entryPrice === "number" && leg.entryPrice > 0)).toBe(true);
  });

  it("groups credit spreads under Spreads and synthetic futures under Synthetic futures", () => {
    renderPicker({ applyPreset: vi.fn() });

    const spreads = screen.getByTestId("strategy-tier-spread");
    const synthetic = screen.getByTestId("strategy-tier-synthetic");
    const single = screen.getByTestId("strategy-tier-single");

    expect(spreads).toHaveTextContent("Spreads");
    expect(synthetic).toHaveTextContent("Synthetic futures");

    for (const id of ["bull_put_credit_spread", "bear_call_credit_spread"]) {
      expect(spreads.contains(screen.getByTestId(`strategy-${id}`))).toBe(true);
      expect(single.contains(screen.getByTestId(`strategy-${id}`))).toBe(false);
    }
    for (const id of ["long_synthetic_future", "short_synthetic_future"]) {
      expect(synthetic.contains(screen.getByTestId(`strategy-${id}`))).toBe(true);
      expect(single.contains(screen.getByTestId(`strategy-${id}`))).toBe(false);
    }
    // Synthetic futures sit between Spreads and Volatility in tier order.
    expect(
      spreads.compareDocumentPosition(synthetic) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    const volatility = screen.getByTestId("strategy-tier-volatility");
    expect(
      synthetic.compareDocumentPosition(volatility) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("does not duplicate credit spreads as premium templates", () => {
    renderPicker({ applyPreset: vi.fn() });

    expect(screen.queryByTestId("strategy-bull-put-spread")).not.toBeInTheDocument();
    expect(screen.queryByTestId("strategy-bear-call-spread")).not.toBeInTheDocument();
    for (const id of ["bull_put_credit_spread", "bear_call_credit_spread"]) {
      expect(document.querySelectorAll(`[data-testid="strategy-${id}"]`)).toHaveLength(1);
    }
    expect(screen.getByTestId("strategy-long-strangle")).toBeInTheDocument();
  });

  it("filters the compact list by name and shows an empty state without results", () => {
    const store: StrategyPickerStore = { applyPreset: vi.fn() };
    renderPicker(store);
    const search = screen.getByTestId("strategy-search");

    fireEvent.input(search, { target: { value: "condor" } });
    expect(screen.getByTestId("strategy-iron_condor")).toBeInTheDocument();
    expect(screen.queryByTestId("strategy-long_call")).not.toBeInTheDocument();

    fireEvent.input(search, { target: { value: "zzz-nothing" } });
    expect(screen.getByTestId("strategy-empty")).toHaveTextContent("No matches");
  });

  it("offers Clear search in the no-matches state and restores the catalogue", () => {
    renderPicker({ applyPreset: vi.fn() });
    const search = screen.getByTestId("strategy-search");

    fireEvent.input(search, { target: { value: "zzz-nothing" } });
    expect(screen.getByTestId("strategy-empty")).toHaveTextContent("No matches");

    const action = screen.getByTestId("workspace-state-action");
    expect(action).toHaveTextContent("Clear search");
    fireEvent.click(action);

    expect(screen.queryByTestId("strategy-empty")).not.toBeInTheDocument();
    expect(screen.getByTestId("strategy-search")).toHaveValue("");
    expect(screen.getByTestId("strategy-long_call")).toBeInTheDocument();
  });

  it("tier sections collapse and keyboard-reachable apply buttons carry native semantics", () => {
    const store: StrategyPickerStore = { applyPreset: vi.fn() };
    renderPicker(store);

    const toggle = screen.getByTestId("strategy-tier-toggle-single");
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByTestId("strategy-long_call")).not.toBeInTheDocument();
    fireEvent.click(toggle);
    expect(screen.getByTestId("strategy-long_call")).toBeInTheDocument();

    expect(screen.getByRole("button", { name: /Apply Long call/ }).tagName).toBe("BUTTON");
    expect(screen.getByTestId("strategy-search")).toHaveAttribute("aria-label", "Search strategies");
  });

  it("names each strategy button with its visible name and strike summary", () => {
    renderPicker({ applyPreset: vi.fn() });

    const row = screen.getByTestId("strategy-iron_condor");
    const name = screen.getByTestId("strategy-name-iron_condor").textContent ?? "";
    const summary = screen.getByTestId("strategy-summary-iron_condor").textContent ?? "";
    const label = row.getAttribute("aria-label") ?? "";

    // The old name was only "Apply Iron condor": it omitted the visible strike
    // summary, a real axe label-content-name-mismatch violation.
    expect(label).toContain(name);
    expect(label).toContain(summary);
    expect(label).toContain("Apply");
  });

  it("stays a one-column sheet with no nested buttons", () => {
    renderPicker({ applyPreset: vi.fn() });

    const root = screen.getByTestId("picker");
    expect(root.className).toContain("flex-col");
    expect(root.className).not.toContain("grid-cols");
    expect(document.querySelectorAll("button button")).toHaveLength(0);
  });

  it("renders full catalogue names with no ellipsis or nowrap", () => {
    renderPicker({ applyPreset: vi.fn() });

    const clippedNames = [
      ["bull_call_spread", "Bull call spread"],
      ["bear_put_spread", "Bear put spread"],
      ["bull_put_credit_spread", "Bull put credit spread"],
      ["bear_call_credit_spread", "Bear call credit spread"],
    ] as const;

    for (const [id, name] of clippedNames) {
      const label = screen.getByTestId(`strategy-name-${id}`);
      expect(label.textContent).toBe(name);
      expect(label.className).not.toContain("truncate");
      expect(label).not.toHaveStyle("text-overflow: ellipsis");
      expect(label).not.toHaveStyle("white-space: nowrap");
    }
  });

  it("stacks the name above a right-aligned strike summary in one dense button", () => {
    renderPicker({ applyPreset: vi.fn() });

    const row = screen.getByTestId("strategy-iron_condor");
    expect(row.tagName).toBe("BUTTON");
    expect(row.className).toContain("flex-col");

    const lines = Array.from(row.children);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toBe(screen.getByTestId("strategy-name-iron_condor"));
    expect(lines[1]).toBe(screen.getByTestId("strategy-summary-iron_condor"));
    expect(lines[0].tagName).toBe("SPAN");
    expect(lines[1].tagName).toBe("SPAN");
    expect(lines[0]).toHaveTextContent("Iron condor");
    expect(lines[1].textContent).toContain("+1C");
    expect(lines[1].className).toContain("text-right");
    expect(lines[1].className).not.toContain("shrink-0");
  });

  it("hides strike summaries entirely when no chain strikes are available", () => {
    renderWithProviders(() => (
      <StrategyPicker
        store={{ applyPreset: vi.fn() }}
        symbol="NIFTY"
        expiry={EXPIRY}
        spot={24800}
        rows={[]}
        lotSize={75}
        data-testid="picker"
      />
    ));

    // Name only: no dash spec lines while the chain is absent.
    expect(screen.queryByTestId("strategy-summary-iron_condor")).not.toBeInTheDocument();
    expect(screen.queryByTestId("strategy-summary-long-strangle")).not.toBeInTheDocument();
    expect(screen.getByTestId("strategy-name-iron_condor")).toHaveTextContent("Iron condor");
    expect(screen.getByTestId("strategy-iron_condor")).toHaveAttribute("aria-label", "Apply Iron condor");
  });

  it("resets the picker scroll to the top when the underlying changes", async () => {
    let setSymbol!: (value: string) => void;
    renderWithProviders(() => {
      const [symbol, setSym] = createSignal("NIFTY");
      setSymbol = setSym;
      return (
        <StrategyPicker
          store={{ applyPreset: vi.fn() }}
          symbol={symbol()}
          expiry={EXPIRY}
          spot={24800}
          rows={chain()}
          lotSize={75}
          data-testid="picker"
        />
      );
    });

    const scroller = screen.getByTestId("strategy-list-scroll");
    // Scroll tail padding: the last template row never slices flush at the
    // panel bottom edge.
    expect(scroller.className).toContain("pb-2");
    // Bottom fade: a row straddling the viewport fades instead of slicing.
    expect(scroller.getAttribute("style")).toContain(
      "mask-image: linear-gradient(to bottom, black calc(100% - 24px), transparent)",
    );
    scroller.scrollTop = 240;
    setSymbol("BANKNIFTY");

    await waitFor(() => expect(scroller.scrollTop).toBe(0));
  });

  it("lets long strike summaries wrap rather than force horizontal overflow", () => {
    renderPicker({ applyPreset: vi.fn() });

    const summary = screen.getByTestId("strategy-summary-iron_condor");
    expect(summary.className).toContain("break-words");
    expect(summary.style.color).toBe(OPTIONS_MUTED);
    expect(summary).not.toHaveStyle("text-overflow: ellipsis");
    expect(summary).not.toHaveStyle("white-space: nowrap");
  });
});
