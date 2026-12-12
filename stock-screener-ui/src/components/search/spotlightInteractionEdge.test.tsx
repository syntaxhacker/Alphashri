// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { SpotlightPalette } from "./SpotlightPalette";
import { useSpotlightHotkey } from "./useSpotlightHotkey";
import type { SpotlightIndex, SpotlightItem } from "./spotlightTypes";

// Edge-case hunt against the REAL palette chain (real useSpotlightSearch,
// SpotlightInput, SpotlightResultList/Row and the real window hotkey): no
// mocks, so active/activedescendant assertions observe what a user gets.

function stockItem(symbol: string, title: string, keywords: string): SpotlightItem {
  return {
    id: `stock:NSE:${symbol}`,
    kind: "stock",
    title,
    symbol,
    exchange: "NSE",
    keywords,
  };
}

const RELIANCE = stockItem("RELIANCE", "Reliance Industries", "reliance reliance industries energy rel");
const INFY = stockItem("INFY", "Infosys", "infy infosys software it");
const TCS = stockItem(
  "TCS",
  "Tata Consultancy Services",
  "tcs tata consultancy services software it",
);
const SBIN = stockItem("SBIN", "State Bank of India", "sbin state bank of india banking");

const INDIA_INDEX: SpotlightIndex = {
  items: [RELIANCE, INFY, TCS, SBIN],
  builtAt: 1,
  universe: "india",
};

const AAPL: SpotlightItem = {
  id: "stock:NASDAQ:AAPL",
  kind: "stock",
  title: "Apple Inc",
  symbol: "AAPL",
  exchange: "NASDAQ",
  keywords: "aapl apple inc technology",
};
const MSFT: SpotlightItem = {
  id: "stock:NASDAQ:MSFT",
  kind: "stock",
  title: "Microsoft",
  symbol: "MSFT",
  exchange: "NASDAQ",
  keywords: "msft microsoft software",
};
const NVDA: SpotlightItem = {
  id: "stock:NASDAQ:NVDA",
  kind: "stock",
  title: "NVIDIA",
  symbol: "NVDA",
  exchange: "NASDAQ",
  keywords: "nvda nvidia chips",
};
const USA_INDEX: SpotlightIndex = { items: [AAPL, MSFT, NVDA], builtAt: 2, universe: "usa" };

// 8 stocks + 3 sectors = 11 flat items (per-group cap is 8, so one kind
// alone cannot reach PageDown range); flat order is stocks then sectors.
const BIG_STOCKS = [
  stockItem("AAA", "Alpha", "aaa alpha"),
  stockItem("BBB", "Bravo", "bbb bravo"),
  stockItem("CCC", "Charlie", "ccc charlie"),
  stockItem("DDD", "Delta", "ddd delta"),
  stockItem("EEE", "Echo", "eee echo"),
  stockItem("FFF", "Foxtrot", "fff foxtrot"),
  stockItem("GGG", "Golf", "ggg golf"),
  stockItem("HHH", "Hotel", "hhh hotel"),
];
const BIG_SECTORS: SpotlightItem[] = [
  { id: "sector:Banking", kind: "sector", title: "Banking", sector: "Banking", keywords: "banking sector" },
  { id: "sector:Energy", kind: "sector", title: "Energy", sector: "Energy", keywords: "energy sector" },
  { id: "sector:Zulu", kind: "sector", title: "Zulu Sector", sector: "Zulu", keywords: "zulu sector" },
];
const BIG_INDEX: SpotlightIndex = {
  items: [...BIG_STOCKS, ...BIG_SECTORS],
  builtAt: 3,
  universe: "india",
};

async function flush() {
  for (let i = 0; i < 5; i += 1) await Promise.resolve();
}

function dispatchKey(el: Element, init: KeyboardEventInit): KeyboardEvent {
  const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
  el.dispatchEvent(event);
  return event;
}

function activeDescendant(): string | null {
  return screen.getByTestId("spotlight-input").getAttribute("aria-activedescendant");
}

