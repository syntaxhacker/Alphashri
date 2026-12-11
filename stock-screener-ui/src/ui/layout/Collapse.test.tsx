// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { describe, expect, test } from "vitest";
import { createSignal } from "solid-js";
import { render, screen } from "@solidjs/testing-library";
import { Collapse } from "./Collapse";

describe("Collapse", () => {
  test("height follows the `in` signal after mount", () => {
    const [open, setOpen] = createSignal(false);
    render(() => (
      <Collapse in={open()} data-testid="collapse">
        <div>content</div>
      </Collapse>
    ));
    const el = screen.getByTestId("collapse");
    expect(el.style.height).toBe("0px");
    expect(el).toHaveAttribute("aria-hidden", "true");

    setOpen(true);
    expect(el.style.height).toBe("auto");
    expect(el).toHaveAttribute("aria-hidden", "false");

    setOpen(false);
    expect(el.style.height).toBe("0px");
  });

  test("a closed panel is inert, not just aria-hidden", () => {
    const [open, setOpen] = createSignal(false);
    render(() => (
      <Collapse in={open()} data-testid="collapse">
        <button data-testid="inner">inner</button>
      </Collapse>
    ));
    const el = screen.getByTestId("collapse");

    expect(el).toHaveAttribute("data-state", "closed");
    expect(el).toHaveAttribute("inert");

    setOpen(true);
    expect(el).toHaveAttribute("data-state", "open");
    expect(el).not.toHaveAttribute("inert");
  });

  test("Mantine-era flags stay off the DOM and a zero duration drops the transition", () => {
    render(() => (
      <Collapse in transitionDuration={0} {...{ unmountOnExit: false }} data-testid="collapse">
        <div>content</div>
      </Collapse>
    ));

    const el = screen.getByTestId("collapse");
    expect(el).not.toHaveAttribute("unmountOnExit");
    expect(el).not.toHaveAttribute("transitionDuration");
    expect(el.style.transition).toBe("");
  });
});
