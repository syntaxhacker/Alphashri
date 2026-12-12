// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { createSignal } from "solid-js";
import { describe, expect, test, vi } from "vitest";
import { fireEvent, render, screen } from "@solidjs/testing-library";
import { logoUrl } from "@/config/logos";
import { SpotlightResultRow } from "./SpotlightResultRow";
import type { SpotlightItem } from "./spotlightTypes";

const stockItem: SpotlightItem = {
  id: "stock:NSE:RELIANCE",
  kind: "stock",
  title: "Reliance Industries",
  subtitle: "RELIANCE · NSE · Energy",
  symbol: "RELIANCE",
  exchange: "NSE",
  sector: "Energy",
  logoid: "reliance-industries",
  keywords: "reliance reli industries energy",
};

const sectorItem: SpotlightItem = {
  id: "sector:Energy",
  kind: "sector",
  title: "Energy",
  subtitle: "Sector",
  memberCount: 42,
  keywords: "energy sector",
};

const indexItem: SpotlightItem = {
  id: "index:NIFTY",
  kind: "index",
  title: "Nifty 50",
  subtitle: "NSE · Equity Index",
  symbol: "NIFTY",
  keywords: "nifty 50 nse index",
};

const themeItem: SpotlightItem = {
  id: "theme:Artificial Intelligence",
  kind: "theme",
  title: "Artificial Intelligence",
  subtitle: "Theme",
  memberCount: 18,
  keywords: "artificial intelligence ai theme",
};

const renderRow = (item: SpotlightItem, active = false) => {
  const onHover = vi.fn();
  const onPick = vi.fn();
  const utils = render(() => (
    <SpotlightResultRow item={item} active={active} onHover={onHover} onPick={onPick} />
  ));
  return { ...utils, onHover, onPick, row: screen.getByTestId("spotlight-row") };
};

