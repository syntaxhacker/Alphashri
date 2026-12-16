// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { render, screen } from "@solidjs/testing-library";

// Capture the exact props handed to each sibling icon (including size), so a
// dispatch that drops or swaps a prop cannot pass on DOM presence alone.
const mocks = vi.hoisted(() => ({
  sectorProps: [] as Array<{
    sector?: string | null;
    iconKey?: string;
    size?: number;
    class?: string;
  }>,
  indexProps: [] as Array<{
    indexId?: string | null;
    title?: string | null;
    iconKey?: string;
    size?: number;
    class?: string;
  }>,
}));

vi.mock("@/components/search/SectorIcon", () => ({
  SectorIcon: (iconProps: {
    sector?: string | null;
    iconKey?: string;
    size?: number;
    class?: string;
  }) => {
    mocks.sectorProps.push({ ...iconProps });
    return <span data-testid="sector-icon" data-sector={iconProps.sector ?? ""} />;
  },
}));

vi.mock("@/components/search/IndexIcon", () => ({
  IndexIcon: (iconProps: {
    indexId?: string | null;
    title?: string | null;
    iconKey?: string;
    size?: number;
    class?: string;
  }) => {
    mocks.indexProps.push({ ...iconProps });
    return (
      <span
        data-testid="index-icon"
        data-index-id={iconProps.indexId ?? ""}
        data-title={iconProps.title ?? ""}
      />
    );
  },
}));

import { SectorIndexIcon } from "./SectorIndexIcon";
import type { SectorIndexIconProps } from "./SectorIndexIcon";

function renderIcon(props: SectorIndexIconProps) {
  return render(() => <SectorIndexIcon {...props} />);
}

describe("SectorIndexIcon", () => {
  beforeEach(() => {
    mocks.sectorProps.length = 0;
    mocks.indexProps.length = 0;
  });

  test("dispatches sector kind to SectorIcon with sector, size and class", () => {
    renderIcon({ kind: "sector", sector: "Energy", size: 32, class: "extra-class" });

    expect(screen.getByTestId("sector-icon")).toHaveAttribute("data-sector", "Energy");
    expect(mocks.sectorProps).toHaveLength(1);
    expect(mocks.sectorProps[0]).toMatchObject({
      sector: "Energy",
      size: 32,
      class: "extra-class",
    });
    expect(screen.queryByTestId("index-icon")).not.toBeInTheDocument();
    expect(screen.queryByTestId("sector-index-icon-theme")).not.toBeInTheDocument();
  });

  test("dispatches index kind to IndexIcon with indexId, title, size and class", () => {
    renderIcon({
      kind: "index",
      indexId: "NIFTY",
      title: "Nifty 50",
      size: 28,
      class: "index-extra",
    });

    const icon = screen.getByTestId("index-icon");
    expect(icon).toHaveAttribute("data-index-id", "NIFTY");
    expect(icon).toHaveAttribute("data-title", "Nifty 50");
    expect(mocks.indexProps).toHaveLength(1);
    expect(mocks.indexProps[0]).toMatchObject({
      indexId: "NIFTY",
      title: "Nifty 50",
      size: 28,
      class: "index-extra",
    });
    expect(screen.queryByTestId("sector-icon")).not.toBeInTheDocument();
    expect(screen.queryByTestId("sector-index-icon-theme")).not.toBeInTheDocument();
  });

  test("passes null sector/indexId through verbatim so title fallback still resolves", () => {
    const sectorRender = renderIcon({ kind: "sector", sector: null });
    expect(mocks.sectorProps).toHaveLength(1);
    expect(mocks.sectorProps[0].sector).toBeNull();
    sectorRender.unmount();

    renderIcon({ kind: "index", indexId: null, title: "Nifty 50" });
    expect(mocks.indexProps).toHaveLength(1);
    expect(mocks.indexProps[0].indexId).toBeNull();
    expect(mocks.indexProps[0].title).toBe("Nifty 50");
  });

  test("omits size when the caller does not pass one", () => {
    renderIcon({ kind: "sector", sector: "Banking" });

    expect(mocks.sectorProps).toHaveLength(1);
    expect(mocks.sectorProps[0].size).toBeUndefined();
  });

  test("renders the theme fallback glyph (kind initial T, ResultRow glyph classes)", () => {
    renderIcon({ kind: "theme", title: "AI themes" });

    const glyph = screen.getByTestId("sector-index-icon-theme");
    expect(glyph).toHaveTextContent("T");
    expect(glyph).toHaveAttribute("aria-hidden", "true");
    for (const cls of [
      "inline-flex",
      "h-6",
      "w-6",
      "shrink-0",
      "items-center",
      "justify-center",
      "rounded-fin",
      "border-fin-border",
      "bg-fin-surface-alt",
      "text-ui-micro",
      "font-semibold",
      "text-fin-text-muted",
    ]) {
      expect(glyph.className).toContain(cls);
    }
    expect(screen.queryByTestId("sector-icon")).not.toBeInTheDocument();
    expect(screen.queryByTestId("index-icon")).not.toBeInTheDocument();
    expect(mocks.sectorProps).toHaveLength(0);
    expect(mocks.indexProps).toHaveLength(0);
  });

  test("applies size and class to the theme fallback span", () => {
    renderIcon({ kind: "theme", title: "AI themes", size: 40, class: "custom-theme" });

    const glyph = screen.getByTestId("sector-index-icon-theme") as HTMLElement;
    expect(glyph.style.width).toBe("40px");
    expect(glyph.style.height).toBe("40px");
    expect(glyph.className).toContain("custom-theme");
    // The base glyph classes survive alongside the caller's class.
    expect(glyph.className).toContain("border-fin-border");
  });

  test("theme fallback without size carries no inline dimensions", () => {
    renderIcon({ kind: "theme", title: "AI themes" });

    const glyph = screen.getByTestId("sector-index-icon-theme") as HTMLElement;
    expect(glyph.style.width).toBe("");
    expect(glyph.style.height).toBe("");
  });

  test("renders nothing for stock/page/action/etf kinds", () => {
    for (const kind of ["stock", "page", "action", "etf"] as const) {
      const { container, unmount } = renderIcon({
        kind,
        sector: "Energy",
        indexId: "NIFTY",
        title: "Nifty 50",
        size: 24,
      });
      expect(container.innerHTML).toBe("");
      unmount();
    }
    expect(mocks.sectorProps).toHaveLength(0);
    expect(mocks.indexProps).toHaveLength(0);
  });

  test("renders nothing for an unknown kind", () => {
    const { container } = renderIcon({
      kind: "bogus" as SectorIndexIconProps["kind"],
      sector: "Energy",
      title: "Nifty 50",
    });

    expect(container.innerHTML).toBe("");
    expect(screen.queryByTestId("sector-icon")).not.toBeInTheDocument();
    expect(screen.queryByTestId("index-icon")).not.toBeInTheDocument();
    expect(screen.queryByTestId("sector-index-icon-theme")).not.toBeInTheDocument();
  });
});
