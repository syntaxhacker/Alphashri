// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { describe, expect, test, vi } from "vitest";
import { fireEvent, render, screen } from "@solidjs/testing-library";
import { typeSize } from "../typography";
import { Chip } from "./Chip";

describe("Chip — interactive filter", () => {
  test("renders the label and exposes its testid", () => {
    render(() => <Chip data-testid="c">RSI</Chip>);
    expect(screen.getByTestId("c")).toHaveTextContent("RSI");
  });

  test("is a 20px rounded rectangle, never a capsule", () => {
    render(() => <Chip data-testid="c2">Mid</Chip>);
    const chip = screen.getByTestId("c2");
    expect(chip.style.height).toBe("20px");
    expect(chip.style.borderRadius).toBe("4px");
    expect(chip.style.fontSize).toBe(`${typeSize("micro")}px`);
    expect(chip.style.cursor).toBe("pointer");
  });

  test("unchecked keeps a hairline border and no tint", () => {
    render(() => <Chip data-testid="c3">Off</Chip>);
    const chip = screen.getByTestId("c3");
    expect(chip.className).toContain("border-fin-border");
    expect(chip.className).not.toContain("bg-fin-primary/12");
    expect(chip).toHaveAttribute("aria-checked", "false");
  });

  test("checked paints the one selected treatment: PRIMARY wash + ink + subtle hairline", () => {
    render(() => <Chip checked data-testid="c4">On</Chip>);
    const chip = screen.getByTestId("c4");
    expect(chip).toHaveAttribute("aria-checked", "true");
    expect(chip.className).toContain("bg-fin-primary/12");
    expect(chip.className).toContain("text-fin-primary");
    expect(chip.className).toContain("border-fin-primary/40");
    expect(chip.querySelector("span[aria-hidden='true']")).not.toBeNull();
  });

  test("a toned chip keeps the same selected shape, only the hue changes", () => {
    render(() => <Chip checked color="success" data-testid="c-tone">Buy</Chip>);
    const chip = screen.getByTestId("c-tone");
    expect(chip.className).toContain("bg-fin-positive/12");
    expect(chip.className).toContain("text-fin-positive");
    expect(chip.className).toContain("border-fin-positive/40");
  });

  test("unchecked hides the selected dot", () => {
    render(() => <Chip data-testid="c5">Off</Chip>);
    expect(screen.getByTestId("c5").querySelector("span[aria-hidden='true']")).toBeNull();
  });

  test("variant=outline no longer carves a second selected treatment", () => {
    render(() => <Chip checked variant="outline" data-testid="c6">On</Chip>);
    const chip = screen.getByTestId("c6");
    expect(chip.className).toContain("bg-fin-primary/12");
    expect(chip.className).toContain("text-fin-primary");
    expect(chip.className).toContain("border-fin-primary/40");
  });

  test("toggle is uncontrolled by default and reports the next value", () => {
    const onChange = vi.fn();
    render(() => <Chip onChange={onChange} data-testid="c7">Toggle</Chip>);
    const chip = screen.getByTestId("c7");
    fireEvent.click(chip);
    expect(onChange).toHaveBeenLastCalledWith(true);
    expect(chip).toHaveAttribute("aria-checked", "true");
    fireEvent.click(chip);
    expect(onChange).toHaveBeenLastCalledWith(false);
  });

  test("a disabled chip never toggles and reads not-allowed", () => {
    const onChange = vi.fn();
    render(() => <Chip disabled onChange={onChange} data-testid="c8">Off</Chip>);
    const chip = screen.getByTestId("c8");
    expect(chip.style.cursor).toBe("not-allowed");
    fireEvent.click(chip);
    expect(onChange).not.toHaveBeenCalled();
    expect(chip).toHaveAttribute("aria-checked", "false");
  });

  test("size xs keeps the 20px floor so it never reads as a badge", () => {
    render(() => <Chip size="xs" data-testid="c9">Small</Chip>);
    expect(screen.getByTestId("c9").style.height).toBe("20px");
    expect(screen.getByTestId("c9").style.fontSize).toBe(`${typeSize("micro")}px`);
  });

  test("has one offset STATE_FOCUS ring, distinct from the selected wash", () => {
    render(() => <Chip data-testid="c10">RSI</Chip>);
    const chip = screen.getByTestId("c10");
    expect(chip.className).toContain("focus-visible:ring-2");
    expect(chip.className).toContain("focus-visible:ring-[var(--color-fin-state-focus)]");
    expect(chip.className).toContain("focus-visible:ring-offset-2");
    // Only variant-prefixed ring utilities: there is no resting ring to
    // confuse with the selected fill.
    expect(chip.className.split(" ").filter((c) => c.startsWith("ring-"))).toEqual([]);
  });

  test("a checked chip steps its wash on hover and press without losing its tint", () => {
    render(() => <Chip checked data-testid="c11">On</Chip>);
    const chip = screen.getByTestId("c11");
    expect(chip.className).toContain("bg-fin-primary/12");
    expect(chip.className).toContain("enabled:hover:bg-fin-primary/20");
    expect(chip.className).toContain("enabled:active:bg-fin-primary/25");
  });

  test("a disabled chip dims to the shared 45% and gates its hover", () => {
    render(() => <Chip disabled data-testid="c12">Off</Chip>);
    const chip = screen.getByTestId("c12");
    expect(chip.className).toContain("opacity-[0.45]");
    expect(chip.className).toMatch(/enabled:hover:/);
    expect(chip.className).not.toMatch(/(^|\s)hover:/);
  });
});
