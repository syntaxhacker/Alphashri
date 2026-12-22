// @vitest-environment happy-dom
import { describe, it, expect } from "vitest";
import { fireEvent, render, screen } from "@solidjs/testing-library";
import "@testing-library/jest-dom/vitest";
import { ScrollArea } from "./ScrollArea";

function setScrollMetrics(el: HTMLElement, box: { scrollWidth: number; clientWidth: number; scrollHeight: number; clientHeight: number }) {
  for (const [key, value] of Object.entries(box)) {
    Object.defineProperty(el, key, { configurable: true, value });
  }
}

describe("ScrollArea", () => {
  it("renders children with overflow-auto and default sizing", () => {
    render(() => (
      <ScrollArea data-testid="sa">
        <div data-testid="item">item</div>
      </ScrollArea>
    ));
    expect(screen.getByTestId("sa")).toHaveClass("overflow-auto");
    expect(screen.getByTestId("item")).toBeInTheDocument();
  });

  it("applies h and w as inline height / width", () => {
    render(() => <ScrollArea data-testid="sa" h={200} w={300} />);
    expect(screen.getByTestId("sa")).toHaveStyle("height: 200px");
    expect(screen.getByTestId("sa")).toHaveStyle("width: 300px");
  });

  it("Autosize renders overflow-auto without fixed dimensions", () => {
    render(() => (
      <ScrollArea.Autosize data-testid="sa">
        <div data-testid="item">item</div>
      </ScrollArea.Autosize>
    ));
    expect(screen.getByTestId("sa")).toHaveStyle("overflow: auto");
    expect(screen.getByTestId("sa").getAttribute("style") || "").not.toContain("height");
    expect(screen.getByTestId("item")).toBeInTheDocument();
  });

  it("contains overscroll and keeps a stable scrollbar gutter", () => {
    render(() => <ScrollArea data-testid="sa" />);
    expect(screen.getByTestId("sa")).toHaveClass("overscroll-contain");
    expect(screen.getByTestId("sa").className).toContain("[scrollbar-gutter:stable]");
  });

  it("carries the shared inset focus ring as a keyboard scroll region", () => {
    render(() => <ScrollArea data-testid="sa" tabIndex={0} role="region" aria-label="Rows" />);
    const sa = screen.getByTestId("sa");
    expect(sa).toHaveAttribute("tabindex", "0");
    expect(sa.className).toContain("focus-visible:ring-2");
    expect(sa.className).toContain("focus-visible:ring-inset");
    expect(sa.className).toContain("focus-visible:ring-[var(--color-fin-state-focus)]");
  });

  it("reports which axis actually overflows from the live box", () => {
    render(() => <ScrollArea data-testid="sa" />);
    const sa = screen.getByTestId("sa");
    expect(sa).not.toHaveAttribute("data-overflow-x");
    expect(sa).not.toHaveAttribute("data-overflow-y");

    setScrollMetrics(sa, { scrollWidth: 900, clientWidth: 400, scrollHeight: 200, clientHeight: 200 });
    fireEvent.scroll(sa);

    expect(sa).toHaveAttribute("data-overflow-x", "true");
    expect(sa).not.toHaveAttribute("data-overflow-y");
  });

  it("reads the live box once per frame, not once per scroll event", async () => {
    render(() => <ScrollArea data-testid="sa" />);
    const sa = screen.getByTestId("sa");
    let widthReads = 0;
    Object.defineProperty(sa, "scrollWidth", {
      configurable: true,
      get: () => {
        widthReads++;
        return 900;
      },
    });
    Object.defineProperty(sa, "clientWidth", { configurable: true, value: 400 });
    Object.defineProperty(sa, "scrollHeight", { configurable: true, value: 200 });
    Object.defineProperty(sa, "clientHeight", { configurable: true, value: 200 });

    for (let i = 0; i < 5; i++) fireEvent.scroll(sa);
    // The first event measures synchronously; the rest of the frame waits for
    // one trailing pass that sees the final box.
    expect(widthReads).toBe(1);
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    expect(widthReads).toBe(2);
    expect(sa).toHaveAttribute("data-overflow-x", "true");
  });

  it("forwards a caller ref while keeping its own measurement hook", () => {
    let forwarded: HTMLElement | undefined;
    render(() => <ScrollArea data-testid="sa" ref={(el: HTMLElement) => (forwarded = el)} />);

    expect(forwarded).toBe(screen.getByTestId("sa"));
  });
});
