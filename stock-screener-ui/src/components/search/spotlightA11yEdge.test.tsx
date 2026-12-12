// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import axe from "axe-core";
import { SpotlightPalette } from "./SpotlightPalette";
import type { SpotlightIndex, SpotlightItem } from "./spotlightTypes";

// G07: palette Tab trap + axe/ARIA contract with the palette open, against
// the REAL palette chain (real hook, input and list). The server long-tail
// searcher is the one seam stubbed (controlled deferred, no network): the
// palette does not expose a serverSearch injection point, and the factory
// seam is exactly what the hook consumes.
const mocks = vi.hoisted(() => ({
  serverSearch: vi.fn(),
}));

vi.mock("./spotlightServerSearch", async (importOriginal) => {
  const orig = await importOriginal<typeof import("./spotlightServerSearch")>();
  return { ...orig, createSpotlightServerSearch: () => mocks.serverSearch };
});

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
const TCS = stockItem("TCS", "Tata Consultancy Services", "tcs tata consultancy services software it");
const INDIA_INDEX: SpotlightIndex = { items: [RELIANCE, INFY, TCS], builtAt: 1, universe: "india" };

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
const USA_INDEX: SpotlightIndex = { items: [AAPL, MSFT], builtAt: 2, universe: "usa" };

const TAIL: SpotlightItem = stockItem("RELTAIL", "Reliance Tail Co", "reltail tail");

async function flush() {
  for (let i = 0; i < 5; i += 1) await Promise.resolve();
}

function dispatchKey(el: Element, init: KeyboardEventInit): KeyboardEvent {
  const event = new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init });
  el.dispatchEvent(event);
  return event;
}

function inputEl(): HTMLElement {
  return screen.getByTestId("spotlight-input");
}

function clearEl(): HTMLElement {
  return screen.getByRole("button", { name: "Clear search" });
}

function activeDescendant(): string | null {
  return inputEl().getAttribute("aria-activedescendant");
}

interface HarnessOpts {
  open?: boolean;
  index?: SpotlightIndex | null;
  universe?: "india" | "usa";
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
        recents={[]}
        onClose={onClose}
        onApply={onApply}
      />
    </>
  ));
  return { onClose, onApply, setOpen, setIndex, setUniverse };
}

beforeEach(() => {
  mocks.serverSearch.mockReset();
  mocks.serverSearch.mockResolvedValue([]);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  document.body.style.overflow = "";
});

