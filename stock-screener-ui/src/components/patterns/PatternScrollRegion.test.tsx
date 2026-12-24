// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library";

vi.mock("@/ui", async () => {
  const { mockSolidUi } = await import("@/test-utils/solidUiMock");
  return mockSolidUi();
});

import { PatternScrollRegion } from "./PatternScrollRegion";

function renderRegion(stickyFirstColumn = true) {
  return render(() => (
    <PatternScrollRegion
      testId="test-scroll-region"
      cueTestId="test-scroll-cue"
      ariaLabel="Test results, scroll sideways"
      stickyFirstColumn={stickyFirstColumn}
    >
      <div class="paper-tanstack-scroll" />
    </PatternScrollRegion>
  ));
}

describe("PatternScrollRegion", () => {
  afterEach(() => cleanup());

  test("is a labelled, focusable horizontal scroll region", () => {
    renderRegion();
    const region = screen.getByTestId("test-scroll-region");
    expect(region).toHaveAttribute("role", "region");
    expect(region).toHaveAttribute("aria-label", "Test results, scroll sideways");
    expect(region).toHaveAttribute("tabindex", "0");
    expect(region).toHaveAttribute("data-scroll", "horizontal");
    expect(region.className).toContain("overflow-x-auto");
  });

  test("omits the cue when the content does not scroll sideways", () => {
    render(() => (
      <PatternScrollRegion
        testId="test-scroll-region"
        cueTestId="test-scroll-cue"
        ariaLabel="Test results"
        showCue={false}
      >
        <div class="paper-tanstack-scroll" />
      </PatternScrollRegion>
    ));
    expect(screen.queryByTestId("test-scroll-cue")).toBeNull();
    expect(screen.getByTestId("test-scroll-region")).toBeInTheDocument();
  });

  test("drops the cue once a measured region stops overflowing", async () => {
    renderRegion();
    const region = screen.getByTestId("test-scroll-region");
    expect(screen.getByTestId("test-scroll-cue")).toBeInTheDocument();
    Object.defineProperty(region, "clientWidth", { configurable: true, value: 500 });
    Object.defineProperty(region, "scrollWidth", { configurable: true, value: 400 });
    fireEvent(window, new Event("resize"));
    await waitFor(() => expect(screen.queryByTestId("test-scroll-cue")).toBeNull());
  });

  test("can keep the cue at desktop widths (the toolbar scrollport)", () => {
    render(() => (
      <PatternScrollRegion
        testId="test-scroll-region"
        cueTestId="test-scroll-cue"
        ariaLabel="Test results"
        showCueOnDesktop
      >
        <div class="paper-tanstack-scroll" />
      </PatternScrollRegion>
    ));
    expect(screen.getByTestId("test-scroll-cue").className).not.toContain("md:hidden");
  });

  test("pins the first header and identifier cell when asked", () => {
    renderRegion();
    const region = screen.getByTestId("test-scroll-region");
    for (const selector of [
      "[&_th:first-of-type]:sticky",
      "[&_th:first-of-type]:left-0",
      "[&_th:first-of-type]:z-[3]!",
      "[&_td:first-of-type]:sticky",
      "[&_td:first-of-type]:left-0",
    ]) {
      expect(region.className).toContain(selector);
    }
  });

  test("leaves first-column cells alone for regions without a sticky identifier", () => {
    renderRegion(false);
    expect(screen.getByTestId("test-scroll-region").className).not.toContain(
      "[&_td:first-of-type]:sticky",
    );
  });

  test("arrow keys scroll the table's own scrollport", () => {
    renderRegion();
    const region = screen.getByTestId("test-scroll-region");
    const scroller = region.querySelector<HTMLElement>(".paper-tanstack-scroll")!;
    scroller.scrollLeft = 10;
    fireEvent.keyDown(region, { key: "ArrowRight" });
    expect(scroller.scrollLeft).toBe(90);
    fireEvent.keyDown(region, { key: "ArrowLeft" });
    expect(scroller.scrollLeft).toBe(10);
  });

  test("does not steal arrow keys from a focused input or combobox", () => {
    render(() => (
      <PatternScrollRegion
        testId="test-scroll-region"
        cueTestId="test-scroll-cue"
        ariaLabel="Test results, scroll sideways"
      >
        <input data-testid="inner-search" />
        <div role="combobox" tabindex="0" data-testid="inner-combo" />
        <div class="paper-tanstack-scroll" />
      </PatternScrollRegion>
    ));
    const region = screen.getByTestId("test-scroll-region");
    const scroller = region.querySelector<HTMLElement>(".paper-tanstack-scroll")!;
    scroller.scrollLeft = 10;
    fireEvent.keyDown(screen.getByTestId("inner-search"), { key: "ArrowRight" });
    expect(scroller.scrollLeft).toBe(10);
    fireEvent.keyDown(screen.getByTestId("inner-combo"), { key: "ArrowRight" });
    expect(scroller.scrollLeft).toBe(10);
  });

  test("ignores an arrow key another handler already prevented", () => {
    renderRegion();
    const region = screen.getByTestId("test-scroll-region");
    const scroller = region.querySelector<HTMLElement>(".paper-tanstack-scroll")!;
    scroller.scrollLeft = 10;
    const event = new KeyboardEvent("keydown", {
      key: "ArrowRight",
      bubbles: true,
      cancelable: true,
    });
    event.preventDefault();
    region.dispatchEvent(event);
    expect(scroller.scrollLeft).toBe(10);
  });

  /** happy-dom has no layout; give the region explicit dimensions for the contract. */
  function setRegionWidths(el: HTMLElement, scrollWidth: number, clientWidth: number) {
    Object.defineProperty(el, "scrollWidth", { configurable: true, value: scrollWidth });
    Object.defineProperty(el, "clientWidth", { configurable: true, value: clientWidth });
  }

  test("drops the region role and tab stop when the content fits", async () => {
    renderRegion();
    const region = screen.getByTestId("test-scroll-region");
    setRegionWidths(region, 400, 400);
    fireEvent.scroll(region);
    await waitFor(() => expect(region).not.toHaveAttribute("role"));
    expect(region).not.toHaveAttribute("tabindex");
    expect(region).not.toHaveAttribute("aria-label");
  });

  test("regains the region when the content overflows again", async () => {
    renderRegion();
    const region = screen.getByTestId("test-scroll-region");
    setRegionWidths(region, 400, 400);
    fireEvent.scroll(region);
    await waitFor(() => expect(region).not.toHaveAttribute("role"));
    setRegionWidths(region, 900, 400);
    fireEvent.scroll(region);
    await waitFor(() => expect(region).toHaveAttribute("role", "region"));
    expect(region).toHaveAttribute("tabindex", "0");
    expect(region).toHaveAttribute("aria-label", "Test results, scroll sideways");
  });

  test("keeps the region when overflow cannot be measured (zero-width box)", () => {
    renderRegion();
    const region = screen.getByTestId("test-scroll-region");
    setRegionWidths(region, 0, 0);
    fireEvent.scroll(region);
    expect(region).toHaveAttribute("role", "region");
    expect(region).toHaveAttribute("tabindex", "0");
  });

  function renderVerticalRegion() {
    return render(() => (
      <PatternScrollRegion
        testId="test-scroll-region"
        cueTestId="test-scroll-cue"
        ariaLabel="Test results, scroll vertically for more rows and sideways for more columns"
        vertical
      >
        <div class="paper-tanstack-scroll" />
      </PatternScrollRegion>
    ));
  }

  test("vertical mode is a labelled region that leaves vertical overflow to the table", () => {
    renderVerticalRegion();
    const region = screen.getByTestId("test-scroll-region");
    expect(region).toHaveAttribute("role", "region");
    expect(region).toHaveAttribute("tabindex", "0");
    expect(region).toHaveAttribute("data-scroll", "vertical");
    expect(region.getAttribute("aria-label")).toContain("scroll vertically");
    // The table's scrollport owns vertical overflow (the virtual window
    // measures it); the region never neutralises it.
    expect(region.className).toContain("overflow-y-hidden");
    expect(region.className).toContain("overflow-x-auto");
    expect(region.className).toContain("min-h-0");
  });

  test("vertical mode leaves the table's inner scrollport scrollable", () => {
    renderVerticalRegion();
    expect(screen.queryByTestId("test-scroll-region-inner-scroll-off")).toBeNull();
    expect(
      screen.getByTestId("test-scroll-region").querySelector(".paper-tanstack-scroll"),
    ).not.toBeNull();
  });

  test("vertical mode arrow keys scroll the table's scrollport on both axes", () => {
    renderVerticalRegion();
    const region = screen.getByTestId("test-scroll-region");
    const scroller = region.querySelector<HTMLElement>(".paper-tanstack-scroll")!;
    scroller.scrollTop = 100;
    fireEvent.keyDown(region, { key: "ArrowDown" });
    expect(scroller.scrollTop).toBe(180);
    fireEvent.keyDown(region, { key: "ArrowUp" });
    expect(scroller.scrollTop).toBe(100);
    scroller.scrollLeft = 10;
    fireEvent.keyDown(region, { key: "ArrowRight" });
    expect(scroller.scrollLeft).toBe(90);
  });

  test("body cell of the pinned column inherits the row tint instead of forcing surface", () => {
    renderRegion();
    const region = screen.getByTestId("test-scroll-region");
    expect(region.className).toContain("[&_td:first-of-type]:[background:inherit]!");
    expect(region.className).not.toContain(
      "[&_td:first-of-type]:[background:var(--color-fin-surface)]!",
    );
    // The header keeps its opaque fill so scrolled rows never show through.
    expect(region.className).toContain(
      "[&_th:first-of-type]:[background:var(--color-fin-surface-alt)]!",
    );
  });
});
