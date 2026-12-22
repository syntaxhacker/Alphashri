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

const combo = () => screen.getByRole("combobox");
const tree = () => screen.getByRole("tree");
const item = (label: string) =>
  screen.getByText(label).closest('[role="treeitem"]') as HTMLElement;

async function open() {
  fireEvent.focus(combo());
  await screen.findByRole("tree");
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
});
