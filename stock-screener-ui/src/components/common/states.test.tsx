// @vitest-environment happy-dom
import { describe, it, expect, afterEach, vi } from "vitest";
import type { JSX } from "solid-js";
import { fireEvent, render, screen, cleanup } from "@solidjs/testing-library";
import { UIProvider } from "@/ui";
import { InlineLoader, EmptyState, ErrorAlert } from "./states";

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function Wrapper({ children }: { children: JSX.Element }) {
  return <UIProvider>{children}</UIProvider>;
}

describe("InlineLoader", () => {
  it("renders a progressbar", () => {
    render(() => (<InlineLoader />), { wrapper: Wrapper });
    expect(screen.getByRole("progressbar")).toBeInTheDocument();
  });

  it("announces its message politely instead of only painting it", () => {
    render(() => (<InlineLoader message="Fetching rows…" />), { wrapper: Wrapper });
    const status = screen.getByRole("status");
    expect(status).toHaveAttribute("aria-live", "polite");
    expect(status).toHaveTextContent("Fetching rows…");
  });
});

describe("EmptyState", () => {
  it("renders title and description", () => {
    render(() => (<EmptyState title="No data" description="Try again later" />), { wrapper: Wrapper });
    expect(screen.getByText("No data")).toBeInTheDocument();
    expect(screen.getByText("Try again later")).toBeInTheDocument();
  });

  it("renders without description", () => {
    render(() => (<EmptyState title="Empty" />), { wrapper: Wrapper });
    expect(screen.getByText("Empty")).toBeInTheDocument();
  });

  it("keeps icon, title, description and one action in a single state block", () => {
    render(() => (
      <EmptyState
        data-testid="empty"
        kind="no-data"
        icon={<span data-testid="glyph">∅</span>}
        action={<button data-testid="recover">Reload</button>}
      />
    ), { wrapper: Wrapper });

    const state = screen.getByTestId("empty");
    expect(state).toHaveAttribute("data-empty-kind", "no-data");
    expect(state).toHaveAttribute("data-empty-layout", "stack");
    expect(state).toContainElement(screen.getByTestId("glyph"));
    expect(state).toContainElement(screen.getByTestId("recover"));
    expect(state).toHaveTextContent("Nothing recorded");
    expect(state).toHaveTextContent("The recorder was not running for this session");
  });

  it("row layout is the dense one-line band used inside rails", () => {
    render(() => (<EmptyState layout="row" title="Flat" description="one line" />), { wrapper: Wrapper });
    const state = screen.getByText("Flat").closest("[data-empty-layout]") as HTMLElement;
    expect(state).toHaveAttribute("data-empty-layout", "row");
    expect(state.className).toContain("items-center");
  });

  it("renders a retry and keeps the retry copy when onRetry is supplied", () => {
    const onRetry = vi.fn();
    render(() => (<EmptyState kind="failed" onRetry={onRetry} data-testid="failed" />), { wrapper: Wrapper });
    expect(screen.getByTestId("failed")).toHaveTextContent("retry, it is usually transient");
    fireEvent.click(screen.getByTestId("failed-retry"));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("drops the retry instruction when there is no retry control", () => {
    render(() => (<EmptyState kind="failed" data-testid="failed" />), { wrapper: Wrapper });
    const state = screen.getByTestId("failed");
    expect(state).toHaveTextContent("The request failed");
    expect(state).not.toHaveTextContent("retry, it is usually transient");
    expect(screen.queryByTestId("failed-retry")).toBeNull();
  });

  it("never offers two recovery controls", () => {
    render(() => (
      <EmptyState
        kind="failed"
        onRetry={() => {}}
        action={<button data-testid="custom-recovery">Reload</button>}
        data-testid="failed"
      />
    ), { wrapper: Wrapper });
    expect(screen.getByTestId("custom-recovery")).toBeInTheDocument();
    expect(screen.queryByTestId("failed-retry")).toBeNull();
  });
});

describe("ErrorAlert", () => {
  it("renders error message", () => {
    render(() => (<ErrorAlert message="Something went wrong" />), { wrapper: Wrapper });
    expect(screen.getByText("Something went wrong")).toBeInTheDocument();
  });

  it("uses block spacing by default but lets a dense caller replace it", () => {
    const { unmount } = render(() => (<ErrorAlert data-testid="default" message="Oops" />), { wrapper: Wrapper });
    expect(screen.getByTestId("default").className).toContain("mb-4");
    unmount();

    render(() => (<ErrorAlert data-testid="dense" message="Oops" className="mb-0" />), { wrapper: Wrapper });
    const dense = screen.getByTestId("dense");
    expect(dense.className).toContain("mb-0");
    expect(dense.className).not.toContain("mb-4");
  });

  it("keeps the message block and the retry action in separate wrappers", () => {
    render(() => (
      <ErrorAlert data-testid="load-error" message="Feed unavailable" withRetry onRetry={() => {}} />
    ), { wrapper: Wrapper });
    const message = screen.getByTestId("load-error-message");
    const action = screen.getByTestId("load-error-action");
    const retry = screen.getByTestId("load-error-retry");
    expect(message).toHaveTextContent("Feed unavailable");
    expect(retry.parentElement).toBe(action);
    expect(message.parentElement).toBe(action.parentElement);
    expect(message).not.toContainElement(retry);
    expect(action).not.toContainElement(message);
  });

  it("preserves alert semantics and the retry callback", () => {
    const onRetry = vi.fn();
    render(() => (
      <ErrorAlert data-testid="load-error" title="Load failed" message="Feed unavailable" withRetry onRetry={onRetry} />
    ), { wrapper: Wrapper });
    const alert = screen.getByRole("alert");
    expect(alert).toHaveAttribute("data-testid", "load-error");
    expect(alert).toHaveTextContent("Load failed");
    fireEvent.click(screen.getByTestId("load-error-retry"));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("renders Retry from onRetry alone, without withRetry", () => {
    const onRetry = vi.fn();
    render(() => (<ErrorAlert data-testid="solo" message="Nope" onRetry={onRetry} />), { wrapper: Wrapper });
    fireEvent.click(screen.getByTestId("solo-retry"));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("accepts an Error object without ever rendering [object Object]", () => {
    render(() => (<ErrorAlert data-testid="typed" message={new TypeError("bad payload")} />), { wrapper: Wrapper });
    const alert = screen.getByTestId("typed");
    expect(alert).toHaveTextContent("TypeError");
    expect(alert).toHaveTextContent("bad payload");
    expect(alert).not.toHaveTextContent("[object Object]");
  });

  it("replaces an already-stringified [object Object] with readable copy", () => {
    render(() => (<ErrorAlert data-testid="stringified" message="[object Object]" />), { wrapper: Wrapper });
    const alert = screen.getByTestId("stringified");
    expect(alert).toHaveTextContent("Unknown error");
    expect(alert).not.toHaveTextContent("[object Object]");
  });

  it("puts optional diagnostics behind a collapsed Technical detail disclosure", () => {
    render(() => (
      <ErrorAlert data-testid="detailed" message="Broken" detail="POST /feed → 503" />
    ), { wrapper: Wrapper });
    const detail = screen.getByTestId("detailed-detail") as HTMLDetailsElement;
    expect(detail.open).toBe(false);
    expect(detail).toHaveTextContent("Technical detail");
    expect(detail).toHaveTextContent("POST /feed → 503");
    expect(screen.getByTestId("detailed-hint")).toHaveTextContent(/technical detail/i);
  });
});
