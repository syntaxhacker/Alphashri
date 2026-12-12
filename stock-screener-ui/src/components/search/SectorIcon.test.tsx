// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@solidjs/testing-library";
import { afterEach, describe, expect, test } from "vitest";
import { SectorIcon } from "./SectorIcon";
import { SECTOR_ICON_KEYS, type SectorIconKey } from "./sectorIcons";

const ALL_KEYS: readonly SectorIconKey[] = SECTOR_ICON_KEYS;

function pathSignature(svg: Element): string {
  return Array.from(svg.querySelectorAll("path"))
    .map((p) => p.getAttribute("d") ?? "")
    .join("|");
}

function renderIcon(props: Parameters<typeof SectorIcon>[0]) {
  render(() => <SectorIcon {...props} />);
  return screen.getByTestId("sector-icon");
}

describe("SectorIcon", () => {
  afterEach(() => cleanup());

  test.each(["landmark", "wallet", "cpu", "heart-pulse", "fuel", "fallback"] as const)(
    "renders one inline svg with exactly one merged path for key %s",
    (iconKey) => {
      const svg = renderIcon({ iconKey });

      expect(svg.tagName.toLowerCase()).toBe("svg");
      expect(svg).toHaveAttribute("data-icon-key", iconKey);
      const paths = svg.querySelectorAll("path");
      expect(paths).toHaveLength(1);
      expect((paths[0].getAttribute("d") ?? "").length).toBeGreaterThan(3);
    },
  );

  test("every contract key renders a distinct single-path glyph", () => {
    const signatures = new Map<SectorIconKey, string>();
    for (const iconKey of ALL_KEYS) {
      const svg = renderIcon({ iconKey });
      expect(svg).toHaveAttribute("data-icon-key", iconKey);
      expect(svg.querySelectorAll("path")).toHaveLength(1);
      signatures.set(iconKey, pathSignature(svg));
      cleanup();
    }
    expect(new Set(signatures.values()).size).toBe(ALL_KEYS.length);
  });

  test.each(["landmark", "heart-pulse", "chart"] as const)(
    "carries the shared svg contract and is hidden from AT for key %s",
    (iconKey) => {
      const svg = renderIcon({ iconKey });

      expect(svg).toHaveAttribute("viewBox", "0 0 24 24");
      expect(svg).toHaveAttribute("fill", "none");
      expect(svg).toHaveAttribute("stroke", "currentColor");
      expect(svg).toHaveAttribute("stroke-width", "2");
      expect(svg).toHaveAttribute("stroke-linecap", "round");
      expect(svg).toHaveAttribute("stroke-linejoin", "round");
      expect(svg).toHaveAttribute("aria-hidden", "true");
      expect(svg).not.toHaveAttribute("focusable");
      expect(svg).not.toHaveAttribute("role");
      expect(svg.querySelector("title")).toBeNull();
    },
  );

  test("defaults to 16px and honours the size prop for both dimensions", () => {
    const svg = renderIcon({ iconKey: "cpu" });
    expect(svg).toHaveAttribute("width", "16");
    expect(svg).toHaveAttribute("height", "16");

    cleanup();
    const sized = renderIcon({ iconKey: "cpu", size: 24 });
    expect(sized).toHaveAttribute("width", "24");
    expect(sized).toHaveAttribute("height", "24");
  });

  test("applies the class prop and renders an empty class by default", () => {
    const svg = renderIcon({ iconKey: "fuel", class: "shrink-0 text-fin-text-muted" });
    expect(svg.className).toBe("shrink-0 text-fin-text-muted");

    cleanup();
    const bare = renderIcon({ iconKey: "fuel" });
    expect(bare.className).toBe("");
  });

  test("resolves the sector prop through sectorIcons", () => {
    expect(renderIcon({ sector: "Finance" })).toHaveAttribute("data-icon-key", "landmark");
    cleanup();
    expect(renderIcon({ sector: "Health Technology" })).toHaveAttribute(
      "data-icon-key",
      "heart-pulse",
    );
  });

  test("iconKey takes precedence over the sector prop", () => {
    const svg = renderIcon({ iconKey: "cpu", sector: "Finance" });
    expect(svg).toHaveAttribute("data-icon-key", "cpu");
  });

  test("unknown, null and missing sectors fall back to the folder glyph", () => {
    const folderD =
      "M3 8a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8ZM3 11h18";
    const unknown = renderIcon({ sector: "Totally Unknown Sector XYZ" });
    expect(unknown).toHaveAttribute("data-icon-key", "fallback");
    expect(unknown.querySelectorAll("path")).toHaveLength(1);
    expect(unknown.querySelector("path")?.getAttribute("d")).toBe(folderD);
    expect(unknown.querySelector("title")).toBeNull();

    cleanup();
    expect(renderIcon({ sector: null })).toHaveAttribute("data-icon-key", "fallback");
    cleanup();
    expect(renderIcon({})).toHaveAttribute("data-icon-key", "fallback");
  });
});
