import { beforeEach, describe, expect, test, vi } from "vitest";

vi.mock("../state/auth", () => ({
  fetchWithAuth: vi.fn(),
}));

import { fetchWithAuth } from "../state/auth";
import { ApiError } from "./apiError";
import { fetchReportJson } from "./report";

const mockedFetch = vi.mocked(fetchWithAuth);

beforeEach(() => {
  vi.clearAllMocks();
});

function errorResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("fetchReportJson error mapping", () => {
  test("a 503 credential body becomes a typed ApiError with the plain-words message", async () => {
    mockedFetch.mockResolvedValue(
      errorResponse(503, {
        detail: {
          code: "upstox_credential_missing",
          detail: "Upstox analytics token is not configured. Set UPSTOX_ANALYTICS_TOKEN.",
        },
      }),
    );

    const err = await fetchReportJson("/api/reports/x", undefined, "Report failed").catch(
      (e: unknown) => e,
    );

    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({
      status: 503,
      code: "upstox_credential_missing",
      kind: "credential_missing",
      message: "Market data token not configured — set UPSTOX_ANALYTICS_TOKEN and restart",
    });
    expect((err as Error).message).not.toContain("{");
  });

  test("a 404 not_fno body becomes a plain-words message", async () => {
    mockedFetch.mockResolvedValue(
      errorResponse(404, { detail: { code: "not_fno", detail: "Unknown underlying: RELIANCE" } }),
    );

    const err = await fetchReportJson("/api/reports/x", undefined, "Report failed").catch(
      (e: unknown) => e,
    );

    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status: 404, message: "Not an F&O underlying: RELIANCE" });
  });

  test("a 500 plain-string detail keeps its sentence and status", async () => {
    mockedFetch.mockResolvedValue(errorResponse(500, { detail: "Report exploded" }));

    const err = await fetchReportJson("/api/reports/x", undefined, "Report failed").catch(
      (e: unknown) => e,
    );

    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status: 500, message: "Report exploded" });
  });

  test("a network rejection becomes a typed network ApiError", async () => {
    mockedFetch.mockRejectedValueOnce(new TypeError("fetch failed"));

    const err = await fetchReportJson("/api/reports/x", undefined, "Report failed").catch(
      (e: unknown) => e,
    );

    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status: 0, kind: "network", message: "fetch failed" });
  });

  test("a successful response still returns the parsed body", async () => {
    mockedFetch.mockResolvedValue(
      new Response(JSON.stringify({ ok: true }), { status: 200 }),
    );

    await expect(fetchReportJson("/api/reports/x", undefined, "Report failed")).resolves.toEqual({
      ok: true,
    });
  });
});
