// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import { SpotlightInput } from "./SpotlightInput";

afterEach(cleanup);

describe("SpotlightInput", () => {
  test("renders the default placeholder, search icon and ⌘K chip when empty", () => {
    const { container } = render(() => <SpotlightInput value="" onInput={vi.fn()} />);

    const input = screen.getByTestId("spotlight-input");
    expect(input).toHaveAttribute("placeholder", "Search stocks, sectors, themes, indices…");
    expect(screen.getByTestId("spotlight-kbd-hint")).toHaveTextContent("⌘K");
    expect(screen.queryByRole("button", { name: "Clear search" })).not.toBeInTheDocument();
    expect(container.querySelector('span[aria-hidden="true"] svg')).not.toBeNull();
    // Bare palette field: transparent, borderless, flex-1 at the 16px title step.
    // No outline-none: the utilities layer would override the global
    // :focus-visible STATE_FOCUS ring (tailwind.css @layer base).
    expect(input.className).toContain("flex-1");
    expect(input.className).toContain("bg-transparent");
    expect(input.className).not.toContain("outline-none");
    expect(input.className).toContain("text-ui-title");
  });

  test("a custom placeholder replaces the default", () => {
    render(() => <SpotlightInput value="" onInput={vi.fn()} placeholder="Find a symbol" />);
    expect(screen.getByTestId("spotlight-input")).toHaveAttribute("placeholder", "Find a symbol");
  });

  test("typing forwards the typed value to onInput", () => {
    const onInput = vi.fn();
    render(() => <SpotlightInput value="" onInput={onInput} />);

    fireEvent.input(screen.getByTestId("spotlight-input"), { target: { value: "reliance" } });

    expect(onInput.mock.calls[0][0]).toBe("reliance");
  });

  test("shows the clear button instead of the ⌘K chip while typing, and clears on click", () => {
    const onInput = vi.fn();
    render(() => <SpotlightInput value="reliance" onInput={onInput} />);

    expect(screen.queryByTestId("spotlight-kbd-hint")).not.toBeInTheDocument();
    const clear = screen.getByRole("button", { name: "Clear search" });
    expect(screen.getByTestId("spotlight-input")).toHaveValue("reliance");

    fireEvent.click(clear);

    expect(onInput.mock.calls[0][0]).toBe("");
    // The button unmounts once the value empties, so focus returns to the field.
    expect(document.activeElement).toBe(screen.getByTestId("spotlight-input"));
  });

  test("carries combobox aria attributes wired to the spotlight listbox", () => {
    render(() => <SpotlightInput value="" onInput={vi.fn()} />);

    const input = screen.getByTestId("spotlight-input");
    expect(input).toHaveAttribute("role", "combobox");
    expect(input).toHaveAttribute("aria-controls", "spotlight-listbox");
    expect(input).toHaveAttribute("aria-autocomplete", "list");
    expect(input).toHaveAttribute("aria-haspopup", "listbox");
    expect(input).toHaveAttribute("aria-expanded", "true");
    expect(input).toHaveAttribute("aria-label", "Search stocks, sectors, themes, indices");
    expect(input).not.toHaveAttribute("aria-activedescendant");
    expect(input).not.toHaveAttribute("aria-describedby");
  });

  test("forwards describedById to aria-describedby and a custom controlsId to aria-controls", () => {
    render(() => (
      <SpotlightInput
        value=""
        onInput={vi.fn()}
        describedById="spotlight-live spotlight-footer"
        controlsId="custom-listbox"
      />
    ));

    const input = screen.getByTestId("spotlight-input");
    expect(input).toHaveAttribute("aria-describedby", "spotlight-live spotlight-footer");
    expect(input).toHaveAttribute("aria-controls", "custom-listbox");
  });

  test("controlsId=null omits aria-controls instead of pointing at an unmounted listbox", () => {
    render(() => <SpotlightInput value="" onInput={vi.fn()} controlsId={null} />);

    expect(screen.getByTestId("spotlight-input")).not.toHaveAttribute("aria-controls");
  });

  test("forwards activeId to aria-activedescendant and expanded to aria-expanded", () => {
    render(() => (
      <SpotlightInput value="rel" onInput={vi.fn()} activeId="spotlight-option-1" expanded={false} />
    ));

    const input = screen.getByTestId("spotlight-input");
    expect(input).toHaveAttribute("aria-activedescendant", "spotlight-option-1");
    expect(input).toHaveAttribute("aria-expanded", "false");
  });

  test("forwards inputRef with the rendered input element", () => {
    const inputRef = vi.fn();
    render(() => <SpotlightInput value="" onInput={vi.fn()} inputRef={inputRef} />);

    expect(inputRef.mock.calls[0][0]).toBe(screen.getByTestId("spotlight-input"));
  });
});