describe("spotlight palette Tab trap (G07)", () => {
  test("empty query: the input is the only tabbable, Tab and Shift+Tab stay on it", async () => {
    renderHarness();
    const input = inputEl();
    expect(document.activeElement).toBe(input);
    // No close button exists in the palette chrome (Esc / backdrop / chord
    // close instead), so with no query the cycle is a single stop.
    expect(screen.queryByRole("button", { name: /close/i })).not.toBeInTheDocument();
    expect(screen.queryByTestId("spotlight-clear")).not.toBeInTheDocument();

    const forward = dispatchKey(input, { key: "Tab" });
    await flush();
    expect(forward.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(input);

    const backward = dispatchKey(input, { key: "Tab", shiftKey: true });
    await flush();
    expect(backward.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(input);
  });

  test("with a query: Tab cycles input -> clear -> input and Shift+Tab reverses, never landing on rows", async () => {
    renderHarness();
    const input = inputEl();
    fireEvent.input(input, { target: { value: "rel" } });
    await flush();
    const clear = clearEl();
    // Result rows expose the combobox pattern (activedescendant), so they
    // must stay out of the Tab sequence entirely.
    for (const row of screen.getAllByTestId("spotlight-row")) {
      expect(row).not.toHaveAttribute("tabindex");
    }

    input.focus();
    const toClear = dispatchKey(input, { key: "Tab" });
    await flush();
    expect(toClear.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(clear);

    const wrapToInput = dispatchKey(clear, { key: "Tab" });
    await flush();
    expect(wrapToInput.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(input);

    const wrapToClear = dispatchKey(input, { key: "Tab", shiftKey: true });
    await flush();
    expect(wrapToClear.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(clear);

    const backToInput = dispatchKey(clear, { key: "Tab", shiftKey: true });
    await flush();
    expect(backToInput.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(input);
  });

  test("focus dropped to <body> (click on non-focusable chrome): Tab re-enters at the input, Shift+Tab at the last stop", async () => {
    renderHarness();
    const input = inputEl();
    fireEvent.input(input, { target: { value: "rel" } });
    await flush();
    const clear = clearEl();

    // A pointer press on the footer/group label drops focus to <body> in a
    // browser; the keydown then never bubbles through the panel, so a
    // panel-only handler cannot contain it.
    clear.focus();
    expect(document.activeElement).toBe(clear);
    clear.blur();
    expect(document.activeElement).not.toBe(clear);
    expect(document.activeElement).not.toBe(input);

    const forward = dispatchKey(document.body, { key: "Tab" });
    await flush();
    expect(forward.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(input);

    input.blur();
    const backward = dispatchKey(document.body, { key: "Tab", shiftKey: true });
    await flush();
    expect(backward.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(clear);
  });

  test("focus on the panel itself: Tab lands on the first stop, Shift+Tab on the last", async () => {
    renderHarness();
    const input = inputEl();
    fireEvent.input(input, { target: { value: "rel" } });
    await flush();
    const palette = screen.getByTestId("spotlight-palette");
    palette.focus();
    expect(document.activeElement).toBe(palette);

    const forward = dispatchKey(palette, { key: "Tab" });
    await flush();
    expect(forward.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(input);

    palette.focus();
    dispatchKey(palette, { key: "Tab", shiftKey: true });
    await flush();
    expect(document.activeElement).toBe(clearEl());
  });

  test("Ctrl/Meta+Tab are browser-chord keys, not trapped: not prevented, focus unmoved", async () => {
    renderHarness();
    const input = inputEl();
    fireEvent.input(input, { target: { value: "rel" } });
    await flush();
    const clear = clearEl();
    clear.focus();

    const ctrl = dispatchKey(clear, { key: "Tab", ctrlKey: true });
    await flush();
    expect(ctrl.defaultPrevented).toBe(false);
    expect(document.activeElement).toBe(clear);

    const meta = dispatchKey(clear, { key: "Tab", metaKey: true });
    await flush();
    expect(meta.defaultPrevented).toBe(false);
    expect(document.activeElement).toBe(clear);
  });

  test("closed palette: Tab is not intercepted (listener released with the palette)", async () => {
    const invokerHolder = renderHarness({ open: false });
    const invoker = screen.getByTestId("spotlight-invoker");
    invoker.focus();
    const event = dispatchKey(invoker, { key: "Tab" });
    await flush();
    expect(event.defaultPrevented).toBe(false);
    expect(invokerHolder.onClose).not.toHaveBeenCalled();
  });
});

describe("spotlight palette focus retention (G07)", () => {
  test("clear button use returns focus to the input and the single-stop cycle resumes", async () => {
    renderHarness();
    const input = inputEl();
    fireEvent.input(input, { target: { value: "tcs" } });
    await flush();
    const clear = clearEl();
    clear.focus();
    fireEvent.click(clear);
    await flush();

    expect(input).toHaveValue("");
    expect(document.activeElement).toBe(input);
    expect(screen.queryByTestId("spotlight-clear")).not.toBeInTheDocument();

    const tab = dispatchKey(input, { key: "Tab" });
    await flush();
    expect(tab.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(input);
  });

  test("server-tail merge landing while open keeps focus and the input node, and the cycle still wraps", async () => {
    let resolveTail!: (items: SpotlightItem[]) => void;
    const tailPromise = new Promise<SpotlightItem[]>((resolve) => {
      resolveTail = resolve;
    });
    mocks.serverSearch.mockImplementation((q: string) =>
      q.trim() === "" ? Promise.resolve([]) : tailPromise,
    );

    renderHarness();
    const input = inputEl();
    fireEvent.input(input, { target: { value: "rel" } });
    await flush();
    const clear = clearEl();
    clear.focus();
    expect(document.activeElement).toBe(clear);

    resolveTail([TAIL]);
    await flush();
    await vi.waitFor(() => {
      expect(screen.getByText("Reliance Tail Co")).toBeInTheDocument();
    });

    // The tail only grows the groups memo: same input/clear nodes, focus
    // unmoved, activedescendant still pointing at a rendered selected row.
    expect(screen.getByTestId("spotlight-input")).toBe(input);
    expect(document.activeElement).toBe(clear);
    const ad = activeDescendant();
    expect(ad).not.toBeNull();
    expect(document.getElementById(ad ?? "")?.getAttribute("aria-selected")).toBe("true");

    const tab = dispatchKey(clear, { key: "Tab" });
    await flush();
    expect(tab.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(input);
  });

  test("universe switch while open (through indexing) keeps focus on the same stops", async () => {
    const { setIndex, setUniverse } = renderHarness();
    const input = inputEl();
    fireEvent.input(input, { target: { value: "tcs" } });
    await flush();
    const clear = clearEl();
    clear.focus();
    expect(document.activeElement).toBe(clear);

    setUniverse("usa");
    setIndex(null);
    await flush();
    expect(screen.getByText("Indexing market…")).toBeInTheDocument();
    expect(screen.getByTestId("spotlight-input")).toBe(input);
    expect(document.activeElement).toBe(clear);
    expect(screen.getByTestId("spotlight-footer")).toHaveTextContent("USA");

    setIndex(USA_INDEX);
    await flush();
    expect(screen.getByTestId("spotlight-input")).toBe(input);
    expect(document.activeElement).toBe(clear);
    // "tcs" matches nothing in the USA index: no stale activedescendant.
    expect(activeDescendant()).toBeNull();

    // Clearing the query re-enters the USA list with a valid active row.
    // (Focus the field first: typing happens there, whereas the clear
    // stop unmounting under a programmatic clear is not a user path.)
    input.focus();
    fireEvent.input(input, { target: { value: "" } });
    await flush();
    expect(document.activeElement).toBe(input);
    const ad = activeDescendant();
    expect(ad).not.toBeNull();
    expect(document.getElementById(ad ?? "")?.getAttribute("aria-selected")).toBe("true");
  });

  test("result apply-close returns focus to the invoker (pinned contract)", async () => {
    const { onApply, setOpen } = renderHarness({ open: false });
    const invoker = screen.getByTestId("spotlight-invoker");
    invoker.focus();
    fireEvent.click(invoker);
    await flush();
    expect(document.activeElement).toBe(inputEl());

    dispatchKey(inputEl(), { key: "Enter" });
    await flush();
    setOpen(false);
    expect(onApply).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId("spotlight-palette")).not.toBeInTheDocument();
    expect(document.activeElement).toBe(invoker);
  });
});

describe("spotlight palette ARIA contract + axe with the palette open (G07)", () => {
  test("open with results: combobox/listbox/option wiring and the live region are valid", async () => {
    renderHarness();
    await flush();
    const input = inputEl();
    expect(screen.getByTestId("spotlight-palette")).toHaveAttribute("role", "dialog");
    expect(screen.getByTestId("spotlight-palette")).toHaveAttribute("aria-modal", "true");
    expect(screen.getByTestId("spotlight-palette")).toHaveAttribute("aria-label", "Spotlight search");

    expect(input).toHaveAttribute("role", "combobox");
    expect(input).toHaveAttribute("aria-expanded", "true");
    const controlsId = input.getAttribute("aria-controls");
    expect(controlsId).toBeTruthy();
    const listbox = document.getElementById(controlsId ?? "");
    expect(listbox).toBe(screen.getByTestId("spotlight-result-list"));
    expect(listbox).toHaveAttribute("role", "listbox");

    const ad = activeDescendant();
    expect(ad).not.toBeNull();
    const activeRow = document.getElementById(ad ?? "");
    expect(activeRow).toHaveAttribute("role", "option");
    expect(activeRow).toHaveAttribute("aria-selected", "true");

    const region = screen.getByTestId("spotlight-live-region");
    expect(region).toHaveAttribute("role", "status");
    expect(region).toHaveAttribute("aria-live", "polite");
    expect(region).not.toHaveAttribute("aria-hidden");
  });

  test("indexing state: no dangling aria-controls/activedescendant and collapsed combobox", async () => {
    renderHarness({ index: null });
    await flush();
    expect(screen.getByText("Indexing market…")).toBeInTheDocument();
    expect(document.getElementById("spotlight-listbox")).toBeNull();
    const input = inputEl();
    expect(input).not.toHaveAttribute("aria-controls");
    expect(input).toHaveAttribute("aria-expanded", "false");
    expect(input).not.toHaveAttribute("aria-activedescendant");
  });

  test("no-matches state: no dangling aria-controls/activedescendant and collapsed combobox", async () => {
    renderHarness();
    const input = inputEl();
    fireEvent.input(input, { target: { value: "zzz-no-match" } });
    await vi.waitFor(() => {
      expect(screen.getByText("No matches for \u201Czzz-no-match\u201D")).toBeInTheDocument();
    });
    expect(document.getElementById("spotlight-listbox")).toBeNull();
    expect(input).not.toHaveAttribute("aria-controls");
    expect(input).toHaveAttribute("aria-expanded", "false");
    expect(input).not.toHaveAttribute("aria-activedescendant");
  });

  test("empty index + empty query: listbox is not mounted, so the combobox does not reference one", async () => {
    renderHarness({ index: { items: [], builtAt: 1, universe: "india" } });
    await flush();
    expect(document.getElementById("spotlight-listbox")).toBeNull();
    const input = inputEl();
    expect(input).not.toHaveAttribute("aria-controls");
    expect(input).toHaveAttribute("aria-expanded", "false");
    expect(input).not.toHaveAttribute("aria-activedescendant");
  });

  test("server-pending empty state: neither listbox nor no-matches, and no dangling combobox wiring", async () => {
    mocks.serverSearch.mockImplementation(() => new Promise<SpotlightItem[]>(() => undefined));
    renderHarness();
    const input = inputEl();
    fireEvent.input(input, { target: { value: "zzz-long-tail" } });
    await flush();
    expect(document.getElementById("spotlight-listbox")).toBeNull();
    expect(screen.queryByText(/No matches for/)).not.toBeInTheDocument();
    expect(input).not.toHaveAttribute("aria-controls");
    expect(input).toHaveAttribute("aria-expanded", "false");
    expect(input).not.toHaveAttribute("aria-activedescendant");
  });

  test("live region announces the result count with the palette open (debounced)", async () => {
    vi.useFakeTimers();
    try {
      renderHarness();
      const region = screen.getByTestId("spotlight-live-region");
      expect(region.textContent).toBe("");
      vi.advanceTimersByTime(300);
      expect(region).toHaveTextContent("3 results available");
    } finally {
      vi.useRealTimers();
    }
  });

  test("axe: open palette (populated, clear visible) has no serious/critical WCAG violations", async () => {
    renderHarness();
    const input = inputEl();
    fireEvent.input(input, { target: { value: "rel" } });
    await flush();
    expect(clearEl()).toBeInTheDocument();

    // The portal wrapper is the containment root and also holds the live
    // region; axe the subtree a screen reader is offered while open. The
    // background outside it is inert/aria-hidden by design (see the Modal
    // separation in src/test/a11y-smoke.test.tsx).
    const overlayRoot = screen.getByTestId("spotlight-palette").parentElement?.parentElement;
    expect(overlayRoot).toBeTruthy();
    const result = await axe.run(overlayRoot as Element, {
      runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] },
    });
    const executed = [...result.passes, ...result.violations, ...result.incomplete].map(
      (check) => check.id,
    );
    expect(executed.length).toBeGreaterThan(10);
    expect(executed).toContain("button-name");
    const gated = result.violations
      .filter((violation) => violation.impact === "serious" || violation.impact === "critical")
      .map((violation) => ({
        id: violation.id,
        impact: violation.impact,
        targets: violation.nodes.map((node) => node.target.join(" ")),
        help: violation.help,
      }));
    expect(gated, JSON.stringify(gated, null, 2)).toEqual([]);
  });
});
