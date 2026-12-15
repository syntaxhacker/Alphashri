// @vitest-environment happy-dom
import { render, cleanup, fireEvent, screen } from "@solidjs/testing-library";
import { afterEach, describe, expect, test, vi } from "vitest";
import { UIProvider } from "@/ui";
import { BacktestRightRail, clampRailWidth } from "./BacktestRightRail";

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
