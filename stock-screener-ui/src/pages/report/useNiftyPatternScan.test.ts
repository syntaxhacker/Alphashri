// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";
import { ApiError } from "@/api/apiError";
import { renderSolidHook } from "@/test-utils/solidRenderHook";
import { useNiftyPatternScan } from "./useNiftyPatternScan";

const mocks = vi.hoisted(() => ({ detectPatterns: vi.fn() }));

vi.mock("@/api/chartPatterns", () => ({ detectPatterns: mocks.detectPatterns }));

describe("useNiftyPatternScan", () => {
  it("keeps a 429's specific message and Retry-After on the error state", async () => {
    mocks.detectPatterns.mockRejectedValueOnce(
      new ApiError(
        "Too many pattern checks are already running (2 at a time). Try again in 5s.",
        429,
        5_000,
        "rate_limited",
        "too_many_detects",
        2,
      ),
    );

    const { result } = renderSolidHook(() => useNiftyPatternScan());
    result.current.scan("5m");

    await vi.waitFor(() => expect(result.current.state().status).toBe("error"));
    const state = result.current.state();
    if (state.status !== "error") throw new Error("expected an error state");
    expect(state.message).toBe(
      "Too many pattern checks are already running (2 at a time). Try again in 5s.",
    );
    expect(state.retryAfterMs).toBe(5_000);
  });
});
