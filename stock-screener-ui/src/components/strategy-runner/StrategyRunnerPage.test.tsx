// @vitest-environment happy-dom
/**
 * Viewport contract for the strategy-runner route shell: the page itself never
 * scrolls; the config/stats bands stay fixed and the tab body takes the
 * remaining height with `min-h-0`.
 */
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { UIProvider } from "@/ui";

vi.mock("../../api/strategyRunner", () => ({
  runStrategyRunner: vi.fn(),
}));
vi.mock("../../api/bots", () => ({
  listBots: vi.fn().mockResolvedValue([]),
}));
vi.mock("./StrategyRunnerConfig", () => ({
  StrategyRunnerConfig: (props: {
    startRunner: () => void;
    stopRunner: () => void;
    reset: () => void;
  }) => (
    <div data-testid="sr-config-mock">
      <button data-testid="mock-run" onClick={props.startRunner} />
      <button data-testid="mock-stop" onClick={props.stopRunner} />
      <button data-testid="mock-reset" onClick={props.reset} />
    </div>
  ),
}));
vi.mock("./StrategyRunnerStats", () => ({
  StrategyRunnerStats: (props: { trades: unknown[]; summary: unknown }) => (
    <div data-testid="sr-stats-mock">
      {`${props.trades.length}:${props.summary ? JSON.stringify(props.summary) : "none"}`}
    </div>
  ),
}));
vi.mock("./StrategyRunnerTabs", () => ({
  StrategyRunnerTabs: () => <div data-testid="sr-tabs-mock" />,
}));

import { StrategyRunnerPage } from "./StrategyRunnerPage";
import { runStrategyRunner } from "../../api/strategyRunner";

const runMock = vi.mocked(runStrategyRunner);

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function mount() {
  return render(() => (
    <UIProvider>
      <StrategyRunnerPage />
    </UIProvider>
  ));
}

afterEach(() => {
  cleanup();
  runMock.mockReset();
});

describe("StrategyRunnerPage viewport shell", () => {
  it("keeps the route fixed and gives the tabs the remaining height", () => {
    mount();

    const shell = screen.getByTestId("strategy-runner-page");
    expect(shell).toHaveClass("h-full", "min-h-0", "flex", "flex-col", "overflow-hidden");

    const tabs = screen.getByTestId("sr-tabs");
    expect(tabs).toHaveClass("flex", "min-h-0", "flex-1", "flex-col", "overflow-hidden");
  });

  it("ellipsizes the title and subtitle so the header never clips at 390", () => {
    mount();

    const header = screen.getByTestId("sr-header");
    expect(header).toHaveClass("flex-nowrap");

    const title = screen.getByTestId("sr-title");
    expect(title).toHaveClass("min-w-0");
    expect(title.style.textOverflow).toBe("ellipsis");
    expect(title.style.whiteSpace).toBe("nowrap");

    const subtitle = screen.getByTestId("sr-subtitle");
    expect(subtitle).toHaveClass("min-w-0", "flex-1", "whitespace-normal", "break-words");
    expect(subtitle).toHaveClass("sm:truncate", "sm:whitespace-nowrap");
    expect(subtitle.style.whiteSpace).toBe("");
  });
});

describe("StrategyRunnerPage run cancellation", () => {
  it("Stop aborts the in-flight request", async () => {
    const pending = deferred<any>();
    let signal: AbortSignal | undefined;
    runMock.mockImplementation((_config, requestSignal) => {
      signal = requestSignal;
      return pending.promise;
    });
    mount();

    fireEvent.click(screen.getByTestId("mock-run"));
    await waitFor(() => expect(signal).toBeDefined());
    expect(signal?.aborted).toBe(false);

    fireEvent.click(screen.getByTestId("mock-stop"));

    expect(signal?.aborted).toBe(true);
  });

  it("Reset aborts the in-flight request", async () => {
    const pending = deferred<any>();
    let signal: AbortSignal | undefined;
    runMock.mockImplementation((_config, requestSignal) => {
      signal = requestSignal;
      return pending.promise;
    });
    mount();

    fireEvent.click(screen.getByTestId("mock-run"));
    await waitFor(() => expect(signal).toBeDefined());

    fireEvent.click(screen.getByTestId("mock-reset"));

    expect(signal?.aborted).toBe(true);
  });

  it("aborts the in-flight request on unmount", async () => {
    const pending = deferred<any>();
    let signal: AbortSignal | undefined;
    runMock.mockImplementation((_config, requestSignal) => {
      signal = requestSignal;
      return pending.promise;
    });
    const { unmount } = mount();

    fireEvent.click(screen.getByTestId("mock-run"));
    await waitFor(() => expect(signal).toBeDefined());

    unmount();

    expect(signal?.aborted).toBe(true);
  });

  it("treats an aborted response as a cancelled run: no panel data, no error toast", async () => {
    const pending = deferred<any>();
    runMock.mockImplementation((_config, signal) => {
      signal?.addEventListener("abort", () =>
        pending.reject(new DOMException("The operation was aborted.", "AbortError")),
      );
      return pending.promise;
    });
    mount();

    fireEvent.click(screen.getByTestId("mock-run"));
    fireEvent.click(screen.getByTestId("mock-stop"));

    await waitFor(() => expect(runMock).toHaveBeenCalledTimes(1));
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(screen.getByTestId("sr-stats-mock")).toHaveTextContent("0:none");
    expect(screen.queryByTestId("sr-error")).not.toBeInTheDocument();
  });

  it("does not populate the panel when the response lands after Stop", async () => {
    const pending = deferred<any>();
    runMock.mockImplementation(() => pending.promise);
    mount();

    fireEvent.click(screen.getByTestId("mock-run"));
    fireEvent.click(screen.getByTestId("mock-stop"));

    pending.resolve({ trades: [{ symbol: "RELIANCE" }], summary: { total_trades: 1 } });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(screen.getByTestId("sr-stats-mock")).toHaveTextContent("0:none");
    expect(screen.queryByTestId("sr-error")).not.toBeInTheDocument();
  });
});
