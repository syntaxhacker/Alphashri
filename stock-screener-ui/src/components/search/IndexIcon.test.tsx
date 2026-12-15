// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { createSignal } from "solid-js";
import { describe, expect, test } from "vitest";
import { render, screen } from "@solidjs/testing-library";
import { IndexIcon, type IndexIconProps } from "./IndexIcon";
import type { IndexIconKey } from "./indexIcons";

function renderIcon(props: IndexIconProps) {
  const utils = render(() => <IndexIcon {...props} />);
  const icon = screen.getByTestId("index-icon");
  return { ...utils, icon };
}

const ALL_KEYS: IndexIconKey[] = [
  "trending-up",
  "landmark",
  "building",
  "wallet",
  "layers",
  "bar-chart",
  "activity",
  "globe",
  "cpu",
  "factory",
  "fallback",
];

describe("IndexIcon", () => {
  test("every key renders exactly one merged <path> and no <title> element", () => {
    for (const iconKey of ALL_KEYS) {
      const { icon, unmount } = renderIcon({ iconKey });
      expect(icon.tagName.toLowerCase(), iconKey).toBe("svg");
      expect(icon.getAttribute("data-icon-key"), iconKey).toBe(iconKey);
      // Consolidated to a single merged path per icon: no separate
      // polyline/rect/circle geometry elements remain.
      expect(icon.querySelectorAll("path"), iconKey).toHaveLength(1);
      expect(icon.querySelector("polyline, rect, circle"), iconKey).toBeNull();
      expect(icon.querySelector("title"), iconKey).toBeNull();
      unmount();
    }
  });

  test("trending-up merges the upward line plus arrowhead into one path, globe merges circle plus meridians", () => {
    const trending = renderIcon({ iconKey: "trending-up" });
    expect(trending.icon.querySelector("path")?.getAttribute("d")).toBe(
      "M3 17L9 11L13 15L21 7M14 7h7v7",
    );
    trending.unmount();

    const globe = renderIcon({ iconKey: "globe" });
    expect(globe.icon.querySelector("path")?.getAttribute("d")).toBe(
      "M3 12a9 9 0 1 0 18 0a9 9 0 0 0-18 0M3 12h18M12 3c2.7 2.8 4 5.8 4 9s-1.3 6.2-4 9c-2.7-2.8-4-5.8-4-9s1.3-6.2 4-9z",
    );
    globe.unmount();
  });

  test.each([
    ["NIFTY", "trending-up"],
    ["BANKNIFTY", "landmark"],
    ["INDIAVIX", "activity"],
    ["sp500", "globe"],
    ["nasdaq100", "cpu"],
    ["dow30", "factory"],
  ])("resolves indexId %s to %s", (indexId, iconKey) => {
    const { icon } = renderIcon({ indexId });
    expect(icon.getAttribute("data-icon-key")).toBe(iconKey);
  });

  test("falls back to title when indexId is absent, null, or blank", () => {
    const byTitle = renderIcon({ title: "Nifty 50" });
    expect(byTitle.icon.getAttribute("data-icon-key")).toBe("trending-up");
    byTitle.unmount();

    const nullId = renderIcon({ indexId: null, title: "India VIX" });
    expect(nullId.icon.getAttribute("data-icon-key")).toBe("activity");
    nullId.unmount();

    // A blank-string indexId must not defeat the title fallback.
    const emptyId = renderIcon({ indexId: "", title: "India VIX" });
    expect(emptyId.icon.getAttribute("data-icon-key")).toBe("activity");
    emptyId.unmount();

    const blankId = renderIcon({ indexId: "   ", title: "Bank Nifty" });
    expect(blankId.icon.getAttribute("data-icon-key")).toBe("landmark");
    blankId.unmount();

    const bankTitle = renderIcon({ title: "Bank Nifty" });
    expect(bankTitle.icon.getAttribute("data-icon-key")).toBe("landmark");
  });

  test("explicit iconKey wins over indexId and title", () => {
    const { icon } = renderIcon({ iconKey: "wallet", indexId: "NIFTY", title: "Nifty 50" });
    expect(icon.getAttribute("data-icon-key")).toBe("wallet");
    // Wallet rect is rewritten as a rounded-rect path subpath, merged with
    // the flap/dot subpath into the single <path>.
    expect(icon.querySelector("path")?.getAttribute("d")).toBe(
      "M5 6h14a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2ZM3 10.5h18M16.3 14.8h.01",
    );
  });

  test("unknown or missing identifiers render the distinct circle-dot fallback", () => {
    const unknown = renderIcon({ indexId: "NO_SUCH_INDEX_XYZ" });
    expect(unknown.icon.getAttribute("data-icon-key")).toBe("fallback");
    const d = unknown.icon.querySelector("path")?.getAttribute("d") ?? "";
    expect(d).toBe("M3 12a9 9 0 1 0 18 0a9 9 0 0 0-18 0M10.5 12a1.5 1.5 0 1 0 3 0a1.5 1.5 0 1 0-3 0");
    // Distinct from SectorIcon's grid fallback (four squares).
    expect(d).not.toBe(
      "M4 4h7v7H4V4ZM13 4h7v7h-7V4ZM4 13h7v7H4v-7ZM13 13h7v7h-7v-7Z",
    );
    unknown.unmount();

    const empty = renderIcon({});
    expect(empty.icon.getAttribute("data-icon-key")).toBe("fallback");
  });

  test("is decorative: aria-hidden, focusable=false, no <title>, currentColor stroke, round caps/joins", () => {
    const { icon } = renderIcon({ iconKey: "activity" });
    expect(icon).toHaveAttribute("aria-hidden", "true");
    expect(icon).toHaveAttribute("focusable", "false");
    expect(icon.querySelector("title")).toBeNull();
    expect(icon).toHaveAttribute("viewBox", "0 0 24 24");
    expect(icon).toHaveAttribute("stroke", "currentColor");
    expect(icon).toHaveAttribute("fill", "none");
    expect(icon).toHaveAttribute("stroke-width", "2");
    expect(icon).toHaveAttribute("stroke-linecap", "round");
    expect(icon).toHaveAttribute("stroke-linejoin", "round");
  });

  test("honours size and class, defaulting size to 16", () => {
    const sized = renderIcon({ iconKey: "cpu", size: 20, class: "shrink-0 text-fin-primary" });
    expect(sized.icon).toHaveAttribute("width", "20");
    expect(sized.icon).toHaveAttribute("height", "20");
    expect(sized.icon.className).toContain("text-fin-primary");
    sized.unmount();

    const plain = renderIcon({ iconKey: "cpu" });
    expect(plain.icon).toHaveAttribute("width", "16");
    expect(plain.icon).toHaveAttribute("height", "16");
  });

  test("reacts to a changed iconKey (props are read through getters, not destructured)", () => {
    let setKey!: (v: IndexIconKey) => void;
    function Harness() {
      const [iconKey, set] = createSignal<IndexIconKey>("activity");
      setKey = set;
      return <IndexIcon iconKey={iconKey()} />;
    }
    render(() => <Harness />);
    const icon = screen.getByTestId("index-icon");
    expect(icon.getAttribute("data-icon-key")).toBe("activity");

    setKey("globe");
    expect(icon.getAttribute("data-icon-key")).toBe("globe");
    expect(icon.querySelectorAll("path")).toHaveLength(1);
    expect(icon.querySelector("path")?.getAttribute("d")).toContain("M3 12a9 9 0 1 0 18 0");
  });
});
