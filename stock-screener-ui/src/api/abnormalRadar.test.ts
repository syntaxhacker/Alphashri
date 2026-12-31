// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { ApiError } from "./apiError";
import {
  abnormalPlaybookUrl,
  buildAbnormalEventsUrl,
  buildAbnormalScanUrl,
  fetchAbnormalEvents,
  fetchAbnormalPlaybook,
  fetchAbnormalScan,
  type AbnormalPlaybook,
  type AbnormalScanResponse,
} from "./abnormalRadar";
import { AUTH_TOKEN_KEY } from "../state/session";

const SCAN: AbnormalScanResponse = {
  status: "ok",
  as_of: "2026-12-30T14:45:00+05:30",
  session_date: "2026-12-30",
  market_state: "open",
  source: "upstox_v3_quotes",
  latency_seconds: 1.2,
  delayed: false,
  count: 1,
  items: [
    {
      symbol: "RELIANCE",
      instrument_key: "NSE_EQ|INE002A01018",
      score: 86,
      severity: "high",
      state: "confirmed",
      tags: ["circuit_lock"],
      title: "RELIANCE locked upper circuit",
      change_pct: 19.98,
      ltp: 1488.5,
      circuit_status: "upper_lock",
      buy_share_ratio: 0.82,
      evidence: { rule_id: "circuit_lock" },
      caveats: [],
      source: "upstox_v3_quotes",
      as_of: "2026-12-30T14:45:00+05:30",
      delayed: false,
    },
  ],
};

const EVENTS = {
  status: "ok",
  count: 1,
  items: [
    {
      dedupe_key: "circuit_lock:RELIANCE:2026-12-30",
      symbol: "RELIANCE",
      rule_id: "circuit_lock",
      severity: "high",
      direction: "up",
      state: "confirmed",
      title: "RELIANCE locked upper circuit",
      body: "Upper circuit lock with buy queue imbalance",
      occurred_at: "2026-12-30T14:40:00+05:30",
    },
  ],
};

const PLAYBOOK: AbnormalPlaybook = {
  status: "ok",
  symbol: "RELIANCE",
  as_of: "2026-12-30T14:45:00+05:30",
  session_date: "2026-12-30",
  quote: { ltp: 1488.5 },
  timeline: [],
  depth: {},
  derivatives: {},
  catalyst: [],
  linked_names: [],
  levels: {},
  assessment: { score: 86, severity: "high", tags: ["circuit_lock"], caveats: [] },
  source: "upstox_v3_quotes",
  delayed: false,
};

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: () => Promise.resolve(body),
    headers: new Headers(),
  } as Response;
}

let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem(AUTH_TOKEN_KEY, "test-bearer-token");
  fetchMock = vi.fn().mockImplementation(() => Promise.resolve(jsonResponse({})));
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("abnormal radar URLs", () => {
  test("scan omits empty params and encodes provided values", () => {
    expect(buildAbnormalScanUrl()).toBe("http://localhost:8765/api/abnormal/scan");
    expect(buildAbnormalScanUrl({ universe: "  all equity  ", severity: "high", state: "confirmed" }))
      .toBe("http://localhost:8765/api/abnormal/scan?universe=all+equity&severity=high&state=confirmed");
    expect(buildAbnormalScanUrl({ universe: "   ", severity: "", state: undefined }))
      .toBe("http://localhost:8765/api/abnormal/scan");
  });

  test("events encodes symbol, severity and finite numbers including zero", () => {
    expect(buildAbnormalEventsUrl({ symbol: "NSE_EQ|INE002A01018", limit: 25, offset: 0 }))
      .toBe("http://localhost:8765/api/abnormal/events?symbol=NSE_EQ%7CINE002A01018&limit=25&offset=0");
    expect(buildAbnormalEventsUrl({ limit: Number.NaN, offset: -1, symbol: " " }))
      .toBe("http://localhost:8765/api/abnormal/events?offset=-1");
  });

  test("playbook encodes the path symbol and rejects blank symbols", () => {
    expect(abnormalPlaybookUrl(" nse_eq|ine002a01018 "))
      .toBe("http://localhost:8765/api/abnormal/playbook/nse_eq%7Cine002a01018");
    expect(() => abnormalPlaybookUrl("  ")).toThrow(ApiError);
  });
});

describe("abnormal radar client", () => {
  test("sends bearer auth and returns typed payloads for all three endpoints", async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse(SCAN))
      .mockResolvedValueOnce(jsonResponse(EVENTS))
      .mockResolvedValueOnce(jsonResponse(PLAYBOOK));

    await expect(fetchAbnormalScan({ universe: "all_equity", severity: "high" }))
      .resolves.toEqual(SCAN);
    await expect(fetchAbnormalEvents({ symbol: "RELIANCE", limit: 10, offset: 0 }))
      .resolves.toEqual(EVENTS);
    await expect(fetchAbnormalPlaybook("RELIANCE")).resolves.toEqual(PLAYBOOK);

    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(fetchMock.mock.calls[0][0]).toContain("/api/abnormal/scan?universe=all_equity&severity=high");
    expect(fetchMock.mock.calls[1][0]).toContain("/api/abnormal/events?symbol=RELIANCE&limit=10&offset=0");
    expect(fetchMock.mock.calls[2][0]).toContain("/api/abnormal/playbook/RELIANCE");
    for (const [, init] of fetchMock.mock.calls) {
      expect(init?.headers).toMatchObject({ Authorization: "Bearer test-bearer-token" });
    }
  });

  test("propagates server errors instead of returning an empty payload", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse(
        { detail: { code: "abnormal_upstream_unavailable", message: "Abnormal radar upstream market data is unavailable." } },
        503,
      ),
    );

    await expect(fetchAbnormalScan()).rejects.toMatchObject({
      status: 503,
      code: "abnormal_upstream_unavailable",
      message: "Abnormal radar upstream market data is unavailable.",
    });
    await expect(fetchAbnormalEvents()).rejects.toBeInstanceOf(ApiError);
    await expect(fetchAbnormalPlaybook("RELIANCE")).rejects.toBeInstanceOf(ApiError);
  });

  test("rejects malformed success bodies and network failures", async () => {
    fetchMock.mockResolvedValueOnce({ ok: true, status: 200, json: () => Promise.reject(new SyntaxError("bad JSON")) } as Response);
    await expect(fetchAbnormalScan()).rejects.toMatchObject({
      status: 200,
      message: "Failed to load abnormal radar scan response was not valid JSON",
    });

    fetchMock.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    await expect(fetchAbnormalEvents()).rejects.toThrow("Failed to fetch");
  });

  test("forwards AbortSignal to fetchWithAuth and propagates abort", async () => {
    const controller = new AbortController();
    fetchMock.mockImplementation((_url: string, init: RequestInit) => {
      expect(init.signal).toBe(controller.signal);
      return Promise.reject(new DOMException("Aborted", "AbortError"));
    });

    await expect(fetchAbnormalScan({ signal: controller.signal })).rejects.toMatchObject({ name: "AbortError" });
    await expect(fetchAbnormalEvents({ signal: controller.signal })).rejects.toMatchObject({ name: "AbortError" });
    await expect(fetchAbnormalPlaybook("RELIANCE", controller.signal)).rejects.toMatchObject({ name: "AbortError" });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });
});
