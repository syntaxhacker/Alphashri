// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import { ApiError, CREDENTIAL_MISSING_MESSAGE } from "@/api/apiError";
import { UIProvider } from "@/ui";
import {
  DegradedNotice,
  degradedCodeCopy,
  retryAfterMsOfError,
  retrySecondsLeft,
} from "./DegradedNotice";

const renderNotice = (jsx: () => ReturnType<typeof DegradedNotice>) =>
  render(() => <UIProvider>{jsx()}</UIProvider>);

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("DegradedNotice copy", () => {
  test("maps every structured outage code to human copy, never the code itself", () => {
    for (const code of [
      "database_unavailable",
      "tradingview_unavailable",
      "upstox_credential_missing",
    ]) {
      const copy = degradedCodeCopy(code);
      expect(copy).not.toBeNull();
      expect(copy!.title).not.toContain("_");
      expect(copy!.message).not.toContain(code);
    }
    expect(degradedCodeCopy("weird_unknown_code")).toBeNull();
    expect(degradedCodeCopy(null)).toBeNull();
  });

  test("a 503 database_unavailable renders its title and message, not the raw body", () => {
    const err = new ApiError(
      "The database is unavailable right now.",
      503,
      5000,
      "server",
      "database_unavailable",
    );
    renderNotice(() => <DegradedNotice error={err} data-testid="degraded" />);
    const notice = screen.getByTestId("degraded");
    expect(notice).toHaveAttribute("role", "alert");
    expect(notice).toHaveAttribute("data-degraded-code", "database_unavailable");
    expect(notice).toHaveTextContent("Database unavailable");
    expect(notice).toHaveTextContent("The database is unavailable right now");
    expect(notice).not.toHaveTextContent("database_unavailable");
    expect(notice).not.toHaveTextContent("{");
  });

  test("upstox_credential_missing uses the shared credential sentence", () => {
    const err = new ApiError("Upstox token missing", 503, null, "credential_missing", "upstox_credential_missing");
    renderNotice(() => <DegradedNotice error={err} />);
    expect(screen.getByRole("alert")).toHaveTextContent(CREDENTIAL_MISSING_MESSAGE);
  });

  test("an unknown error keeps its own message and adds no invented title", () => {
    renderNotice(() => <DegradedNotice error={new Error("Market snapshot timed out")} />);
    const notice = screen.getByRole("alert");
    expect(notice).toHaveTextContent("Market snapshot timed out");
    expect(notice.querySelector("[data-degraded-code]")).toBeNull();
  });

  test("a string error still renders as text", () => {
    renderNotice(() => <DegradedNotice error="HTTP 500" />);
    expect(screen.getByRole("alert")).toHaveTextContent("HTTP 500");
  });
});

describe("DegradedNotice Retry-After", () => {
  test("reads Retry-After from the typed error only when positive", () => {
    expect(retryAfterMsOfError(new ApiError("x", 503, 5000))).toBe(5000);
    expect(retryAfterMsOfError(new ApiError("x", 503, 0))).toBeNull();
    expect(retryAfterMsOfError(new Error("x"))).toBeNull();
    expect(retryAfterMsOfError(null)).toBeNull();
  });

  test("countdown rounds up and floors at zero", () => {
    expect(retrySecondsLeft(null, 0)).toBe(0);
    expect(retrySecondsLeft(5_000, 0)).toBe(5);
    expect(retrySecondsLeft(5_000, 4_001)).toBe(1);
    expect(retrySecondsLeft(5_000, 6_000)).toBe(0);
  });

  test("Retry stays disabled until the server-declared wait elapses, then fires", async () => {
    vi.useFakeTimers();
    const onRetry = vi.fn();
    const err = new ApiError(
      "TradingView data source is unavailable.",
      503,
      5_000,
      "upstream",
      "tradingview_unavailable",
    );
    renderNotice(() => (
      <DegradedNotice error={err} onRetry={onRetry} retryTestId="degraded-retry" />
    ));
    const retry = screen.getByTestId("degraded-retry");
    expect(retry).toBeDisabled();
    expect(retry).toHaveTextContent("Retry in 5s");

    await vi.advanceTimersByTimeAsync(2_000);
    expect(retry).toHaveTextContent("Retry in 3s");
    fireEvent.click(retry);
    expect(onRetry).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(3_000);
    expect(retry).toBeEnabled();
    expect(retry).toHaveTextContent("Retry");
    fireEvent.click(retry);
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  test("a shape without Retry-After retries immediately", () => {
    const onRetry = vi.fn();
    const err = new ApiError("token missing", 503, null, "credential_missing", "upstox_credential_missing");
    renderNotice(() => (
      <DegradedNotice error={err} onRetry={onRetry} retryTestId="degraded-retry" />
    ));
    const retry = screen.getByTestId("degraded-retry");
    expect(retry).toBeEnabled();
    fireEvent.click(retry);
    expect(onRetry).toHaveBeenCalledTimes(1);
  });
});
