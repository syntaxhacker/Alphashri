// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { useSpotlightHotkey } from "./useSpotlightHotkey";
import type { SpotlightGroup, SpotlightIndex, SpotlightItem } from "./spotlightTypes";

// The shell under test delegates search state to the hook and rendering to
// Input/List, so those three siblings are stubbed with faithful minimal
// versions (same combobox/listbox wiring the real ones ship) and the spies
// below observe exactly what the shell does with them.
const mocks = vi.hoisted(() => ({
  move: vi.fn(),
  pick: vi.fn(),
  setQuery: vi.fn(),
  setActiveId: vi.fn(),
  clear: vi.fn(),
  groupsValue: [] as SpotlightGroup[],
  pickValue: null as SpotlightItem | null,
  activeValue: null as string | null,
  queryValue: "",
  indexFn: null as (() => SpotlightIndex | null) | null,
  recentsFn: undefined as (() => SpotlightItem[]) | undefined,
  // Render-count spies: Solid component bodies run once per mount, so a
  // count above 1 after typing means the shell remounted the subtree.
  inputRenders: 0,
  listRenders: 0,
  listGroupsSeen: [] as SpotlightGroup[][],
  // undefined = hook exposes no resultCount (palette falls back to groups).
  resultCountValue: undefined as number | undefined,
  serverPendingValue: false,
  setServerPendingSignal: null as ((value: boolean) => void) | null,
}));

vi.mock("./useSpotlightSearch", async () => {
  const { createSignal } = await import("solid-js");
  return {
    useSpotlightSearch: (
      index: () => SpotlightIndex | null,
      opts?: { recents?: () => SpotlightItem[] },
    ) => {
      mocks.indexFn = index;
      mocks.recentsFn = opts?.recents;
      const [query, setQuerySignal] = createSignal(mocks.queryValue);
      const [activeId, setActiveIdSignal] = createSignal<string | null>(mocks.activeValue);
      const [serverPending, setServerPendingSignal] = createSignal(mocks.serverPendingValue);
      mocks.setServerPendingSignal = setServerPendingSignal;
      return {
        query,
        serverPending,
        setQuery: (q: string) => {
          mocks.setQuery(q);
          setQuerySignal(q);
        },
        groups: () => mocks.groupsValue,
        resultCount: () => mocks.resultCountValue,
        activeId,
        setActiveId: (id: string | null) => {
          mocks.setActiveId(id);
          setActiveIdSignal(id);
        },
        move: (delta: number) => mocks.move(delta),
        pick: () => {
          mocks.pick();
          return mocks.pickValue;
        },
        clear: () => {
          mocks.clear();
          setQuerySignal("");
        },
      };
    },
  };
});

vi.mock("./SpotlightInput", () => ({
  SpotlightInput: (props: {
    value: string;
    onInput: (v: string) => void;
    inputRef?: (el: HTMLInputElement) => void;
    placeholder?: string;
    activeId?: string | null;
    expanded?: boolean;
  }) => {
    mocks.inputRenders += 1;
    return (
      <input
        ref={props.inputRef}
        data-testid="spotlight-input"
        role="combobox"
        aria-expanded={props.expanded ?? true}
        aria-controls="spotlight-listbox"
        aria-activedescendant={props.activeId ?? undefined}
        placeholder={props.placeholder ?? "Search…"}
        value={props.value}
        onInput={(e) => props.onInput(e.currentTarget.value)}
      />
    );
  },
}));

