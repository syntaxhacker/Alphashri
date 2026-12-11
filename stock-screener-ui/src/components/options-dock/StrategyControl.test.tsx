// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { UIProvider } from "@/ui";

const fetchUnderlying = vi.fn();
const fetchChain = vi.fn();
const fetchUnderlyings = vi.fn().mockResolvedValue([
  { symbol: "NIFTY", name: "Nifty 50", instrumentKey: "NSE_INDEX|Nifty 50", lotSize: 65, tickSize: 0.05 },
]);

vi.mock("../../api/optionsDock", async () => {
  const actual = await vi.importActual<typeof import("../../api/optionsDock")>("../../api/optionsDock");
  return {
    ...actual,
    fetchUnderlying: (...args: unknown[]) => fetchUnderlying(...args),
    fetchChain: (...args: unknown[]) => fetchChain(...args),
    fetchUnderlyings: (...args: unknown[]) => fetchUnderlyings(...args),
  };
});

// happy-dom has no 2D canvas: the real ECharts init throws from zrender.
const chartStub = {
  setOption: vi.fn(),
  resize: vi.fn(),
  dispose: vi.fn(),
  on: vi.fn(),
  off: vi.fn(),
};
vi.mock("../../utils/loadEcharts", () => ({
  loadEcharts: vi.fn(async () => ({ init: vi.fn(() => chartStub) })),
}));

import type { OptionDockChain, UnderlyingInfo } from "../../api/optionsDock";
import { OptionsDockPanel } from "./OptionsDockPanel";
import { __resetOptionsDock, open, optionsDockState, setStrategy } from "../../state/optionsDock";

function listing(overrides: Partial<UnderlyingInfo> = {}): UnderlyingInfo {
  return {
    symbol: "NIFTY",
    exchange: "NSE",
    fno: true,
    instrumentKey: "NSE_INDEX|Nifty 50",
    spot: 24031.5,
    expiries: [
      { date: "2026-03-26", weekly: true, dteDays: 2, lotSize: 65, tickSize: 0.05 },
      { date: "2026-04-02", weekly: true, dteDays: 9, lotSize: 65, tickSize: 0.05 },
    ],
    defaultExpiry: "2026-03-26",
    marketState: "open",
    ...overrides,
  };
}

function quote(ltp: number, iv: number | null = 13.8) {
  return {
    ltp,
    oi: 1_000_000,
    prevOi: 1_000_000,
    volume: 0,
    iv,
    delta: null,
    gamma: null,
    theta: null,
    vega: null,
    pop: null,
    bid: null,
    ask: null,
    instrumentKey: "",
  };
}

/** Seven strikes, so the four-leg structures (condor/butterfly) can hold. */
function chain(expiry: string, strikes = [23500, 23750, 23900, 24000, 24100, 24250, 24500]): OptionDockChain {
  return {
    expiry,
    spot: 24031.5,
    pcr: 1.11,
    atmIv: 13.8,
    spotChangePct: 0.42,
    asOf: "2026-03-24T14:52:00+05:30",
    rows: strikes.map((strike) => ({
      strike,
      ce: quote(Math.max(1, (24500 - strike) * 0.12)),
      pe: quote(Math.max(1, (strike - 23500) * 0.12)),
    })),
  };
}

function renderPanel() {
  return render(() => (
    <UIProvider>
      <OptionsDockPanel />
    </UIProvider>
  ));
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

async function pick(id: string) {
  await fireEvent.click(screen.getByTestId("options-strategy"));
  await waitFor(() => expect(screen.getByTestId(`options-strategy-${id}`)).toBeInTheDocument());
  await fireEvent.click(screen.getByTestId(`options-strategy-${id}`));
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  (window as any).__E2E_MOCK_MARKET_OPEN__ = false;
  __resetOptionsDock();
  fetchUnderlying.mockResolvedValue(listing());
  fetchChain.mockImplementation(async (_symbol: string, expiry: string) => chain(expiry));
});

