// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import type { IndiaTreeNode } from "@/config/indianMarketTree";
import { TreeSelect, type TreeSelectProps } from "./TreeSelect";

const TREE: IndiaTreeNode[] = [
  {
    id: "group-sectors",
    label: "Sectors",
    kind: "group",
    children: [
      { id: "sector-banks", label: "Banks", kind: "sector", hint: "Private banks" },
      {
        id: "sector-it",
        label: "Information Technology",
        kind: "sector",
        hint: "Software services",
      },
    ],
  },
  {
    id: "group-indices",
    label: "Indices",
    kind: "group",
    children: [{ id: "index-nifty", label: "Nifty 50", kind: "index", hint: "Benchmark" }],
  },
];

function renderTree(props: Partial<TreeSelectProps> = {}) {
  const onChange = vi.fn();
  const view = render(() => (
    <TreeSelect
      tree={TREE}
      value={[]}
      onChange={onChange}
      placeholder="Pick sectors"
      testId="tree"
      {...props}
    />
  ));
  return { onChange, ...view };
}

function openPanel() {
  fireEvent.click(screen.getByTestId("tree-trigger"));
}

afterEach(() => cleanup());

describe("TreeSelect", () => {
  it("shows the placeholder closed with no panel", () => {
    renderTree();
    const trigger = screen.getByTestId("tree-trigger");
    expect(trigger).toHaveTextContent("Pick sectors");
    expect(trigger).toHaveAttribute("aria-haspopup", "listbox");
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(trigger.tagName).toBe("BUTTON");
    expect(screen.queryByTestId("tree-panel")).not.toBeInTheDocument();
  });

  it("renders selected chips with +N more overflow", () => {
    renderTree({ value: ["sector-banks", "sector-it", "index-nifty"] });
    expect(screen.getByTestId("tree-chip-sector-banks")).toHaveTextContent("Banks");
    expect(screen.getByTestId("tree-chip-sector-it")).toHaveTextContent("Information Technology");
    expect(screen.queryByTestId("tree-chip-index-nifty")).not.toBeInTheDocument();
    expect(screen.getByTestId("tree-overflow")).toHaveTextContent("+1 more");
  });

  it("keeps chips on one line: labels truncate, overflow and chevron never shrink", () => {
    renderTree({ value: ["sector-banks", "sector-it", "index-nifty"] });
    const trigger = screen.getByTestId("tree-trigger");
    const row = trigger.firstElementChild as HTMLElement;
    expect(row.className).toContain("flex-nowrap");
    expect(row.className).not.toContain("flex-wrap");
    const chip = screen.getByTestId("tree-chip-sector-it");
    expect(chip.className).toContain("min-w-0");
    expect(chip.className).toContain("shrink");
    const label = chip.firstElementChild as HTMLElement;
    expect(label.className).toContain("min-w-0");
    expect(label.className).toContain("truncate");
    expect(label).toHaveAttribute("title", "Information Technology");
    expect(screen.getByTestId("tree-overflow").className).toContain("shrink-0");
    expect((trigger.lastElementChild as HTMLElement).className).toContain("shrink-0");
  });

  it("chip × removes that id without toggling the panel", () => {
    const { onChange } = renderTree({ value: ["sector-banks"] });
    fireEvent.click(screen.getByTestId("tree-chip-remove-sector-banks"));
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith([]);
    expect(screen.queryByTestId("tree-panel")).not.toBeInTheDocument();
    expect(screen.getByTestId("tree-trigger")).toHaveAttribute("aria-expanded", "false");
  });

  it("opens the panel listing root groups with leaf counts and focuses search", async () => {
    renderTree();
    openPanel();
    expect(screen.getByTestId("tree-panel")).toBeInTheDocument();
    expect(screen.getByTestId("tree-trigger")).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByTestId("tree-group-group-sectors")).toHaveTextContent("Sectors");
    expect(screen.getByTestId("tree-group-group-indices")).toHaveTextContent("Indices");
    expect(screen.getByTestId("tree-count-group-sectors")).toHaveTextContent("2");
    expect(screen.getByTestId("tree-count-group-sectors").className).toContain(
      "text-fin-text-muted",
    );
    expect(screen.getByTestId("tree-count-group-indices")).toHaveTextContent("1");
    await waitFor(() => expect(screen.getByTestId("tree-search")).toHaveFocus());
  });

  it("group toggle collapses and expands without selecting descendants", () => {
    const { onChange } = renderTree();
    openPanel();
    expect(screen.getByTestId("tree-leaf-sector-banks")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("tree-toggle-group-sectors"));
    expect(screen.queryByTestId("tree-leaf-sector-banks")).not.toBeInTheDocument();
    expect(screen.getByTestId("tree-group-group-sectors")).toHaveAttribute(
      "aria-expanded",
      "false",
    );
    expect(screen.getByTestId("tree-leaf-index-nifty")).toBeInTheDocument();
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("tree-toggle-group-sectors"));
    expect(screen.getByTestId("tree-leaf-sector-banks")).toBeInTheDocument();
    expect(onChange).not.toHaveBeenCalled();
  });

  it("leaf click appends a new id and removes a selected id", () => {
    const add = renderTree({ value: ["sector-it"] });
    openPanel();
    const leaf = screen.getByTestId("tree-leaf-sector-banks");
    expect(leaf.tagName).toBe("BUTTON");
    expect(leaf).toHaveAttribute("type", "button");
    fireEvent.click(leaf);
    expect(add.onChange).toHaveBeenCalledWith(["sector-it", "sector-banks"]);
    add.unmount();

    const remove = renderTree({ value: ["sector-banks"] });
    openPanel();
    fireEvent.click(screen.getByTestId("tree-leaf-sector-banks"));
    expect(remove.onChange).toHaveBeenCalledWith([]);
  });

  it("selected leaf paints the success checkbox token and shows its hint", () => {
    renderTree({ value: ["sector-banks"] });
    openPanel();
    const leaf = screen.getByTestId("tree-leaf-sector-banks");
    expect(leaf).toHaveAttribute("aria-pressed", "true");
    expect(leaf.querySelector('[data-part="tree-select-checkbox"]')?.className).toContain(
      "bg-fin-positive",
    );
    expect(leaf).toHaveTextContent("Private banks");
    expect(leaf.querySelector('[title="Private banks"]')).not.toBeNull();
    const unselected = screen.getByTestId("tree-leaf-sector-it");
    expect(unselected).toHaveAttribute("aria-pressed", "false");
    expect(unselected.querySelector('[data-part="tree-select-checkbox"]')?.className).toContain(
      "border-fin-border-control",
    );
  });

  it("search filters leaves case-insensitively by label and hint, keeps ancestors, clearing restores", () => {
    renderTree();
    openPanel();
    fireEvent.input(screen.getByTestId("tree-search"), { target: { value: "BANK" } });
    expect(screen.getByTestId("tree-leaf-sector-banks")).toBeInTheDocument();
    expect(screen.queryByTestId("tree-leaf-sector-it")).not.toBeInTheDocument();
    expect(screen.getByTestId("tree-group-group-sectors")).toBeInTheDocument();
    expect(screen.queryByTestId("tree-group-group-indices")).not.toBeInTheDocument();

    fireEvent.input(screen.getByTestId("tree-search"), { target: { value: "software" } });
    expect(screen.getByTestId("tree-leaf-sector-it")).toBeInTheDocument();
    expect(screen.queryByTestId("tree-leaf-sector-banks")).not.toBeInTheDocument();

    fireEvent.input(screen.getByTestId("tree-search"), { target: { value: "" } });
    expect(screen.getByTestId("tree-leaf-sector-banks")).toBeInTheDocument();
    expect(screen.getByTestId("tree-leaf-index-nifty")).toBeInTheDocument();
  });

  it("search auto-expands a collapsed ancestor", () => {
    renderTree();
    openPanel();
    fireEvent.click(screen.getByTestId("tree-toggle-group-sectors"));
    expect(screen.queryByTestId("tree-leaf-sector-banks")).not.toBeInTheDocument();
    fireEvent.input(screen.getByTestId("tree-search"), { target: { value: "bank" } });
    expect(screen.getByTestId("tree-leaf-sector-banks")).toBeInTheDocument();
  });

  it("Clear empties the selection and is disabled when empty", () => {
    const withValue = renderTree({ value: ["sector-banks"] });
    openPanel();
    expect(screen.getByTestId("tree-selected-count")).toHaveTextContent("1 selected");
    fireEvent.click(screen.getByTestId("tree-clear"));
    expect(withValue.onChange).toHaveBeenCalledWith([]);
    withValue.unmount();

    renderTree({ value: [] });
    openPanel();
    expect(screen.getByTestId("tree-selected-count")).toHaveTextContent("0 selected");
    expect(screen.getByTestId("tree-clear")).toBeDisabled();
  });

  it("Done and Escape close the panel", () => {
    renderTree();
    openPanel();
    fireEvent.click(screen.getByTestId("tree-done"));
    expect(screen.queryByTestId("tree-panel")).not.toBeInTheDocument();
    expect(screen.getByTestId("tree-trigger")).toHaveAttribute("aria-expanded", "false");

    openPanel();
    expect(screen.getByTestId("tree-panel")).toBeInTheDocument();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByTestId("tree-panel")).not.toBeInTheDocument();
  });

  it("leaf picks with a conditional lazy value getter emit no outside-root warnings", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      // Mirrors ConnectionsView: value is a conditional expression over a signal,
      // which the compiler wraps in a memo created on every getter read.
      const [sourceId, setSourceId] = createSignal("sector-it");
      const onChange = vi.fn((next: string[]) => setSourceId(next[next.length - 1] ?? ""));
      render(() => (
        <TreeSelect
          tree={TREE}
          value={sourceId() ? [sourceId()] : []}
          onChange={onChange}
          testId="tree"
        />
      ));
      openPanel();
      fireEvent.click(screen.getByTestId("tree-leaf-sector-banks"));
      expect(onChange).toHaveBeenCalledWith(["sector-it", "sector-banks"]);
      fireEvent.click(screen.getByTestId("tree-toggle-group-sectors"));
      fireEvent.click(screen.getByTestId("tree-toggle-group-sectors"));
      fireEvent.click(screen.getByTestId("tree-leaf-sector-banks"));
      expect(onChange).toHaveBeenCalledWith([]);
      fireEvent.click(screen.getByTestId("tree-leaf-sector-it"));
      expect(onChange).toHaveBeenCalledWith(["sector-it"]);
      fireEvent.click(screen.getByTestId("tree-chip-remove-sector-it"));
      expect(onChange).toHaveBeenCalledWith([]);
      const outsideRoot = warn.mock.calls.filter((c) =>
        String(c[0] ?? "").includes("computations created outside"),
      );
      expect(outsideRoot).toEqual([]);
    } finally {
      warn.mockRestore();
    }
  });

  it("click-outside closes while a mousedown inside the panel does not", () => {
    renderTree();
    openPanel();
    fireEvent.mouseDown(screen.getByTestId("tree-panel"));
    expect(screen.getByTestId("tree-panel")).toBeInTheDocument();
    fireEvent.mouseDown(document.body);
    expect(screen.queryByTestId("tree-panel")).not.toBeInTheDocument();
  });
});