vi.mock("./SpotlightResultList", async () => {
  const { For, createEffect } = await import("solid-js");
  return {
    SpotlightResultList: (props: {
      groups: SpotlightGroup[];
      activeId: string | null;
      onHover: (id: string) => void;
      onPick: (item: SpotlightItem) => void;
      query: string;
    }) => {
      mocks.listRenders += 1;
      // Re-observe on every query change: records the exact groups reference
      // the shell forwarded, per keystroke, without remounting.
      createEffect(() => {
        mocks.listGroupsSeen.push(props.groups);
        void props.query;
      });
      return (
        <ul
          id="spotlight-listbox"
          role="listbox"
          aria-label="Search results"
          data-testid="spotlight-result-list"
        >
          <For each={props.groups}>
            {(group) => (
              <For each={group.items}>
                {(item) => (
                  <li>
                    <button
                      type="button"
                      data-testid="spotlight-result-item"
                      aria-selected={item.id === props.activeId}
                      onMouseEnter={() => props.onHover(item.id)}
                      onClick={() => props.onPick(item)}
                    >
                      {item.title}
                    </button>
                  </li>
                )}
              </For>
            )}
          </For>
        </ul>
      );
    },
  };
});

import { SpotlightPalette } from "./SpotlightPalette";

const item: SpotlightItem = {
  id: "reliance",
  kind: "stock",
  title: "Reliance Industries",
  symbol: "RELIANCE",
  keywords: "reliance industries reliance",
};
const other: SpotlightItem = {
  id: "tcs",
  kind: "stock",
  title: "Tata Consultancy Services",
  symbol: "TCS",
  keywords: "tata consultancy services tcs",
};
const group: SpotlightGroup = { kind: "stock", label: "Stocks", items: [item, other] };
const singleGroup: SpotlightGroup = { kind: "stock", label: "Stocks", items: [item] };
const index: SpotlightIndex = { items: [item, other], builtAt: 1, universe: "india" };
const recents: SpotlightItem[] = [other];

function renderPalette(
  overrides: {
    open?: boolean;
    universe?: "india" | "usa";
    index?: SpotlightIndex | null;
    recents?: SpotlightItem[];
  } = {},
) {
  const onClose = vi.fn();
  const onApply = vi.fn();
  render(() => (
    <SpotlightPalette
      open={overrides.open ?? true}
      universe={overrides.universe ?? "india"}
      index={overrides.index === undefined ? index : overrides.index}
      recents={overrides.recents}
      onClose={onClose}
      onApply={onApply}
    />
  ));
  return { onClose, onApply };
}

// Composed harness for the hotkey/focus/containment tests: a real invoker
// button, the palette (search hook stubbed above), and the REAL
// useSpotlightHotkey toggle on its open signal.
function renderComposedPalette() {
  const [open, setOpen] = createSignal(false);
  const onApply = vi.fn((_item: SpotlightItem) => setOpen(false));
  const utils = render(() => (
    <>
      <button type="button" data-testid="spotlight-invoker" onClick={() => setOpen(true)}>
        Open search
      </button>
      <SpotlightPalette
        open={open()}
        universe="india"
        index={index}
        recents={recents}
        onClose={() => setOpen(false)}
        onApply={onApply}
      />
      {useSpotlightHotkey(() => setOpen((prev) => !prev))}
    </>
  ));
  return { invoker: screen.getByTestId("spotlight-invoker"), onApply, container: utils.container };
}

beforeEach(() => {
  mocks.move.mockClear();
  mocks.pick.mockClear();
  mocks.setQuery.mockClear();
  mocks.setActiveId.mockClear();
  mocks.clear.mockClear();
  mocks.groupsValue = [group];
  mocks.pickValue = item;
  mocks.activeValue = item.id;
  mocks.queryValue = "";
  mocks.indexFn = null;
  mocks.recentsFn = undefined;
  mocks.inputRenders = 0;
  mocks.listRenders = 0;
  mocks.listGroupsSeen = [];
  mocks.resultCountValue = undefined;
  mocks.serverPendingValue = false;
  mocks.setServerPendingSignal = null;
});

afterEach(() => {
  cleanup();
  document.body.style.overflow = "";
});

