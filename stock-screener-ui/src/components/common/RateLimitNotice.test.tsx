// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { RateLimitNotice } from "./RateLimitNotice";
import { createRetryCountdown } from "@/hooks/useRetryCountdown";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function renderNotice(onRetry?: () => void) {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-23T12:00:00Z"));
  const [wait] = createSignal<number | null>(8_000);
  const countdown = createRetryCountdown(wait);
  render(() => (
    <RateLimitNotice
      message="Too many pattern checks are already running (2 at a time). Try again in 8s."
      countdown={countdown}
      onRetry={onRetry}
    />
  ));
  return countdown;
}

describe("RateLimitNotice", () => {
  it("shows the specific message once and disables Retry until the wait", () => {
    const onRetry = vi.fn();
    renderNotice(onRetry);

    expect(screen.getByTestId("rate-limit-notice")).toHaveTextContent(
      "Too many pattern checks are already running (2 at a time).",
    );
    const retry = screen.getByTestId("rate-limit-notice-retry");
    expect(retry).toBeDisabled();
    expect(retry).toHaveTextContent("Retry in 8s");

    vi.advanceTimersByTime(3_000);
    expect(retry).toBeDisabled();
    expect(retry).toHaveTextContent("Retry in 5s");

    vi.advanceTimersByTime(5_000);
    expect(retry).not.toBeDisabled();
    fireEvent.click(retry);
    expect(onRetry).toHaveBeenCalledOnce();
  });

  it("renders no Retry when the surface has nothing to retry", () => {
    vi.useFakeTimers();
    const countdown = createRetryCountdown(() => null);
    render(() => (
      <RateLimitNotice message="A replay is already running. Try again in 10s." countdown={countdown} />
    ));
    expect(screen.getByTestId("rate-limit-notice")).toBeInTheDocument();
    expect(screen.queryByTestId("rate-limit-notice-retry")).not.toBeInTheDocument();
  });
});
