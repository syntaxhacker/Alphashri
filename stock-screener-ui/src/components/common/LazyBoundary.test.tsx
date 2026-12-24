import { afterEach, describe, expect, test, vi } from "vitest";
import { lazy, type Component, type JSX } from "solid-js";
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import "@testing-library/jest-dom/vitest";
import { UIProvider } from "@/ui";
import { LazyBoundary } from "./LazyBoundary";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function Surface(props: { label?: string }) {
  return <div data-testid="surface">{props.label ?? "surface loaded"}</div>;
}

function wrap(ui: JSX.Element) {
  return render(() => (<UIProvider>{ui}</UIProvider>));
}

const chunkError = () => Promise.reject(new Error("Failed to fetch dynamically imported module"));

describe("LazyBoundary", () => {
  test("renders the split surface when its chunk loads", async () => {
    const Chunk = lazy(async () => ({ default: Surface }));
    wrap(
      <LazyBoundary label="panel" fallback={<div data-testid="loading" />}>
        <Chunk />
      </LazyBoundary>,
    );
    expect(screen.getByTestId("loading")).toBeInTheDocument();
    expect(await screen.findByTestId("surface")).toBeInTheDocument();
    expect(screen.queryByTestId("lazy-boundary-error")).toBeNull();
  });

  test("shows the loading fallback while the chunk is pending", () => {
    const Chunk = lazy(() => new Promise<{ default: Component }>(() => {}));
    wrap(
      <LazyBoundary fallback={<div data-testid="loading" />}>
        <Chunk />
      </LazyBoundary>,
    );
    expect(screen.getByTestId("loading")).toBeInTheDocument();
  });

  test("a rejected chunk shows a retry affordance instead of a blank fallback", async () => {
    const Chunk = lazy(chunkError);
    wrap(
      <LazyBoundary label="trade ledger" fallback={<div data-testid="loading" />}>
        <Chunk />
      </LazyBoundary>,
    );
    expect(await screen.findByTestId("lazy-boundary-error")).toBeInTheDocument();
    expect(screen.getByTestId("lazy-boundary-retry")).toBeInTheDocument();
    expect(screen.getByTestId("lazy-boundary-reload")).toBeInTheDocument();
    expect(screen.getByText(/Couldn't load trade ledger/)).toBeInTheDocument();
    expect(screen.queryByTestId("loading")).toBeNull();
  });

  test("retry re-imports and renders the surface", async () => {
    let calls = 0;
    const Chunk = lazy(() => {
      calls++;
      return calls === 1 ? chunkError() : Promise.resolve({ default: Surface });
    });
    wrap(
      <LazyBoundary label="panel">
        <Chunk />
      </LazyBoundary>,
    );
    fireEvent.click(await screen.findByTestId("lazy-boundary-retry"));
    expect(await screen.findByTestId("surface")).toBeInTheDocument();
    expect(calls).toBe(2);
    expect(screen.queryByTestId("lazy-boundary-error")).toBeNull();
  });

  test("a retry that fails again keeps the retry affordance", async () => {
    let calls = 0;
    const Chunk = lazy(() => {
      calls++;
      return chunkError();
    });
    wrap(
      <LazyBoundary label="panel">
        <Chunk />
      </LazyBoundary>,
    );
    fireEvent.click(await screen.findByTestId("lazy-boundary-retry"));
    await vi.waitFor(() => expect(calls).toBe(2));
    // The remount briefly shows the loading fallback, then the second failure
    // must land back on the retry affordance instead of a blank surface.
    await vi.waitFor(() =>
      expect(screen.getByTestId("lazy-boundary-retry")).toBeInTheDocument(),
    );
  });
});
