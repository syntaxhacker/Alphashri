// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

vi.mock("../state/auth", async () => (await import("./apiTestMocks")).fetchWithAuthModuleMock());

import { fetchWithAuth } from "../state/auth";
import { errorResponse, okResponse } from "./apiTestMocks";
import { __clearLevelBookMissCache, fetchLevelBook } from "./levels";
import type { LevelBookPayload } from "../types/levels";

const mockedFetch = vi.mocked(fetchWithAuth);

const BOOK: LevelBookPayload = {
  schema_version: 1,
  symbol: "ROCKPPE1",
  timeframe: "1D",
  as_of: "2026-12-11",
  spot: 42,
  sources: ["session"],
  levels: [],
};

let consoleError: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  vi.clearAllMocks();
  __clearLevelBookMissCache();
  consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  consoleError.mockRestore();
});

describe("fetchLevelBook 404 handling", () => {
  test("a 404 resolves to null without console.error, and the miss is not re-fetched", async () => {
    mockedFetch.mockResolvedValue(errorResponse(404, { detail: "no candle data" }));

    await expect(fetchLevelBook("ROCKPPE1")).resolves.toBeNull();
    await expect(fetchLevelBook("ROCKPPE1")).resolves.toBeNull();

    // One network hit for two reads: the stable absence is cached short-term.
    expect(mockedFetch).toHaveBeenCalledTimes(1);
    expect(String(mockedFetch.mock.calls[0][0])).toContain("/api/levels/ROCKPPE1");
    expect(consoleError).not.toHaveBeenCalled();
  });

  test("a miss for one symbol does not suppress another symbol's book", async () => {
    mockedFetch
      .mockResolvedValueOnce(errorResponse(404, { detail: "no candle data" }))
      .mockResolvedValueOnce(okResponse({ ...BOOK, symbol: "RELIANCE" }));

    await expect(fetchLevelBook("ROCKPPE1")).resolves.toBeNull();
    const book = await fetchLevelBook("RELIANCE");

    expect(book?.symbol).toBe("RELIANCE");
    expect(mockedFetch).toHaveBeenCalledTimes(2);
  });

  test("source=live bypasses the miss cache and a success clears it", async () => {
    mockedFetch
      .mockResolvedValueOnce(errorResponse(404, { detail: "no candle data" }))
      .mockResolvedValueOnce(okResponse(BOOK))
      .mockResolvedValueOnce(okResponse(BOOK));

    await expect(fetchLevelBook("ROCKPPE1")).resolves.toBeNull();
    await expect(fetchLevelBook("ROCKPPE1", "1D", { source: "live" })).resolves.toEqual(BOOK);
    // The live success cleared the miss, so the next auto read fetches again.
    await expect(fetchLevelBook("ROCKPPE1")).resolves.toEqual(BOOK);

    expect(mockedFetch).toHaveBeenCalledTimes(3);
    expect(String(mockedFetch.mock.calls[1][0])).toContain("source=live");
  });

  test("a non-404 failure still rejects and is not cached as a miss", async () => {
    mockedFetch.mockResolvedValue(errorResponse(503, { detail: "store unavailable" }));

    await expect(fetchLevelBook("ROCKPPE1")).rejects.toMatchObject({
      status: 503,
      message: "store unavailable",
    });
    await expect(fetchLevelBook("ROCKPPE1")).rejects.toMatchObject({ status: 503 });

    expect(mockedFetch).toHaveBeenCalledTimes(2);
  });
});
