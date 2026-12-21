// @vitest-environment happy-dom
import { render, cleanup, fireEvent, screen } from "@solidjs/testing-library";
import { afterAll, afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { UIProvider } from "@/ui";
import * as palette from "@/ui/palette";
import { BacktestRightRail } from "./BacktestRightRail";
import { clampRailWidth } from "./useBacktestLayout";

const originalInnerWidth = window.innerWidth;

beforeEach(() => {
  window.innerWidth = 1920;
});

afterEach(cleanup);

afterAll(() => {
  window.innerWidth = originalInnerWidth;
});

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
    expect(rail.style.width).toBe("440px");
    expect(rail.style.minWidth).toBe("320px");
    expect(rail.style.maxWidth).toBe("560px");
  });

  test("clamps out-of-range widths for both the box and the separator", () => {
    const { container } = mount(100);
    const rail = container.querySelector('[data-testid="backtest-rail"]') as HTMLElement;
    expect(rail.style.width).toBe("320px");
    expect(screen.getByTestId("backtest-rail-resizer")).toHaveAttribute("aria-valuenow", "320");
    cleanup();

    const second = mount(900);
    const wideRail = second.container.querySelector('[data-testid="backtest-rail"]') as HTMLElement;
    expect(wideRail.style.width).toBe("560px");
    expect(screen.getByTestId("backtest-rail-resizer")).toHaveAttribute("aria-valuenow", "560");
  });

  test("caps the restored width at 45vw on narrow viewports", () => {
    window.innerWidth = 1000;
    const { container } = mount(540);
    const rail = container.querySelector('[data-testid="backtest-rail"]') as HTMLElement;
    expect(rail.style.width).toBe("450px");
    expect(screen.getByTestId("backtest-rail-resizer")).toHaveAttribute("aria-valuemax", "450");
  });
});

describe("BacktestRightRail scroll architecture", () => {
  test("the shell never scrolls and the scrollport reserves the full resizer hit area", () => {
    const { container } = mount(440);
    const rail = container.querySelector('[data-testid="backtest-rail"]') as HTMLElement;
    const scroll = container.querySelector('[data-testid="backtest-rail-scroll"]') as HTMLElement;
    expect(rail).toHaveClass("overflow-hidden");
    expect(scroll).toHaveClass("overflow-hidden");
    expect(scroll.style.overflow).toBe("hidden");
    expect(scroll.style.flex).toBe("1 1 auto");
    expect(scroll.style.paddingLeft).toBe("24px");
    expect(scroll.textContent).toContain("child");
    cleanup();
    // The gutter is width-independent, so the minimum rail keeps labels clear too.
    const narrow = mount(320);
    const narrowScroll = narrow.container.querySelector(
      '[data-testid="backtest-rail-scroll"]',
    ) as HTMLElement;
    expect(narrowScroll.style.paddingLeft).toBe("24px");
  });

  test("the rail region is never a tab stop and only names itself while overflowing", async () => {
    const { container } = mount(440);
    const scroll = container.querySelector('[data-testid="backtest-rail-scroll"]') as HTMLElement;
    const sep = screen.getByTestId("backtest-rail-resizer");
    expect(scroll).not.toHaveAttribute("role");
    expect(scroll).not.toHaveAttribute("aria-label");
    expect(scroll).not.toHaveAttribute("tabindex");
    expect(sep).toHaveAttribute("role", "separator");
    expect(sep).toHaveAttribute("aria-label", "Resize backtest rail");
    expect(sep).toHaveAttribute("aria-controls", "backtest-rail");
    expect(sep.style.width).toBe("24px");
    expect(sep).toHaveClass("cursor-ew-resize");
    expect(sep.className).toContain("focus-visible:outline");
    expect(sep.style.outlineColor).toBe(palette.BORDER_FOCUS);
    expect(scroll.style.paddingLeft).toBe("24px");
    // The resizer follows the body in DOM order, so it is the last tab stop.
    expect(scroll.nextElementSibling).toBe(sep);

    Object.defineProperty(scroll, "scrollHeight", { configurable: true, value: 900 });
    Object.defineProperty(scroll, "clientHeight", { configurable: true, value: 400 });
    window.dispatchEvent(new Event("resize"));
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    expect(scroll).toHaveAttribute("role", "region");
    expect(scroll).toHaveAttribute("aria-label", "Backtest control rail");
    expect(scroll).not.toHaveAttribute("tabindex");
  });
});

