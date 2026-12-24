// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { createSignal } from "solid-js";
import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import axe from "axe-core";
import { describe, expect, test, vi } from "vitest";
import { TreeSelect } from "./TreeSelect";
import type { UITreeNode } from "../types";

const data: UITreeNode[] = [
  {
    value: "india",
    label: "India",
    children: [
      { value: "nifty50", label: "Nifty 50" },
      { value: "nifty500", label: "Nifty 500" },
    ],
  },
  {
    value: "usa",
    label: "USA",
    children: [
      { value: "sp500", label: "S&P 500" },
      { value: "nasdaq", label: "Nasdaq-100" },
    ],
  },
];

/** Twelve leaves, so the tag row can be pushed past its ceiling. */
const wideData: UITreeNode[] = [
  {
    value: "india",
    label: "India",
    children: Array.from({ length: 6 }, (_, i) => ({ value: `i${i}`, label: `India ${i}` })),
  },
  {
    value: "usa",
    label: "USA",
    children: Array.from({ length: 6 }, (_, i) => ({ value: `u${i}`, label: `USA ${i}` })),
  },
];
const twelve = wideData.flatMap((branch) => branch.children!.map((leaf) => leaf.value));

const combo = () => screen.getByRole("combobox");
const tree = () => screen.getByRole("tree");
const item = (label: string) =>
  screen.getByText(label).closest('[role="treeitem"]') as HTMLElement;

async function open() {
  fireEvent.focus(combo());
  await screen.findByRole("tree");
}

/**
 * happy-dom has no layout, so give the tags row and its tags a box model.
 * Widths are chosen so three 120px tags cannot share a 320px row.
 */
function stubTagGeometry(boxWidth = 320, tagWidth = 120) {
  const box = document.querySelector<HTMLElement>('[data-part="multiselect-tag"]')!
    .parentElement!;
  Object.defineProperty(box, "clientWidth", { configurable: true, value: boxWidth });
  for (const tag of box.querySelectorAll<HTMLElement>('[data-part="multiselect-tag"]')) {
    Object.defineProperty(tag, "getBoundingClientRect", {
      configurable: true,
      value: () =>
        ({
          width: tagWidth,
          height: 18,
          top: 0,
          left: 0,
          right: tagWidth,
          bottom: 18,
          x: 0,
          y: 0,
          toJSON: () => ({}),
        }) as DOMRect,
    });
  }
  return box;
}

