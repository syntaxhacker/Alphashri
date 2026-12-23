import { describe, expect, test } from "vitest";
import {
  ApiError,
  CREDENTIAL_MISSING_MESSAGE,
  apiErrorFromResponse,
  asApiError,
  errorMessageFromBody,
  formatErrorDetail,
  humanMessageForApiCode,
  isAbortError,
  kindFromStatus,
  parseErrorBody,
} from "./apiError";
import { OptionDockError } from "./optionsDock";
import { PositioningApiError } from "./upstoxOptions";

describe("ApiError", () => {
  test("carries status, kind, retryAfterMs and message", () => {
    const err = new ApiError("Slow down", 429, 8000);
    expect(err).toBeInstanceOf(Error);
    expect(err.name).toBe("ApiError");
    expect(err.message).toBe("Slow down");
    expect(err.status).toBe(429);
    expect(err.kind).toBe("rate_limited");
    expect(err.retryAfterMs).toBe(8000);
  });

  test("derives the kind from status", () => {
    expect(kindFromStatus(401)).toBe("unauthorized");
    expect(kindFromStatus(403)).toBe("unauthorized");
    expect(kindFromStatus(429)).toBe("rate_limited");
    expect(kindFromStatus(503)).toBe("server");
    expect(kindFromStatus(404)).toBe("client");
    expect(kindFromStatus(0)).toBe("network");
    expect(kindFromStatus(null)).toBe("network");
  });
});

describe("apiErrorFromResponse", () => {
  test("keeps a 401 status and reads the server detail", async () => {
    const response = new Response(JSON.stringify({ detail: "Session expired" }), { status: 401 });
    const err = await apiErrorFromResponse(response, "Request failed");
    expect(err.status).toBe(401);
    expect(err.kind).toBe("unauthorized");
    expect(err.message).toBe("Session expired");
  });

  test("carries Retry-After on a 429", async () => {
    const response = new Response(JSON.stringify({ detail: "Slow down" }), {
      status: 429,
      headers: { "Retry-After": "12" },
    });
    const err = await apiErrorFromResponse(response, "Request failed");
    expect(err.status).toBe(429);
    expect(err.kind).toBe("rate_limited");
    expect(err.retryAfterMs).toBe(12_000);
  });

  test("falls back to the default message on an unparseable body", async () => {
    const response = new Response("not json", { status: 500 });
    const err = await apiErrorFromResponse(response, "Server unavailable");
    expect(err.status).toBe(500);
    expect(err.kind).toBe("server");
    expect(err.message).toBe("Server unavailable");
  });

  test("maps a nested 503 credential body to plain words, never raw JSON", async () => {
    const response = new Response(
      JSON.stringify({
        detail: {
          code: "upstox_credential_missing",
          detail: "Upstox analytics token is not configured. Set UPSTOX_ANALYTICS_TOKEN.",
        },
      }),
      { status: 503 },
    );
    const err = await apiErrorFromResponse(response, "Request failed");
    expect(err.status).toBe(503);
    expect(err.code).toBe("upstox_credential_missing");
    expect(err.kind).toBe("credential_missing");
    expect(err.message).toBe(
      "Market data token not configured — set UPSTOX_ANALYTICS_TOKEN and restart",
    );
    expect(err.message).not.toContain("{");
    expect(err.message).not.toContain("upstox_credential_missing");
  });

  test("maps a top-level 404 not_fno body to a plain-words message", async () => {
    const response = new Response(
      JSON.stringify({ code: "not_fno", detail: "Unknown underlying: RELIANCE" }),
      { status: 404 },
    );
    const err = await apiErrorFromResponse(response, "Request failed");
    expect(err.code).toBe("not_fno");
    expect(err.kind).toBe("not_fno");
    expect(err.message).toBe("Not an F&O underlying: RELIANCE");
  });

  test("maps a nested 404 not_fno body the same way", async () => {
    const response = new Response(
      JSON.stringify({ detail: { code: "not_fno", detail: "Unknown underlying: RELIANCE" } }),
      { status: 404 },
    );
    const err = await apiErrorFromResponse(response, "Request failed");
    expect(err.code).toBe("not_fno");
    expect(err.message).toBe("Not an F&O underlying: RELIANCE");
  });

  test("an unknown structured code keeps the server sentence but never the code/JSON", async () => {
    const response = new Response(
      JSON.stringify({ detail: { code: "weird_upstream_code", detail: "Something broke upstream" } }),
      { status: 502 },
    );
    const err = await apiErrorFromResponse(response, "Request failed");
    expect(err.code).toBe("weird_upstream_code");
    expect(err.status).toBe(502);
    expect(err.message).toBe("Something broke upstream");
    expect(err.message).not.toContain("weird_upstream_code");
    expect(err.message).not.toContain("{");
  });

  test("an unknown structured code without a sentence falls back with the HTTP status", async () => {
    const response = new Response(JSON.stringify({ detail: { code: "weird_upstream_code" } }), {
      status: 502,
    });
    const err = await apiErrorFromResponse(response, "Request failed");
    expect(err.message).toContain("Request failed");
    expect(err.message).toContain("502");
    expect(err.message).not.toContain("weird_upstream_code");
  });
});

