// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { apiFetch, fetchWithAuth, fetchJsonWithAuth, setTokens, toApiError } from "./auth";
import { ApiError, CREDENTIAL_MISSING_MESSAGE } from "../api/apiError";

function response(ok: boolean, status: number, body: unknown): Response {
  return {
    ok,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
    headers: { get: () => null },
  } as unknown as Response;
}

beforeEach(() => {
  localStorage.clear();
  vi.unstubAllGlobals();
});

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe("auth typed helper (additive)", () => {
  it("(e) fetchWithAuth still returns a bare Response to direct callers", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response(true, 200, { hello: "world" })));

    const result = await fetchWithAuth("http://localhost/api/thing");

    expect(result.ok).toBe(true);
    expect(result.status).toBe(200);
    expect(await result.json()).toEqual({ hello: "world" });
    // One declared parameter (options has a default) — the signature is unchanged.
    expect(fetchWithAuth.length).toBe(1);
  });

  it("fetchJsonWithAuth returns byte-identical success data", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response(true, 200, { hello: "world" })));

    await expect(fetchJsonWithAuth("http://localhost/api/thing")).resolves.toEqual({
      hello: "world",
    });
  });

  it("fetchJsonWithAuth throws a typed ApiError on 401", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(response(false, 401, { detail: "Session expired" })),
    );

    const err = await fetchJsonWithAuth("http://localhost/api/thing").catch((e: unknown) => e);

    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status: 401, kind: "unauthorized", message: "Session expired" });
  });

  it("toApiError(response) builds the shared contract", async () => {
    const err = await toApiError(response(false, 500, { detail: "boom" }), "fallback");

    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status: 500, kind: "server", message: "boom" });
  });
});

describe("apiFetch error path", () => {
  it("throws a typed ApiError with plain-words message on a structured 503, never raw body text", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        response(false, 503, {
          detail: {
            code: "upstox_credential_missing",
            detail: "Upstox analytics token is not configured. Set UPSTOX_ANALYTICS_TOKEN.",
          },
        }),
      ),
    );

    const err = await apiFetch("http://localhost/api/options/underlying/NIFTY").catch(
      (e: unknown) => e,
    );

    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({
      status: 503,
      code: "upstox_credential_missing",
      kind: "credential_missing",
      message: CREDENTIAL_MISSING_MESSAGE,
    });
    expect((err as Error).message).not.toContain("upstox_credential_missing");
    expect((err as Error).message).not.toContain("{");
  });

  it("still refreshes once and retries on 401, and the success payload is unchanged", async () => {
    setTokens("valid-at", "refresh-1");
    let dataCalls = 0;
    const fetchMock = vi.fn(async (url: string) => {
      if (String(url).includes("/api/auth/refresh")) {
        return response(true, 200, { access_token: "new-at", refresh_token: "new-rt" });
      }
      dataCalls += 1;
      return dataCalls === 1
        ? response(false, 401, { detail: "Session expired" })
        : response(true, 200, { hello: "world", n: 42 });
    });
    vi.stubGlobal("fetch", fetchMock);

    await expect(apiFetch("http://localhost/api/thing")).resolves.toEqual({
      hello: "world",
      n: 42,
    });
    expect(dataCalls).toBe(2);
    expect(fetchMock.mock.calls.filter(([u]) => String(u).includes("/api/auth/refresh"))).toHaveLength(1);
  });

  it("throws a typed network ApiError when fetch itself rejects", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("socket gone")));

    const err = await apiFetch("http://localhost/api/thing").catch((e: unknown) => e);

    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status: 0, kind: "network", message: "socket gone" });
  });

  it("throws a typed ApiError when an ok apiFetch body is not valid JSON", async () => {
    const badBody = {
      ok: true,
      status: 200,
      json: async () => {
        throw new SyntaxError("Unexpected end of JSON input");
      },
      text: async () => "",
      headers: { get: () => null },
    } as unknown as Response;
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(badBody));

    const err = await apiFetch("http://localhost/api/thing").catch((e: unknown) => e);

    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({
      status: 200,
      kind: "server",
      message: "Server returned an invalid response",
    });
    expect((err as Error).message).not.toContain("Unexpected end of JSON input");
  });

  it("throws a typed ApiError when an ok fetchJsonWithAuth body is not valid JSON", async () => {
    const badBody = {
      ok: true,
      status: 200,
      json: async () => {
        throw new SyntaxError("Unexpected end of JSON input");
      },
      text: async () => "",
      headers: { get: () => null },
    } as unknown as Response;
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(badBody));

    const err = await fetchJsonWithAuth("http://localhost/api/thing").catch((e: unknown) => e);

    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({
      status: 200,
      kind: "server",
      message: "Server returned an invalid response",
    });
  });

  it("passes an abort through unchanged instead of wrapping it", async () => {
    const abortError = new Error("The operation was aborted");
    abortError.name = "AbortError";
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(abortError));

    const err = await apiFetch("http://localhost/api/thing", {
      signal: new AbortController().signal,
    }).catch((e: unknown) => e);

    expect(err).toBe(abortError);
    expect(err).not.toBeInstanceOf(ApiError);
  });
});
