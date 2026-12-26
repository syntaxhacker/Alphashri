// @vitest-environment happy-dom
import { describe, expect, test, vi } from "vitest";
import { fireEvent, render, screen } from "@solidjs/testing-library";
import { Stack } from "./Stack";

describe("Stack", () => {
  test("component selects a semantic element and forwards props and handlers", () => {
    const onClick = vi.fn();
    render(() => (
      <Stack
        component="section"
        id="panel"
        data-testid="stack"
        className="custom-stack"
        style={{ opacity: "0.8" }}
        aria-label="Panel"
        onClick={onClick}
      >
        content
      </Stack>
    ));

    const stack = screen.getByTestId("stack");
    expect(stack.tagName).toBe("SECTION");
    expect(stack.id).toBe("panel");
    expect(stack).toHaveClass("custom-stack");
    expect(stack).toHaveStyle("opacity: 0.8");
    expect(stack).toHaveAttribute("aria-label", "Panel");
    fireEvent.click(stack);
    expect(onClick).toHaveBeenCalledTimes(1);
  });
});
