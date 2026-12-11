import { beforeEach, describe, expect, test, vi } from "vitest";

import {
  addOptionPaperLeg,
  closeOptionPaperPosition,
  fetchChainAt,
  fetchOptionPaperPositions,
  fetchReplayFrames,
  fetchReplaySessions,
  normalizeOptionPaperPosition,
  placeOptionPaperOrder,
  previewOptionPaperOrder,
  resetReplaySessionsCache,
} from "./optionsPaper";
import { fetchWithAuth } from "../state/auth";
import type { OptionPaperOrderRequest } from "../types/optionsPaper";

vi.mock("../state/auth", () => ({ fetchWithAuth: vi.fn() }));

const mockedFetch = vi.mocked(fetchWithAuth);
const BASE = "http://localhost:8765/api/options-paper";

const ok = (payload: unknown) =>
  ({ ok: true, status: 200, json: async () => payload }) as unknown as Response;
const httpError = (status: number, body: string) =>
  ({ ok: false, status, text: async () => body }) as unknown as Response;

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const sessionPayload = {
  sessions: [{ underlying: "IRFC", expiry: "2026-11-23", date: "2026-11-17", source: "snapshot", frames: 20 }],
};

const request: OptionPaperOrderRequest = {
  underlying: "IRFC",
  expiry: "2026-11-23",
  source: "replay",
  entryTs: "2026-11-17T09:47:00+05:30",
  legs: [
    { action: "BUY", opt: "CE", strike: 82.5, lots: 1 },
    { action: "SELL", opt: "CE", strike: 85, lots: 1 },
  ],
  slippageTicks: 0,
  name: "IRFC bull call spread",
};

const positionPayload = {
  id: 7,
  uuid: "pos-7",
  user_id: 1,
  source: "replay",
  status: "open",
  underlying: "IRFC",
  expiry: "2026-11-23",
  name: "IRFC bull call spread",
  entry_ts: "2026-11-17T09:47:00+05:30",
  entry_spot: 82.4,
  lots: 1,
  net_debit: 2400,
  costs_est: 125,
  max_profit: 2600,
  max_loss: 2400,
  breakevens: [84.9],
  realized_pnl: 0,
  close_reason: null,
  closed_at: null,
  notes: "",
  legs: [
    {
      id: 11,
      position_id: 7,
      action: "BUY",
      opt_type: "CE",
      strike: 82.5,
      lots: 1,
      qty: 500,
      instrument_key: "NSE_FO|123",
      entry_premium: 4.8,
      mark_premium: 5.1,
      mark_ts: "2026-11-22T10:00:00+05:30",
      exit_premium: null,
    },
    {
      id: 12,
      position_id: 7,
      action: "SELL",
      opt_type: "CE",
      strike: 85,
      lots: 1,
      qty: 500,
      instrument_key: "NSE_FO|124",
      entry_premium: 0,
      mark_premium: 0.1,
      mark_ts: "2026-11-22T10:00:00+05:30",
      exit_premium: null,
    },
  ],
  unrealized_pnl: 150,
  mark_spot: 83.1,
  mark_ts: "2026-11-22T10:00:00+05:30",
  dte: 1,
  created_at: "2026-11-17T09:47:00+05:30",
  updated_at: "2026-11-22T10:00:00+05:30",
};