describe("dict-shaped error payloads", () => {
  test("unwraps detail nested three levels deep", async () => {
    const response = new Response(
      JSON.stringify({
        detail: {
          detail: {
            code: "upstox_credential_missing",
            detail: "Upstox analytics token is not configured.",
          },
        },
      }),
      { status: 503 },
    );
    const err = await apiErrorFromResponse(response, "Request failed");
    expect(err.code).toBe("upstox_credential_missing");
    expect(err.message).toBe(CREDENTIAL_MISSING_MESSAGE);
    expect(err.message).not.toContain("{");
  });

  test("unwraps a single-quoted stringified detail", async () => {
    const response = new Response(
      JSON.stringify({
        detail: "{'code': 'upstox_credential_missing', 'detail': 'token missing'}",
      }),
      { status: 503 },
    );
    const err = await apiErrorFromResponse(response, "Request failed");
    expect(err.code).toBe("upstox_credential_missing");
    expect(err.message).toBe(CREDENTIAL_MISSING_MESSAGE);
    expect(err.message).not.toContain("upstox_credential_missing");
  });

  test("unwraps a JSON stringified detail and keeps the server sentence", async () => {
    const response = new Response(
      JSON.stringify({
        detail: '{"code": "weird_upstream_code", "detail": "Something broke upstream"}',
      }),
      { status: 502 },
    );
    const err = await apiErrorFromResponse(response, "Request failed");
    expect(err.code).toBe("weird_upstream_code");
    expect(err.message).toBe("Something broke upstream");
    expect(err.message).not.toContain("weird_upstream_code");
    expect(err.message).not.toContain("{");
  });

  test("keeps FastAPI validation messages and drops msg/loc JSON", async () => {
    const response = new Response(
      JSON.stringify({
        detail: [
          { msg: "field required", loc: ["body", "symbol"] },
          { msg: "bad value", loc: ["body", "limit"] },
        ],
      }),
      { status: 422 },
    );
    const err = await apiErrorFromResponse(response, "Request failed");
    expect(err.message).toBe("field required; bad value");
    expect(err.message).not.toContain("loc");
  });

  test("an HTML 502 body falls back instead of rendering markup", async () => {
    const response = new Response("<html><body><h1>502 Bad Gateway</h1></body></html>", {
      status: 502,
    });
    const err = await apiErrorFromResponse(response, "Market data unavailable");
    expect(err.status).toBe(502);
    expect(err.kind).toBe("server");
    expect(err.message).toBe("Market data unavailable");
    expect(err.message).not.toContain("<html>");
  });

  test("accepts a bare string body", async () => {
    const response = new Response(JSON.stringify("Upstream timed out"), { status: 504 });
    const err = await apiErrorFromResponse(response, "Request failed");
    expect(err.message).toBe("Upstream timed out");
  });

  test("a 200 envelope's stringified error is unwrapped before the helper", () => {
    const envelope = {
      errors: [{ error: "{'code': 'upstox_credential_missing', 'detail': 'token missing'}" }],
    };
    const parsed = parseErrorBody(envelope);
    expect(parsed.code).toBe("upstox_credential_missing");
    expect(humanMessageForApiCode(parsed.code, parsed.detail, 200, "Request failed")).toBe(
      CREDENTIAL_MISSING_MESSAGE,
    );
  });

  test("a malformed dict string never leaks braces", () => {
    const message = humanMessageForApiCode(
      "weird_upstream_code",
      "{broken: [1, 2}",
      502,
      "Request failed",
    );
    expect(message).toBe("Request failed (HTTP 502)");
    expect(message).not.toMatch(/[{}[\]]/);
  });
});