describe("TreeSelect", () => {
  test("renders a combobox trigger and an expanded tree of both markets", async () => {
    render(() => <TreeSelect data={data} aria-label="Universes" />);
    expect(combo()).toHaveAttribute("aria-haspopup", "tree");
    expect(combo()).not.toHaveAttribute("aria-controls");
    expect(screen.queryByRole("tree")).not.toBeInTheDocument();

    await open();
    expect(combo()).toHaveAttribute("aria-expanded", "true");
    const popup = document.getElementById(combo().getAttribute("aria-controls")!);
    expect(popup).not.toBeNull();
    expect(popup).toContainElement(tree());
    expect(tree()).toHaveAttribute("aria-label", "Universes options");
    expect(tree()).toHaveAttribute("aria-multiselectable", "true");
    expect(screen.getAllByRole("treeitem")).toHaveLength(6);
    expect(item("India")).toHaveAttribute("aria-expanded", "true");
    expect(item("USA")).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("Nifty 50")).toBeInTheDocument();
    expect(screen.getByText("Nasdaq-100")).toBeInTheDocument();
  });

  test("a branch collapses and expands from its row", async () => {
    render(() => <TreeSelect data={data} aria-label="Universes" />);
    await open();

    fireEvent.click(item("India"));
    expect(item("India")).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText("Nifty 50")).not.toBeInTheDocument();
    // The other branch is untouched.
    expect(screen.getByText("S&P 500")).toBeInTheDocument();

    fireEvent.click(item("India"));
    expect(item("India")).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("Nifty 50")).toBeInTheDocument();
  });

  test("toggling leaves emits the full value array in pick order", async () => {
    const [value, setValue] = createSignal<string[]>([]);
    const onChange = vi.fn((next: string[]) => setValue(next));
    render(() => (
      <TreeSelect data={data} value={value()} onChange={onChange} aria-label="Universes" />
    ));
    await open();

    fireEvent.click(item("Nifty 50"));
    expect(onChange).toHaveBeenLastCalledWith(["nifty50"]);
    fireEvent.click(item("S&P 500"));
    expect(onChange).toHaveBeenLastCalledWith(["nifty50", "sp500"]);
    // Unchecking keeps the remaining order: Nifty 50 stays the primary.
    fireEvent.click(item("Nifty 50"));
    expect(onChange).toHaveBeenLastCalledWith(["sp500"]);
    expect(screen.getByText("USA · S&P 500")).toBeInTheDocument();
  });

  test("a branch click selects every child, then clears them, and shows indeterminate", async () => {
    const [value, setValue] = createSignal<string[]>([]);
    render(() => (
      <TreeSelect
        data={data}
        value={value()}
        onChange={(next) => setValue(next)}
        aria-label="Universes"
      />
    ));
    await open();

    fireEvent.click(item("Nifty 50"));
    await waitFor(() => expect(item("India")).toHaveAttribute("aria-checked", "mixed"));
    expect(
      item("India").querySelector('[data-part="treeselect-mark"]'),
    ).toHaveAttribute("data-state", "mixed");

    fireEvent.click(item("India"));
    expect(new Set(value())).toEqual(new Set(["nifty50", "nifty500"]));
    await waitFor(() => expect(item("India")).toHaveAttribute("aria-checked", "true"));

    fireEvent.click(item("India"));
    expect(value()).toEqual([]);
    await waitFor(() => expect(item("India")).toHaveAttribute("aria-checked", "false"));
  });

  test("keyboard: arrows move the active row, Space toggles, Escape closes", async () => {
    const onChange = vi.fn();
    render(() => <TreeSelect data={data} onChange={onChange} aria-label="Universes" />);
    await open();

    // Opens on the first visible row (the India branch).
    expect(combo()).toHaveAttribute("aria-activedescendant", expect.stringContaining("-node-0"));
    fireEvent.keyDown(combo(), { key: "ArrowDown" });
    await waitFor(() =>
      expect(document.getElementById(combo().getAttribute("aria-activedescendant")!)).toBe(
        item("Nifty 50"),
      ),
    );

    fireEvent.keyDown(combo(), { key: " " });
    expect(onChange).toHaveBeenCalledWith(["nifty50"]);

    fireEvent.keyDown(combo(), { key: "End" });
    await waitFor(() =>
      expect(document.getElementById(combo().getAttribute("aria-activedescendant")!)).toBe(
        item("Nasdaq-100"),
      ),
    );
    fireEvent.keyDown(combo(), { key: "Home" });

    // Left collapses the branch, Right re-expands it.
    fireEvent.keyDown(combo(), { key: "ArrowLeft" });
    expect(item("India")).toHaveAttribute("aria-expanded", "false");
    fireEvent.keyDown(combo(), { key: "ArrowRight" });
    expect(item("India")).toHaveAttribute("aria-expanded", "true");

    fireEvent.keyDown(combo(), { key: "Escape" });
    expect(screen.queryByRole("tree")).not.toBeInTheDocument();
    expect(combo()).toHaveAttribute("aria-expanded", "false");
  });

  test("an outside click closes the popup", async () => {
    render(() => <TreeSelect data={data} aria-label="Universes" />);
    await open();

    fireEvent.mouseDown(document.body);
    expect(screen.queryByRole("tree")).not.toBeInTheDocument();
  });

  test("aria roles: leaves and branches expose their checked state", async () => {
    render(() => <TreeSelect data={data} value={["nifty50"]} aria-label="Universes" />);
    await open();

    await waitFor(() => {
      expect(item("Nifty 50")).toHaveAttribute("aria-checked", "true");
      expect(item("Nifty 500")).toHaveAttribute("aria-checked", "false");
      expect(item("India")).toHaveAttribute("aria-checked", "mixed");
      expect(item("USA")).toHaveAttribute("aria-checked", "false");
    });
    expect(item("India")).toHaveAttribute("aria-expanded", "true");
    expect(item("Nifty 50")).not.toHaveAttribute("aria-expanded");
  });

  test("a flat option mirror keeps the MultiSelect-era DOM contract", async () => {
    render(() => <TreeSelect data={data} mirrorOptions aria-label="Universes" />);
    await open();

    const mirror = document.querySelector('[data-part="treeselect-option-mirror"]')!;
    expect(mirror).toHaveAttribute("aria-hidden", "true");
    const labels = [...mirror.querySelectorAll('[role="option"]')].map((o) =>
      o.textContent?.trim(),
    );
    expect(labels).toEqual(["India · Nifty 50", "India · Nifty 500", "USA · S&P 500", "USA · Nasdaq-100"]);
  });

  test("the keyboard cursor paints the active treeitem, not just its ARIA id", async () => {
    render(() => <TreeSelect data={data} aria-label="Universes" />);
    await open();

    const rows = () => screen.getAllByRole("treeitem");
    await waitFor(() => expect(rows()[0].firstElementChild).toHaveAttribute("data-active", "true"));
    expect(rows()[0].firstElementChild?.className).toContain("data-[active=true]:bg-fin-surface-alt");
    expect(rows()[1].firstElementChild).not.toHaveAttribute("data-active");

    fireEvent.keyDown(combo(), { key: "ArrowDown" });
    await waitFor(() => expect(rows()[1].firstElementChild).toHaveAttribute("data-active", "true"));
    expect(rows()[0].firstElementChild).not.toHaveAttribute("data-active");
  });

  test("focus leaving the widget closes the popup, focus entering the tree does not", async () => {
    render(() => <TreeSelect data={data} aria-label="Universes" />);
    await open();

    fireEvent.focusOut(combo(), { relatedTarget: item("India") });
    expect(screen.getByRole("tree")).toBeInTheDocument();

    fireEvent.focusOut(combo(), { relatedTarget: document.body });
    expect(screen.queryByRole("tree")).not.toBeInTheDocument();
  });

  test("Escape closes from a field control other than the combobox", async () => {
    render(() => <TreeSelect data={data} value={["nifty50"]} clearable aria-label="Universes" />);
    await open();

    const clear = screen.getByRole("button", { name: "Clear selection" });
    clear.focus();
    fireEvent.keyDown(clear, { key: "Escape" });

    expect(screen.queryByRole("tree")).not.toBeInTheDocument();
    expect(combo()).toHaveFocus();
  });

  test("removing a tag returns focus to the combobox, not <body>", async () => {
    render(() => (
      <TreeSelect
        data={data}
        defaultValue={["nifty50", "nifty500"]}
        clearable
        aria-label="Universes"
      />
    ));

    const removeButtons = () => screen.getAllByRole("button", { name: /^Remove / });
    fireEvent.click(removeButtons()[0]);

    await waitFor(() => expect(removeButtons()).toHaveLength(1));
    expect(combo()).toHaveFocus();
  });

  test("removing the last tag returns focus to the combobox without reopening", async () => {
    render(() => (
      <TreeSelect data={data} defaultValue={["nifty50"]} clearable aria-label="Universes" />
    ));

    fireEvent.click(screen.getByRole("button", { name: "Remove India · Nifty 50" }));

    await waitFor(() => expect(combo()).toHaveFocus());
    // Restoring focus is not a user intent to browse: the tree stays closed.
    expect(screen.queryByRole("tree")).not.toBeInTheDocument();
  });

  test("the first tag is marked as the primary universe", () => {
    render(() => (
      <TreeSelect data={data} value={["nifty50", "sp500"]} aria-label="Universes" />
    ));

    const tags = [
      ...document.querySelectorAll<HTMLElement>('[data-part="multiselect-tag"]'),
    ];
    expect(tags[0]).toHaveAttribute("data-primary", "true");
    expect(tags[0]).toHaveAttribute("title", "Primary universe");
    expect(tags[0].className).toContain("ring-fin-primary/60");
    expect(tags[1]).not.toHaveAttribute("data-primary");
    expect(tags[1]).not.toHaveAttribute("title");
  });

  test("an explicit height caps the field to one tag row: two selections fit", async () => {
    render(() => (
      <TreeSelect data={wideData} value={["i0", "i1"]} h={28} clearable aria-label="Universes" />
    ));
    const box = stubTagGeometry();
    await open();

    await waitFor(() =>
      expect(document.querySelectorAll('[data-part="multiselect-tag"]')).toHaveLength(2),
    );
    expect(box.style.maxHeight).toBe("18px");
    expect(document.querySelector('[data-part="multiselect-overflow"]')).toBeNull();
  });

  test("an explicit height caps the field to one tag row: twelve selections fold to +N", async () => {
    render(() => (
      <TreeSelect data={wideData} value={twelve} h={28} clearable aria-label="Universes" />
    ));
    stubTagGeometry();
    await open();

    // 320px holds two 120px tags (plus the chip); the other ten fold.
    await waitFor(() =>
      expect(document.querySelector('[data-part="multiselect-overflow"]')).toHaveTextContent(
        "+10",
      ),
    );
    // Never twelve painted tags clipped by a 28px field: two tags + the chip.
    expect(document.querySelectorAll('[data-part="multiselect-tag"]')).toHaveLength(2);
  });

  test("without an explicit height the documented two-row ceiling still applies", async () => {
    render(() => (
      <TreeSelect data={wideData} value={["i0", "i1"]} clearable aria-label="Universes" />
    ));
    const box = stubTagGeometry();
    await open();

    await waitFor(() => expect(box.style.maxHeight).toBe("40px"));
  });

  test("the popup re-anchors to the field's measured bottom when the field grows", async () => {
    const callbacks: ResizeObserverCallback[] = [];
    class CapturingResizeObserver {
      constructor(cb: ResizeObserverCallback) {
        callbacks.push(cb);
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    const original = globalThis.ResizeObserver;
    globalThis.ResizeObserver = CapturingResizeObserver as never;
    try {
      render(() => <TreeSelect data={data} aria-label="Universes" />);
      await open();

      const field = document.querySelector<HTMLElement>('[data-part="treeselect-field"]')!;
      const popup = () => document.querySelector<HTMLElement>('[data-part="treeselect-popup"]')!;
      const boxAt = (bottom: number) =>
        ({
          top: bottom - 28,
          bottom,
          left: 0,
          width: 320,
          height: 28,
          right: 320,
          x: 0,
          y: bottom - 28,
          toJSON: () => ({}),
        }) as DOMRect;

      Object.defineProperty(field, "getBoundingClientRect", {
        configurable: true,
        value: () => boxAt(38),
      });
      for (const cb of callbacks) cb([], {} as ResizeObserver);
      await waitFor(() => expect(popup().style.top).toBe("42px"));

      // The tag row wrapped: the field is now 40px tall.
      Object.defineProperty(field, "getBoundingClientRect", {
        configurable: true,
        value: () => boxAt(66),
      });
      for (const cb of callbacks) cb([], {} as ResizeObserver);
      await waitFor(() => expect(popup().style.top).toBe("70px"));
    } finally {
      globalThis.ResizeObserver = original;
    }
  });

  test("axe: zero serious/critical WCAG A/AA violations with the tree open", async () => {
    render(() => <TreeSelect data={data} value={["nifty50"]} aria-label="Universes" />);
    await open();
    await waitFor(() => expect(item("India")).toHaveAttribute("aria-checked", "mixed"));

    const result = await axe.run(document.body, {
      runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"] },
    });
    const gated = result.violations
      .filter((violation) => violation.impact === "serious" || violation.impact === "critical")
      .map((violation) => ({
        id: violation.id,
        targets: violation.nodes.map((node) => node.target.join(" ")),
        help: violation.help,
      }));
    expect(gated).toEqual([]);
  });

  // Solid ignores a returned function from an effect: the observer used to
  // keep watching the detached field for the life of the page.
  test("unmount disconnects the field observer", () => {
    class RecordingResizeObserver {
      static instances: RecordingResizeObserver[] = [];
      observe = vi.fn();
      unobserve = vi.fn();
      disconnect = vi.fn();
      constructor(_cb: ResizeObserverCallback) {
        RecordingResizeObserver.instances.push(this);
      }
    }
    const original = globalThis.ResizeObserver;
    globalThis.ResizeObserver = RecordingResizeObserver as never;
    try {
      const { unmount } = render(() => <TreeSelect data={data} value={[]} aria-label="Universes" />);
      expect(RecordingResizeObserver.instances.length).toBeGreaterThan(0);
      unmount();
      for (const instance of RecordingResizeObserver.instances) {
        expect(instance.disconnect).toHaveBeenCalled();
      }
    } finally {
      globalThis.ResizeObserver = original;
    }
  });
});