const replayPayload = {
  position_id: 7,
  underlying: "IRFC",
  expiry: "2026-11-23",
  source: "replay",
  // B5 per-leg costs: entry_costs (50.25/38) deliberately differ from every
  // gross/net aggregate below so a derived value cannot pass these tests.
  legs: [
    {
      key: "82.5-CE",
      action: "BUY",
      opt: "CE",
      strike: 82.5,
      lots: 1,
      qty: 500,
      entry_premium: 4.8,
      entry_costs: 50.25,
      entry_cost_breakdown: { brokerage: 20, stt: 10.25, gst: 20 },
      costs_version: "2026-09",
    },
    {
      key: "85-CE",
      action: "SELL",
      opt: "CE",
      strike: 85,
      lots: 1,
      qty: 500,
      entry_premium: 0,
      entry_costs: 38,
      entry_cost_breakdown: { brokerage: 20, exchange: 18 },
      costs_version: "2026-09",
    },
  ],
  frames: [
    {
      t: "2026-11-17T09:48:00+05:30",
      spot: 82.5,
      marks: { "82.5:CE": 4.8, "85:CE": 0 },
      priced: true,
      gross_pnl: 0,
      net_pnl: -125,
      net_debit: 2400,
      equity: -125,
      // charges_booked 77.5 ≠ gross−net (125); max_drawdown 999 ≠ equity path.
      charges_booked: 77.5,
      max_drawdown: 999,
      legs: {
        "82.5-CE": { gross_pnl: 111.5, entry_costs_booked: 33.25, net_pnl: -222.75 },
        "85-CE": { gross_pnl: -40, entry_costs_booked: 44.25, net_pnl: -84.25 },
      },
    },
  ],
  summary: {
    realized: 0,
    unrealized: 150,
    total: 25,
    max_drawdown: 125,
    costs: 125,
    entry_costs: 88.25,
    costs_version: "2026-09",
    exit_costs_by_leg: { "82.5-CE": 12.5, "85-CE": 17.5 },
    net_if_closed_by_leg: { "82.5-CE": 340, "85-CE": -84.25 },
  },
  coverage: { frames: 1, first: "2026-11-17T09:48:00+05:30", last: "2026-11-17T09:48:00+05:30", gaps: 2 },
  // Real backend shape: payoff carries spots/expiry only; the unbounded
  // flags (and bounds) live top-level in camelCase.
  payoff: { spots: [80, 85, 90], expiry: [-2400, 100, 2600] },
  breakevens: [84.9],
  maxProfit: null,
  maxLoss: 2400,
  maxProfitUnbounded: true,
  skipped: null,
};

