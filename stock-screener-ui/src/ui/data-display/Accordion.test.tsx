// @vitest-environment happy-dom
import { createSignal } from "solid-js";
import { render, screen } from "@solidjs/testing-library";
import { describe, expect, test } from "vitest";
import { Accordion } from "./Accordion";

describe("Accordion", () => {
  test("custom ids on control and panel keep the ARIA linkage", () => {
    render(() => (
      <Accordion defaultValue="x">
        <Accordion.Item value="x">
          <Accordion.Control id="my-control">Title</Accordion.Control>
          <Accordion.Panel id="my-panel">Body</Accordion.Panel>
        </Accordion.Item>
      </Accordion>
    ));

    const control = screen.getByRole("button", { name: "Title" });
    const panel = screen.getByRole("region");
    expect(control).toHaveAttribute("id", "my-control");
    expect(control).toHaveAttribute("aria-controls", "my-panel");
    expect(panel).toHaveAttribute("id", "my-panel");
    expect(panel).toHaveAttribute("aria-labelledby", "my-control");
  });

  test("controlled value changes reach the control, chevron and panel", () => {
    const [value, setValue] = createSignal<string | string[] | null>(null);

    render(() => (
      <Accordion value={value() as any} onChange={(next) => setValue(next as any)}>
        <Accordion.Item value="a">
          <Accordion.Control>Section A</Accordion.Control>
          <Accordion.Panel>Panel A</Accordion.Panel>
        </Accordion.Item>
      </Accordion>
    ));

    const control = screen.getByRole("button", { name: /Section A/ });
    const panel = screen.getByText("Panel A");
    const chevron = control.querySelector("svg") as SVGElement;

    expect(control).toHaveAttribute("aria-expanded", "false");
    expect(panel).toHaveProperty("hidden", true);
    expect(chevron.style.transform).toBe("");

    setValue("a");

    expect(control).toHaveAttribute("aria-expanded", "true");
    expect(panel).toHaveProperty("hidden", false);
    expect(chevron.style.transform).toBe("rotate(180deg)");
  });

  test("control and panel are wired as one disclosure region", () => {    render(() => (
      <Accordion>
        <Accordion.Item value="a">
          <Accordion.Control>Section A</Accordion.Control>
          <Accordion.Panel>Panel A</Accordion.Panel>
        </Accordion.Item>
      </Accordion>
    ));

    const control = screen.getByRole("button", { name: /Section A/ });
    const panel = screen.getByText("Panel A");
    expect(panel).toHaveAttribute("role", "region");
    expect(control.id).toBeTruthy();
    expect(panel.id).toBeTruthy();
    expect(control).toHaveAttribute("aria-controls", panel.id);
    expect(panel).toHaveAttribute("aria-labelledby", control.id);
  });

  test("variants own their borders: flat items divide, separated items are cards", () => {
    const { unmount } = render(() => (
      <Accordion>
        <Accordion.Item value="a" data-testid="flat-a">
          <Accordion.Control>A</Accordion.Control>
        </Accordion.Item>
        <Accordion.Item value="b" data-testid="flat-b">
          <Accordion.Control>B</Accordion.Control>
        </Accordion.Item>
      </Accordion>
    ));
    expect(screen.getByTestId("flat-a")).toHaveClass("border-b");
    expect(screen.getByTestId("flat-a")).not.toHaveClass("border");
    unmount();

    render(() => (
      <Accordion variant="separated">
        <Accordion.Item value="a" data-testid="card-a">
          <Accordion.Control>A</Accordion.Control>
        </Accordion.Item>
      </Accordion>
    ));
    expect(screen.getByTestId("card-a")).toHaveClass("rounded-fin", "border");
  });

  test("a disabled control is a native disabled button and cannot toggle", () => {
    render(() => (
      <Accordion>
        <Accordion.Item value="a">
          <Accordion.Control {...{ disabled: true }}>Locked</Accordion.Control>
          <Accordion.Panel data-testid="panel">Panel</Accordion.Panel>
        </Accordion.Item>
      </Accordion>
    ));

    const control = screen.getByRole("button", { name: /Locked/ });
    expect(control).toBeDisabled();
    expect(control).toHaveAttribute("aria-expanded", "false");
  });

  test("the control carries the shared inset focus ring", () => {
    render(() => (
      <Accordion>
        <Accordion.Item value="a">
          <Accordion.Control>Section A</Accordion.Control>
        </Accordion.Item>
      </Accordion>
    ));

    const control = screen.getByRole("button", { name: /Section A/ });
    expect(control.className).toContain("focus-visible:ring-2");
    expect(control.className).toContain("focus-visible:ring-[var(--color-fin-state-focus)]");
    expect(control.className).toContain("focus-visible:ring-inset");
    expect(control.className).not.toContain("outline-fin-text");
  });
});
