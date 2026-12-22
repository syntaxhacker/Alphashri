// @vitest-environment happy-dom
import { createComponent } from "solid-js";
import { cleanup, render } from "@solidjs/testing-library";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { getUserConfig, putUserConfig } from "../../api/userConfigs";
import { SAVE_DEBOUNCE_MS } from "../../state/savedConfig";
import {
  defaultMarketConfig,
  serializeMarketConfig,
  useMarketConfig,
  type UseMarketConfigResult,
} from "./useMarketConfig";

vi.mock("../../api/userConfigs", () => ({
  getUserConfig: vi.fn(),
  putUserConfig: vi.fn(),
  deleteUserConfig: vi.fn(),
  UserConfigError: class UserConfigError extends Error {
    status = 0;
    code = "";
    payload = undefined;
  },
}));

const mockGet = vi.mocked(getUserConfig);
const mockPut = vi.mocked(putUserConfig);

function envelope(config: Record<string, unknown>) {
  return {
    scope: "market.filters",
    version: 1,
    saved: true,
    updated_at: "rev-1",
    config,
  };
}

function Harness(props: { onReady: (api: UseMarketConfigResult) => void }) {
  const api = useMarketConfig({ onApply: () => {} });
  props.onReady(api);
  return null;
}

async function mount(): Promise<UseMarketConfigResult> {
  let api!: UseMarketConfigResult;
  render(() =>
    createComponent(Harness, {
      onReady: (ready) => {
        api = ready;
      },
    }),
  );
  // Let the mount GET settle so saves are no longer buffered pre-hydration.
  await vi.runAllTimersAsync();
  return api;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  mockGet.mockResolvedValue(
    envelope(serializeMarketConfig(defaultMarketConfig())) as never,
  );
  mockPut.mockImplementation(
    (async (_scope, config) =>
      envelope(config as Record<string, unknown>)) as never,
  );
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("useMarketConfig autosave debounce", () => {
  // Guard for pre-existing behavior, not a fix in useMarketConfig: the 800ms
  // trailing debounce and the dispose-time flush live in state/savedConfig.
  // These assertions fail if that debounce is ever removed.
  test("rapid saves collapse into one PUT carrying the newest value", async () => {
    const api = await mount();
    const base = defaultMarketConfig();

    api.save({ ...base, filters: { ...base.filters, rsiMin: 40 } });
    api.save({ ...base, filters: { ...base.filters, rsiMin: 50 } });
    api.save({ ...base, filters: { ...base.filters, rsiMin: 60 } });

    expect(mockPut).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS);
    expect(mockPut).toHaveBeenCalledTimes(1);
    expect(mockPut.mock.calls[0][1]).toMatchObject({ rsiMin: 60 });
  });

  test("a save after the window is a second PUT", async () => {
    const api = await mount();
    const base = defaultMarketConfig();

    api.save({ ...base, filters: { ...base.filters, rsiMin: 40 } });
    await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS);
    api.save({ ...base, filters: { ...base.filters, rsiMin: 60 } });
    await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS);

    expect(mockPut).toHaveBeenCalledTimes(2);
    expect(mockPut.mock.calls[1][1]).toMatchObject({ rsiMin: 60 });
  });

  test("unmount flushes the pending save once instead of dropping it or re-arming", async () => {
    const api = await mount();
    const base = defaultMarketConfig();

    api.save({ ...base, filters: { ...base.filters, rsiMin: 40 } });
    // Still debounced: nothing has left before the unmount...
    expect(mockPut).not.toHaveBeenCalled();
    cleanup();
    await vi.advanceTimersByTimeAsync(0);

    // ...the dispose flush writes the pending value exactly once...
    expect(mockPut).toHaveBeenCalledTimes(1);
    expect(mockPut.mock.calls[0][1]).toMatchObject({ rsiMin: 40 });
    // ...and the cleared timer cannot write it again.
    await vi.advanceTimersByTimeAsync(SAVE_DEBOUNCE_MS);
    expect(mockPut).toHaveBeenCalledTimes(1);
  });
});
