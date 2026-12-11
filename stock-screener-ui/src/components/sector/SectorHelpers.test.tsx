// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup } from "@solidjs/testing-library";
import "@testing-library/jest-dom/vitest";
import {
  SECTOR_TREEMAP_FILLS,
  SECTOR_TREEMAP_INK,
  SectorTreemap,
  getSectorColor,
} from "./SectorHelpers";
import {
  SECTOR_GREEN,
  SECTOR_LIGHT_GREEN,
  SECTOR_LIGHT_RED,
  SECTOR_NEUTRAL,
  SECTOR_RED,
  SECTOR_STRONG_GREEN,
  SECTOR_STRONG_RED,
  TEXT_ON_ACCENT,
} from "@/ui/palette";
import { contrastRatio } from "@/utils/contrast";
import type { SectorItem } from "../../types/sector";
import { setupBrowserMocks } from "../../test-utils/setupBrowser";

beforeEach(() => setupBrowserMocks());
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function makeSector(overrides: Partial<SectorItem> = {}): SectorItem {
  return {
    sector: "IT",
    avg_change: 1.5,
    stock_count: 50,
    advances: 30,
    declines: 20,
    avg_rsi: 55,
    avg_adx: 22,
    top_movers: "TCS, INFY",
    ...overrides,
  };
}

describe("SectorTreemap", () => {
  it("renders treemap container", () => {
    const sectors = [makeSector({ sector: "IT", avg_change: 2.5 })];
    render(() => <SectorTreemap sectors={sectors} />);
    const container = document.querySelector('[style*="display: grid"]');
    expect(container).toBeInTheDocument();
  });

  it("renders treemap tiles with sector names", () => {
    const sectors = [
      makeSector({ sector: "IT", avg_change: 2.5 }),
      makeSector({ sector: "Banking", avg_change: -1.0 }),
    ];
    render(() => <SectorTreemap sectors={sectors} />);
    expect(screen.getByText("IT")).toBeInTheDocument();
    expect(screen.getByText("Banking")).toBeInTheDocument();
  });

  it("renders treemap tiles with percentage change", () => {
    const sectors = [makeSector({ sector: "IT", avg_change: 2.5 })];
    render(() => <SectorTreemap sectors={sectors} />);
    expect(screen.getByText("+2.50%")).toBeInTheDocument();
  });

  it("renders treemap tiles with stock count", () => {
    const sectors = [makeSector({ sector: "IT", stock_count: 50 })];
    render(() => <SectorTreemap sectors={sectors} />);
    expect(screen.getByText(/Stocks 50/)).toBeInTheDocument();
  });

  it("renders treemap tiles with advance/decline ratio", () => {
    const sectors = [makeSector({ sector: "IT", advances: 30, declines: 20 })];
    render(() => <SectorTreemap sectors={sectors} />);
    expect(screen.getByText("30 / 20")).toBeInTheDocument();
  });

  it("renders top sector tile with rank badge", () => {
    const sectors = [
      makeSector({ sector: "IT", avg_change: 2.5 }),
      makeSector({ sector: "Banking", avg_change: -1.0 }),
    ];
    render(() => <SectorTreemap sectors={sectors} />);
    expect(screen.getByText("#1")).toBeInTheDocument();
  });

  it("top sector tile has larger min-height (span 2 rows)", () => {
    const sectors = [makeSector({ sector: "IT", avg_change: 2.5 })];
    const { container } = render(() => <SectorTreemap sectors={sectors} />);
    const tile = container.querySelector('[style*="min-height: 212"]');
    expect(tile).toBeInTheDocument();
    expect(tile?.textContent).toContain("IT");
  });

  it("applies color coding based on change intensity", () => {
    const sectors = [
      makeSector({ sector: "StrongUp", avg_change: 3.0 }),
      makeSector({ sector: "StrongDown", avg_change: -3.0 }),
      makeSector({ sector: "Neutral", avg_change: 0.0 }),
    ];
    render(() => <SectorTreemap sectors={sectors} />);
    expect(screen.getByText("StrongUp")).toBeInTheDocument();
    expect(screen.getByText("StrongDown")).toBeInTheDocument();
    expect(screen.getByText("Neutral")).toBeInTheDocument();
  });

  it("handles empty sectors gracefully", () => {
    const { container } = render(() => <SectorTreemap sectors={[]} />);
    const grid = container.querySelector('[style*="display: grid"]');
    expect(grid).toBeInTheDocument();
  });
});

