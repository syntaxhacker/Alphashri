// @vitest-environment happy-dom
import { describe, expect, test, vi } from "vitest";
import { fireEvent, render, screen } from "@solidjs/testing-library";
import { Box } from "./Box";

describe("Box", () => {
  test("renders a div by default, keeping children and identity props", () => {
    render(() => (
      <Box id="box" className="custom-box" data-testid="box">
        <span data-testid="child">body</span>
      </Box>
    ));

    const box = screen.getByTestId("box");
    expect(box.tagName).toBe("DIV");
    expect(box.id).toBe("box");
    expect(box).toHaveClass("custom-box");
    expect(box).toContainElement(screen.getByTestId("child"));
  });

  test("component selects a semantic element and forwards ARIA plus click handlers", () => {
    const onClick = vi.fn();
    render(() => (
      <Box
        component="button"
        data-testid="cta"
        role="button"
        aria-label="Run scan"
        onClick={onClick}
      >
        Go
      </Box>
    ));

    const cta = screen.getByTestId("cta");
    expect(cta.tagName).toBe("BUTTON");
    expect(cta).toHaveAttribute("aria-label", "Run scan");
    fireEvent.click(cta);
    expect(onClick).toHaveBeenCalledTimes(1);
  });
});
