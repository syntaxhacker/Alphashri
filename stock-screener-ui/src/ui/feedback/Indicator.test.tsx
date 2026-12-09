// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { describe, expect, test } from "vitest";
import { render, screen } from "@solidjs/testing-library";
import { typeSize } from "../typography";
import { Indicator } from "./Indicator";

describe("Indicator", () => {
  test("renders children without a dot when disabled", () => {
    render(() => <Indicator disabled data-testid="ind">content</Indicator>);
    const el = screen.getByTestId("ind");
    expect(el.textContent).toBe("content");
    expect(el.querySelector(".animate-ping")).toBeNull();
  });

  test("shows a processing dot", () => {
    render(() => <Indicator processing data-testid="ind2">content</Indicator>);
    expect(screen.getByTestId("ind2").querySelector(".animate-ping")).toBeInTheDocument();
  });

  test("renders the label outside the dot so the glyph is never clipped by its diameter", () => {
    render(() => <Indicator label="3" color="error" data-testid="ind3">content</Indicator>);
    const wrapper = screen.getByTestId("ind3");
    const dot = wrapper.querySelector('span[class*="rounded-full"]') as HTMLElement;
    const label = screen.getByText("3");
    expect(wrapper.textContent).toContain("3");
    expect(dot.contains(label)).toBe(false);
    expect(dot.textContent).toBe("");
  });

  test("anchors the dot to each documented corner", () => {
    const corners = [
      ["top-start", "0px", "", "", "0px"],
      ["top-end", "0px", "0px", "", ""],
      ["bottom-start", "", "", "0px", "0px"],
      ["bottom-end", "", "0px", "0px", ""],
    ] as const;
    for (const [position, top, right, bottom, left] of corners) {
      render(() => (
        <Indicator position={position} data-testid={`corner-${position}`}>content</Indicator>
      ));
      const anchor = screen.getByTestId(`corner-${position}`).querySelector('span[class*="absolute"]') as HTMLElement;
      expect(anchor.style.top, `${position} top`).toBe(top);
      expect(anchor.style.right, `${position} right`).toBe(right);
      expect(anchor.style.bottom, `${position} bottom`).toBe(bottom);
      expect(anchor.style.left, `${position} left`).toBe(left);
    }
  });

  test("a multi-character label gets a pill without changing the dot diameter", () => {
    render(() => <Indicator label="LIVE" data-testid="wide-label">content</Indicator>);
    const wrapper = screen.getByTestId("wide-label");
    const dot = wrapper.querySelector('span[class*="rounded-full"]') as HTMLElement;
    const pill = wrapper.querySelector("[data-indicator-label]") as HTMLElement;
    expect(dot.style.width).toBe("8px");
    expect(dot.style.height).toBe("8px");
    // An inline span drops width/height; the dot would vanish despite the styles.
    expect(dot.className).toContain("inline-flex");
    expect(Number.parseFloat(pill.style.minWidth)).toBeGreaterThanOrEqual(4 * typeSize("micro"));
    expect(getComputedStyle(pill).whiteSpace).toBe("nowrap");
  });

  test("every dot size keeps its diameter and leaves the label at the 12px floor", () => {
    for (const size of [4, 8, 16, 24, 32] as const) {
      render(() => <Indicator size={size} label="3" data-testid={`ind-${size}`}>content</Indicator>);
      const wrapper = screen.getByTestId(`ind-${size}`);
      const dot = wrapper.querySelector('span[class*="rounded-full"]') as HTMLElement;
      const pill = wrapper.querySelector("[data-indicator-label]") as HTMLElement;
      expect(dot.style.width, `size ${size}`).toBe(`${size}px`);
      expect(Number.parseFloat(getComputedStyle(pill).fontSize), `size ${size}`).toBeGreaterThanOrEqual(
        typeSize("micro"),
      );
    }
  });
});

/** Conservative advance per glyph at the type floor (a real face is wider than 0.7em only for a few glyphs). */
function measuredTextWidth(text: string, fontPx: number): number {
  return text.length * fontPx * 0.7;
}

/**
 * happy-dom has no layout: model the box from the CSS the element actually
 * declares, then report it through getBoundingClientRect so the assertions
 * read a box rather than the element's zero-sized happy-dom rect.
 */
function declaredBox(label: HTMLElement) {
  const style = getComputedStyle(label);
  const fontPx = Number.parseFloat(style.fontSize);
  const paddingX = (Number.parseFloat(style.paddingLeft) || 0) + (Number.parseFloat(style.paddingRight) || 0);
  const width = (Number.parseFloat(style.minWidth) || 0) + paddingX;
  const height = Number.parseFloat(style.height) || 0;
  label.getBoundingClientRect = () =>
    ({ width, height, top: 0, left: 0, right: width, bottom: height, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect;
  return { fontPx, rect: label.getBoundingClientRect() };
}

describe.each([
  ["LIVE", undefined],
  ["3", 8],
] as const)("readable label %s at default dot size", (text, size) => {
  test("renders at the 12px floor without clipping", () => {
    render(() => <Indicator label={text} size={size} data-testid={`readable-${text}`}>content</Indicator>);
    const label = screen.getByText(text);
    const { fontPx, rect } = declaredBox(label);
    expect(fontPx).toBeGreaterThanOrEqual(typeSize("micro"));
    expect(label.textContent).toBe(text);
    expect(rect.width, `box ${rect.width}px < measured text ${measuredTextWidth(text, fontPx)}px`).toBeGreaterThanOrEqual(
      measuredTextWidth(text, fontPx),
    );
    expect(rect.height, `box height ${rect.height}px clips a ${fontPx}px glyph`).toBeGreaterThanOrEqual(16);
  });
});

describe("Indicator — motion and semantics", () => {
  test("the processing pulse stops under reduced motion", () => {
    render(() => <Indicator processing data-testid="ind-rm">c</Indicator>);
    const ping = screen.getByTestId("ind-rm").querySelector(".animate-ping") as HTMLElement;
    expect(ping.className).toContain("motion-reduce:animate-none");
  });

  test("the decorative dot is hidden from assistive tech", () => {
    render(() => <Indicator data-testid="ind-dot">c</Indicator>);
    expect(screen.getByTestId("ind-dot").querySelector("[aria-hidden='true']")).not.toBeNull();
  });

  test("reports its anchor corner for styling hooks", () => {
    render(() => <Indicator position="bottom-start" data-testid="ind-pos">c</Indicator>);
    expect(screen.getByTestId("ind-pos")).toHaveAttribute("data-position", "bottom-start");
  });
});
