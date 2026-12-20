// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import { Checkbox } from "./Checkbox";
import { Switch } from "./Switch";

afterEach(cleanup);

describe("Checkbox — decorative copies inside a labelled row", () => {
  it("forwards tabIndex, aria-hidden and inert to the native input", () => {
    render(() => <Checkbox tabIndex={-1} aria-hidden="true" inert data-testid="cb-decorative" />);
    const input = screen.getByTestId("cb-decorative");
    expect(input).toHaveAttribute("tabindex", "-1");
    expect(input).toHaveAttribute("aria-hidden", "true");
    expect(input).toHaveAttribute("inert");
  });

  it("leaves all three attributes off by default", () => {
    render(() => <Checkbox aria-label="Row" data-testid="cb-plain" />);
    const input = screen.getByTestId("cb-plain");
    expect(input).not.toHaveAttribute("tabindex");
    expect(input).not.toHaveAttribute("aria-hidden");
    expect(input).not.toHaveAttribute("inert");
  });
});

const boxOf = (testId: string): HTMLElement =>
  screen.getByTestId(testId).nextElementSibling as HTMLElement;

describe("Checkbox — square selection box", () => {
  it("is a 16px square with a 4px radius", () => {
    render(() => <Checkbox label="Row" data-testid="cb" />);
    const style = boxOf("cb").getAttribute("style") ?? "";
    expect(style).toContain("width: 16px");
    expect(style).toContain("height: 16px");
    expect(style).toContain("border-radius: 4px");
  });

  it("draws the mark as a fitted icon inside the box at every size", () => {
    for (const size of ["xs", "sm", "md", "lg", "xl"] as const) {
      render(() => <Checkbox size={size} checked onChange={() => {}} data-testid={`cb-${size}`} />);
      const box = boxOf(`cb-${size}`);
      const mark = box.querySelector("[data-part='checkbox-mark']") as SVGElement;
      expect(mark, `size ${size}`).not.toBeNull();
      const markPx = Number.parseFloat(mark.getAttribute("width") ?? "0");
      const boxPx = Number.parseFloat(box.style.width);
      expect(markPx, `size ${size}`).toBeGreaterThanOrEqual(10);
      expect(markPx, `size ${size}`).toBeLessThanOrEqual(boxPx);
    }
  });

  it("has no knob — a checked box paints a checkmark, not a travelling dot", () => {
    render(() => <Checkbox label="Row" checked onChange={() => {}} data-testid="cb" />);
    const box = boxOf("cb");
    expect(box.querySelector("[data-part='switch-knob']")).toBeNull();
    expect(box.querySelector("[data-part='checkbox-mark']")).not.toBeNull();
    expect(box.getAttribute("style") ?? "").not.toContain("translateX");
  });

  it("fills with the tone and shows the check when selected", () => {
    render(() => <Checkbox label="Row" checked onChange={() => {}} data-testid="cb" />);
    const style = boxOf("cb").getAttribute("style") ?? "";
    expect(style).toContain("background-color: var(--color-fin-primary)");
    expect(style).toContain("border-color: var(--color-fin-primary)");
  });

  it("shows a dash for the indeterminate state", () => {
    render(() => <Checkbox label="Row" indeterminate onChange={() => {}} data-testid="cb" />);
    const box = boxOf("cb");
    expect(box.querySelector("[data-part='checkbox-mark']")).not.toBeNull();
    expect((screen.getByTestId("cb") as HTMLInputElement).indeterminate).toBe(true);
  });

  it("is visually distinct from a switch track", () => {
    render(() => (
      <div>
        <Checkbox label="Row" data-testid="cb" />
        <Switch label="Toggle" data-testid="sw" />
      </div>
    ));
    const square = boxOf("cb").getAttribute("style") ?? "";
    const track = screen.getByTestId("sw").closest("[data-part='switch-track']")!.getAttribute("style") ?? "";
    expect(square).toContain("border-radius: 4px");
    expect(track).toContain("border-radius: 9999px");
    expect(square).not.toContain("9999px");
  });

  it("toggles uncontrolled state and emits onChange with the checked boolean", () => {
    const onChange = vi.fn();
    render(() => <Checkbox label="Row" data-testid="cb" onChange={onChange} />);
    const input = screen.getByTestId("cb") as HTMLInputElement;
    fireEvent.click(input);
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith(true);
    expect(boxOf("cb").querySelector("[data-part='checkbox-mark']")).not.toBeNull();

    fireEvent.click(input);
    expect(onChange).toHaveBeenCalledTimes(2);
    expect(onChange).toHaveBeenLastCalledWith(false);
    expect(boxOf("cb").querySelector("[data-part='checkbox-mark']")).toBeNull();
  });

  it("emits the checked boolean for a controlled checkbox without owning state", () => {
    const onChange = vi.fn();
    render(() => <Checkbox label="Row" data-testid="cb" checked={false} onChange={onChange} />);
    fireEvent.click(screen.getByTestId("cb"));
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange.mock.calls[0][0]).toBe(true);
    expect(typeof onChange.mock.calls[0][0]).toBe("boolean");
    expect(boxOf("cb").querySelector("[data-part='checkbox-mark']")).toBeNull();
  });

  it("fades to 45% and blocks the cursor when disabled", () => {
    render(() => <Checkbox label="Row" disabled data-testid="cb" />);
    const style = boxOf("cb").getAttribute("style") ?? "";
    expect(style).toContain("opacity: 0.45");
    expect(style).toContain("cursor: not-allowed");
    expect(style).toContain("background-color: var(--color-fin-surface-alt)");
    expect(screen.getByTestId("cb")).toBeDisabled();
  });

  it("carries the shared focus ring on the native input, not a one-off tone shadow", () => {
    render(() => <Checkbox label="Row" data-testid="cb" />);
    const input = screen.getByTestId("cb");
    expect(input.className).toContain("focus-visible:ring-2");
    expect(input.className).toContain("focus-visible:ring-[var(--color-fin-state-focus)]");
    expect(input.className).toContain("focus-visible:ring-offset-2");
    expect(boxOf("cb").getAttribute("style") ?? "").not.toContain("box-shadow");
  });

  it("exposes an error message and invalid state on the checkbox", () => {
    render(() => <Checkbox label="Accept" error="Required" data-testid="cb" />);
    const input = screen.getByTestId("cb");
    expect(input).toHaveAttribute("aria-invalid", "true");
    const describedBy = input.getAttribute("aria-describedby");
    expect(describedBy).toBeTruthy();
    expect(document.getElementById(describedBy!)).toHaveTextContent("Required");
  });

  it("reserves a 24px hit area around the drawn box", () => {
    render(() => <Checkbox data-testid="cb" />);
    const hit = screen.getByTestId("cb").parentElement as HTMLElement;
    expect(hit.style.minWidth).toBe("24px");
    expect(hit.style.minHeight).toBe("24px");
  });

  it("hovers the hairline to the strong border", () => {
    render(() => <Checkbox label="Row" data-testid="cb" />);
    fireEvent.mouseEnter(screen.getByTestId("cb"));
    expect(boxOf("cb").getAttribute("style") ?? "").toContain("border-color: var(--color-fin-border-strong)");
    fireEvent.mouseLeave(screen.getByTestId("cb"));
    expect(boxOf("cb").getAttribute("style") ?? "").toContain("border-color: var(--color-fin-border-control)");
  });

  it("uses :focus-visible only, never a plain :focus ring", () => {
    render(() => <Checkbox label="Row" data-testid="cb" />);
    const input = screen.getByTestId("cb");
    expect(input.className).toContain("focus-visible:ring-2");
    expect(input.className).not.toMatch(/(^|\s)focus:ring-/);
  });

  it("points aria-errormessage at the error, and only for a real message", () => {
    render(() => <Checkbox label="Accept" error="Required" data-testid="cb" />);
    const input = screen.getByTestId("cb");
    const described = input.getAttribute("aria-describedby");
    expect(described).toBeTruthy();
    expect(input).toHaveAttribute("aria-errormessage", described!);

    cleanup();
    render(() => <Checkbox label="Accept" description="Optional note" data-testid="cb" />);
    expect(screen.getByTestId("cb")).not.toHaveAttribute("aria-errormessage");
  });
});