describe("isAbortError / asApiError", () => {
  test("recognises AbortError from both DOMException and Error", () => {
    expect(isAbortError(new DOMException("Aborted", "AbortError"))).toBe(true);
    const plain = new Error("cancelled");
    plain.name = "AbortError";
    expect(isAbortError(plain)).toBe(true);
    expect(isAbortError(new Error("boom"))).toBe(false);
  });

  test("asApiError passes an existing ApiError through unchanged", () => {
    const original = new ApiError("nope", 401);
    expect(asApiError(original, "fallback")).toBe(original);
  });

  test("asApiError preserves a plain error's message", () => {
    const wrapped = asApiError(new Error("plain failure"), "fallback");
    expect(wrapped.message).toBe("plain failure");
    expect(wrapped.kind).toBe("network");
  });

  test("asApiError marks an abort with the aborted kind", () => {
    const wrapped = asApiError(new DOMException("Aborted", "AbortError"), "fallback");
    expect(wrapped.kind).toBe("aborted");
    // The wrapped abort keeps its identity: callers check isAbortError after
    // wrapping and must not treat a cancelled request as a failure.
    expect(isAbortError(wrapped)).toBe(true);
  });
});

describe("formatErrorDetail", () => {
  test("renders FastAPI 422 arrays as '<field>: <msg>' sentences", () => {
    expect(
      formatErrorDetail([
        { loc: ["body", "train_days"], msg: "Input should be a valid integer" },
        { loc: ["body", "window"], msg: "Field required" },
      ]),
    ).toBe("train_days: Input should be a valid integer; window: Field required");
  });

  test("unwraps nested detail up to the default depth of 2", () => {
    expect(formatErrorDetail({ detail: { detail: "inner" } })).toBe("inner");
    expect(formatErrorDetail({ detail: { detail: { detail: "too deep" } } })).toBeNull();
  });

  test("honours a deeper maxDepth for prod 500/503 envelopes", () => {
    expect(formatErrorDetail({ detail: { detail: { detail: "inner" } } }, 3)).toBe("inner");
  });

  test("passes strings and numbers through and drops empties", () => {
    expect(formatErrorDetail("boom")).toBe("boom");
    expect(formatErrorDetail("")).toBeNull();
    expect(formatErrorDetail(422)).toBe("422");
    expect(formatErrorDetail(null)).toBeNull();
  });
});

describe("errorMessageFromBody", () => {
  test("reads a plain string detail", () => {
    expect(errorMessageFromBody({ detail: "unknown scope" }, "fallback")).toBe("unknown scope");
  });

  test("unwraps the global {code, message} envelope", () => {
    expect(
      errorMessageFromBody(
        { detail: { code: "too_many_symbols", message: "symbols accepts at most 20 symbols" } },
        "fallback",
      ),
    ).toBe("symbols accepts at most 20 symbols");
  });

  test("unwraps a legacy {code, detail} envelope", () => {
    expect(
      errorMessageFromBody({ detail: { code: "invalid_format", detail: "bad format" } }, "fallback"),
    ).toBe("bad format");
  });

  test("renders validation arrays as field sentences", () => {
    expect(
      errorMessageFromBody(
        { detail: [{ loc: ["body", "symbols"], msg: "List should have at most 500 items" }] },
        "fallback",
      ),
    ).toBe("symbols: List should have at most 500 items");
  });

  test("falls back to a top-level error code body", () => {
    expect(errorMessageFromBody({ error: "us_no_data", symbol: "AAPL" }, "fallback")).toBe(
      "us_no_data",
    );
  });

  test("never renders an object as [object Object]", () => {
    const text = errorMessageFromBody({ detail: { code: "x", hint: "retry" } }, "fallback");
    expect(text).toBe("fallback");
    expect(text).not.toContain("[object Object]");
  });

  test("uses the fallback for an empty or unreadable body", () => {
    expect(errorMessageFromBody(null, "fallback")).toBe("fallback");
    expect(errorMessageFromBody({}, "fallback")).toBe("fallback");
  });
});

describe("unified legacy error classes", () => {
  test("PositioningApiError is an ApiError and keeps its fields", () => {
    const err = new PositioningApiError("Failed to fetch positioning", 429, 5000);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toBeInstanceOf(PositioningApiError);
    expect(err.name).toBe("PositioningApiError");
    expect(err.status).toBe(429);
    expect(err.retryAfterMs).toBe(5000);
  });

  test("OptionDockError is an ApiError and keeps its legacy kind", () => {
    const err = new OptionDockError("auth", "Reconnect Upstox in Settings", 401);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toBeInstanceOf(OptionDockError);
    expect(err.name).toBe("OptionDockError");
    expect(err.kind).toBe("auth");
    expect(err.status).toBe(401);
  });
});
