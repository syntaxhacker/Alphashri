// @vitest-environment happy-dom
import { beforeEach, describe, expect, test, vi } from "vitest";

vi.mock("../state/auth", () => ({ fetchWithAuth: vi.fn() }));

import { fetchWithAuth } from "../state/auth";
import { saveReplayConfig } from "./replay";
import type { ReplayConfig } from "../types/replay";

const mockFetch = vi.mocked(fetchWithAuth);

const CONFIG: ReplayConfig = {
  date: "2024-01-01",
  end_date: "",
  strategy: "ALL",
  symbols: ["TATASTEEL"],
  refresh_cache: false,
  bot_uuid: "",
};

function response(ok: boolean, body: unknown, status = 200): Response {
  return { ok, status, json: () => Promise.resolve(body) } as Response;
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("saveReplayConfig", () => {
  test("throws a plain string detail unchanged", async () => {
    mockFetch.mockResolvedValue(
      response(false, { detail: "A config with this name already exists" }, 409),
    );

    await expect(saveReplayConfig("dup", CONFIG)).rejects.toThrow(
      "A config with this name already exists",
    );
  });

  test("unwraps a structured {code, message} detail", async () => {
    mockFetch.mockResolvedValue(
      response(
        false,
        { detail: { code: "validation_error", message: "name must not be empty" } },
        422,
      ),
    );

    const error = await saveReplayConfig("", CONFIG).catch((e: unknown) => e);
    expect((error as Error).message).toBe("name must not be empty");
    expect((error as Error).message).not.toContain("[object Object]");
  });

  test("falls back to the status when the body carries no detail", async () => {
    mockFetch.mockResolvedValue(response(false, {}, 500));

    await expect(saveReplayConfig("x", CONFIG)).rejects.toThrow(
      "Failed to save config: 500",
    );
  });
});
