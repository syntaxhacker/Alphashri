import { createRoot, createSignal } from "solid-js";
import { describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ start: vi.fn() as ReturnType<typeof vi.fn> }));

vi.mock("@/state/chartPatterns", () => ({ startLiveResultsTail: mocks.start }));

import { useLiveResultsStream } from "./useLiveResultsStream";

function mount(isLive: () => boolean) {
  return createRoot((dispose) => {
    useLiveResultsStream(isLive);
    return dispose;
  });
}

describe("useLiveResultsStream", () => {
  it("opens the live tail while the live scope is active and stops on dispose", () => {
    const stop = vi.fn();
    mocks.start.mockReturnValue(stop);
    const dispose = mount(() => true);
    expect(mocks.start).toHaveBeenCalledTimes(1);
    expect(stop).not.toHaveBeenCalled();
    dispose();
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it("does not open outside the live scope", () => {
    mocks.start.mockClear();
    const dispose = mount(() => false);
    expect(mocks.start).not.toHaveBeenCalled();
    dispose();
  });

  it("releases when the scope exits and reopens when it returns", () => {
    const stop = vi.fn();
    mocks.start.mockReturnValue(stop);
    const [live, setLive] = createSignal(true);
    const dispose = mount(live);
    expect(mocks.start).toHaveBeenCalledTimes(1);
    setLive(false);
    expect(stop).toHaveBeenCalledTimes(1);
    setLive(true);
    expect(mocks.start).toHaveBeenCalledTimes(2);
    dispose();
    expect(stop).toHaveBeenCalledTimes(2);
  });
});
