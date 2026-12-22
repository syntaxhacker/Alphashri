// @vitest-environment happy-dom
/**
 * Param edits in ReplayShell settle before they reach the request: typing a
 * number used to fire (and abort) one fetch per keystroke. Manual runs bypass
 * the settle and read the live params at click time.
 */
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import ReplayShell from "./ReplayShell";
import type { ReplayStrategyPlugin } from "./plugin";

const fetchMock = vi.fn();

const plugin = (overrides: Partial<ReplayStrategyPlugin> = {}): ReplayStrategyPlugin => ({
  id: "debounce-params",
  label: "Debounce params",
  mode: "review",
  endpoint: "/api/test/debounce",
  dates: ["2026-09-09"],
  params: [{ name: "threshold", label: "Threshold", type: "int", default: 10 }],
  normalize: () => ({ bars: [], trades: [] }),
  ...overrides,
});

beforeEach(() => {
  fetchMock.mockReset();
  fetchMock.mockResolvedValue({ ok: true, json: async () => ({}) } as unknown as Response);
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("ReplayShell param fetch debounce", () => {
  test("a burst of keystrokes fetches once with the settled value", async () => {
    render(() => <ReplayShell plugin={plugin()} />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));

    const input = screen.getByTestId("replay-param-threshold") as HTMLInputElement;
    fireEvent.input(input, { target: { value: "1" } });
    fireEvent.input(input, { target: { value: "15" } });
    fireEvent.input(input, { target: { value: "150" } });

    // Still inside the settle window: no interim request.
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(String(fetchMock.mock.calls[1][0])).toContain("threshold=150");
    expect(input).toHaveValue(150);
  });

  test("a manual run reads live params on Run instead of refetching per keystroke", async () => {
    render(() => <ReplayShell plugin={plugin({ runMode: "manual" })} />);
    // Manual mode never fetches before the first Run.
    expect(fetchMock).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Run" }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    expect(String(fetchMock.mock.calls[0][0])).toContain("threshold=10");

    const input = screen.getByTestId("replay-param-threshold") as HTMLInputElement;
    fireEvent.input(input, { target: { value: "42" } });
    await new Promise((resolve) => setTimeout(resolve, 350));
    // The edit alone must not fire a request in manual mode.
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await waitFor(() => expect(screen.getByRole("button", { name: "Run" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "Run" }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    expect(String(fetchMock.mock.calls[1][0])).toContain("threshold=42");
  });
});
