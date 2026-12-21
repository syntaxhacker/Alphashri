// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import type { UICloseButtonProps } from "../types";
import { CloseButton } from "./CloseButton";

afterEach(cleanup);

function renderButton(props: UICloseButtonProps = {}): HTMLButtonElement {
  const { container } = render(() => <CloseButton {...props} />);
  return container.querySelector("button")!;
}

function classSet(variant: UICloseButtonProps["variant"]): Set<string> {
  return new Set(renderButton({ variant }).className.split(/\s+/).filter(Boolean));
}

describe("CloseButton", () => {
  test("maps named sizes and numeric sizes to the square and icon steps", () => {
    const cases: Array<[UICloseButtonProps["size"], string[], number]> = [
      ["xs", ["w-5", "h-5"], 12],
      ["sm", ["w-5", "h-5"], 12],
      ["md", ["w-6", "h-6"], 14],
      [undefined, ["w-6", "h-6"], 14],
      ["lg", ["w-8", "h-8"], 16],
      ["xl", ["w-8", "h-8"], 16],
      [20, ["w-5", "h-5"], 12],
      [30, ["w-6", "h-6"], 14],
      [40, ["w-8", "h-8"], 16],
    ];

    for (const [size, expected, icon] of cases) {
      const button = renderButton({ size });
      const classes = new Set(button.className.split(/\s+/));
      for (const token of expected) {
        expect(classes, `size ${String(size)} is missing ${token}`).toContain(token);
      }
      expect(button.querySelector("svg")?.getAttribute("width"), `size ${String(size)} icon`).toBe(String(icon));
      cleanup();
    }
  });

  test("variants select distinct surface/text treatments", () => {
    const filled = classSet("filled");
    const light = classSet("light");
    const outline = classSet("outline");
    const subtle = classSet("subtle");
    const transparent = classSet("transparent");

    expect(filled).toContain("bg-fin-surface");
    expect(filled).toContain("text-fin-text");
    expect(light).toContain("bg-fin-surface-alt");
    expect(outline).toContain("bg-transparent");
    expect(outline).toContain("border-fin-border");
    expect(subtle).toContain("text-fin-text-muted");
    expect(transparent).toContain("bg-transparent");
    expect(transparent).not.toContain("border-fin-border");
  });

  test("exposes a stable close accessible name and an aria-hidden glyph", () => {
    render(() => <CloseButton />);

    const button = screen.getByRole("button", { name: "close" });
    expect(button).toHaveAttribute("type", "button");
    expect(button.querySelector("svg")).toHaveAttribute("aria-hidden", "true");
  });

  test("calls onClick with the mouse event, and disabled blocks the click", () => {
    const onClick = vi.fn();
    render(() => <CloseButton data-testid="close" onClick={onClick} />);

    fireEvent.click(screen.getByTestId("close"));
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(onClick.mock.calls[0]).toHaveLength(1);
    expect(onClick.mock.calls[0][0]).toBeInstanceOf(MouseEvent);

    cleanup();

    render(() => <CloseButton data-testid="close-disabled" disabled onClick={onClick} />);
    const disabled = screen.getByTestId("close-disabled");
    expect(disabled).toBeDisabled();
    expect(disabled.className).toContain("opacity-50");
    expect(disabled.className).toContain("pointer-events-none");
    fireEvent.click(disabled);
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  test("a caller can localise the accessible name without changing the default", () => {
    const { container } = render(() => <CloseButton aria-label="Dismiss" />);
    expect(container.querySelector("button")).toHaveAttribute("aria-label", "Dismiss");

    cleanup();

    render(() => <CloseButton data-testid="default-name" />);
    expect(screen.getByTestId("default-name")).toHaveAttribute("aria-label", "close");
  });
});
