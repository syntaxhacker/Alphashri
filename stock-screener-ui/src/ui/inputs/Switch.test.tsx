// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import { Switch } from "./Switch";

afterEach(cleanup);

const trackOf = (testId: string): HTMLElement =>
  screen.getByTestId(testId).closest("[data-part='switch-track']") as HTMLElement;

const knobOf = (testId: string): HTMLElement =>
  screen.getByTestId(testId).closest("[data-part='switch-track']")!.querySelector("[data-part='switch-knob']") as HTMLElement;

describe("Switch — track + knob toggle", () => {
  it("exposes a real checkbox with role=switch", () => {
    render(() => <Switch label="Replay scan" data-testid="sw" />);
    const input = screen.getByTestId("sw");
    expect(input.tagName).toBe("INPUT");
    expect(input).toHaveAttribute("role", "switch");
  });

  it("forwards aria/data attributes and split handlers to the switch input", () => {
    const onClick = vi.fn();
    render(() => (
      <Switch
        data-testid="sw"
        aria-label="Live updates"
        aria-describedby="hint"
        onClick={onClick}
      />
    ));
    // Named for a screen reader even without a visible label.
    const input = screen.getByRole("switch", { name: "Live updates" });
    expect(input).toHaveAttribute("aria-describedby", "hint");
    fireEvent.click(input);
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("is a pill track, never a square", () => {
    render(() => <Switch size="xs" data-testid="sw" />);
    const style = trackOf("sw").getAttribute("style") ?? "";
    expect(style).toContain("border-radius: 9999px");
    expect(style).not.toContain("border-radius: 2px");
  });

  it("renders a knob child that is a circle inside the track", () => {
    render(() => <Switch label="Toggle" data-testid="sw" />);
    const knob = knobOf("sw");
    expect(knob).not.toBeNull();
    const style = knob.getAttribute("style") ?? "";
    expect(style).toContain("border-radius: 9999px");
    expect(style).toMatch(/width: \d+px/);
  });

  it("translates the knob on toggle instead of re-justifying the track", () => {
    render(() => <Switch label="Toggle" data-testid="sw" />);
    const off = knobOf("sw").getAttribute("style") ?? "";
    expect(off).toContain("translateX(0px)");

    fireEvent.click(screen.getByTestId("sw"));

    const on = knobOf("sw").getAttribute("style") ?? "";
    expect(on).not.toContain("translateX(0px)");
    expect(on).toMatch(/translateX\(\d+px\)/);
  });

  it("tints the track PRIMARY when on and SURFACE_ALT when off", () => {
    render(() => <Switch label="Toggle" data-testid="sw" defaultChecked />);
    expect(trackOf("sw").getAttribute("style") ?? "").toContain("var(--color-fin-primary)");

    cleanup();
    render(() => <Switch label="Toggle" data-testid="sw" />);
    const off = trackOf("sw").getAttribute("style") ?? "";
    expect(off).toContain("var(--color-fin-surface-alt)");
    expect(off).not.toContain("var(--color-fin-primary)");
  });

  it("honours tone colours", () => {
    render(() => <Switch color="error" data-testid="sw" defaultChecked />);
    expect(trackOf("sw").getAttribute("style") ?? "").toContain("var(--color-fin-negative)");
  });

  it("marks an errored track with the negative border", () => {
    render(() => <Switch error data-testid="sw" />);
    expect(trackOf("sw").getAttribute("style") ?? "").toContain("var(--color-fin-negative)");
  });

  it("toggles uncontrolled state and emits onChange with the checked boolean", () => {
    const onChange = vi.fn();
    render(() => <Switch label="Replay scan" data-testid="sw" onChange={onChange} />);
    const input = screen.getByTestId("sw") as HTMLInputElement;
    fireEvent.click(input);
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith(true);
    expect(trackOf("sw").getAttribute("style") ?? "").toContain("var(--color-fin-primary)");

    fireEvent.click(input);
    expect(onChange).toHaveBeenCalledTimes(2);
    expect(onChange).toHaveBeenLastCalledWith(false);
  });

  it("emits the checked boolean for a controlled switch without owning state", () => {
    const onChange = vi.fn();
    render(() => <Switch label="Replay scan" data-testid="sw" checked={false} onChange={onChange} />);
    fireEvent.click(screen.getByTestId("sw"));
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange.mock.calls[0][0]).toBe(true);
    expect(typeof onChange.mock.calls[0][0]).toBe("boolean");
    expect(trackOf("sw").getAttribute("style") ?? "").toContain("var(--color-fin-surface-alt)");
  });

  it("stays disabled when disabled", () => {
    render(() => <Switch disabled data-testid="sw" />);
    expect(screen.getByTestId("sw")).toBeDisabled();
  });

  it("carries the shared focus ring on the native input, not a one-off tone shadow", () => {
    render(() => <Switch label="Toggle" data-testid="sw" />);
    const input = screen.getByTestId("sw");
    expect(input.className).toContain("focus-visible:ring-2");
    expect(input.className).toContain("focus-visible:ring-[var(--color-fin-state-focus)]");
    expect(input.className).toContain("focus-visible:ring-offset-2");
    expect(trackOf("sw").getAttribute("style") ?? "").not.toContain("box-shadow");
  });

  it("exposes an error message and invalid state on the switch", () => {
    render(() => <Switch label="Toggle" error="Choose a state" data-testid="sw" />);
    const input = screen.getByTestId("sw");
    expect(input).toHaveAttribute("aria-invalid", "true");
    const describedBy = input.getAttribute("aria-describedby");
    expect(describedBy).toBeTruthy();
    expect(document.getElementById(describedBy!)).toHaveTextContent("Choose a state");
    expect(input).toHaveAttribute("aria-errormessage", describedBy!);
  });

  it("hovers the track border to the strong hairline", () => {
    render(() => <Switch label="Toggle" data-testid="sw" />);
    fireEvent.mouseEnter(screen.getByTestId("sw"));
    expect(trackOf("sw").getAttribute("style") ?? "").toContain("border-color: var(--color-fin-border-strong)");
    fireEvent.mouseLeave(screen.getByTestId("sw"));
    expect(trackOf("sw").getAttribute("style") ?? "").toContain("border-color: var(--color-fin-border-control)");
  });

  it("uses :focus-visible only, never a plain :focus ring", () => {
    render(() => <Switch label="Toggle" data-testid="sw" />);
    const input = screen.getByTestId("sw");
    expect(input.className).toContain("focus-visible:ring-2");
    expect(input.className).not.toMatch(/(^|\s)focus:ring-/);
  });

  it("dims the track while pressed and restores it on release", () => {
    render(() => <Switch label="Toggle" data-testid="sw" />);
    const input = screen.getByTestId("sw");

    fireEvent.pointerDown(input);
    expect(trackOf("sw").getAttribute("style") ?? "").toContain("filter: brightness(0.9)");
    fireEvent.pointerUp(input);
    expect(trackOf("sw").getAttribute("style") ?? "").not.toContain("filter: brightness(0.9)");
  });
});
