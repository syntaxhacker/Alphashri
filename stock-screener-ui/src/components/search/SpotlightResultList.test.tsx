// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import type { SpotlightGroup, SpotlightItem } from "./spotlightTypes";

// Mirrors the real row's DOM contract (role=option, id names the item,
// aria-selected carries `active`) and fires the exact callbacks it was
// handed, so a wiring regression in the list cannot pass unnoticed.
vi.mock("./SpotlightResultRow", () => ({
  SpotlightResultRow: (rowProps: {
    item: SpotlightItem;
    active: boolean;
    onHover: (id: string) => void;
    onPick: (item: SpotlightItem) => void;
  }) => (
    <div
      role="option"
      id={`spotlight-option-${rowProps.item.id}`}
      data-testid={`spotlight-row-${rowProps.item.id}`}
      aria-selected={rowProps.active}
      onMouseEnter={() => rowProps.onHover(rowProps.item.id)}
      onClick={() => rowProps.onPick(rowProps.item)}
    >
      {rowProps.item.title}
    </div>
  ),
}));

import { SpotlightResultList } from "./SpotlightResultList";

function makeItem(overrides: Partial<SpotlightItem> = {}): SpotlightItem {
  return {
    id: "stock:reliance",
    kind: "stock",
    title: "Reliance Industries",
    symbol: "RELIANCE",
    keywords: "reliance oil",
    ...overrides,
  };
}

function makeGroup(
  label: string,
  items: SpotlightItem[],
  kind: SpotlightGroup["kind"] = "stock",
): SpotlightGroup {
  return { kind, label, items };
}

function stubRect(el: HTMLElement, top: number, bottom: number) {
  Object.defineProperty(el, "getBoundingClientRect", {
    configurable: true,
    value: () =>
      ({
        top,
        bottom,
        left: 0,
        right: 100,
        width: 100,
        height: bottom - top,
        x: 0,
        y: top,
        toJSON: () => ({}),
      }) as unknown as DOMRect,
  });
}

const reliance = makeItem();
const tcs = makeItem({
  id: "stock:tcs",
  title: "Tata Consultancy",
  symbol: "TCS",
  keywords: "tcs",
});
const energyWatchlist = makeItem({
  id: "watchlist:energy",
  title: "Energy watchlist",
  keywords: "energy",
});

