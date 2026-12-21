// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { UserConfig } from "../api/userConfigs";
import type { PatternStrategiesPayload, SavedPatternStrategy } from "../types/patternStrategy";

vi.mock("../api/userConfigs", () => ({
  getUserConfig: vi.fn(),
  putUserConfig: vi.fn(),
}));

import { getUserConfig, putUserConfig } from "../api/userConfigs";
import { DEFAULT_PATTERN_TRADE_PLAN } from "../config/patternStrategy";
import {
  __resetPatternStrategiesStoreForTests,
  arePatternStrategiesLoading,
  getPatternStrategies,
  isSavingPatternStrategies,
  loadPatternStrategies,
  savePatternStrategy,
} from "./patternStrategies";

const getUserConfigMock = vi.mocked(getUserConfig);
const putUserConfigMock = vi.mocked(putUserConfig);

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (error: unknown) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function strategy(id: string, name = id): SavedPatternStrategy {
  return {
    id,
    name,
    description: "",
    match_mode: "any",
    patterns: [{ pattern_id: "bear_flag", status: "confirmed", min_confidence: 0 }],
    trade_plan: { ...DEFAULT_PATTERN_TRADE_PLAN },
  };
}

function envelope(
  strategies: SavedPatternStrategy[],
  updatedAt = "rev-1",
): UserConfig<PatternStrategiesPayload> {
  return {
    scope: "backtest.pattern_strategies",
    version: 1,
    saved: true,
    updated_at: updatedAt,
    config: { v: 1, strategies },
  };
}

function savedIds(): string[] {
  return getPatternStrategies().map((item) => item.id);
}

beforeEach(() => {
  vi.resetAllMocks();
  __resetPatternStrategiesStoreForTests();
});

describe("patternStrategies saves", () => {
  it("serializes rapid saves: one PUT in flight, the newest list wins", async () => {
    const first = deferred<UserConfig<PatternStrategiesPayload>>();
    const second = deferred<UserConfig<PatternStrategiesPayload>>();
    putUserConfigMock
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);

    const a = strategy("a", "A");
    const b = strategy("b", "B");
    const saveA = savePatternStrategy(a);
    const saveB = savePatternStrategy(b);

    // The second save must wait: no second PUT against the same revision.
    expect(putUserConfigMock).toHaveBeenCalledTimes(1);
    expect((putUserConfigMock.mock.calls[0][1] as PatternStrategiesPayload).strategies).toEqual([
      a,
    ]);
    expect(isSavingPatternStrategies()).toBe(true);

    first.resolve(envelope([a], "rev-2"));
    await vi.waitFor(() => expect(putUserConfigMock).toHaveBeenCalledTimes(2));

    // The queued write carries the newest list and the revision the first
    // PUT just produced, not the stale If-Match that would 409.
    expect((putUserConfigMock.mock.calls[1][1] as PatternStrategiesPayload).strategies).toEqual([
      a,
      b,
    ]);
    expect(putUserConfigMock.mock.calls[1][2]).toMatchObject({ ifMatch: "rev-2" });

    second.resolve(envelope([a, b], "rev-3"));
    await Promise.all([saveA, saveB]);

    expect(savedIds()).toEqual(["a", "b"]);
    expect(isSavingPatternStrategies()).toBe(false);
  });

  it("an older failed save does not roll back the newer queued value", async () => {
    const first = deferred<UserConfig<PatternStrategiesPayload>>();
    const second = deferred<UserConfig<PatternStrategiesPayload>>();
    putUserConfigMock
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);

    const a = strategy("a", "A");
    const b = strategy("b", "B");
    const saveA = savePatternStrategy(a);
    const saveB = savePatternStrategy(b);

    first.reject(new Error("409 conflict"));
    await expect(saveA).rejects.toThrow("409 conflict");
    await vi.waitFor(() => expect(putUserConfigMock).toHaveBeenCalledTimes(2));

    // The failed older write must not clobber the newer optimistic list.
    expect(savedIds()).toEqual(["a", "b"]);

    second.resolve(envelope([b], "rev-9"));
    await saveB;

    expect(savedIds()).toEqual(["b"]);
  });

  it("rolls back to the last saved list, not a never-saved optimistic one", async () => {
    getUserConfigMock.mockResolvedValueOnce(envelope([strategy("saved")], "rev-1"));
    await loadPatternStrategies(true);

    const first = deferred<UserConfig<PatternStrategiesPayload>>();
    const second = deferred<UserConfig<PatternStrategiesPayload>>();
    putUserConfigMock
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);

    const saveA = savePatternStrategy(strategy("a"));
    const saveB = savePatternStrategy(strategy("b"));

    first.reject(new Error("first failed"));
    await expect(saveA).rejects.toThrow("first failed");
    await vi.waitFor(() => expect(putUserConfigMock).toHaveBeenCalledTimes(2));
    second.reject(new Error("second failed"));
    await expect(saveB).rejects.toThrow("second failed");

    // `a` was never persisted, so it must not survive as a rollback target.
    expect(savedIds()).toEqual(["saved"]);
  });
});

describe("patternStrategies loads", () => {
  it("only the newest forced load may publish, and an older one cannot clear loading", async () => {
    const first = deferred<UserConfig<PatternStrategiesPayload>>();
    const second = deferred<UserConfig<PatternStrategiesPayload>>();
    getUserConfigMock
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);

    const older = loadPatternStrategies(true);
    const newer = loadPatternStrategies(true);
    expect(arePatternStrategiesLoading()).toBe(true);

    // The older request settles first with stale data.
    first.resolve(envelope([strategy("old")], "rev-1"));
    await older;

    expect(savedIds()).toEqual([]);
    expect(arePatternStrategiesLoading()).toBe(true);

    second.resolve(envelope([strategy("new")], "rev-2"));
    await newer;

    expect(savedIds()).toEqual(["new"]);
    expect(arePatternStrategiesLoading()).toBe(false);
  });

  it("a stale load failure does not surface an error over the newest load", async () => {
    const first = deferred<UserConfig<PatternStrategiesPayload>>();
    const second = deferred<UserConfig<PatternStrategiesPayload>>();
    getUserConfigMock
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);

    const older = loadPatternStrategies(true);
    const newer = loadPatternStrategies(true);

    first.reject(new Error("stale failure"));
    await older;
    expect(arePatternStrategiesLoading()).toBe(true);

    second.resolve(envelope([strategy("new")], "rev-2"));
    await newer;

    expect(savedIds()).toEqual(["new"]);
    expect(arePatternStrategiesLoading()).toBe(false);
  });
});