afterEach(() => {
  cleanup();
  __resetOptionsDock();
  delete (window as any).__E2E_MOCK_MARKET_OPEN__;
});

describe("StrategyControl", () => {
  test("renders the three outlook groups with their presets", async () => {
    open("NIFTY");
    renderPanel();

    await waitFor(() => expect(screen.getByTestId("options-chain-table")).toBeInTheDocument());
    await fireEvent.click(screen.getByTestId("options-strategy"));

    for (const group of ["bullish", "bearish", "neutral"]) {
      expect(screen.getByTestId(`options-strategy-group-${group}`)).toBeInTheDocument();
    }
    expect(screen.getByTestId("options-strategy-long_call")).toBeInTheDocument();
    expect(screen.getByTestId("options-strategy-iron_condor")).toBeInTheDocument();
    expect(screen.getByTestId("options-strategy-none")).toHaveTextContent("No strategy");
    // Nothing selected yet.
    expect(screen.getByTestId("options-strategy")).toHaveTextContent("No strategy");
  });

  test("strategy is the compact, accent-railed action band — the chain band is unchanged", async () => {
    open("NIFTY");
    renderPanel();
    await waitFor(() => expect(screen.getByTestId("options-chain-table")).toBeInTheDocument());

    // Compact + differentiated: 28px solid header, raised surface, primary rail.
    const header = screen.getByTestId("dock-section-strategy");
    expect(header.className).toContain("h-7");
    expect(header.className).not.toContain("h-10");
    expect(header.className).toContain("bg-fin-surface-alt");
    expect(header.className).not.toContain("bg-fin-surface-alt/40");
    expect(header).toHaveTextContent("STRATEGY");
    expect(header).toHaveTextContent("preset");

    const section = screen.getByTestId("options-strategy-row");
    expect(section.className).toContain("border-l-2");
    expect(section.className).toContain("border-l-fin-primary");
    expect(section.className).toContain("bg-fin-surface-alt");

    // The chain keeps the full 40px translucent band: visually quieter data.
    const chainHeader = screen.getByTestId("dock-section-chain");
    expect(chainHeader.className).toContain("h-10");
    expect(chainHeader.className).toContain("bg-fin-surface-alt/40");

    // Full-width trigger at the xs control height, no inline 22px height.
    const trigger = screen.getByTestId("options-strategy");
    expect(trigger.className).toContain("h-6");
    expect(trigger.className).toContain("flex-1");
    expect(trigger.className).toContain("min-w-0");
    expect(trigger.style.height).toBe("");
    expect(trigger).toHaveAttribute("aria-haspopup", "listbox");
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(trigger).toHaveAttribute("aria-label", "No strategy, option strategy");
  });

  test("the description and preset name carry their full text as a title when truncated to one line", async () => {
    open("NIFTY");
    renderPanel();
    await waitFor(() => expect(screen.getByTestId("options-chain-table")).toBeInTheDocument());

    await pick("bull_call_spread");
    const description = screen.getByTestId("options-strategy-description");
    expect(description.className).toContain("truncate");
    expect(description.getAttribute("title")).toBe(description.textContent);
    expect(description.getAttribute("title")!.length).toBeGreaterThan(10);

    const nameSpan = screen.getByTestId("options-strategy").querySelector("span");
    expect(nameSpan?.className).toContain("truncate");
    expect(nameSpan?.textContent).toBe("Bull call spread");
    expect(nameSpan?.getAttribute("title")).toBe(nameSpan?.textContent);
  });

  test("selecting a bullish preset builds one or two legs and shows the risk badge", async () => {
    open("NIFTY");
    renderPanel();
    await waitFor(() => expect(screen.getByTestId("options-chain-table")).toBeInTheDocument());

    await pick("bull_call_spread");

    expect(optionsDockState.legs).toHaveLength(2);
    await waitFor(() => expect(screen.getByTestId("options-leg-chips")).toBeInTheDocument());
    expect(screen.getByTestId("options-leg-count")).toHaveTextContent("2/4");
    expect(screen.getByTestId("options-strategy")).toHaveTextContent("Bull call spread");
    expect(screen.getByTestId("options-strategy-description")).toHaveTextContent("sell the call");
    expect(screen.getByTestId("options-strategy-risk")).toHaveTextContent("defined risk");
  });

  test("a single-leg preset builds exactly one leg", async () => {
    open("NIFTY");
    renderPanel();
    await waitFor(() => expect(screen.getByTestId("options-chain-table")).toBeInTheDocument());

    await pick("long_call");

    expect(optionsDockState.legs).toHaveLength(1);
    expect(screen.getByTestId("options-leg-count")).toHaveTextContent("1/4");
  });

  test("a short preset carries the undefined-risk badge", async () => {
    open("NIFTY");
    renderPanel();
    await waitFor(() => expect(screen.getByTestId("options-chain-table")).toBeInTheDocument());

    await pick("short_put");

    expect(optionsDockState.legs).toHaveLength(1);
    expect(screen.getByTestId("options-strategy-risk")).toHaveTextContent("undefined risk");
  });

  test("switching to a neutral preset replaces the legs instead of appending", async () => {
    open("NIFTY");
    renderPanel();
    await waitFor(() => expect(screen.getByTestId("options-chain-table")).toBeInTheDocument());

    await pick("long_call");
    expect(optionsDockState.legs).toHaveLength(1);

    await pick("iron_condor");

    expect(optionsDockState.activePreset).toBe("iron_condor");
    expect(optionsDockState.legs).toHaveLength(4);
    expect(screen.getByTestId("options-leg-count")).toHaveTextContent("4/4");
    expect(screen.getByTestId("options-strategy")).toHaveTextContent("Iron condor");
  });

  test("a preset the chain cannot hold is disabled with a reason tooltip", async () => {
    // Three strikes: the condor needs two each side of spot.
    fetchChain.mockImplementation(async (_symbol: string, expiry: string) =>
      chain(expiry, [23900, 24000, 24100]),
    );
    open("NIFTY");
    renderPanel();
    await waitFor(() => expect(screen.getByTestId("options-chain-table")).toBeInTheDocument());

    await fireEvent.click(screen.getByTestId("options-strategy"));

    const condor = screen.getByTestId("options-strategy-iron_condor");
    expect(condor).toHaveAttribute("aria-disabled", "true");
    expect(condor).toHaveAttribute("title", "chain too narrow for this spread");
    // The reason is legible at a glance, not hover-only, and the text is not
    // dimmed below AA contrast by an opacity wash.
    expect(condor).toHaveTextContent("chain too narrow for this spread");
    expect(condor.className).not.toContain("opacity-60");
    // The simple preset still works on the same narrow chain.
    expect(screen.getByTestId("options-strategy-long_call")).not.toHaveAttribute("aria-disabled");
  });

  test("No strategy clears every leg", async () => {
    open("NIFTY");
    renderPanel();
    await waitFor(() => expect(screen.getByTestId("options-chain-table")).toBeInTheDocument());

    await pick("bull_call_spread");
    expect(optionsDockState.legs).toHaveLength(2);

    await fireEvent.click(screen.getByTestId("options-strategy"));
    await fireEvent.click(screen.getByTestId("options-strategy-none"));

    expect(optionsDockState.activePreset).toBeNull();
    expect(optionsDockState.legs).toEqual([]);
    await waitFor(() =>
      expect(screen.getByTestId("options-legs-empty")).toBeInTheDocument(),
    );
    expect(screen.getByTestId("options-strategy")).toHaveTextContent("No strategy");
  });

  test("changing expiry rebuilds the preset's legs on the new chain", async () => {
    open("NIFTY");
    renderPanel();
    await waitFor(() => expect(screen.getByTestId("options-chain-table")).toBeInTheDocument());

    await pick("iron_condor");
    expect(optionsDockState.legs.every((leg) => leg.expiry === "2026-03-26")).toBe(true);

    await fireEvent.change(screen.getByTestId("options-expiry-select"), {
      target: { value: "2026-04-02" },
    });

    await waitFor(() => expect(optionsDockState.chain?.expiry).toBe("2026-04-02"));
    await waitFor(() => expect(optionsDockState.legs).toHaveLength(4));
    expect(optionsDockState.legs.every((leg) => leg.expiry === "2026-04-02")).toBe(true);
    expect(screen.getByTestId("options-strategy")).toHaveTextContent("Iron condor");
  });

  test("an unbuildable preset keeps its selection and explains itself", async () => {
    open("NIFTY");
    renderPanel();
    await waitFor(() => expect(screen.getByTestId("options-chain-table")).toBeInTheDocument());

    // The next frame lists a single strike, so no spread preset can hold it.
    fetchChain.mockImplementation(async (_symbol: string, expiry: string) =>
      chain(expiry, [24000]),
    );
    setStrategy("bull_call_spread");
    await flush();
    expect(optionsDockState.legs).toHaveLength(2);

    await fireEvent.change(screen.getByTestId("options-expiry-select"), {
      target: { value: "2026-04-02" },
    });

    await waitFor(() =>
      expect(screen.getByTestId("options-strategy-unavailable")).toBeInTheDocument(),
    );
    expect(optionsDockState.presetUnavailable).toBe(true);
    expect(optionsDockState.legs).toEqual([]);
    expect(screen.getByTestId("options-strategy")).toHaveTextContent("Bull call spread");
  });

  test("Escape and an outside press both dismiss the list", async () => {
    open("NIFTY");
    renderPanel();
    await waitFor(() => expect(screen.getByTestId("options-chain-table")).toBeInTheDocument());

    await fireEvent.click(screen.getByTestId("options-strategy"));
    expect(screen.getByTestId("options-strategy-menu")).toBeInTheDocument();

    await fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(screen.queryByTestId("options-strategy-menu")).not.toBeInTheDocument());

    await fireEvent.click(screen.getByTestId("options-strategy"));
    expect(screen.getByTestId("options-strategy-menu")).toBeInTheDocument();

    await fireEvent.mouseDown(screen.getByTestId("options-dock-underlying-search"));
    await waitFor(() => expect(screen.queryByTestId("options-strategy-menu")).not.toBeInTheDocument());
    // Dismissing is not selecting: the legs are untouched.
    expect(optionsDockState.activePreset).toBeNull();
  });

  test("a press inside the list does not dismiss it before the click lands", async () => {
    open("NIFTY");
    renderPanel();
    await waitFor(() => expect(screen.getByTestId("options-chain-table")).toBeInTheDocument());

    await fireEvent.click(screen.getByTestId("options-strategy"));
    const option = screen.getByTestId("options-strategy-long_call");
    await fireEvent.mouseDown(option);
    expect(screen.getByTestId("options-strategy-menu")).toBeInTheDocument();

    await fireEvent.click(option);
    expect(optionsDockState.activePreset).toBe("long_call");
    await waitFor(() => expect(screen.queryByTestId("options-strategy-menu")).not.toBeInTheDocument());
  });

  test("the list is disabled entirely before a chain lands", async () => {
    // A listing without an F&O flag lands on the empty state — no chain to build from.
    fetchUnderlying.mockResolvedValue(listing({ fno: false, expiries: [], defaultExpiry: null }));
    open("NIFTY");
    renderPanel();
    await waitFor(() => expect(screen.getByTestId("options-dock-empty")).toBeInTheDocument());

    // The strategy row lives inside the ready branch, so it is not rendered at all.
    expect(screen.queryByTestId("options-strategy")).not.toBeInTheDocument();
  });

  test("the risk badge distinguishes an undefined-risk short", async () => {
    open("NIFTY");
    renderPanel();
    await waitFor(() => expect(screen.getByTestId("options-chain-table")).toBeInTheDocument());

    await pick("short_straddle");

    expect(screen.getByTestId("options-strategy-risk")).toHaveTextContent("undefined risk");
    expect(screen.getByTestId("options-strategy-description")).toBeInTheDocument();
  });

  test("aria-controls wires the trigger to the panel, focus lands on the selected option, and only it is tabbable", async () => {
    open("NIFTY");
    renderPanel();
    await waitFor(() => expect(screen.getByTestId("options-chain-table")).toBeInTheDocument());

    const trigger = screen.getByTestId("options-strategy");
    await fireEvent.click(trigger);
    const menu = screen.getByTestId("options-strategy-menu");
    expect(menu.id).toBeTruthy();
    expect(trigger).toHaveAttribute("aria-controls", menu.id);
    expect(trigger.getAttribute("aria-label")!.startsWith("No strategy")).toBe(true);

    const none = screen.getByTestId("options-strategy-none");
    await waitFor(() => expect(document.activeElement).toBe(none));
    const options = screen.getAllByRole("option");
    expect(options.filter((el) => (el as HTMLElement).tabIndex === 0)).toEqual([none]);

    await fireEvent.click(screen.getByTestId("options-strategy-bull_call_spread"));
    expect(trigger.getAttribute("aria-label")!.startsWith("Bull call spread")).toBe(true);

    await fireEvent.click(trigger);
    const selected = screen.getByTestId("options-strategy-bull_call_spread");
    await waitFor(() => expect(document.activeElement).toBe(selected));
    expect((selected as HTMLElement).tabIndex).toBe(0);
    // Re-query: the panel remounted on reopen, so the first `none` node is detached.
    expect((screen.getByTestId("options-strategy-none") as HTMLElement).tabIndex).toBe(-1);
  });

  test("ArrowDown on the trigger opens the list; arrows move focus with wrap, Home/End jump to the ends", async () => {
    open("NIFTY");
    renderPanel();
    await waitFor(() => expect(screen.getByTestId("options-chain-table")).toBeInTheDocument());

    const trigger = screen.getByTestId("options-strategy");
    trigger.focus();
    await fireEvent.keyDown(trigger, { key: "ArrowDown" });
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId("options-strategy-none")));

    await fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
    expect(document.activeElement).toBe(screen.getByTestId("options-strategy-long_call"));
    await fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
    expect(document.activeElement).toBe(screen.getByTestId("options-strategy-bull_call_spread"));
    await fireEvent.keyDown(document.activeElement!, { key: "ArrowUp" });
    expect(document.activeElement).toBe(screen.getByTestId("options-strategy-long_call"));
    await fireEvent.keyDown(document.activeElement!, { key: "End" });
    expect(document.activeElement).toBe(screen.getByTestId("options-strategy-long_straddle"));
    await fireEvent.keyDown(document.activeElement!, { key: "Home" });
    expect(document.activeElement).toBe(screen.getByTestId("options-strategy-none"));
    await fireEvent.keyDown(document.activeElement!, { key: "ArrowUp" });
    expect(document.activeElement).toBe(screen.getByTestId("options-strategy-long_straddle"));
    expect((document.activeElement as HTMLElement).tabIndex).toBe(0);
  });

  test("arrow navigation skips presets the chain cannot hold", async () => {
    fetchChain.mockImplementation(async (_symbol: string, expiry: string) =>
      chain(expiry, [23900, 24000, 24100]),
    );
    open("NIFTY");
    renderPanel();
    await waitFor(() => expect(screen.getByTestId("options-chain-table")).toBeInTheDocument());

    await fireEvent.click(screen.getByTestId("options-strategy"));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId("options-strategy-none")));
    expect(screen.getByTestId("options-strategy-iron_condor")).toHaveAttribute("aria-disabled", "true");

    await fireEvent.keyDown(document.activeElement!, { key: "End" });
    expect(document.activeElement).toBe(screen.getByTestId("options-strategy-long_straddle"));
    await fireEvent.keyDown(document.activeElement!, { key: "ArrowUp" });
    expect(document.activeElement).toBe(screen.getByTestId("options-strategy-iron_butterfly"));
    await fireEvent.keyDown(document.activeElement!, { key: "ArrowUp" });
    expect(document.activeElement).toBe(screen.getByTestId("options-strategy-short_strangle"));
  });

  test("typeahead jumps to the next option starting with the letter and cycles on repeat", async () => {
    open("NIFTY");
    renderPanel();
    await waitFor(() => expect(screen.getByTestId("options-chain-table")).toBeInTheDocument());

    await fireEvent.click(screen.getByTestId("options-strategy"));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId("options-strategy-none")));

    await fireEvent.keyDown(document.activeElement!, { key: "i" });
    expect(document.activeElement).toBe(screen.getByTestId("options-strategy-iron_condor"));
    await fireEvent.keyDown(document.activeElement!, { key: "i" });
    expect(document.activeElement).toBe(screen.getByTestId("options-strategy-iron_butterfly"));
    await fireEvent.keyDown(document.activeElement!, { key: "b" });
    expect(document.activeElement).toBe(screen.getByTestId("options-strategy-bull_call_spread"));
    await fireEvent.keyDown(document.activeElement!, { key: "s" });
    expect(document.activeElement).toBe(screen.getByTestId("options-strategy-short_put"));
  });

  test("Escape closes only the listbox, refocuses the trigger, and leaves the dock open", async () => {
    open("NIFTY");
    renderPanel();
    await waitFor(() => expect(screen.getByTestId("options-chain-table")).toBeInTheDocument());

    const trigger = screen.getByTestId("options-strategy");
    await fireEvent.click(trigger);
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId("options-strategy-none")));

    await fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    await waitFor(() => expect(screen.queryByTestId("options-strategy-menu")).not.toBeInTheDocument());
    expect(screen.getByTestId("options-chain-table")).toBeInTheDocument();
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(document.activeElement).toBe(trigger);
  });

  test("Enter and Space choose the focused option and refocus the trigger", async () => {
    open("NIFTY");
    renderPanel();
    await waitFor(() => expect(screen.getByTestId("options-chain-table")).toBeInTheDocument());

    const trigger = screen.getByTestId("options-strategy");
    await fireEvent.click(trigger);
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId("options-strategy-none")));
    await fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
    expect(document.activeElement).toBe(screen.getByTestId("options-strategy-long_call"));

    await fireEvent.keyDown(document.activeElement!, { key: "Enter" });
    await waitFor(() => expect(screen.queryByTestId("options-strategy-menu")).not.toBeInTheDocument());
    expect(optionsDockState.activePreset).toBe("long_call");
    expect(document.activeElement).toBe(trigger);

    await fireEvent.click(trigger);
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId("options-strategy-long_call")));
    await fireEvent.keyDown(document.activeElement!, { key: "ArrowDown" });
    expect(document.activeElement).toBe(screen.getByTestId("options-strategy-bull_call_spread"));
    await fireEvent.keyDown(document.activeElement!, { key: " " });
    await waitFor(() => expect(screen.queryByTestId("options-strategy-menu")).not.toBeInTheDocument());
    expect(optionsDockState.activePreset).toBe("bull_call_spread");
    expect(document.activeElement).toBe(trigger);
  });

  test("the risk badge text uses theme tokens, not the Badge's dark literal", async () => {
    open("NIFTY");
    renderPanel();
    await waitFor(() => expect(screen.getByTestId("options-chain-table")).toBeInTheDocument());

    await pick("bull_call_spread");
    const defined = screen.getByTestId("options-strategy-risk");
    expect(defined).toHaveTextContent("defined risk");
    expect(defined.style.color).toBe("var(--color-fin-positive)");
    expect(defined.style.borderColor).toBe("var(--color-fin-positive)");
    expect(defined.style.color).not.toMatch(/^#/);

    await pick("short_put");
    const undefinedRisk = screen.getByTestId("options-strategy-risk");
    expect(undefinedRisk.style.color).toBe("var(--color-fin-warning)");
    expect(undefinedRisk.style.borderColor).toBe("var(--color-fin-warning)");
  });
});
