import { afterEach, describe, expect, test, vi } from "vitest";
import type { JSX } from "solid-js";
import { cleanup, fireEvent, render, screen, within } from "@solidjs/testing-library";
import "@testing-library/jest-dom/vitest";
import { UIProvider } from "@/ui";
import { ErrorBoundary } from "./ErrorBoundary";

function Thrower(props: { value: unknown }): JSX.Element {
  throw props.value;
}

function wrap(ui: JSX.Element) {
  return render(() => (<UIProvider>{ui}</UIProvider>));
}

/** Renders a boundary around a child that throws `value`; console is silenced. */
function renderThrown(value: unknown, label = "Widget") {
  vi.spyOn(console, "error").mockImplementation(() => {});
  wrap(
    <ErrorBoundary label={label}>
      <Thrower value={value} />
    </ErrorBoundary>,
  );
}

function message(): string | null {
  return screen.getByTestId("ui-error-boundary-message").textContent;
}

function rawDetail(): string {
  return screen.getByTestId("ui-error-boundary-detail-raw").textContent ?? "";
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("ErrorBoundary", () => {
  test("an Error names the boundary and shows its message", () => {
    renderThrown(new Error("chart exploded"), "Market screener");
    expect(screen.getByRole("alert")).toBeInTheDocument();
    expect(screen.getByText("Something went wrong in Market screener")).toBeInTheDocument();
    expect(message()).toBe("chart exploded");
    expect(screen.getByTestId("ui-error-retry")).toBeInTheDocument();
    expect(screen.getByTestId("ui-error-reload")).toBeInTheDocument();
  });

  test("a plain object shows its string detail field", () => {
    renderThrown({ detail: "rate limit exceeded", status: 429 });
    expect(message()).toBe("rate limit exceeded");
    expect(rawDetail()).toContain("rate limit exceeded");
  });

  test("a plain object without a usable message falls back", () => {
    renderThrown({ detail: { nested: true }, status: 500 });
    expect(message()).toBe("Something went wrong.");
    expect(rawDetail()).toContain('"status":500');
  });

  test("a dict-shaped string is not rendered verbatim in the headline", () => {
    renderThrown("{'detail': 'boom', 'status': 500}");
    expect(message()).toBe("Something went wrong.");
    expect(rawDetail()).toContain("boom");
  });

  test("a thrown string is kept out of the headline but preserved in technical detail", () => {
    renderThrown("plain boom");
    expect(message()).toBe("Something went wrong.");
    expect(rawDetail()).toContain("plain boom");
  });

  test("technical detail is collapsed and holds the raw value", () => {
    renderThrown(new Error("chart exploded"));
    const details = screen.getByTestId("ui-error-boundary-detail") as HTMLDetailsElement;
    expect(details.open).toBe(false);
    expect(within(details).getByText("Technical detail")).toBeInTheDocument();
    expect(rawDetail()).toContain("chart exploded");
  });

  test("a circular thrown object still renders", () => {
    const circular: Record<string, unknown> = { detail: "loop" };
    circular.self = circular;
    renderThrown(circular);
    expect(message()).toBe("loop");
    expect(rawDetail()).toContain("[Circular]");
  });

  test("retry renders the child again once the error condition clears", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    let throwing = true;
    function Recoverable() {
      if (throwing) throw new Error("temporary");
      return <div data-testid="ok-child">recovered</div>;
    }
    wrap(
      <ErrorBoundary label="Chart">
        <Recoverable />
      </ErrorBoundary>,
    );
    throwing = false;
    fireEvent.click(screen.getByTestId("ui-error-retry"));
    expect(screen.getByTestId("ok-child")).toHaveTextContent("recovered");
  });

});