describe("SpotlightResultRow", () => {
  test("identifies the row as the option for its raw (colon-bearing) id and kind", () => {
    const { row } = renderRow(stockItem);
    expect(row.getAttribute("role")).toBe("option");
    expect(row.id).toBe("spotlight-option-stock:NSE:RELIANCE");
    expect(row).toHaveAttribute("data-kind", "stock");
  });

  test("renders title, subtitle and the sector kind chip", () => {
    renderRow(sectorItem);
    expect(screen.getByTestId("spotlight-row-title")).toHaveTextContent("Energy");
    expect(screen.getByTestId("spotlight-row-title").className).toContain("text-ui-body");
    expect(screen.getByTestId("spotlight-row-subtitle")).toHaveTextContent("Sector");
    expect(screen.getByTestId("spotlight-row-subtitle").className).toContain("text-ui-micro");
    expect(screen.getByTestId("spotlight-kind-chip")).toHaveTextContent("Sector");
  });

  test("omits the subtitle line when the item has none", () => {
    renderRow({ ...sectorItem, subtitle: undefined });
    expect(screen.queryByTestId("spotlight-row-subtitle")).not.toBeInTheDocument();
  });

  test("shows the stored logo when a stock has a logoid", () => {
    renderRow(stockItem);
    const img = screen.getByTestId("spotlight-row-logo") as HTMLImageElement;
    expect(img.getAttribute("src")).toBe(logoUrl("reliance-industries"));
    expect(img.alt).toBe("RELIANCE");
    expect(screen.queryByTestId("spotlight-row-avatar")).not.toBeInTheDocument();
    expect(screen.queryByTestId("sector-icon")).not.toBeInTheDocument();
    expect(screen.queryByTestId("index-icon")).not.toBeInTheDocument();
    expect(screen.queryByTestId("spotlight-row-kind-glyph")).not.toBeInTheDocument();
  });

  test("falls back to symbol initials (and no img) without a logoid", () => {
    renderRow({ ...stockItem, logoid: undefined });
    expect(screen.queryByTestId("spotlight-row-logo")).not.toBeInTheDocument();
    const avatar = screen.getByTestId("spotlight-row-avatar");
    expect(avatar).toHaveTextContent("RE");
    expect(avatar).toHaveAttribute("data-fallback", "initials");
  });

  test("swaps a broken logo img for the initials avatar on error", () => {
    renderRow(stockItem);
    fireEvent.error(screen.getByTestId("spotlight-row-logo"));
    expect(screen.queryByTestId("spotlight-row-logo")).not.toBeInTheDocument();
    expect(screen.getByTestId("spotlight-row-avatar")).toHaveTextContent("RE");
  });

  test("renders the mapped sector icon (no glyph/img) on the left for sector rows", () => {
    renderRow({ ...sectorItem, id: "sector:Finance", title: "Finance", sector: "Finance" });
    expect(screen.queryByTestId("spotlight-row-logo")).not.toBeInTheDocument();
    expect(screen.queryByTestId("spotlight-row-avatar")).not.toBeInTheDocument();
    expect(screen.queryByTestId("spotlight-row-kind-glyph")).not.toBeInTheDocument();
    expect(screen.queryByTestId("index-icon")).not.toBeInTheDocument();
    const icon = screen.getByTestId("sector-icon");
    expect(icon.textContent).toBe("");
    expect(icon).toHaveAttribute("data-icon-key", "landmark");
    expect(icon).toHaveAttribute("aria-hidden", "true");
    expect(icon.getAttribute("width")).toBe("18");
    expect(icon.getAttribute("height")).toBe("18");
    expect(icon.getAttribute("class")).toContain("shrink-0");
    expect(icon.getAttribute("class")).toContain("text-fin-text-muted");
    const slot = icon.parentElement;
    expect(slot?.tagName).toBe("SPAN");
    expect(slot).toHaveAttribute("aria-hidden", "true");
    expect(slot?.className).toContain("inline-flex");
    expect(slot?.className).toContain("h-6");
    expect(slot?.className).toContain("w-6");
    expect(slot?.className).toContain("shrink-0");
    expect(slot?.className).toContain("items-center");
    expect(slot?.className).toContain("justify-center");
    expect(screen.getByTestId("spotlight-kind-chip")).toHaveTextContent("Sector");
  });

  test("renders the mapped index icon (no glyph/img) on the left for index rows", () => {
    renderRow({
      ...indexItem,
      id: "index:nifty500",
      title: "Nifty 500",
      symbol: undefined,
    });
    expect(screen.queryByTestId("spotlight-row-logo")).not.toBeInTheDocument();
    expect(screen.queryByTestId("spotlight-row-avatar")).not.toBeInTheDocument();
    expect(screen.queryByTestId("spotlight-row-kind-glyph")).not.toBeInTheDocument();
    expect(screen.queryByTestId("sector-icon")).not.toBeInTheDocument();
    const icon = screen.getByTestId("index-icon");
    expect(icon.textContent).toBe("");
    expect(icon).toHaveAttribute("data-icon-key", "bar-chart");
    expect(icon).toHaveAttribute("aria-hidden", "true");
    expect(icon.getAttribute("width")).toBe("18");
    expect(icon.getAttribute("height")).toBe("18");
    expect(icon.getAttribute("class")).toContain("shrink-0");
    expect(icon.getAttribute("class")).toContain("text-fin-text-muted");
    const slot = icon.parentElement;
    expect(slot?.tagName).toBe("SPAN");
    expect(slot).toHaveAttribute("aria-hidden", "true");
    expect(slot?.className).toContain("inline-flex");
    expect(slot?.className).toContain("h-6");
    expect(slot?.className).toContain("w-6");
    expect(slot?.className).toContain("shrink-0");
    expect(slot?.className).toContain("items-center");
    expect(slot?.className).toContain("justify-center");
    expect(screen.getByTestId("spotlight-kind-chip")).toHaveTextContent("Index");
  });

  test("theme rows still show the kind-initial glyph on the left", () => {
    renderRow(themeItem);
    expect(screen.queryByTestId("sector-icon")).not.toBeInTheDocument();
    expect(screen.queryByTestId("index-icon")).not.toBeInTheDocument();
    expect(screen.queryByTestId("spotlight-row-logo")).not.toBeInTheDocument();
    expect(screen.queryByTestId("spotlight-row-avatar")).not.toBeInTheDocument();
    const glyph = screen.getByTestId("spotlight-row-kind-glyph");
    expect(glyph).toHaveTextContent("T");
    expect(glyph).toHaveAttribute("data-fallback", "kind-initial");
    expect(glyph).toHaveAttribute("aria-hidden", "true");
    expect(screen.getByTestId("spotlight-kind-chip")).toHaveTextContent("Theme");
  });

  test("does not render the kind chip for stock rows", () => {
    renderRow(stockItem);
    expect(screen.queryByTestId("spotlight-kind-chip")).not.toBeInTheDocument();
  });

  test("marks the active row with aria-selected and the surface-alt wash + rail", () => {
    // Solid has no rerender(); drive the prop from a signal instead.
    let setActive!: (v: boolean) => void;
    function Harness() {
      const [active, set] = createSignal(true);
      setActive = set;
      return (
        <SpotlightResultRow item={stockItem} active={active()} onHover={vi.fn()} onPick={vi.fn()} />
      );
    }
    render(() => <Harness />);
    const row = screen.getByTestId("spotlight-row");
    expect(row).toHaveAttribute("aria-selected", "true");
    expect(row.className).toContain("bg-fin-surface-alt");
    expect(row.className).toContain("border-fin-primary");

    setActive(false);
    expect(row).toHaveAttribute("aria-selected", "false");
    expect(row.className).toContain("border-transparent");
    expect(row.className).not.toContain("border-fin-primary");
  });

  test("reports hover with the item id", () => {
    const { row, onHover } = renderRow(stockItem);
    fireEvent.mouseEnter(row);
    expect(onHover).toHaveBeenCalledTimes(1);
    expect(onHover.mock.calls[0][0]).toBe("stock:NSE:RELIANCE");
  });

  test("picks the whole item on click", () => {
    const { row, onPick } = renderRow(sectorItem);
    fireEvent.click(row);
    expect(onPick).toHaveBeenCalledTimes(1);
    expect(onPick.mock.calls[0][0]).toBe(sectorItem);
  });

  test("displays memberCount when present, including zero, and omits it when absent", () => {
    const first = renderRow(sectorItem);
    expect(screen.getByTestId("spotlight-member-count")).toHaveTextContent("42");
    first.unmount();

    const second = renderRow({ ...sectorItem, memberCount: 0 });
    expect(screen.getByTestId("spotlight-member-count")).toHaveTextContent("0");
    second.unmount();

    renderRow({ ...stockItem, id: "stock:NSE:SBIN", symbol: "SBIN", title: "State Bank of India" });
    expect(screen.queryByTestId("spotlight-member-count")).not.toBeInTheDocument();
  });

  test("aria-label prefixes the symbol for a logo stock row", () => {
    const { row } = renderRow(stockItem);
    expect(row).toHaveAttribute(
      "aria-label",
      "RELIANCE: Reliance Industries, RELIANCE · NSE · Energy, Stock",
    );
    expect(
      screen.getByRole("option", {
        name: "RELIANCE: Reliance Industries, RELIANCE · NSE · Energy, Stock",
      }),
    ).toBe(row);
  });

  test("aria-label still announces the symbol on an avatar row whose subtitle omits it", () => {
    const { row } = renderRow({ ...stockItem, logoid: undefined, subtitle: "NSE · Energy" });
    expect(screen.getByTestId("spotlight-row-avatar")).toBeInTheDocument();
    expect(row).toHaveAttribute(
      "aria-label",
      "RELIANCE: Reliance Industries, NSE · Energy, Stock",
    );
  });

  test("aria-label omits the symbol prefix when the item has no symbol", () => {
    const { row } = renderRow({
      ...stockItem,
      symbol: undefined,
      logoid: undefined,
      subtitle: "Energy",
    });
    expect(row).toHaveAttribute("aria-label", "Reliance Industries, Energy, Stock");
  });

  test("aria-label spells out memberCount for a sector, even when the subtitle states the count", () => {
    const { row } = renderRow({ ...sectorItem, subtitle: "42 stocks" });
    expect(row).toHaveAttribute("aria-label", "Energy, 42 stocks, Sector, 42 members");
  });

  test("aria-label composes symbol, title, subtitle and kind for an index row", () => {
    const { row } = renderRow(indexItem);
    expect(row).toHaveAttribute("aria-label", "NIFTY: Nifty 50, NSE · Equity Index, Index");
  });
});