describe("SpotlightResultList", () => {
  afterEach(() => cleanup());

  test("renders non-empty groups in order under a labelled listbox, skipping empty groups", () => {
    render(() => (
      <SpotlightResultList
        groups={[
          makeGroup("Stocks", [reliance, tcs]),
          makeGroup("Sectors", []),
          makeGroup("Watchlists", [energyWatchlist], "recent"),
        ]}
        activeId={null}
        onHover={vi.fn()}
        onPick={vi.fn()}
        query=""
      />
    ));

    const listbox = screen.getByRole("listbox", { name: "Search results" });
    expect(listbox).toHaveAttribute("id", "spotlight-listbox");
    expect(listbox.className).toContain("max-h-[min(420px,70vh)]");
    expect(listbox.className).toContain("overflow-y-auto");
    expect(listbox.className).toContain("[scrollbar-width:thin]");

    const groups = screen.getAllByRole("group");
    expect(groups.map((g) => g.getAttribute("aria-labelledby"))).toEqual([
      "spotlight-group-label-stock",
      "spotlight-group-label-recent",
    ]);
    expect(groups.map((g) => g.hasAttribute("aria-label"))).toEqual([false, false]);

    const header = screen.getByText("Stocks");
    expect(header).toHaveAttribute("id", "spotlight-group-label-stock");
    expect(screen.getByRole("group", { name: "Stocks" })).toBe(groups[0]);
    expect(header.className).toContain("text-ui-micro");
    expect(header.className).toContain("uppercase");
    expect(header.className).toContain("text-fin-text-muted");

    const rows = screen.getAllByTestId(/^spotlight-row-/);
    expect(rows.map((r) => r.getAttribute("data-testid"))).toEqual([
      "spotlight-row-stock:reliance",
      "spotlight-row-stock:tcs",
      "spotlight-row-watchlist:energy",
    ]);
    expect(rows.map((r) => r.textContent)).toEqual([
      "Reliance Industries",
      "Tata Consultancy",
      "Energy watchlist",
    ]);
    // No active item: every row reports unselected, including in the 2nd group.
    expect(rows.map((r) => r.getAttribute("aria-selected"))).toEqual(["false", "false", "false"]);
  });

  test("passes active=true only to the row matching activeId", () => {
    render(() => (
      <SpotlightResultList
        groups={[makeGroup("Stocks", [reliance, tcs])]}
        activeId={tcs.id}
        onHover={vi.fn()}
        onPick={vi.fn()}
        query="tata"
      />
    ));

    expect(screen.getByTestId("spotlight-row-stock:reliance")).toHaveAttribute(
      "aria-selected",
      "false",
    );
    expect(screen.getByTestId("spotlight-row-stock:tcs")).toHaveAttribute("aria-selected", "true");
  });

  test("wires hover and pick through to the row callbacks with the row payload", () => {
    const onHover = vi.fn();
    const onPick = vi.fn();
    render(() => (
      <SpotlightResultList
        groups={[makeGroup("Stocks", [reliance, tcs])]}
        activeId={null}
        onHover={onHover}
        onPick={onPick}
        query="ta"
      />
    ));

    fireEvent.mouseEnter(screen.getByTestId("spotlight-row-stock:tcs"));
    expect(onHover).toHaveBeenCalledTimes(1);
    expect(onHover).toHaveBeenCalledWith("stock:tcs");

    fireEvent.click(screen.getByTestId("spotlight-row-stock:reliance"));
    expect(onPick).toHaveBeenCalledTimes(1);
    expect(onPick).toHaveBeenCalledWith(reliance);
  });

  test("renders nothing when the query is empty and there are no non-empty groups", () => {
    const { container } = render(() => (
      <SpotlightResultList
        groups={[]}
        activeId={null}
        onHover={vi.fn()}
        onPick={vi.fn()}
        query=""
      />
    ));
    expect(container.querySelector('[role="listbox"]')).toBeNull();

    cleanup();
    const second = render(() => (
      <SpotlightResultList
        groups={[makeGroup("Sectors", [])]}
        activeId={null}
        onHover={vi.fn()}
        onPick={vi.fn()}
        query="   "
      />
    ));
    expect(second.container.querySelector('[role="listbox"]')).toBeNull();
    expect(screen.queryByText("Sectors")).not.toBeInTheDocument();
    expect(screen.queryByTestId(/^spotlight-row-/)).not.toBeInTheDocument();
  });

  test("keeps an empty listbox with a min-height for a non-empty query and no groups", () => {
    render(() => (
      <SpotlightResultList
        groups={[makeGroup("Sectors", [])]}
        activeId={null}
        onHover={vi.fn()}
        onPick={vi.fn()}
        query="zzzz"
      />
    ));

    const listbox = screen.getByRole("listbox", { name: "Search results" });
    expect(listbox.className).toContain("min-h-12");
    expect(screen.queryAllByRole("group")).toHaveLength(0);
    expect(screen.queryByTestId(/^spotlight-row-/)).not.toBeInTheDocument();
    // The palette owns the "no results" copy, so the list renders no text.
    expect(listbox.textContent).toBe("");
  });

  test("scrolls the active row into view with block nearest when activeId changes", async () => {
    const scrollIntoView = vi.fn();
    Object.defineProperty(Element.prototype, "scrollIntoView", {
      value: scrollIntoView,
      writable: true,
      configurable: true,
    });
    try {
      const [activeId, setActiveId] = createSignal<string | null>("stock:reliance");
      render(() => (
        <SpotlightResultList
          groups={[makeGroup("Stocks", [reliance, tcs, energyWatchlist])]}
          activeId={activeId()}
          onHover={vi.fn()}
          onPick={vi.fn()}
          query="ta"
        />
      ));

      // Active row sits below the list viewport: scrolling is required.
      stubRect(screen.getByRole("listbox", { name: "Search results" }), 0, 200);
      stubRect(screen.getByTestId("spotlight-row-stock:tcs"), 500, 540);

      scrollIntoView.mockClear();
      setActiveId(tcs.id);
      await waitFor(() => expect(scrollIntoView).toHaveBeenCalledTimes(1));
      expect(scrollIntoView).toHaveBeenCalledWith({ block: "nearest" });
      const target = scrollIntoView.mock.contexts[0] as unknown as HTMLElement;
      expect(target).toBe(screen.getByTestId("spotlight-row-stock:tcs"));
      expect(target.id).toBe("spotlight-option-stock:tcs");
    } finally {
      delete (Element.prototype as unknown as Record<string, unknown>).scrollIntoView;
    }
  });

  test("does not throw when scrollIntoView is unavailable (jsdom/happy-dom gap)", async () => {
    const elementProto = Element.prototype as unknown as Record<string, unknown>;
    const htmlProto = HTMLElement.prototype as unknown as Record<string, unknown>;
    const originalElement = elementProto.scrollIntoView;
    const originalHtml = htmlProto.scrollIntoView;
    delete elementProto.scrollIntoView;
    delete htmlProto.scrollIntoView;
    try {
      const [activeId, setActiveId] = createSignal<string | null>(null);
      render(() => (
        <SpotlightResultList
          groups={[makeGroup("Stocks", [reliance, tcs])]}
          activeId={activeId()}
          onHover={vi.fn()}
          onPick={vi.fn()}
          query="ta"
        />
      ));

      setActiveId(tcs.id);
      await waitFor(() =>
        expect(screen.getByTestId("spotlight-row-stock:tcs")).toHaveAttribute(
          "aria-selected",
          "true",
        ),
      );
    } finally {
      if (typeof originalElement === "function") {
        Object.defineProperty(Element.prototype, "scrollIntoView", {
          value: originalElement,
          writable: true,
          configurable: true,
        });
      }
      if (typeof originalHtml === "function") {
        Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
          value: originalHtml,
          writable: true,
          configurable: true,
        });
      }
    }
  });

  test("does not scroll when the active row is already inside the list viewport", async () => {
    const scrollIntoView = vi.fn();
    Object.defineProperty(Element.prototype, "scrollIntoView", {
      value: scrollIntoView,
      writable: true,
      configurable: true,
    });
    try {
      const [activeId, setActiveId] = createSignal<string | null>("stock:reliance");
      render(() => (
        <SpotlightResultList
          groups={[makeGroup("Stocks", [reliance, tcs])]}
          activeId={activeId()}
          onHover={vi.fn()}
          onPick={vi.fn()}
          query="ta"
        />
      ));

      stubRect(screen.getByRole("listbox", { name: "Search results" }), 0, 200);
      stubRect(screen.getByTestId("spotlight-row-stock:tcs"), 20, 60);

      scrollIntoView.mockClear();
      setActiveId(tcs.id);
      // Settle on the re-rendered active row, then prove no scroll happened.
      await waitFor(() =>
        expect(screen.getByTestId("spotlight-row-stock:tcs")).toHaveAttribute(
          "aria-selected",
          "true",
        ),
      );
      expect(scrollIntoView).not.toHaveBeenCalled();
    } finally {
      delete (Element.prototype as unknown as Record<string, unknown>).scrollIntoView;
    }
  });

  test("keeps row DOM nodes when groups are rebuilt with identical ids and fields", async () => {
    const [groups, setGroups] = createSignal<SpotlightGroup[]>([
      makeGroup("Stocks", [reliance, tcs]),
    ]);
    render(() => (
      <SpotlightResultList
        groups={groups()}
        activeId={null}
        onHover={vi.fn()}
        onPick={vi.fn()}
        query="ta"
      />
    ));

    const relianceRow = screen.getByTestId("spotlight-row-stock:reliance");
    const tcsRow = screen.getByTestId("spotlight-row-stock:tcs");

    // Fresh group/item objects, identical content: rows must not remount.
    setGroups([
      makeGroup("Stocks", [
        makeItem(),
        makeItem({ id: "stock:tcs", title: "Tata Consultancy", symbol: "TCS", keywords: "tcs" }),
      ]),
    ]);

    await waitFor(() => expect(screen.getByTestId("spotlight-row-stock:tcs")).toBe(tcsRow));
    expect(screen.getByTestId("spotlight-row-stock:reliance")).toBe(relianceRow);
    expect(screen.getByTestId("spotlight-row-stock:tcs")).toHaveTextContent("Tata Consultancy");
  });

  test("propagates a changed item field instead of serving the stale row", async () => {
    const [groups, setGroups] = createSignal<SpotlightGroup[]>([
      makeGroup("Stocks", [reliance, tcs]),
    ]);
    render(() => (
      <SpotlightResultList
        groups={groups()}
        activeId={null}
        onHover={vi.fn()}
        onPick={vi.fn()}
        query="ta"
      />
    ));

    setGroups([
      makeGroup("Stocks", [
        reliance,
        makeItem({
          id: "stock:tcs",
          title: "Tata Consultancy Services",
          symbol: "TCS",
          keywords: "tcs",
        }),
      ]),
    ]);

    await waitFor(() =>
      expect(screen.getByTestId("spotlight-row-stock:tcs").textContent).toBe(
        "Tata Consultancy Services",
      ),
    );
  });
});
