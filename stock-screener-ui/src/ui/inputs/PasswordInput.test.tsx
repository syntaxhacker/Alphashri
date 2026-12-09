// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, test } from "vitest";
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import { PasswordInput } from "./PasswordInput";

afterEach(cleanup);

describe("PasswordInput — form error accessibility", () => {
  test("a string error is associated with the password input", () => {
    render(() => <PasswordInput data-testid="pi" id="secret" error="Wrong password" />);
    const input = screen.getByTestId("pi");
    const message = screen.getByText("Wrong password");

    expect(input).toHaveAttribute("type", "password");
    expect(message.id).toBe("secret-error");
    expect(input).toHaveAttribute("aria-invalid", "true");
    expect(input).toHaveAttribute("aria-describedby", message.id);
  });

  test("a JSX error renders as elements, never [object Object]", () => {
    const { container } = render(() => (
      <PasswordInput data-testid="pi" id="secret" error={<span data-testid="jsx-error">Too <i>short</i></span>} />
    ));
    const input = screen.getByTestId("pi");

    expect(screen.getByTestId("jsx-error").querySelector("i")).not.toBeNull();
    expect(container.textContent).not.toContain("[object Object]");
    expect(input).toHaveAttribute("aria-invalid", "true");
    expect(input).toHaveAttribute("aria-describedby", "secret-error");
  });

  test("the reveal toggle still works on an errored field", () => {
    render(() => <PasswordInput data-testid="pi" id="secret" error="Wrong password" />);
    const input = screen.getByTestId("pi") as HTMLInputElement;
    screen.getByRole("button", { name: /toggle password visibility/i }).click();
    expect(input.type).toBe("text");
    expect(input).toHaveAttribute("aria-invalid", "true");
  });

  test("the reveal toggle publishes its pressed state and points at the input", () => {
    render(() => <PasswordInput data-testid="pi" id="secret" />);
    const toggle = screen.getByRole("button", { name: /toggle password visibility/i });
    expect(toggle).toHaveAttribute("aria-pressed", "false");
    expect(toggle).toHaveAttribute("aria-controls", "secret");

    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-pressed", "true");
  });

  test("the reveal toggle keeps a hit area wider than its drawn square", () => {
    render(() => <PasswordInput data-testid="pi" />);
    const toggle = screen.getByRole("button", { name: /toggle password visibility/i });
    expect(toggle.className).toContain("before:-inset-1");
    expect(toggle.className).toContain("focus-visible:ring-2");
    expect(toggle.className).toContain("focus-visible:ring-[var(--color-fin-state-focus)]");
  });

  test("an error points aria-errormessage at the message node", () => {
    render(() => <PasswordInput data-testid="pi" id="secret" error="Wrong password" />);
    expect(screen.getByTestId("pi")).toHaveAttribute("aria-errormessage", "secret-error");
  });

  test("hover lifts the field border", () => {
    render(() => <PasswordInput data-testid="pi" />);
    const input = screen.getByTestId("pi");
    fireEvent.mouseEnter(input);
    expect(input.getAttribute("style")).toContain("border-color: var(--color-fin-border-strong)");
    fireEvent.mouseLeave(input);
    expect(input.getAttribute("style")).toContain("border-color: var(--color-fin-border-control)");
  });
});