describe("SpotlightPalette shell", () => {
  test("closed renders nothing", () => {
    renderPalette({ open: false });
    expect(screen.queryByTestId("spotlight-palette")).not.toBeInTheDocument();
    expect(screen.queryByTestId("spotlight-backdrop")).not.toBeInTheDocument();
    expect(screen.queryByTestId("spotlight-input")).not.toBeInTheDocument();
  });

  test("open renders dialog, combobox wiring, footer hints and focuses the input", () => {
    renderPalette();
    const palette = screen.getByTestId("spotlight-palette");
    expect(palette).toHaveAttribute("role", "dialog");
    expect(palette).toHaveAttribute("aria-modal", "true");
    expect(palette.className).toContain("max-w-[640px]");
    expect(palette.className).toContain("mt-[12vh]");

    const input = screen.getByTestId("spotlight-input");
    expect(input).toHaveAttribute("role", "combobox");
    expect(input).toHaveAttribute("aria-expanded", "true");
    expect(input).toHaveAttribute("aria-activedescendant", `spotlight-option-${item.id}`);
    const controlsId = input.getAttribute("aria-controls");
    expect(document.getElementById(controlsId ?? "")).toBe(
      screen.getByTestId("spotlight-result-list"),
    );
    expect(document.activeElement).toBe(input);
    // Opening resets the previous query via the hook's clear().
    expect(mocks.clear).toHaveBeenCalledTimes(1);

    const footer = screen.getByTestId("spotlight-footer");
    expect(footer).toHaveTextContent("↑↓ navigate · ↵ apply · esc close");
    expect(footer).toHaveTextContent("India");
  });

  test("passes lazy index/recents getters to the search hook", () => {
    renderPalette({ recents });
    expect(mocks.indexFn?.()).toBe(index);
    expect(mocks.recentsFn?.()).toEqual(recents);
  });

  test("Enter applies the picked item then closes", () => {
    const { onClose, onApply } = renderPalette();
    fireEvent.keyDown(screen.getByTestId("spotlight-input"), { key: "Enter" });
    expect(mocks.pick).toHaveBeenCalledTimes(1);
    expect(onApply).toHaveBeenCalledTimes(1);
    expect(onApply.mock.calls[0][0]).toBe(item);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  test("Enter with no active item neither applies nor closes", () => {
    mocks.pickValue = null;
    const { onClose, onApply } = renderPalette();
    fireEvent.keyDown(screen.getByTestId("spotlight-input"), { key: "Enter" });
    expect(onApply).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  test("Escape closes without applying", () => {
    const { onClose, onApply } = renderPalette();
    fireEvent.keyDown(screen.getByTestId("spotlight-input"), { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onApply).not.toHaveBeenCalled();
  });

  test("Cmd/Ctrl+K closes", () => {
    const { onClose } = renderPalette();
    fireEvent.keyDown(screen.getByTestId("spotlight-input"), { key: "k", metaKey: true });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  test("backdrop click closes; panel click does not", () => {
    const { onClose } = renderPalette();
    fireEvent.click(screen.getByTestId("spotlight-palette"));
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("spotlight-backdrop"));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  test("ArrowDown/ArrowUp delegate move(±1) and prevent default", () => {
    renderPalette();
    const input = screen.getByTestId("spotlight-input");
    const down = new KeyboardEvent("keydown", {
      key: "ArrowDown",
      bubbles: true,
      cancelable: true,
    });
    expect(input.dispatchEvent(down)).toBe(false);
    expect(mocks.move.mock.calls[0][0]).toBe(1);

    const up = new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true, cancelable: true });
    expect(input.dispatchEvent(up)).toBe(false);
    expect(mocks.move.mock.calls[1][0]).toBe(-1);
    expect(mocks.move).toHaveBeenCalledTimes(2);
  });

  test("result hover delegates setActiveId and result pick applies + closes", () => {
    const { onApply, onClose } = renderPalette();
    const buttons = screen.getAllByTestId("spotlight-result-item");
    expect(buttons[0]).toHaveTextContent("Reliance Industries");
    expect(buttons[0]).toHaveAttribute("aria-selected", "true");

    fireEvent.mouseEnter(buttons[1]);
    expect(mocks.setActiveId.mock.calls[0][0]).toBe(other.id);

    fireEvent.click(buttons[1]);
    expect(onApply).toHaveBeenCalledTimes(1);
    expect(onApply.mock.calls[0][0]).toBe(other);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  test("null index shows the indexing line instead of the result list", () => {
    renderPalette({ index: null });
    expect(screen.getByText("Indexing market…")).toBeInTheDocument();
    expect(screen.queryByTestId("spotlight-result-list")).not.toBeInTheDocument();
  });

  test("empty groups with a typed query shows the no-matches line", () => {
    mocks.groupsValue = [];
    renderPalette();
    fireEvent.input(screen.getByTestId("spotlight-input"), { target: { value: "zzz" } });
    expect(mocks.setQuery.mock.calls.at(-1)?.[0]).toBe("zzz");
    expect(screen.getByText("No matches for \u201Czzz\u201D")).toBeInTheDocument();
    expect(screen.queryByTestId("spotlight-result-list")).not.toBeInTheDocument();
  });

  test("server pending with empty groups suppresses the no-matches line until the search settles empty", () => {
    mocks.groupsValue = [];
    mocks.serverPendingValue = true;
    renderPalette();
    fireEvent.input(screen.getByTestId("spotlight-input"), { target: { value: "zzz" } });
    // Silent while the long-tail search is in flight: no flash of the
    // (possibly wrong) empty state, and no empty listbox either.
    expect(screen.queryByText(/No matches for/)).not.toBeInTheDocument();
    expect(screen.queryByTestId("spotlight-result-list")).not.toBeInTheDocument();

    mocks.setServerPendingSignal?.(false);
    expect(screen.getByText("No matches for \u201Czzz\u201D")).toBeInTheDocument();
    expect(screen.queryByTestId("spotlight-result-list")).not.toBeInTheDocument();
  });

  test("server tail landing while pending renders the tail and never shows no-matches", () => {
    mocks.groupsValue = [];
    mocks.serverPendingValue = true;
    renderPalette();
    fireEvent.input(screen.getByTestId("spotlight-input"), { target: { value: "zzz" } });
    expect(screen.queryByText(/No matches for/)).not.toBeInTheDocument();

    mocks.groupsValue = [group];
    mocks.setServerPendingSignal?.(false);
    expect(screen.getByTestId("spotlight-result-list")).toBeInTheDocument();
    expect(screen.getAllByTestId("spotlight-result-item")[0]).toHaveTextContent(
      "Reliance Industries",
    );
    expect(screen.queryByText(/No matches for/)).not.toBeInTheDocument();
  });

  test("local hits stay visible while server pending (pending never hides real results)", () => {
    mocks.groupsValue = [group];
    mocks.serverPendingValue = true;
    renderPalette();
    fireEvent.input(screen.getByTestId("spotlight-input"), { target: { value: "rel" } });
    expect(screen.getByTestId("spotlight-result-list")).toBeInTheDocument();
    expect(screen.getAllByTestId("spotlight-result-item")).toHaveLength(2);
    expect(screen.queryByText(/No matches for/)).not.toBeInTheDocument();
  });

  test("keystroke path patches bindings in place without remounting panel, input or list", () => {
    renderPalette();
    const panel = screen.getByTestId("spotlight-palette");
    const input = screen.getByTestId("spotlight-input");
    const list = screen.getByTestId("spotlight-result-list");
    expect(mocks.inputRenders).toBe(1);
    expect(mocks.listRenders).toBe(1);

    fireEvent.input(input, { target: { value: "r" } });
    fireEvent.input(input, { target: { value: "re" } });
    fireEvent.input(input, { target: { value: "rel" } });

    // Same DOM nodes and single component-body executions: Solid signal
    // updates patched bindings instead of recreating the subtree.
    expect(screen.getByTestId("spotlight-palette")).toBe(panel);
    expect(screen.getByTestId("spotlight-input")).toBe(input);
    expect(screen.getByTestId("spotlight-result-list")).toBe(list);
    expect(input).toHaveValue("rel");
    expect(mocks.inputRenders).toBe(1);
    expect(mocks.listRenders).toBe(1);
    // The open effect depends on props.open only, so typing never refires it.
    expect(mocks.clear).toHaveBeenCalledTimes(1);
    expect(mocks.setQuery.mock.calls.map((call) => call[0])).toEqual(["r", "re", "rel"]);
    // The shell forwards the hook's groups reference directly on every
    // keystroke (initial observation + one per typed character), no copying.
    expect(mocks.listGroupsSeen.length).toBeGreaterThanOrEqual(4);
    for (const seen of mocks.listGroupsSeen) expect(seen).toBe(mocks.groupsValue);
  });

  test("B1 composed: Cmd+K on the input closes exactly once; repeat and Alt chords are ignored", () => {
    const { invoker } = renderComposedPalette();
    expect(screen.queryByTestId("spotlight-palette")).not.toBeInTheDocument();

    invoker.focus();
    fireEvent.keyDown(invoker, { key: "k", metaKey: true });
    const input = screen.getByTestId("spotlight-input");
    expect(document.activeElement).toBe(input);

    fireEvent.keyDown(input, { key: "k", metaKey: true, repeat: true });
    expect(screen.getByTestId("spotlight-palette")).toBeInTheDocument();
    fireEvent.keyDown(input, { key: "k", ctrlKey: true, altKey: true });
    expect(screen.getByTestId("spotlight-palette")).toBeInTheDocument();

    // If the palette handler did not stopPropagation, the window toggle
    // would fire second and reopen the palette right here.
    fireEvent.keyDown(input, { key: "k", metaKey: true });
    expect(screen.queryByTestId("spotlight-palette")).not.toBeInTheDocument();
    expect(document.activeElement).toBe(invoker);
  });

  test("M1: click-open then Esc restores focus to the invoker", () => {
    const { invoker } = renderComposedPalette();
    invoker.focus();
    fireEvent.click(invoker);
    expect(document.activeElement).toBe(screen.getByTestId("spotlight-input"));

    fireEvent.keyDown(screen.getByTestId("spotlight-input"), { key: "Escape" });
    expect(screen.queryByTestId("spotlight-palette")).not.toBeInTheDocument();
    expect(document.activeElement).toBe(invoker);
  });

  test("m5: Escape prevents default and never reaches window bubble listeners", () => {
    const { onClose } = renderPalette();
    const input = screen.getByTestId("spotlight-input");
    const onWindowKeyDown = vi.fn();
    window.addEventListener("keydown", onWindowKeyDown);
    try {
      const escape = new KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
        cancelable: true,
      });
      expect(input.dispatchEvent(escape)).toBe(false);
      expect(onWindowKeyDown).not.toHaveBeenCalled();
      expect(onClose).toHaveBeenCalledTimes(1);
    } finally {
      window.removeEventListener("keydown", onWindowKeyDown);
    }
  });

  test("M1: Enter applies, closes, and restores focus to the invoker", () => {
    const { invoker, onApply } = renderComposedPalette();
    invoker.focus();
    fireEvent.click(invoker);

    fireEvent.keyDown(screen.getByTestId("spotlight-input"), { key: "Enter" });
    expect(onApply).toHaveBeenCalledTimes(1);
    expect(onApply.mock.calls[0][0]).toBe(item);
    expect(screen.queryByTestId("spotlight-palette")).not.toBeInTheDocument();
    expect(document.activeElement).toBe(invoker);
  });

  test("M1: backdrop click closes and restores focus to the invoker", () => {
    const { invoker } = renderComposedPalette();
    invoker.focus();
    fireEvent.click(invoker);

    fireEvent.click(screen.getByTestId("spotlight-backdrop"));
    expect(screen.queryByTestId("spotlight-palette")).not.toBeInTheDocument();
    expect(document.activeElement).toBe(invoker);
  });

  test("M1: a disconnected invoker is not refocused (and close does not throw)", () => {
    const { invoker } = renderComposedPalette();
    invoker.focus();
    fireEvent.click(invoker);
    invoker.remove();

    fireEvent.keyDown(screen.getByTestId("spotlight-input"), { key: "Escape" });
    expect(screen.queryByTestId("spotlight-palette")).not.toBeInTheDocument();
    expect(document.activeElement).not.toBe(invoker);
  });

  test("m1: PageDown/PageUp delegate move(±10) and prevent default", () => {
    renderPalette();
    const input = screen.getByTestId("spotlight-input");
    const down = new KeyboardEvent("keydown", {
      key: "PageDown",
      bubbles: true,
      cancelable: true,
    });
    expect(input.dispatchEvent(down)).toBe(false);
    expect(mocks.move.mock.calls[0][0]).toBe(10);

    const up = new KeyboardEvent("keydown", {
      key: "PageUp",
      bubbles: true,
      cancelable: true,
    });
    expect(input.dispatchEvent(up)).toBe(false);
    expect(mocks.move.mock.calls[1][0]).toBe(-10);
    expect(mocks.move).toHaveBeenCalledTimes(2);
  });

  test("M3: live region announces the fallback result count after a 300ms debounce", () => {
    vi.useFakeTimers();
    try {
      renderPalette();
      const region = screen.getByTestId("spotlight-live-region");
      expect(region).toHaveAttribute("role", "status");
      expect(region).toHaveAttribute("aria-live", "polite");
      expect(region.className).toContain("sr-only");
      expect(screen.getByTestId("spotlight-result-list")).not.toHaveAttribute("aria-live");
      expect(region.textContent).toBe("");

      vi.advanceTimersByTime(299);
      expect(region.textContent).toBe("");
      vi.advanceTimersByTime(1);
      expect(region).toHaveTextContent("2 results available");

      // A new keystroke restarts the debounce; the count is read when the
      // timer fires, so the singular form lands only after the full delay.
      fireEvent.input(screen.getByTestId("spotlight-input"), { target: { value: "rel" } });
      mocks.groupsValue = [singleGroup];
      vi.advanceTimersByTime(299);
      expect(region).toHaveTextContent("2 results available");
      vi.advanceTimersByTime(1);
      expect(region).toHaveTextContent("1 result available");
    } finally {
      vi.useRealTimers();
    }
  });

  test("M3: hook-provided resultCount wins over the groups fallback", () => {
    vi.useFakeTimers();
    try {
      mocks.resultCountValue = 7;
      renderPalette();
      vi.advanceTimersByTime(300);
      expect(screen.getByTestId("spotlight-live-region")).toHaveTextContent("7 results available");
    } finally {
      vi.useRealTimers();
    }
  });

  test("M3: live region is mounted while closed and silent while indexing", () => {
    renderPalette({ open: false });
    const closedRegion = screen.getByTestId("spotlight-live-region");
    expect(closedRegion).toHaveAttribute("role", "status");
    expect(closedRegion.textContent).toBe("");
    cleanup();

    vi.useFakeTimers();
    try {
      renderPalette({ index: null });
      vi.advanceTimersByTime(600);
      expect(screen.getByTestId("spotlight-live-region").textContent).toBe("");
    } finally {
      vi.useRealTimers();
    }
  });

  test("M4: open contains the background and locks scroll; close restores both", () => {
    const { invoker, container } = renderComposedPalette();
    document.body.style.overflow = "auto";

    invoker.focus();
    fireEvent.click(invoker);
    expect(document.body.style.overflow).toBe("hidden");
    expect(container.hasAttribute("inert")).toBe(true);
    expect(container).toHaveAttribute("aria-hidden", "true");
    // The live region sits inside the containment root, so it stays announced.
    expect(screen.getByTestId("spotlight-live-region")).not.toHaveAttribute("aria-hidden");

    fireEvent.keyDown(screen.getByTestId("spotlight-input"), { key: "Escape" });
    expect(document.body.style.overflow).toBe("auto");
    expect(container.hasAttribute("inert")).toBe(false);
    expect(container).not.toHaveAttribute("aria-hidden");
    expect(document.activeElement).toBe(invoker);
  });
});