describe("SectorTreemap — single-ink contrast pairs", () => {
  const rgbOf = (color: string) => {
    if (color.startsWith("#")) {
      return [0, 2, 4].map((i) => Number.parseInt(color.slice(1 + i, 3 + i), 16)).join(",");
    }
    return color.match(/\d+/g)?.slice(0, 3).join(",") ?? color;
  };

  it("moves the mild-positive stop off SECTOR_GREEN onto a fill the shared ink passes on", () => {
    expect(getSectorColor(3.0)).toBe(SECTOR_STRONG_GREEN);
    // Was SECTOR_GREEN (#3E8E6A, white = 3.98:1 FAIL); now the light-green stop.
    expect(getSectorColor(1.5)).toBe(SECTOR_LIGHT_GREEN);
    expect(getSectorColor(0.5)).toBe(SECTOR_LIGHT_GREEN);
    expect(getSectorColor(0)).toBe(SECTOR_NEUTRAL);
    expect(getSectorColor(-0.5)).toBe(SECTOR_LIGHT_RED);
    expect(getSectorColor(-2.0)).toBe(SECTOR_RED);
    expect(getSectorColor(-3.0)).toBe(SECTOR_STRONG_RED);
    expect(SECTOR_TREEMAP_FILLS).not.toContain(SECTOR_GREEN);
  });

  it("pins every treemap fill/ink pair at >= 4.5:1", () => {
    expect(SECTOR_TREEMAP_INK).toBe(TEXT_ON_ACCENT);
    // Why SECTOR_GREEN is excluded: the shared ink cannot reach AA on it.
    expect(contrastRatio(SECTOR_TREEMAP_INK, SECTOR_GREEN)).toBeLessThan(4.5);
    for (const fill of SECTOR_TREEMAP_FILLS) {
      const ratio = contrastRatio(SECTOR_TREEMAP_INK, fill);
      expect(ratio, `${SECTOR_TREEMAP_INK} on ${fill} = ${ratio.toFixed(2)}:1`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("rendered tiles (including the moved mild stop) carry the pinned fill and ink, undimmed", () => {
    const sectors = [
      makeSector({ sector: "MildUp", avg_change: 1.5 }),
      makeSector({ sector: "StrongDown", avg_change: -3.0 }),
      makeSector({ sector: "Neutral", avg_change: 0 }),
    ];
    render(() => <SectorTreemap sectors={sectors} />);

    const expected: Record<string, string> = {
      MildUp: SECTOR_LIGHT_GREEN,
      StrongDown: SECTOR_STRONG_RED,
      Neutral: SECTOR_NEUTRAL,
    };
    for (const [name, fill] of Object.entries(expected)) {
      const tile = screen.getByTestId(`sector-treemap-tile-${name.toLowerCase()}`) as HTMLElement;
      expect(rgbOf(tile.style.backgroundColor), `${name} fill`).toBe(rgbOf(fill));
      expect(rgbOf(tile.style.color), `${name} ink`).toBe(rgbOf(TEXT_ON_ACCENT));
      // No dimmed text: every descendant renders at full ink opacity, so the
      // pinned pair above is the pair every glyph actually sits on.
      for (const el of tile.querySelectorAll<HTMLElement>("[style]")) {
        const opacity = Number.parseFloat(el.style.opacity || "1");
        expect(opacity, `${name} descendant opacity`).toBeGreaterThanOrEqual(1);
      }
    }
    for (const fill of SECTOR_TREEMAP_FILLS) {
      expect(contrastRatio(SECTOR_TREEMAP_INK, fill)).toBeGreaterThanOrEqual(4.5);
    }
  });
});