function expectActive(item: SpotlightItem | null) {
  const selected = screen
    .queryAllByTestId("spotlight-row")
    .filter((row) => row.getAttribute("aria-selected") === "true");
  if (item === null) {
    expect(activeDescendant()).toBeNull();
    expect(selected).toHaveLength(0);
    return;
  }
  const expectedId = `spotlight-option-${item.id}`;
  expect(activeDescendant()).toBe(expectedId);
  expect(document.getElementById(expectedId)).not.toBeNull();
  expect(selected).toHaveLength(1);
  expect(selected[0]?.id).toBe(expectedId);
}

interface HarnessOpts {
  open?: boolean;
  index?: SpotlightIndex | null;
  universe?: "india" | "usa";
  recents?: SpotlightItem[];
}

function renderHarness(opts: HarnessOpts = {}) {
  const [open, setOpen] = createSignal(opts.open ?? true);
  const [index, setIndex] = createSignal<SpotlightIndex | null>(
    opts.index === undefined ? INDIA_INDEX : opts.index,
  );
  const [universe, setUniverse] = createSignal<"india" | "usa">(opts.universe ?? "india");
  const onClose = vi.fn(() => setOpen(false));
  const onApply = vi.fn((_item: SpotlightItem) => undefined);
  render(() => (
    <>
      <button type="button" data-testid="spotlight-invoker" onClick={() => setOpen(true)}>
        Open search
      </button>
      <SpotlightPalette
        open={open()}
        universe={universe()}
        index={index()}
        recents={opts.recents}
        onClose={onClose}
        onApply={onApply}
      />
      {useSpotlightHotkey(() => setOpen((prev) => !prev))}
    </>
  ));
  return { onClose, onApply, setOpen, setIndex, setUniverse };
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  document.body.style.overflow = "";
});