describe("options paper API client", () => {
  beforeEach(() => {
    mockedFetch.mockReset();
    resetReplaySessionsCache();
  });

  test("placeOptionPaperOrder posts the order and normalizes the position", async () => {
    mockedFetch.mockResolvedValueOnce(ok({ dry_run: false, position: positionPayload, replay: null }));

    const result = await placeOptionPaperOrder(request);

    expect(mockedFetch).toHaveBeenCalledTimes(1);
    const [url, init] = mockedFetch.mock.calls[0];
    expect(url).toBe(`${BASE}/orders`);
    expect(init?.method).toBe("POST");
    expect(JSON.parse(String(init?.body))).toMatchObject({
      underlying: "IRFC",
      source: "replay",
      entryTs: "2026-11-17T09:47:00+05:30",
      legs: [
        { action: "BUY", opt: "CE", strike: 82.5 },
        { action: "SELL", opt: "CE", strike: 85 },
      ],
    });
    expect(result.dryRun).toBe(false);
    expect(result.position?.status).toBe("open");
    expect(result.position?.source).toBe("replay");
    expect(result.position?.legs).toHaveLength(2);
    expect(result.position?.legs[1].optType).toBe("CE");
    expect(result.position?.legs[1].exitPremium).toBeNull();
    expect(result.position?.breakevens).toEqual([84.9]);
  });

  test("previewOptionPaperOrder sends dryRun and returns replay frames", async () => {
    mockedFetch.mockResolvedValueOnce(ok({ dry_run: true, position: null, replay: replayPayload }));

    const preview = await previewOptionPaperOrder(request);

    expect(JSON.parse(String(mockedFetch.mock.calls[0][1]?.body)).dryRun).toBe(true);
    expect(preview.positionId).toBe(7);
    expect(preview.frames[0].netPnl).toBe(-125);
    expect(preview.coverage.gaps).toBe(2);
    expect(preview.payoff.expiry).toEqual([-2400, 100, 2600]);
  });

  test("replay normalizer plumbs entry/fill times, per-leg active, gapList and raw source", async () => {
    mockedFetch.mockResolvedValueOnce(
      ok({
        ...replayPayload,
        source: "snapshot",
        entry_time: "2026-11-17T09:15:00+05:30",
        fill_time: "2026-11-17T13:16:00+05:30",
        frames: [
          {
            ...replayPayload.frames[0],
            active: { "82.5:CE": false, "85:CE": false },
          },
        ],
        legs: [
          {
            action: "BUY",
            opt: "CE",
            strike: 82.5,
            lots: 1,
            qty: 500,
            entry_premium: 4.8,
            entry_time: "2026-11-17T12:15:00+05:30",
            fill_time: "2026-11-17T13:16:00+05:30",
          },
        ],
        coverage: {
          ...replayPayload.coverage,
          gapList: ["2026-11-17T10:00:00+05:30", "2026-11-17T10:01:00+05:30"],
        },
      }),
    );

    const result = await fetchReplayFrames(7);

    expect(result.entryTime).toBe("2026-11-17T09:15:00+05:30");
    expect(result.fillTime).toBe("2026-11-17T13:16:00+05:30");
    expect(result.rawSource).toBe("snapshot");
    // A snapshot replay is not relabelled "live".
    expect(result.source).toBe("replay");
    expect(result.frames[0].active).toEqual({ "82.5:CE": false, "85:CE": false });
    expect(result.coverage.gapList).toEqual([
      "2026-11-17T10:00:00+05:30",
      "2026-11-17T10:01:00+05:30",
    ]);
    expect(result.legs[0].fillTime).toBe("2026-11-17T13:16:00+05:30");
  });

  test("replay normalizer passes through frame observed-at/source fields and span coverage", async () => {
    mockedFetch.mockResolvedValueOnce(
      ok({
        ...replayPayload,
        frames: [
          {
            ...replayPayload.frames[0],
            spotObservedAt: "2026-11-17T09:47:30+05:30",
            markObservedAt: {
              "82.5-CE": "2026-11-17T09:47:00+05:30",
              "85-CE": null,
            },
            markSource: "snapshot",
          },
        ],
        coverage: {
          ...replayPayload.coverage,
          span_days: 2,
          perDay: { "2026-11-17": 1, "2026-11-18": 2 },
        },
      }),
    );

    const result = await fetchReplayFrames(7);

    expect(result.frames[0].spotObservedAt).toBe("2026-11-17T09:47:30+05:30");
    expect(result.frames[0].markObservedAt).toEqual({
      "82.5-CE": "2026-11-17T09:47:00+05:30",
      "85-CE": null,
    });
    expect(result.frames[0].markSource).toBe("snapshot");
    expect(result.coverage.spanDays).toBe(2);
    expect(result.coverage.perDay).toEqual({ "2026-11-17": 1, "2026-11-18": 2 });

    // Legacy payloads without the fields stay optional, never fabricated.
    mockedFetch.mockResolvedValueOnce(ok(replayPayload));
    const legacy = await fetchReplayFrames(7);
    expect(legacy.frames[0].spotObservedAt).toBeNull();
    expect(legacy.frames[0].markObservedAt).toBeUndefined();
    expect(legacy.frames[0].markSource).toBeNull();
    expect(legacy.coverage.spanDays).toBeNull();
    expect(legacy.coverage.perDay).toBeUndefined();
  });

  test("position normalizer passes through leg costs/fill/mark provenance and position slippage", () => {
    const position = normalizeOptionPaperPosition({
      ...positionPayload,
      slippage_ticks: 3,
      slippage_points: 0.15,
      legs: [
        {
          ...positionPayload.legs[0],
          entry_costs: 12.5,
          costs_version: "2026-09",
          entry_cost_breakdown: { brokerage: 20, gst: 3.5 },
          fill_time: "2026-11-17T09:47:00+05:30",
          mark_source: "snapshot",
          mark_stale: true,
          mark_age_sec: 125,
          spot_observed_at: "2026-11-17T09:47:30+05:30",
        },
        positionPayload.legs[1],
      ],
    });

    expect(position.slippageTicks).toBe(3);
    expect(position.slippagePoints).toBe(0.15);
    const [filled, legacy] = position.legs;
    expect(filled.entryCosts).toBe(12.5);
    expect(filled.costsVersion).toBe("2026-09");
    expect(filled.entryCostBreakdown).toEqual({ brokerage: 20, gst: 3.5 });
    expect(filled.fillTime).toBe("2026-11-17T09:47:00+05:30");
    expect(filled.markSource).toBe("snapshot");
    expect(filled.markStale).toBe(true);
    expect(filled.markAgeSec).toBe(125);
    expect(filled.spotObservedAt).toBe("2026-11-17T09:47:30+05:30");
    // Absent on the legacy leg: optional nulls/undefined, never invented.
    expect(legacy.entryCosts).toBeNull();
    expect(legacy.fillTime).toBeNull();
    expect(legacy.markStale).toBeUndefined();
    expect(legacy.markAgeSec).toBeNull();
  });

  test("preview returns a skipped zero-frame replay instead of throwing", async () => {
    mockedFetch.mockResolvedValueOnce(
      ok({
        dry_run: true,
        position: null,
        replay: { ...replayPayload, frames: [], skipped: "no marks after entry" },
      }),
    );

    const preview = await previewOptionPaperOrder(request);

    expect(preview.frames).toEqual([]);
    expect(preview.skipped).toBe("no marks after entry");
  });

  test("preview throws a readable error when the backend returns no frames", async () => {
    mockedFetch.mockResolvedValueOnce(ok({ dry_run: true, position: null, replay: null }));
    await expect(previewOptionPaperOrder(request)).rejects.toThrow("no replay frames");
  });

  test("fetchOptionPaperPositions scopes the status query", async () => {
    mockedFetch.mockResolvedValueOnce(ok({ positions: [positionPayload] }));
    const rows = await fetchOptionPaperPositions("open");
    expect(mockedFetch.mock.calls[0][0]).toBe(`${BASE}/positions?status=open`);
    expect(rows).toHaveLength(1);
    expect(rows[0].underlying).toBe("IRFC");
  });

  test("fetchOptionPaperPositions scopes the closed status query", async () => {
    mockedFetch.mockResolvedValueOnce(ok({ positions: [positionPayload] }));
    const rows = await fetchOptionPaperPositions("closed");
    expect(mockedFetch.mock.calls[0][0]).toBe(`${BASE}/positions?status=closed`);
    expect(rows).toHaveLength(1);
    expect(rows[0].underlying).toBe("IRFC");
  });

  test("fetchOptionPaperPositions sends status=all literally (absent status defaults to open)", async () => {
    mockedFetch.mockResolvedValueOnce(ok({ positions: [positionPayload] }));
    const rows = await fetchOptionPaperPositions("all");
    expect(mockedFetch.mock.calls[0][0]).toBe(`${BASE}/positions?status=all`);
    expect(rows).toHaveLength(1);
    expect(rows[0].underlying).toBe("IRFC");
  });

  test("fetchReplayFrames normalizes frames, summary and payoff", async () => {
    mockedFetch.mockResolvedValueOnce(ok(replayPayload));
    const result = await fetchReplayFrames(7);
    expect(mockedFetch.mock.calls[0][0]).toBe(`${BASE}/replay/7`);
    expect(result.summary.maxDrawdown).toBe(125);
    expect(result.frames[0].marks["85:CE"]).toBe(0);
    expect(result.skipped).toBeNull();
    // B5 fields pass through verbatim (values not derivable from aggregates).
    expect(result.frames[0].chargesBooked).toBe(77.5);
    expect(result.frames[0].maxDrawdown).toBe(999);
    expect(result.frames[0].legs?.["82.5-CE"]).toEqual({
      grossPnl: 111.5,
      entryCostsBooked: 33.25,
      netPnl: -222.75,
    });
    expect(result.legs[0].key).toBe("82.5-CE");
    expect(result.legs[0].entryCosts).toBe(50.25);
    expect(result.legs[0].entryCostBreakdown).toEqual({ brokerage: 20, stt: 10.25, gst: 20 });
    expect(result.legs[0].costsVersion).toBe("2026-09");
    expect(result.summary.entryCosts).toBe(88.25);
    expect(result.summary.costsVersion).toBe("2026-09");
    expect(result.summary.exitCostsByLeg).toEqual({ "82.5-CE": 12.5, "85-CE": 17.5 });
    expect(result.summary.netIfClosedByLeg).toEqual({ "82.5-CE": 340, "85-CE": -84.25 });
    // Null maxProfit is unbounded: it survives as null, never 0. The backend
    // sends the flag top-level only, so payoff mirrors it (nested absent).
    expect(result.maxProfit).toBeNull();
    expect(result.maxProfitUnbounded).toBe(true);
    expect(result.payoff.maxProfit).toBeNull();
    expect(result.payoff.maxProfitUnbounded).toBe(true);
    expect(result.maxLoss).toBe(2400);
  });

  test("nested payoff unbounded flags win over top-level when present (legacy)", async () => {
    mockedFetch.mockResolvedValueOnce(
      ok({
        ...replayPayload,
        payoff: {
          spots: [80, 85, 90],
          expiry: [-2400, 100, 2600],
          max_profit: 2600,
          max_loss: null,
          max_profit_unbounded: false,
          max_loss_unbounded: true,
        },
        maxProfit: null,
        maxLoss: 2400,
        maxProfitUnbounded: true,
        maxLossUnbounded: false,
      }),
    );
    const result = await fetchReplayFrames(7);
    expect(result.payoff.maxProfitUnbounded).toBe(false);
    expect(result.payoff.maxLossUnbounded).toBe(true);
  });

  test("payoff unbounded flags derive from present-but-null bounds when no flag was sent", async () => {
    mockedFetch.mockResolvedValueOnce(
      ok({
        ...replayPayload,
        payoff: { spots: [80, 85, 90], expiry: [-2400, 100, 2600] },
        maxProfit: null,
        maxLoss: 2400,
        maxProfitUnbounded: undefined,
        maxLossUnbounded: undefined,
      }),
    );
    const result = await fetchReplayFrames(7);
    expect(result.payoff.maxProfit).toBeNull();
    expect(result.payoff.maxProfitUnbounded).toBe(true);
    expect(result.payoff.maxLossUnbounded).toBe(false);
  });

  test("legacy replay payloads keep entryCosts from costs and null charges fields", async () => {
    mockedFetch.mockResolvedValueOnce(
      ok({
        ...replayPayload,
        legs: undefined,
        frames: [
          {
            t: "2026-11-17T09:48:00+05:30",
            spot: 82.5,
            marks: { "82.5:CE": 4.8 },
            priced: true,
            gross_pnl: 0,
            net_pnl: -125,
            net_debit: 2400,
            equity: -125,
          },
        ],
        summary: { realized: 0, unrealized: 0, total: 0, max_drawdown: 125, costs: 125 },
        payoff: { spots: [80], expiry: [0] },
        max_profit: 2600,
        max_loss: 2400,
        maxProfit: undefined,
        maxLoss: undefined,
        maxProfitUnbounded: undefined,
        maxLossUnbounded: undefined,
      }),
    );
    const result = await fetchReplayFrames(7);
    expect(result.frames[0].chargesBooked).toBeNull();
    expect(result.frames[0].maxDrawdown).toBeNull();
    expect(result.frames[0].legs).toBeUndefined();
    expect(result.summary.entryCosts).toBe(125);
    expect(result.maxProfit).toBe(2600);
    // No flags sent anywhere: payoff flags derive from the non-null bounds.
    expect(result.payoff.maxProfitUnbounded).toBe(false);
    expect(result.payoff.maxLossUnbounded).toBe(false);
  });

  test("fetchReplayFrames passes per-leg candles through, sorted and filtered", async () => {
    mockedFetch.mockResolvedValueOnce(
      ok({
        ...replayPayload,
        leg_candles: {
          "82.5-CE": [
            { t: "2026-11-17T15:00:00+05:30", o: 4.9, h: 5.1, l: 4.8, c: 5 },
            { t: "2026-11-17T09:15:00+05:30", o: 4.8, h: 5, l: 4.6, c: 4.9 },
            { t: "2026-11-17T09:20:00+05:30", o: null, h: 5, l: 4.6, c: 4.9 },
          ],
          "85-CE": [],
        },
      }),
    );

    const result = await fetchReplayFrames(7);

    expect(Object.keys(result.legCandles ?? {})).toEqual(["82.5-CE"]);
    expect(result.legCandles!["82.5-CE"]).toEqual([
      { t: "2026-11-17T09:15:00+05:30", o: 4.8, h: 5, l: 4.6, c: 4.9 },
      { t: "2026-11-17T15:00:00+05:30", o: 4.9, h: 5.1, l: 4.8, c: 5 },
    ]);
  });

  test("fetchReplayFrames forwards endTs and normalizes the close-bound summary", async () => {
    const endTs = "2026-11-17T15:00:00+05:30";
    mockedFetch.mockResolvedValueOnce(
      ok({
        ...replayPayload,
        end_ts: endTs,
        summary: {
          ...replayPayload.summary,
          closed_at: endTs,
          mark_at: "2026-11-17T14:59:00+05:30",
          exit_costs: 12.5,
          net_if_closed: 340,
        },
      }),
    );

    const result = await fetchReplayFrames(7, undefined, endTs);

    expect(mockedFetch.mock.calls[0][0]).toBe(`${BASE}/replay/7?endTs=${encodeURIComponent(endTs)}`);
    expect(result.endTs).toBe(endTs);
    expect(result.summary.netIfClosed).toBe(340);
    expect(result.summary.exitCosts).toBe(12.5);
    expect(result.summary.markAt).toBe("2026-11-17T14:59:00+05:30");
  });

  test("addOptionPaperLeg posts a staggered leg with its own entry time", async () => {
    mockedFetch.mockResolvedValueOnce(ok(positionPayload));
    const result = await addOptionPaperLeg(7, {
      action: "SELL",
      opt: "CE",
      strike: 85,
      lots: 1,
      entryTs: "2026-11-19T10:15:00+05:30",
    });

    expect(mockedFetch.mock.calls[0][0]).toBe(`${BASE}/positions/7/legs`);
    expect(JSON.parse(String(mockedFetch.mock.calls[0][1]?.body))).toMatchObject({
      action: "SELL",
      opt: "CE",
      strike: 85,
      entryTs: "2026-11-19T10:15:00+05:30",
    });
    expect(result.id).toBe(7);
  });

  test("closeOptionPaperPosition sends premium overrides", async () => {
    mockedFetch.mockResolvedValueOnce(ok(positionPayload));
    await closeOptionPaperPosition(7, { "82.5:CE": 5.2 });
    expect(mockedFetch.mock.calls[0][0]).toBe(`${BASE}/positions/7/close`);
    expect(JSON.parse(String(mockedFetch.mock.calls[0][1]?.body))).toEqual({
      premiums: { "82.5:CE": 5.2 },
    });
  });

  test("fetchReplaySessions and fetchChainAt read their endpoints", async () => {
    mockedFetch
      .mockResolvedValueOnce(ok({ sessions: [{ underlying: "IRFC", expiry: "2026-11-23", date: "2026-11-17", source: "snapshot", frames: 20 }] }))
      .mockResolvedValueOnce(ok({ t: "2026-11-17T09:47:00+05:30", spot: 82.4, expiry: "2026-11-23", source: "snapshot", rows: [[82.5, 4.8, 100, 0, 0, 50, 0]] }));

    const sessions = await fetchReplaySessions();
    const chain = await fetchChainAt("IRFC", "2026-11-17", "09:47");

    expect(sessions[0].source).toBe("snapshot");
    expect(mockedFetch.mock.calls[1][0]).toContain("underlying=IRFC");
    expect(chain.legs[0].ceLtp).toBe(4.8);
    expect(chain.legs[0].peOi).toBe(50);
  });

  test("fetchReplaySessions single-flights concurrent calls into one request", async () => {
    const pending = deferred<Response>();
    mockedFetch.mockReturnValueOnce(pending.promise);

    const first = fetchReplaySessions();
    const second = fetchReplaySessions();
    pending.resolve(ok(sessionPayload));

    const [a, b] = await Promise.all([first, second]);
    expect(mockedFetch).toHaveBeenCalledTimes(1);
    expect(b).toBe(a);
    expect(a[0].source).toBe("snapshot");
  });

  test("fetchReplaySessions serves sequential calls from the 30s TTL cache, then refetches after expiry", async () => {
    const now = vi.spyOn(Date, "now");
    let tick = 1_700_000_000_000;
    now.mockImplementation(() => tick);
    try {
      mockedFetch
        .mockResolvedValueOnce(ok({ sessions: [] }))
        .mockResolvedValueOnce(ok(sessionPayload));

      const first = await fetchReplaySessions();
      const second = await fetchReplaySessions();

      expect(first).toHaveLength(0);
      expect(second).toBe(first);
      expect(mockedFetch).toHaveBeenCalledTimes(1);

      tick += 29_000;
      expect(await fetchReplaySessions()).toBe(first);
      expect(mockedFetch).toHaveBeenCalledTimes(1);

      tick += 2_000;
      const third = await fetchReplaySessions();
      expect(third).toHaveLength(1);
      expect(mockedFetch).toHaveBeenCalledTimes(2);
    } finally {
      now.mockRestore();
    }
  });

  test("fetchReplaySessions cache hit still rejects a caller whose signal aborts", async () => {
    mockedFetch.mockResolvedValueOnce(ok(sessionPayload));
    await fetchReplaySessions();
    expect(mockedFetch).toHaveBeenCalledTimes(1);

    const controller = new AbortController();
    const hit = fetchReplaySessions(controller.signal);
    const rejection = expect(hit).rejects.toThrow();
    controller.abort();
    await rejection;
    expect(mockedFetch).toHaveBeenCalledTimes(1);
  });

  test("fetchChainAt single-flights identical concurrent calls but not different times", async () => {
    const pending = deferred<Response>();
    mockedFetch.mockReturnValueOnce(pending.promise);

    const first = fetchChainAt("IRFC", "2026-11-17", "09:47");
    const second = fetchChainAt("IRFC", "2026-11-17", "09:47");
    pending.resolve(ok({ t: "2026-11-17T09:47:00+05:30", spot: 82.4, expiry: "2026-11-23", source: "snapshot", rows: [[82.5, 4.8, 100, 0, 0, 50, 0]] }));

    const [a, b] = await Promise.all([first, second]);
    expect(mockedFetch).toHaveBeenCalledTimes(1);
    expect(b).toBe(a);

    mockedFetch.mockResolvedValueOnce(ok({ t: "2026-11-17T09:48:00+05:30", spot: 82.5, expiry: "2026-11-23", source: "snapshot", rows: [] }));
    await fetchChainAt("IRFC", "2026-11-17", "09:48");
    expect(mockedFetch).toHaveBeenCalledTimes(2);
  });

  test("fetchReplaySessions aborting one caller neither cancels the shared fetch nor joins when pre-aborted", async () => {
    const pending = deferred<Response>();
    mockedFetch.mockReturnValueOnce(pending.promise);
    const controller = new AbortController();

    const aborted = fetchReplaySessions(controller.signal);
    const patient = fetchReplaySessions();
    controller.abort();
    await expect(aborted).rejects.toThrow();

    pending.resolve(ok(sessionPayload));
    const rows = await patient;
    expect(rows[0].source).toBe("snapshot");
    expect(mockedFetch).toHaveBeenCalledTimes(1);

    const preAborted = new AbortController();
    preAborted.abort();
    await expect(fetchReplaySessions(preAborted.signal)).rejects.toThrow();
    expect(mockedFetch).toHaveBeenCalledTimes(1);
  });

  test("fetchReplaySessions rejection rejects every waiter and the next call retries", async () => {
    mockedFetch.mockResolvedValueOnce(httpError(503, "sessions down"));

    const first = fetchReplaySessions();
    const second = fetchReplaySessions();
    const firstRejection = expect(first).rejects.toThrow("HTTP 503");
    const secondRejection = expect(second).rejects.toThrow("HTTP 503");
    await firstRejection;
    await secondRejection;
    expect(mockedFetch).toHaveBeenCalledTimes(1);

    mockedFetch.mockResolvedValueOnce(ok(sessionPayload));
    const rows = await fetchReplaySessions();
    expect(rows).toHaveLength(1);
    expect(mockedFetch).toHaveBeenCalledTimes(2);
  });

  test("HTTP failures surface status and a short body", async () => {
    mockedFetch.mockResolvedValueOnce(httpError(422, "invalid leg: strike unavailable"));
    await expect(placeOptionPaperOrder(request)).rejects.toThrow(
      "Failed to place paper order (HTTP 422): invalid leg: strike unavailable",
    );
  });

  test("an empty order response does not fabricate an all-zero position", async () => {
    mockedFetch.mockResolvedValueOnce(ok(null));
    const empty = await placeOptionPaperOrder(request);
    expect(empty.position).toBeNull();
    expect(empty.replay).toBeNull();

    mockedFetch.mockResolvedValueOnce(ok({ dry_run: false }));
    const bare = await placeOptionPaperOrder(request);
    expect(bare.position).toBeNull();
  });

  test("a preview with zero frames is an error, not an empty replay", async () => {
    mockedFetch.mockResolvedValueOnce(
      ok({ dry_run: true, position: null, replay: { frames: [] } }),
    );
    await expect(previewOptionPaperOrder(request)).rejects.toThrow("no replay frames");
  });

  test("unreadable JSON surfaces a readable error instead of empty data", async () => {
    mockedFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => { throw new SyntaxError("Unexpected token"); },
    } as unknown as Response);
    await expect(placeOptionPaperOrder(request)).rejects.toThrow("unreadable response");
  });

  test("malformed scalar fields render as safe values, never NaN or NaN-ish text", () => {
    const position = normalizeOptionPaperPosition({
      underlying: Number.NaN,
      expiry: { nope: true },
      entry_premium: Number.NaN,
      legs: [null, "nope", { action: "BUY", opt_type: "CE", strike: Number.NaN, entry_premium: Number.NaN }],
      breakevens: [Number.NaN, "garbage", 84.9],
    });
    expect(position.underlying).toBe("");
    expect(position.expiry).toBe("");
    expect(position.legs).toHaveLength(3);
    for (const leg of position.legs) {
      expect(Number.isFinite(leg.strike)).toBe(true);
      expect(Number.isFinite(leg.entryPremium)).toBe(true);
      expect(Number.isFinite(leg.markPremium)).toBe(true);
    }
    expect(position.breakevens).toEqual([0, 0, 84.9]);
    expect(JSON.stringify(position)).not.toContain("NaN");
  });
});