describe("BacktestRightRail resize affordances", () => {
  test("the low-contrast focus fill is backed by a >= 3:1 grip", () => {
    mount(440);
    const sep = screen.getByTestId("backtest-rail-resizer");
    // The focus fill is only 1.16:1 on the page; the outline is BORDER_FOCUS...
    expect(sep.style.outlineColor).toBe(palette.BORDER_FOCUS);
    // ...and the amber grip is a 2px shape at 7.97:1, shown on hover/focus/drag.
    const grip = screen.getByTestId("backtest-rail-resizer-grip");
    expect(grip).toHaveClass("bg-fin-primary");
    expect(grip).toHaveClass("opacity-0");
    expect(grip).toHaveClass("group-focus-visible:opacity-100");
  });
});

describe("BacktestRightRail pointer resizing", () => {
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
    expect(onWidthChange).toHaveBeenLastCalledWith(560);

    fireEvent.pointerDown(sep, { button: 0, clientX: 500 });
    window.dispatchEvent(new MouseEvent("pointermove", { clientX: 1500 }));
    window.dispatchEvent(new Event("pointerup"));
    expect(onWidthChange).toHaveBeenLastCalledWith(320);
  });
});

describe("BacktestRightRail keyboard resizing", () => {
  test("separator is focusable and reports its width (R3)", () => {
    mount(440);
    const sep = screen.getByTestId("backtest-rail-resizer");
    expect(sep).toHaveAttribute("role", "separator");
    expect(sep).toHaveAttribute("aria-orientation", "vertical");
    expect(sep).toHaveAttribute("aria-valuemin", "320");
    expect(sep).toHaveAttribute("aria-valuemax", "560");
    expect(sep).toHaveAttribute("aria-valuenow", "440");
    expect(Number(sep.getAttribute("tabindex"))).toBe(0);
  });

  test("arrow keys resize by one step, Shift by four, Home/End go to the rail bounds (R3)", () => {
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
    fireEvent.keyDown(sep, { key: "ArrowLeft", shiftKey: true });
    expect(onWidthChange).toHaveBeenLastCalledWith(504);
    fireEvent.keyDown(sep, { key: "Home" });
    expect(onWidthChange).toHaveBeenLastCalledWith(560);
    fireEvent.keyDown(sep, { key: "End" });
    expect(onWidthChange).toHaveBeenLastCalledWith(320);
    expect(clampRailWidth(100)).toBe(320);
    expect(clampRailWidth(900)).toBe(560);
  });

  test("keyboard resize previews the width pill and live aria value", () => {
    mount(440);
    const sep = screen.getByTestId("backtest-rail-resizer");
    fireEvent.keyDown(sep, { key: "ArrowLeft" });
    expect(sep).toHaveAttribute("aria-valuenow", "456");
    expect(screen.getByTestId("backtest-rail-width-pill")).toHaveTextContent("456px");
  });

  test("double-click and Enter reset the rail to its default width", () => {
    const onWidthChange = vi.fn();
    render(
      () => (
        <UIProvider>
          <BacktestRightRail width={600} onWidthChange={onWidthChange}>
            <div>child</div>
          </BacktestRightRail>
        </UIProvider>
      ),
      { wrapper: (p) => <>{p.children}</> },
    );
    const sep = screen.getByTestId("backtest-rail-resizer");
    fireEvent.dblClick(sep);
    expect(onWidthChange).toHaveBeenLastCalledWith(360);
    fireEvent.keyDown(sep, { key: "Enter" });
    expect(onWidthChange).toHaveBeenLastCalledWith(360);
  });
});