describe("spotlight palette interaction edge cases (real components)", () => {
  test("rapid Cmd+K spam ×5: open/close stays consistent, single palette, focus and overflow restored each cycle", async () => {
    const { onClose } = renderHarness({ open: false });
    const invoker = screen.getByTestId("spotlight-invoker");
    invoker.focus();

    for (let cycle = 0; cycle < 5; cycle += 1) {
      dispatchKey(invoker, { key: "k", metaKey: true });
      await flush();
      expect(screen.getAllByTestId("spotlight-palette")).toHaveLength(1);
      expect(screen.getAllByTestId("spotlight-backdrop")).toHaveLength(1);
      expect(screen.getAllByTestId("spotlight-input")).toHaveLength(1);
      const input = screen.getByTestId("spotlight-input");
      expect(document.activeElement).toBe(input);
      expect(document.body.style.overflow).toBe("hidden");
      // Reopening always starts from a cleared query with the first item active.
      expect(input).toHaveValue("");
      expectActive(RELIANCE);

      if (cycle === 1) {
        fireEvent.input(input, { target: { value: "tcs" } });
        await flush();
        expectActive(TCS);
      }

      dispatchKey(input, { key: "k", metaKey: true });
      await flush();
      expect(screen.queryByTestId("spotlight-palette")).not.toBeInTheDocument();
      expect(document.activeElement).toBe(invoker);
      expect(document.body.style.overflow).toBe("");
    }
    // One close per cycle from the palette's own chord handler (the window
    // toggle must never double-fire and reopen it).
    expect(onClose).toHaveBeenCalledTimes(5);

    // A final open after the spam lands exactly once, fully functional.
    dispatchKey(invoker, { key: "k", ctrlKey: true });
    await flush();
    expect(screen.getAllByTestId("spotlight-palette")).toHaveLength(1);
    expectActive(RELIANCE);
    dispatchKey(screen.getByTestId("spotlight-input"), { key: "Enter" });
    await flush();
    expect(screen.queryByTestId("spotlight-palette")).not.toBeInTheDocument();
  });

  test("Cmd/Ctrl+K during IME composition never toggles (closed stays closed, open stays open)", async () => {
    renderHarness({ open: false });
    const invoker = screen.getByTestId("spotlight-invoker");
    invoker.focus();

    const composingClosed = dispatchKey(invoker, { key: "k", metaKey: true, isComposing: true });
    await flush();
    expect(screen.queryByTestId("spotlight-palette")).not.toBeInTheDocument();
    expect(composingClosed.defaultPrevented).toBe(false);

    dispatchKey(invoker, { key: "k", metaKey: true });
    await flush();
    const input = screen.getByTestId("spotlight-input");
    expect(document.activeElement).toBe(input);

    const composingOpen = dispatchKey(input, { key: "k", ctrlKey: true, isComposing: true });
    await flush();
    expect(screen.getByTestId("spotlight-palette")).toBeInTheDocument();
    expect(composingOpen.defaultPrevented).toBe(false);
    expect(document.activeElement).toBe(input);
  });

  test("Alt+Cmd+K / Alt+Ctrl+K are ignored in both states (no toggle, no preventDefault)", async () => {
    renderHarness({ open: false });
    const invoker = screen.getByTestId("spotlight-invoker");
    invoker.focus();

    const altClosed = dispatchKey(invoker, { key: "k", metaKey: true, altKey: true });
    await flush();
    expect(screen.queryByTestId("spotlight-palette")).not.toBeInTheDocument();
    expect(altClosed.defaultPrevented).toBe(false);

    dispatchKey(invoker, { key: "k", metaKey: true });
    await flush();
    const input = screen.getByTestId("spotlight-input");

    const altOpen = dispatchKey(input, { key: "k", ctrlKey: true, altKey: true });
    await flush();
    expect(screen.getByTestId("spotlight-palette")).toBeInTheDocument();
    expect(altOpen.defaultPrevented).toBe(false);
    expect(document.activeElement).toBe(input);
  });

  test("empty list: arrows, Page keys, Home/End and Enter are no-ops (no crash, no apply, no close)", async () => {
    const { onApply, onClose } = renderHarness();
    const input = screen.getByTestId("spotlight-input");

    fireEvent.input(input, { target: { value: "zzz-no-match" } });
    await flush();
    // The debounced server search is still in flight for this local miss,
    // so the no-matches line stays suppressed instead of flashing wrongly;
    // it appears only once the server settles empty.
    expect(screen.queryByText(/No matches for/)).not.toBeInTheDocument();
    expect(
      await screen.findByText("No matches for \u201Czzz-no-match\u201D", undefined, {
        timeout: 3000,
      }),
    ).toBeInTheDocument();
    expectActive(null);

    for (const key of ["ArrowDown", "ArrowUp", "PageDown", "PageUp", "Home", "End"]) {
      const event = dispatchKey(input, { key });
      await flush();
      expect(event.defaultPrevented).toBe(true);
      expectActive(null);
      expect(screen.getByTestId("spotlight-palette")).toBeInTheDocument();
    }

    dispatchKey(input, { key: "Enter" });
    await flush();
    expect(onApply).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByTestId("spotlight-palette")).toBeInTheDocument();
  });

  test("PageDown/PageUp step by 10 and Home/End jump to the flat ends; End+Enter applies the last item", async () => {
    const { onApply } = renderHarness({ index: BIG_INDEX });
    const input = screen.getByTestId("spotlight-input");
    expectActive(BIG_STOCKS[0]!);

    dispatchKey(input, { key: "ArrowDown" });
    dispatchKey(input, { key: "ArrowDown" });
    await flush();
    expectActive(BIG_STOCKS[2]!);

    const end = dispatchKey(input, { key: "End" });
    await flush();
    expect(end.defaultPrevented).toBe(true);
    expectActive(BIG_SECTORS[2]!);

    const home = dispatchKey(input, { key: "Home" });
    await flush();
    expect(home.defaultPrevented).toBe(true);
    expectActive(BIG_STOCKS[0]!);

    dispatchKey(input, { key: "PageDown" });
    await flush();
    expectActive(BIG_SECTORS[2]!);

    dispatchKey(input, { key: "PageUp" });
    await flush();
    expectActive(BIG_STOCKS[0]!);

    dispatchKey(input, { key: "End" });
    dispatchKey(input, { key: "Enter" });
    await flush();
    expect(onApply).toHaveBeenCalledTimes(1);
    expect(onApply.mock.calls[0][0]).toBe(BIG_SECTORS[2]);
  });

  test("Esc during indexing (index null) closes; navigation and Enter apply nothing while indexing", async () => {
    const { onApply, onClose } = renderHarness({ index: null });
    const input = screen.getByTestId("spotlight-input");
    expect(screen.getByText("Indexing market…")).toBeInTheDocument();
    expect(screen.queryByTestId("spotlight-result-list")).not.toBeInTheDocument();
    expectActive(null);

    fireEvent.input(input, { target: { value: "rel" } });
    await flush();
    for (const key of ["ArrowDown", "ArrowUp", "PageDown", "Enter"]) {
      dispatchKey(input, { key });
      await flush();
    }
    expect(onApply).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByTestId("spotlight-live-region").textContent).toBe("");

    dispatchKey(input, { key: "Escape" });
    await flush();
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onApply).not.toHaveBeenCalled();
    expect(screen.queryByTestId("spotlight-palette")).not.toBeInTheDocument();
  });

  test("backdrop click during the pending announcement debounce: close wins and no stale announcement resurrects", async () => {
    vi.useFakeTimers();
    try {
      const { onClose } = renderHarness();
      const region = screen.getByTestId("spotlight-live-region");
      expect(region.textContent).toBe("");

      vi.advanceTimersByTime(300);
      expect(region).toHaveTextContent("4 results available");

      fireEvent.input(screen.getByTestId("spotlight-input"), { target: { value: "infosys" } });
      vi.advanceTimersByTime(299);
      expect(region).toHaveTextContent("4 results available");

      // Close while the 300ms debounce for "infosys" is still pending.
      fireEvent.click(screen.getByTestId("spotlight-backdrop"));
      await flush();
      expect(onClose).toHaveBeenCalledTimes(1);
      expect(screen.queryByTestId("spotlight-palette")).not.toBeInTheDocument();
      expect(region.textContent).toBe("");

      vi.advanceTimersByTime(1000);
      expect(region.textContent).toBe("");
      expect(screen.queryByTestId("spotlight-palette")).not.toBeInTheDocument();

      // Reopening re-announces from the cleared query, not the stale one.
      fireEvent.click(screen.getByTestId("spotlight-invoker"));
      await flush();
      vi.advanceTimersByTime(300);
      expect(region).toHaveTextContent("4 results available");
    } finally {
      vi.useRealTimers();
    }
  });

  test("focus restore when the invoker unmounts mid-open: no refocus of a detached node, no throw, reopen still works", async () => {
    renderHarness({ open: false });
    const invoker = screen.getByTestId("spotlight-invoker");
    invoker.focus();
    fireEvent.click(invoker);
    await flush();
    const input = screen.getByTestId("spotlight-input");
    expect(document.activeElement).toBe(input);

    invoker.remove();
    expect(invoker.isConnected).toBe(false);

    expect(() => dispatchKey(input, { key: "Escape" })).not.toThrow();
    await flush();
    expect(screen.queryByTestId("spotlight-palette")).not.toBeInTheDocument();
    expect(document.activeElement).not.toBe(invoker);
    expect(document.activeElement).not.toBe(input);

    // Reopening with no living invoker captures body as the return target and
    // still closes cleanly.
    dispatchKey(document.body, { key: "k", metaKey: true });
    await flush();
    expect(screen.getByTestId("spotlight-palette")).toBeInTheDocument();
    expect(document.activeElement).toBe(screen.getByTestId("spotlight-input"));
    expect(() =>
      dispatchKey(screen.getByTestId("spotlight-input"), { key: "Escape" }),
    ).not.toThrow();
    await flush();
    expect(screen.queryByTestId("spotlight-palette")).not.toBeInTheDocument();
  });

  test("clear button: focus returns to the input after clear, query empties and active resets to the first item", async () => {
    renderHarness();
    const input = screen.getByTestId("spotlight-input");

    fireEvent.input(input, { target: { value: "tcs" } });
    await flush();
    expectActive(TCS);

    const clear = screen.getByRole("button", { name: "Clear search" });
    clear.focus();
    expect(document.activeElement).toBe(clear);
    fireEvent.click(clear);
    await flush();

    expect(input).toHaveValue("");
    expect(document.activeElement).toBe(input);
    expect(screen.queryByRole("button", { name: "Clear search" })).not.toBeInTheDocument();
    expect(screen.getByTestId("spotlight-kbd-hint")).toBeInTheDocument();
    expectActive(RELIANCE);
  });

  test("typing 20 characters fast: activedescendant is valid-or-absent after every keystroke, never stale", async () => {
    const { onApply } = renderHarness();
    const input = screen.getByTestId("spotlight-input");
    expectActive(RELIANCE);

    const twenty = "a".repeat(20);
    for (let i = 1; i <= 20; i += 1) {
      fireEvent.input(input, { target: { value: twenty.slice(0, i) } });
      await flush();
      const ad = activeDescendant();
      if (ad !== null) {
        const el = document.getElementById(ad);
        expect(el, `activedescendant ${ad} must exist at ${i} chars`).not.toBeNull();
        expect(el).toHaveAttribute("aria-selected", "true");
      }
      const selected = screen
        .queryAllByTestId("spotlight-row")
        .filter((row) => row.getAttribute("aria-selected") === "true");
      expect(selected).toHaveLength(ad === null ? 0 : 1);
    }

    expect(input).toHaveValue(twenty);
    expectActive(null);
    // Still in flight for the final keystroke's query: no premature line.
    expect(screen.queryByText(/No matches for/)).not.toBeInTheDocument();
    expect(
      await screen.findByText(`No matches for \u201C${twenty}\u201D`, undefined, {
        timeout: 3000,
      }),
    ).toBeInTheDocument();

    dispatchKey(input, { key: "Enter" });
    await flush();
    expect(onApply).not.toHaveBeenCalled();
  });

  test("query change invalidating a mid-list active item resets to the new first match (Enter applies it, not the stale item)", async () => {
    const { onApply } = renderHarness();
    const input = screen.getByTestId("spotlight-input");

    dispatchKey(input, { key: "ArrowDown" });
    dispatchKey(input, { key: "ArrowDown" });
    await flush();
    expectActive(TCS);

    fireEvent.input(input, { target: { value: "infosys" } });
    await flush();
    expectActive(INFY);

    dispatchKey(input, { key: "Enter" });
    await flush();
    expect(onApply).toHaveBeenCalledTimes(1);
    expect(onApply.mock.calls[0][0]).toBe(INFY);
  });

  test("recents-only state (empty index items): recents render, navigate and apply; clearing the query restores them", async () => {
    const { onApply } = renderHarness({
      index: { items: [], builtAt: 1, universe: "india" },
      recents: [SBIN, TCS],
    });
    const input = screen.getByTestId("spotlight-input");
    await flush();

    expect(screen.getByText("Recent")).toBeInTheDocument();
    expect(screen.getByText("State Bank of India")).toBeInTheDocument();
    expect(screen.getByText("Tata Consultancy Services")).toBeInTheDocument();
    expectActive(SBIN);

    dispatchKey(input, { key: "ArrowDown" });
    await flush();
    expectActive(TCS);
    dispatchKey(input, { key: "ArrowUp" });
    await flush();
    expectActive(SBIN);

    // Recents are an empty-query projection: a non-matching query hides them,
    // and clearing the query brings them (and a valid active) back.
    fireEvent.input(input, { target: { value: "zzz" } });
    await flush();
    expectActive(null);
    fireEvent.input(input, { target: { value: "" } });
    await flush();
    expectActive(SBIN);

    dispatchKey(input, { key: "Enter" });
    await flush();
    expect(onApply).toHaveBeenCalledTimes(1);
    expect(onApply.mock.calls[0][0]).toBe(SBIN);
  });

  test("index switching india→usa while open swaps groups with no stale activedescendant; Enter applies the first USA item", async () => {
    const { onApply, setIndex, setUniverse } = renderHarness();
    const input = screen.getByTestId("spotlight-input");

    dispatchKey(input, { key: "ArrowDown" });
    await flush();
    expectActive(INFY);

    setUniverse("usa");
    setIndex(USA_INDEX);
    await flush();

    expect(screen.getByTestId("spotlight-footer")).toHaveTextContent("USA");
    expect(screen.queryByText("Infosys")).not.toBeInTheDocument();
    expect(screen.queryByText("Reliance Industries")).not.toBeInTheDocument();
    expect(screen.getByText("Apple Inc")).toBeInTheDocument();
    expect(screen.getByText("Microsoft")).toBeInTheDocument();
    expect(screen.getByText("NVIDIA")).toBeInTheDocument();
    expectActive(AAPL);

    dispatchKey(input, { key: "Enter" });
    await flush();
    expect(onApply).toHaveBeenCalledTimes(1);
    expect(onApply.mock.calls[0][0]).toBe(AAPL);
  });
});
