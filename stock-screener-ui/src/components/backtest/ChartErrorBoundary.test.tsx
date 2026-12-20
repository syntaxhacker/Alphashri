// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { JSX } from "solid-js";
import { createSignal } from "solid-js";
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import { UIProvider } from "@/ui";
import "@testing-library/jest-dom/vitest";
import { ChartErrorBoundary } from "./ChartErrorBoundary";

function wrap(ui: JSX.Element) {
  return render(() => <UIProvider>{ui}</UIProvider>);
}

let consoleSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  // Solid logs caught boundary errors; keep the test output clean.
  consoleSpy = vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  cleanup();
  consoleSpy.mockRestore();
});

describe("ChartErrorBoundary", () => {
  test("a throwing child renders the alert surface and keeps the raw error in data-error", () => {
    function Boom(): never {
      throw new Error("draw failed: bad option");
    }

    wrap(
      <ChartErrorBoundary>
        <Boom />
      </ChartErrorBoundary>,
    );

    expect(screen.getByRole("alert")).toBeInTheDocument();
    expect(screen.getByText("Chart couldn't be displayed.")).toBeInTheDocument();
    expect(screen.getByText(/Retry, or change the selection/)).toBeInTheDocument();
    expect(screen.getByTestId("chart-error-boundary")).toHaveAttribute(
      "data-error",
      "draw failed: bad option",
    );
    expect(screen.getByTestId("chart-error-retry")).toHaveTextContent("Retry");
  });

  test("Retry clears the error and remounts the child", () => {
    let fail = true;
    function Flaky() {
      if (fail) throw new Error("transient render failure");
      return <div data-testid="recovered">chart is back</div>;
    }

    wrap(
      <ChartErrorBoundary>
        <Flaky />
      </ChartErrorBoundary>,
    );

    expect(screen.getByRole("alert")).toBeInTheDocument();

    fail = false;
    fireEvent.click(screen.getByTestId("chart-error-retry"));

    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getByTestId("recovered")).toHaveTextContent("chart is back");
  });

  test("a resetKey change remounts the child after an error", () => {
    const [resetKey, setResetKey] = createSignal(0);
    let fail = true;
    function Flaky() {
      if (fail) throw new Error("stale selection");
      return <div data-testid="remounted">fresh chart</div>;
    }

    wrap(
      <ChartErrorBoundary resetKey={resetKey()}>
        <Flaky />
      </ChartErrorBoundary>,
    );

    expect(screen.getByRole("alert")).toBeInTheDocument();

    fail = false;
    setResetKey(1);

    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getByTestId("remounted")).toHaveTextContent("fresh chart");
  });
});
