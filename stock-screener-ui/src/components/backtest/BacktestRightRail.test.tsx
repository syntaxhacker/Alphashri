// @vitest-environment happy-dom
import { render, cleanup, fireEvent, screen } from "@solidjs/testing-library";
import { afterEach, describe, expect, test, vi } from "vitest";
import { UIProvider } from "@/ui";
import * as palette from "@/ui/palette";
import { BacktestRightRail, clampRailWidth, railScrollCueVisible } from "./BacktestRightRail";

afterEach(cleanup);

const mount = (width: number) =>
  render(
    () => (
      <UIProvider>
        <BacktestRightRail width={width} onWidthChange={() => {}}>
          <div>child</div>
        </BacktestRightRail>
      </UIProvider>
    ),
    { wrapper: (p) => <>{p.children}</> },
  );

describe("BacktestRightRail width contract", () => {
  test("pins an explicit width so the chart keeps the remaining space", () => {
    const { container } = mount(440);
    const rail = container.querySelector('[data-testid="backtest-rail"]') as HTMLElement;
    expect(rail).toBeTruthy();
    console.log("RAIL-STYLE " + (rail.getAttribute("style") ?? "NO-STYLE"));
    expect(rail.style.width).toBe("440px");
    expect(rail.style.minWidth).toBe("320px");
    expect(rail.style.maxWidth).toBe("760px");
  });

  test("clamps out-of-range widths for both the box and the separator", () => {
    const { container } = mount(100);
    const rail = container.querySelector('[data-testid="backtest-rail"]') as HTMLElement;
    expect(rail.style.width).toBe("320px");
    expect(screen.getByTestId("backtest-rail-resizer")).toHaveAttribute("aria-valuenow", "320");
    cleanup();

    const second = mount(900);
    const wideRail = second.container.querySelector('[data-testid="backtest-rail"]') as HTMLElement;
    expect(wideRail.style.width).toBe("760px");
    expect(screen.getByTestId("backtest-rail-resizer")).toHaveAttribute("aria-valuenow", "760");
  });

  test("rail scrollport owns vertical scrolling and reserves the scrollbar gutter", () => {
    const { container } = mount(440);
    const scroll = container.querySelector('[data-testid="backtest-rail-scroll"]') as HTMLElement;
    expect(scroll).toBeTruthy();
    expect(scroll).toHaveClass("overflow-y-auto", "overflow-x-hidden");
    expect(scroll.style.overflow).toBe("hidden auto");
    expect(scroll.style.scrollbarGutter).toBe("stable");
    expect(scroll.style.flex).toBe("1 1 auto");
    expect(scroll.textContent).toContain("child");
  });

  test("rail scrollport is a named keyboard region and the resizer owns a gutter with a palette focus ring", () => {
    const { container } = mount(440);
    const scroll = container.querySelector('[data-testid="backtest-rail-scroll"]') as HTMLElement;
    const sep = screen.getByTestId("backtest-rail-resizer");
    expect(scroll).toHaveAttribute("role", "region");
    expect(scroll).toHaveAttribute("aria-label", "Backtest control rail");
    expect(scroll).toHaveAttribute("tabindex", "0");
    expect(scroll.className).toContain("focus-visible:outline");
    expect(scroll.style.outlineColor).toBe(palette.BORDER_INFO);
    expect(scroll.style.paddingLeft).toBe("12px");
    expect(sep.style.width).toBe("12px");
    expect(sep.style.cursor).toBe("ew-resize");
    expect(sep.className).toContain("focus-visible:outline");
    expect(sep.style.outlineColor).toBe(palette.BORDER_INFO);
  });

  test("outer rail cue follows overflow and scroll position", async () => {
    const { container } = mount(440);
    const scroll = container.querySelector('[data-testid="backtest-rail-scroll"]') as HTMLElement;
    Object.defineProperty(scroll, "scrollHeight", { configurable: true, value: 900 });
    Object.defineProperty(scroll, "clientHeight", { configurable: true, value: 400 });
    let scrollTop = 0;
    Object.defineProperty(scroll, "scrollTop", {
      configurable: true,
      get: () => scrollTop,
      set: (value: number) => { scrollTop = value; },
    });
    window.dispatchEvent(new Event("resize"));
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    expect(screen.getByTestId("backtest-rail-scroll-cue")).toBeInTheDocument();
    scrollTop = 500;
    scroll.dispatchEvent(new Event("scroll"));
    expect(screen.queryByTestId("backtest-rail-scroll-cue")).not.toBeInTheDocument();
    expect(railScrollCueVisible(true, false)).toBe(true);
    expect(railScrollCueVisible(false, false)).toBe(false);
  });

  test("pointer drag previews the width and commits the clamped value on release", () => {
    const onWidthChange = vi.fn();
    render(
      () => (
        <UIProvider>
          <BacktestRightRail width={440} onWidthChange={onWidthChange}>
            <div>child</div>
          </BacktestRightRail>
        </UIProvider>
      ),
      { wrapper: (p) => <>{p.children}</> },
    );
    const sep = screen.getByTestId("backtest-rail-resizer");
    fireEvent.pointerDown(sep, { button: 0, clientX: 500 });
    window.dispatchEvent(new MouseEvent("pointermove", { clientX: 400 }));
    window.dispatchEvent(new Event("pointerup"));
    expect(onWidthChange).toHaveBeenLastCalledWith(540);
  });

  test("pointercancel reverts the preview and never commits", async () => {
    const onWidthChange = vi.fn();
    const { container } = render(
      () => (
        <UIProvider>
          <BacktestRightRail width={440} onWidthChange={onWidthChange}>
            <div>child</div>
          </BacktestRightRail>
        </UIProvider>
      ),
      { wrapper: (p) => <>{p.children}</> },
    );
    const rail = container.querySelector('[data-testid="backtest-rail"]') as HTMLElement;
    const sep = screen.getByTestId("backtest-rail-resizer");
    fireEvent.pointerDown(sep, { button: 0, clientX: 500 });
    window.dispatchEvent(new MouseEvent("pointermove", { clientX: 400 }));
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    expect(rail.style.width).toBe("540px");
    window.dispatchEvent(new Event("pointercancel"));
    expect(rail.style.width).toBe("440px");
    expect(rail.style.willChange).toBe("");
    expect(onWidthChange).not.toHaveBeenCalled();
  });

  test("window blur cancels the drag preview and never commits", async () => {
    const onWidthChange = vi.fn();
    const { container } = render(
      () => (
        <UIProvider>
          <BacktestRightRail width={440} onWidthChange={onWidthChange}>
            <div>child</div>
          </BacktestRightRail>
        </UIProvider>
      ),
      { wrapper: (p) => <>{p.children}</> },
    );
    const rail = container.querySelector('[data-testid="backtest-rail"]') as HTMLElement;
    const sep = screen.getByTestId("backtest-rail-resizer");
    fireEvent.pointerDown(sep, { button: 0, clientX: 500 });
    window.dispatchEvent(new MouseEvent("pointermove", { clientX: 400 }));
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    expect(rail.style.width).toBe("540px");
    window.dispatchEvent(new Event("blur"));
    expect(rail.style.width).toBe("440px");
    expect(rail.style.willChange).toBe("");
    expect(onWidthChange).not.toHaveBeenCalled();
  });

  test("pointer drag clamps to the rail bounds", () => {
    const onWidthChange = vi.fn();
    render(
      () => (
        <UIProvider>
          <BacktestRightRail width={440} onWidthChange={onWidthChange}>
            <div>child</div>
          </BacktestRightRail>
        </UIProvider>
      ),
      { wrapper: (p) => <>{p.children}</> },
    );
    const sep = screen.getByTestId("backtest-rail-resizer");
    fireEvent.pointerDown(sep, { button: 0, clientX: 500 });
    window.dispatchEvent(new MouseEvent("pointermove", { clientX: -500 }));
    window.dispatchEvent(new Event("pointerup"));
    expect(onWidthChange).toHaveBeenLastCalledWith(760);

    fireEvent.pointerDown(sep, { button: 0, clientX: 500 });
    window.dispatchEvent(new MouseEvent("pointermove", { clientX: 1500 }));
    window.dispatchEvent(new Event("pointerup"));
    expect(onWidthChange).toHaveBeenLastCalledWith(320);
  });

  test("separator is focusable and reports its width (R3)", () => {
    mount(440);
    const sep = screen.getByTestId("backtest-rail-resizer");
    expect(sep).toHaveAttribute("role", "separator");
    expect(sep).toHaveAttribute("aria-orientation", "vertical");
    expect(sep).toHaveAttribute("aria-valuemin", "320");
    expect(sep).toHaveAttribute("aria-valuemax", "760");
    expect(sep).toHaveAttribute("aria-valuenow", "440");
    expect(Number(sep.getAttribute("tabindex"))).toBe(0);
  });

  test("arrow keys resize by one step, Home/End clamp (R3)", () => {
    const onWidthChange = vi.fn();
    render(
      () => (
        <UIProvider>
          <BacktestRightRail width={440} onWidthChange={onWidthChange}>
            <div>child</div>
          </BacktestRightRail>
        </UIProvider>
      ),
      { wrapper: (p) => <>{p.children}</> },
    );
    const sep = screen.getByTestId("backtest-rail-resizer");
    fireEvent.keyDown(sep, { key: "ArrowLeft" });
    expect(onWidthChange).toHaveBeenLastCalledWith(456);
    fireEvent.keyDown(sep, { key: "ArrowRight" });
    expect(onWidthChange).toHaveBeenLastCalledWith(424);
    fireEvent.keyDown(sep, { key: "Home" });
    expect(onWidthChange).toHaveBeenLastCalledWith(320);
    fireEvent.keyDown(sep, { key: "End" });
    expect(onWidthChange).toHaveBeenLastCalledWith(760);
    expect(clampRailWidth(100)).toBe(320);
    expect(clampRailWidth(900)).toBe(760);
  });
});
