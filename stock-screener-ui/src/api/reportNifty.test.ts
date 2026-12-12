// @vitest-environment happy-dom
import { describe, expect, test, vi } from "vitest";

import {
  fetchNiftyArmingHistory,
  fetchNiftyBlasts,
  fetchNiftyBursts,
  fetchNiftyByDate,
  fetchNiftyReplay,
  fetchNiftyTape,
  ReportNoSnapshotError,
  fetchOptionsBlasts,
  fetchOptionsBursts,
  fetchOptionsChain10s,
  fetchOptionsExpiries,
  fetchOptionsLive,
  fetchOptionsLiveCandles,
  fetchOptionsReplay,
  fetchOptionsReplayDates,
  fetchOptionsReplayFrame,
  fetchOptionsReplayMeta,
  fetchOptionsSnapshot,
  fetchOptionsTape,
  fetchOptionsTapeStatus,
  fetchOptionsWalls,
  normalizeBurst,
  normalizeFutures,
  normalizeItmPeFlow,
  normalizeReport,
  normalizeSensex,
  normalizeTapeRow,
  snapshotNifty,
} from "./reportNifty";
import { fetchWithAuth } from "../state/auth";

vi.mock("../state/auth", () => ({
  fetchWithAuth: vi.fn(),
}));

const snakeReport = {
  mode: "live",
  date: "",
  expiry: "2026-10-13",
  spot: 22363.35,
  fetched_at: "2026-10-12T15:30:00+05:30",
  pcr_oi: 0.6,
  pcr_vol: 1.21,
  max_pain: 22400,
  walls: {
    calls: [{ strike: 22600, oi: 100 }],
    puts: [{ strike: 22000, oi: 200 }],
  },
  strikes: [
    {
      strike: 22350,
      ce: {
        ltp: 69.6,
        close_price: 249.9,
        oi: 1000,
        prev_oi: 500,
        oi_change: 500,
        volume: 10,
        price_change: -180.3,
        sentiment: { type: "Short Buildup", color: "red", label: "SB" },
      },
      pe: {
        ltp: 80.8,
        close_price: 37.5,
        oi: 800,
        prev_oi: 600,
        oi_change: 200,
        volume: 12,
        price_change: 43.3,
        sentiment: { type: "Long Buildup", color: "green", label: "LB" },
      },
    },
  ],
  timeline: [
    { time: "2026-10-12T15:30:00+05:30", event: "snapshot", detail: "x" },
  ],
};

describe("normalizeReport (snake_case backend -> camelCase panel)", () => {
  test("maps PCR, max pain, fetched_at", () => {
    const rep = normalizeReport(snakeReport);
    expect(rep.pcrOi).toBe(0.6);
    expect(rep.pcrVol).toBe(1.21);
    expect(rep.maxPain).toBe(22400);
    expect(rep.fetchedAt).toBe("2026-10-12T15:30:00+05:30");
  });

  test("maps legs and sentiment label", () => {
    const rep = normalizeReport(snakeReport);
    expect(rep.strikes[0].ce.close).toBe(249.9);
    expect(rep.strikes[0].ce.prevOi).toBe(500);
    expect(rep.strikes[0].ce.oiChange).toBe(500);
    expect(rep.strikes[0].ce.priceChange).toBe(-180.3);
    expect(rep.strikes[0].ce.sentiment).toBe("SB");
    expect(rep.strikes[0].pe.sentiment).toBe("LB");
  });

  test("maps timeline event -> title", () => {
    const rep = normalizeReport(snakeReport);
    expect(rep.timeline[0].title).toBe("snapshot");
  });

  test("tolerates missing sections", () => {
    const rep = normalizeReport({ mode: "live" } as never);
    expect(rep.spot).toBe(0);
    expect(rep.strikes).toEqual([]);
    expect(rep.timeline).toEqual([]);
    expect(rep.walls).toEqual({ calls: [], puts: [] });
  });

  test("maps control.flow_bias and the 5m/15m flow_window legs", () => {
    const rep = normalizeReport({
      ...snakeReport,
      control: { verdict: "call_buyers", flow_bias: 2656.63, ce_doi: 10, pe_doi: 20 },
      flow_window: {
        as_of: "2026-11-04T11:25:14+05:30",
        "15m": { from: "2026-11-04T11:10:14+05:30", ce: 3_316_105, pe: -852_670, net: 4_168_775 },
        "5m": { from: "2026-11-04T11:20:14+05:30", ce: -952_185, pe: 646_815, net: -1_599_000 },
      },
    });
    expect(rep.control?.flow_bias).toBe(2656.63);
    expect(rep.flow_window?.["15m"]?.ce).toBe(3_316_105);
    expect(rep.flow_window?.["5m"]?.net).toBe(-1_599_000);
  });

  test("maps the withheld-attribution fields from snake_case and camelCase", () => {
    const snake = normalizeReport({
      ...snakeReport,
      control: {
        verdict: "net_call_build",
        flow_reason: "no_flow",
        build_side: "call",
        spot_change: 12.5,
      },
    });
    expect(snake.control?.flow_reason).toBe("no_flow");
    expect(snake.control?.build_side).toBe("call");
    expect(snake.control?.spot_change).toBe(12.5);

    const camel = normalizeReport({
      ...snakeReport,
      control: {
        verdict: "net_put_build",
        flowReason: "price_conflict",
        buildSide: "put",
        spotChange: -8.4,
      },
    });
    expect(camel.control?.flow_reason).toBe("price_conflict");
    expect(camel.control?.build_side).toBe("put");
    expect(camel.control?.spot_change).toBe(-8.4);
  });

  test("unknown reason/side and non-finite spot change become null, never invented", () => {
    const rep = normalizeReport({
      ...snakeReport,
      control: {
        verdict: "net_call_build",
        flow_reason: "bogus",
        build_side: "sideways",
        spot_change: "nope",
      },
    });
    expect(rep.control?.flow_reason).toBeNull();
    expect(rep.control?.build_side).toBeNull();
    expect(rep.control?.spot_change).toBeNull();
    expect(
      normalizeReport({ ...snakeReport, control: { verdict: "call_writers" } }).control
        ?.flow_reason,
    ).toBeNull();
  });

  test("gex absent stays undefined so old snapshots still render", () => {
    const rep = normalizeReport(snakeReport);
    expect(rep.gex).toBeUndefined();
  });

  test("maps snake_case gex block to camelCase", () => {
    const rep = normalizeReport({
      ...snakeReport,
      gex: {
        strikes: [
          { strike: 25700, call_gex: -3.1, put_gex: 8.3, net_gex: 5.2 },
        ],
        net_total: 12.4,
        regime: "long",
        top_positive: [{ strike: 25700, net_gex: 5.2 }],
        top_negative: [{ strike: 25800, net_gex: -5.3 }],
        zero_cross: 25750,
        degraded: true,
      },
    });
    expect(rep.gex).toBeDefined();
    expect(rep.gex!.netTotal).toBe(12.4);
    expect(rep.gex!.regime).toBe("long");
    expect(rep.gex!.zeroCross).toBe(25750);
    expect(rep.gex!.degraded).toBe(true);
    expect(rep.gex!.strikes[0]).toEqual({
      strike: 25700,
      callGex: -3.1,
      putGex: 8.3,
      netGex: 5.2,
    });
    expect(rep.gex!.topPositive).toEqual([{ strike: 25700, netGex: 5.2 }]);
    expect(rep.gex!.topNegative).toEqual([{ strike: 25800, netGex: -5.3 }]);
  });

  test("maps the spot-relative levels block (snake_case + nullable legs)", () => {
    const rep = normalizeReport({
      ...snakeReport,
      gex: {
        net_total: 38.2,
        regime: "long",
        zero_cross: 23400,
        levels: {
          support: null,
          resistance: { strike: 23200, net_gex: 13.15, side: "above" },
          fuel_down: { strike: 22700, net_gex: -9.44, side: "below" },
          fuel_up: null,
        },
      },
    });
    expect(rep.gex!.levels).toEqual({
      support: null,
      resistance: { strike: 23200, netGex: 13.15, side: "above" },
      fuelDown: { strike: 22700, netGex: -9.44, side: "below" },
      fuelUp: null,
    });
  });

  test("an all-null levels block collapses to undefined", () => {
    const rep = normalizeReport({
      ...snakeReport,
      gex: {
        net_total: 0,
        regime: "flat",
        levels: { support: null, resistance: null, fuel_down: null, fuel_up: null },
      },
    });
    expect(rep.gex!.levels).toBeUndefined();
  });

  test("gex null flip maps to null with safe defaults", () => {
    const rep = normalizeReport({
      ...snakeReport,
      gex: { net_total: -4.5, regime: "SHORT", zero_cross: null },
    });
    expect(rep.gex!.regime).toBe("short");
    expect(rep.gex!.zeroCross).toBeNull();
    expect(rep.gex!.strikes).toEqual([]);
    expect(rep.gex!.topPositive).toEqual([]);
  });

  test("futures absent stays null so the panel can be omitted", () => {
    expect(normalizeReport(snakeReport).futures).toBeNull();
  });

  test("maps the snake_case futures block and coerces an unknown regime", () => {
    const rep = normalizeReport({
      ...snakeReport,
      futures: {
        symbol: "NIFTY-FUT",
        instrument_key: "NSE_FO|NIFTY26NOVFUT",
        expiry: "2026-11-26",
        series: [
          { t: "2026-11-17T09:15:00+05:30", close: 25980.5, oi: 11200000, volume: 1200 },
        ],
        change_pts: 12.6,
        oi_change: 280000,
        regime: "LONG BUILDUP",
        as_of: "2026-11-17T09:30:00+05:30",
      },
    });
    expect(rep.futures).toEqual({
      symbol: "NIFTY-FUT",
      instrument_key: "NSE_FO|NIFTY26NOVFUT",
      expiry: "2026-11-26",
      series: [{ t: "2026-11-17T09:15:00+05:30", close: 25980.5, oi: 11200000, volume: 1200 }],
      change_pts: 12.6,
      oi_change: 280000,
      regime: "long_buildup",
      as_of: "2026-11-17T09:30:00+05:30",
    });
  });

  test("a futures block with no recognisable regime reads neutral, not blank", () => {
    const fut = normalizeFutures({ series: [] });
    expect(fut).not.toBeNull();
    expect(fut!.regime).toBe("neutral");
    expect(fut!.change_pts).toBeNull();
  });

  test("itm_pe_flow absent stays null and derives a missing share", () => {
    expect(normalizeReport(snakeReport).itm_pe_flow).toBeNull();

    const flow = normalizeItmPeFlow({
      series: [{ t: "10:05", itm_pe_vol: 25000, total_pe_vol: 100000, spot: 25980 }],
      top: [{ strike: 26100, volume: 50000, oi: 210000 }],
    });
    expect(flow).not.toBeNull();
    expect(flow!.series[0].share_pct).toBeCloseTo(25, 6);
    expect(flow!.series[0].spot).toBe(25980);
    expect(flow!.top).toEqual([{ strike: 26100, volume: 50000, oi: 210000 }]);
    expect(flow!.as_of).toBeNull();
  });
});

describe("normalizeSensex (snake_case backend -> camelCase card)", () => {
  const snakeSensex = {
    symbol: "SENSEX",
    spot: 74268.85,
    expiry: "2026-10-15",
    pcr_oi: 1.78,
    pcr_vol: 0.92,
    max_pain: 74200,
    walls: {
      calls: [{ strike: 74500, oi: 1000 }],
      puts: [{ strike: 74000, oi: 1200 }],
    },
    ohlc: { open: 72965.8, high: 74330.29, low: 72896.38, close: 74268.85 },
    fetched_at: "2026-10-15T10:00:00+05:30",
  };

  test("maps snake_case PCR, max pain and fetched_at", () => {
    const s = normalizeSensex(snakeSensex);
    expect(s.symbol).toBe("SENSEX");
    expect(s.spot).toBe(74268.85);
    expect(s.expiry).toBe("2026-10-15");
    expect(s.pcrOi).toBe(1.78);
    expect(s.pcrVol).toBe(0.92);
    expect(s.maxPain).toBe(74200);
    expect(s.fetchedAt).toBe("2026-10-15T10:00:00+05:30");
  });

  test("keeps walls and the nested ohlc intact", () => {
    const s = normalizeSensex(snakeSensex);
    expect(s.walls.calls).toEqual([{ strike: 74500, oi: 1000 }]);
    expect(s.walls.puts).toEqual([{ strike: 74000, oi: 1200 }]);
    expect(s.ohlc).toEqual({
      open: 72965.8,
      high: 74330.29,
      low: 72896.38,
      close: 74268.85,
    });
  });

  test("accepts camelCase keys too", () => {
    const s = normalizeSensex({
      ...snakeSensex,
      pcrOi: 1.5,
      pcrVol: 0.5,
      maxPain: 74000,
      fetchedAt: "camel",
    });
    expect(s.pcrOi).toBe(1.5);
    expect(s.pcrVol).toBe(0.5);
    expect(s.maxPain).toBe(74000);
    expect(s.fetchedAt).toBe("camel");
  });

  test("sparse payload degrades to safe defaults", () => {
    const s = normalizeSensex({});
    expect(s.symbol).toBe("SENSEX");
    expect(s.spot).toBe(0);
    expect(s.expiry).toBe("");
    expect(s.pcrOi).toBe(0);
    expect(s.walls).toEqual({ calls: [], puts: [] });
    expect(s.ohlc).toEqual({ open: 0, high: 0, low: 0, close: 0 });
  });
});

describe("normalizeTapeRow (sparse payloads -> safe defaults)", () => {
  test("maps full camelCase row", () => {
    const row = normalizeTapeRow({
      t: "09:16",
      spot: 25760,
      ce_oi: 86249460,
      pe_oi: 85732480,
      call_doi: 1000000,
      put_doi: 500000,
      net: 500000,
      net_pct: 0.5,
      call_tick: 100,
      put_tick: 50,
      pcr_vol: 0.96,
      pcr_oi: 1.15,
      pcr_doi: 0.08,
      spot_flip: -8,
      max_pain: 25700,
      flip: 25762,
      walls: { call: 25900, put: 25600 },
    });
    expect(row.t).toBe("09:16");
    expect(row.spot).toBe(25760);
    // Generic underlyings compute their 5m/15m flow windows from these.
    expect(row.ce_oi).toBe(86249460);
    expect(row.pe_oi).toBe(85732480);
    expect(row.call_doi).toBe(1000000);
    expect(row.spot_flip).toBe(-8);
    expect(row.walls).toEqual({ call: 25900, put: 25600 });
  });

  test("keeps ce_oi/pe_oi absent on tapes recorded before they existed", () => {
    const row = normalizeTapeRow({ t: "09:16", spot: 25760 });
    expect(row.ce_oi).toBeUndefined();
    expect(row.pe_oi).toBeUndefined();
  });

  test("carries the per-minute degraded GEX flag", () => {
    expect(normalizeTapeRow({ t: "09:16", gex_degraded: true }).gex_degraded).toBe(true);
    expect(normalizeTapeRow({ t: "09:16", gex_degraded: false }).gex_degraded).toBeUndefined();
    expect(normalizeTapeRow({ t: "09:16" }).gex_degraded).toBeUndefined();
  });

  test("accepts time/ticks aliases, defaults numbers to 0, spot_flip null-safe", () => {
    const row = normalizeTapeRow({ time: "09:19", ticks: 42 } as never);
    expect(row.t).toBe("09:19");
    expect(row.call_tick).toBe(42);
    expect(row.put_tick).toBe(42);
    expect(row.spot).toBe(0);
    expect(row.net).toBe(0);
    expect(row.spot_flip).toBeNull();
    expect(row.walls).toEqual({ call: 0, put: 0 });
  });

  test("tolerates empty input", () => {
    const row = normalizeTapeRow({});
    expect(row.t).toBe("");
    expect(row.spot_flip).toBeNull();
    expect(row.max_pain).toBe(0);
  });
});

describe("normalizeTapeRow chain (per-strike snapshots)", () => {
  test("keeps a valid chain with null legs intact", () => {
    const row = normalizeTapeRow({
      t: "09:16",
      chain: {
        "25700": [120.5, 100.2, 2000, 2500, 150, 130],
        "25800": [null, 95.0, null, 3000, null, 200],
      },
    });
    expect(row.chain?.["25700"]).toEqual([120.5, 100.2, 2000, 2500, 150, 130]);
    expect(row.chain?.["25800"]).toEqual([null, 95.0, null, 3000, null, 200]);
  });

  test("non-finite slots become null, short rows pad to 6", () => {
    const row = normalizeTapeRow({
      t: "09:16",
      chain: {
        "25700": [120.5, "bad", Infinity, 2500, NaN, 130],
        "26000": [10, 12],
      },
    });
    expect(row.chain?.["25700"]).toEqual([120.5, null, null, 2500, null, 130]);
    expect(row.chain?.["26000"]).toEqual([10, 12, null, null, null, null]);
  });

  test("drops malformed entries but keeps the valid ones", () => {
    const row = normalizeTapeRow({
      t: "09:16",
      chain: {
        "25700": [120.5, 100.2, 2000, 2500, 150, 130],
        junk: [1, 2, 3, 4, 5, 6],
        "-50": [1, 2, 3, 4, 5, 6],
        "0": [1, 2, 3, 4, 5, 6],
        "25800": "not-an-array",
        "25900": [],
        "26000": null,
      },
    });
    expect(Object.keys(row.chain ?? {}).sort()).toEqual(["25700"]);
  });

  test("row without a chain stays undefined", () => {
    expect(normalizeTapeRow({ t: "09:16" }).chain).toBeUndefined();
    expect(normalizeTapeRow({ t: "09:16", chain: null }).chain).toBeUndefined();
    expect(normalizeTapeRow({ t: "09:16", chain: {} }).chain).toBeUndefined();
    expect(normalizeTapeRow({ t: "09:16", chain: [] }).chain).toBeUndefined();
    expect(
      normalizeTapeRow({ t: "09:16", chain: { junk: [1, 2, 3, 4, 5, 6] } }).chain,
    ).toBeUndefined();
  });
});

describe("fetchNiftyTape (top-level summary + sparse rows)", () => {
  test("parses summary scalars and array walls, rows stay null-safe", async () => {
    vi.mocked(fetchWithAuth).mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        pcr_oi: 0.62,
        max_pain: 22400,
        flip: 22350,
        walls: {
          calls: [
            { strike: 22500, oi: 5000 },
            { strike: 22400, oi: 4000 },
          ],
          puts: [
            { strike: 22200, oi: 6000 },
            { strike: 22300, oi: 4500 },
          ],
        },
        rows: [
          { time: "09:19", call_doi: 12000, put_doi: 18500, net: 6500, net_pct: 1.8, ticks: 42, pcr_oi: 0.62 },
        ],
      }),
    } as unknown as Response);
    const tape = await fetchNiftyTape();
    expect(tape.interval_sec).toBe(60);
    expect(tape.pcr_oi).toBe(0.62);
    expect(tape.max_pain).toBe(22400);
    expect(tape.flip).toBe(22350);
    expect(tape.walls).toEqual({ call: 22500, put: 22200 });
    expect(tape.rows).toHaveLength(1);
    expect(tape.rows[0].t).toBe("09:19");
    expect(tape.rows[0].call_tick).toBe(42);
    expect(tape.rows[0].spot).toBe(0);
    expect(tape.rows[0].spot_flip).toBeNull();
    expect(vi.mocked(fetchWithAuth)).toHaveBeenCalledWith(
      expect.stringContaining("/api/reports/nifty/tape"),
      { signal: undefined },
    );
  });

  test("date param is encoded into the query string", async () => {
    vi.mocked(fetchWithAuth).mockResolvedValueOnce({
      ok: true,
      json: async () => ({ date: "2026-10-10", rows: [] }),
    } as unknown as Response);
    const tape = await fetchNiftyTape("2026-10-10");
    expect(tape.date).toBe("2026-10-10");
    expect(tape.rows).toEqual([]);
    expect(vi.mocked(fetchWithAuth)).toHaveBeenCalledWith(
      expect.stringContaining("date=2026-10-10"),
      { signal: undefined },
    );
  });

  test("200-empty absence envelope resolves quiet (no throw, available false)", async () => {
    vi.mocked(fetchWithAuth).mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        date: "2026-12-12",
        interval_sec: 60,
        baseline_t: null,
        rows: [],
        available: false,
        is_trading_day: false,
        message: "no Nifty tape for 2026-12-12",
      }),
    } as unknown as Response);
    const tape = await fetchNiftyTape("2026-12-12");
    expect(tape.date).toBe("2026-12-12");
    expect(tape.rows).toEqual([]);
    expect(tape.available).toBe(false);
    expect(tape.is_trading_day).toBe(false);
    expect(tape.baseline_t).toBeUndefined();
  });

  test("baseline_t passes through so the header can label ΔOI honestly", async () => {
    vi.mocked(fetchWithAuth).mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        date: "2026-10-13",
        baseline_t: "2026-10-13T12:04:00+05:30",
        rows: [{ t: "2026-10-13T12:04:00+05:30" }],
      }),
    } as unknown as Response);
    const tape = await fetchNiftyTape();
    expect(tape.baseline_t).toBe("2026-10-13T12:04:00+05:30");
    expect(tape.rows[0].t).toBe("2026-10-13T12:04:00+05:30");
  });

  test("missing baseline_t stays undefined (old payloads fall back to first row)", async () => {
    vi.mocked(fetchWithAuth).mockResolvedValueOnce({
      ok: true,
      json: async () => ({ date: "2026-10-13", rows: [] }),
    } as unknown as Response);
    const tape = await fetchNiftyTape();
    expect(tape.baseline_t).toBeUndefined();
  });

  test("non-ok response throws with backend detail", async () => {
    vi.mocked(fetchWithAuth).mockResolvedValueOnce({
      ok: false,
      json: async () => ({ detail: "Tape unavailable" }),
    } as unknown as Response);
    await expect(fetchNiftyTape()).rejects.toThrow("Tape unavailable");
  });

  test("structured holiday detail renders a readable message", async () => {
    vi.mocked(fetchWithAuth).mockResolvedValueOnce({
      ok: false,
      json: async () => ({
        detail: {
          is_trading_day: false,
          date: "2026-10-20",
          message: "no Nifty snapshot for 2026-10-20",
        },
      }),
    } as unknown as Response);
    await expect(fetchNiftyTape()).rejects.toThrow(
      "2026-10-20 was not a trading day — no snapshot recorded.",
    );
  });

  test("validation-array detail is flattened", async () => {
    vi.mocked(fetchWithAuth).mockResolvedValueOnce({
      ok: false,
      json: async () => ({
        detail: [{ msg: "bad date" }, { msg: "want YYYY-MM-DD" }],
      }),
    } as unknown as Response);
    await expect(fetchNiftyTape()).rejects.toThrow("bad date; want YYYY-MM-DD");
  });
});

describe("normalizeTapeRow walls", () => {
  test("reduces strike arrays to top-OI strikes", async () => {
    const { normalizeTapeRow } = await import("./reportNifty");
    const row = normalizeTapeRow({
      t: "10:00",
      walls: {
        calls: [
          { strike: 22600, oi: 100 },
          { strike: 22500, oi: 500 },
        ],
        puts: [{ strike: 22400, oi: 300 }],
      },
    });
    expect(row.walls).toEqual({ call: 22500, put: 22400 });
  });

  test("empty arrays give zeros, scalars pass through", async () => {
    const { normalizeTapeRow } = await import("./reportNifty");
    expect(
      normalizeTapeRow({ t: "x", walls: { calls: [], puts: [] } }).walls,
    ).toEqual({ call: 0, put: 0 });
    expect(
      normalizeTapeRow({ t: "x", walls: { call: 22600, put: 22400 } }).walls,
    ).toEqual({ call: 22600, put: 22400 });
  });
});

describe("normalizeBurst (snake_case backend -> camelCase panel)", () => {
  test("maps attached news, tolerating snake_case and dropping bad rows", () => {
    const burst = normalizeBurst({
      id: "b1",
      side: "call",
      t: "2026-10-13T14:20:00+05:30",
      news: [
        { heading: "FM Sitharaman open to LTCG tax rethink", link: "u1", source: "upstox", minutesAway: -1 },
        { headline: "snake variant", url: "u2", minutes_away: 5 },
        { source: "no heading here" },
        "junk",
      ],
    });
    expect(burst.news).toHaveLength(2);
    expect(burst.news?.[0].heading).toBe("FM Sitharaman open to LTCG tax rethink");
    expect(burst.news?.[0].minutesAway).toBe(-1);
    expect(burst.news?.[1].heading).toBe("snake variant");
    expect(burst.news?.[1].link).toBe("u2");
    expect(burst.news?.[1].minutesAway).toBe(5);
  });

  test("maps a per-strike burst's type, strike and leg", () => {
    const b = normalizeBurst({
      id: "s1", side: "call", t: "14:33", type: "strike", strike: 22750, leg: "CE",
    });
    expect(b.type).toBe("strike");
    expect(b.strike).toBe(22750);
    expect(b.leg).toBe("CE");
  });

  test("synthesises a stable id for a wall event with no backend id", () => {
    const raw = {
      side: "call",
      t: "2026-11-03T11:54:00+05:30",
      type: "wall_test",
      strike: 23700,
      target: null,
      label: "CALL WALL 23,700 TESTED",
      detail: "spot pressed the wall",
    };
    const a = normalizeBurst(raw);
    const b = normalizeBurst(raw);
    expect(a.id).toBeTruthy();
    expect(a.id).toBe(b.id);
    // Deterministic across REST/WS, and distinct per event type/target.
    expect(normalizeBurst({ ...raw, type: "rejection", target: 23650 }).id).not.toBe(a.id);
    expect(a.type).toBe("wall_test");
    expect(a.label).toBe("CALL WALL 23,700 TESTED");
    expect(a.detail).toBe("spot pressed the wall");
    // Absent targets are omitted, not coerced to 0 — the alert renderer treats
    // a missing target as "no level".
    expect(a.target).toBeUndefined();
  });

  test("keeps a supplied id and passes data_stale through", () => {
    const b = normalizeBurst({
      id: "server-id",
      side: "call",
      t: "12:00",
      type: "data_stale",
      label: "TAPE STALE",
      detail: "no rows for 3m",
    });
    expect(b.id).toBe("server-id");
    expect(b.type).toBe("data_stale");
    expect(b.label).toBe("TAPE STALE");
  });

  test("missing or malformed news yields an empty list, never null", () => {
    expect(normalizeBurst({ side: "call" }).news).toEqual([]);
    expect(normalizeBurst({ side: "call", news: "nope" }).news).toEqual([]);
    expect(normalizeBurst({ side: "call", news: [null, 1] }).news).toEqual([]);
  });

  test("carries the fuel, structure and suppression fields through", () => {
    const b = normalizeBurst({
      id: "b2", side: "put", t: "11:44", delta: -94900,
      premChg: 6.85,
      fuel_state: "writers_covering",
      structure: { level: 22697, direction: "down", kind: "pivot", close: 22687.95 },
      invalidation: 22697,
      plan_suppressed: true,
    });
    expect(b.premChg).toBe(6.85);
    expect(b.fuel_state).toBe("writers_covering");
    expect(b.structure?.level).toBe(22697);
    expect(b.structure?.direction).toBe("down");
    expect(b.structure?.kind).toBe("pivot");
    expect(b.invalidation).toBe(22697);
    expect(b.plan_suppressed).toBe(true);
  });

  test("an unknown fuel state and a broken structure are dropped, not faked", () => {
    const b = normalizeBurst({
      id: "b3", side: "call", t: "11:13",
      fuel_state: "something_new",
      structure: { level: 0, direction: "down" },
    });
    expect(b.fuel_state).toBeUndefined();
    expect(b.structure).toBeNull();
    expect(b.plan_suppressed).toBeUndefined();
  });

  test("maps full camelCase burst with nested signal", () => {
    const burst = normalizeBurst({
      id: "b1",
      side: "call",
      t: "10:04",
      delta: 120000,
      baseline: 4000,
      score: 3.2,
      severity: "alert",
      cumDoi: 900000,
      spot: 25760,
      tickVol: 88,
      signal: {
        leg: "CE",
        strike: 25800,
        entry: 120.5,
        sl: 100,
        target: 160,
        qty: 75,
        lots: 1,
        basis: "3x delta spike",
      },
    });
    expect(burst.id).toBe("b1");
    expect(burst.side).toBe("call");
    expect(burst.t).toBe("10:04");
    expect(burst.delta).toBe(120000);
    expect(burst.baseline).toBe(4000);
    expect(burst.score).toBe(3.2);
    expect(burst.severity).toBe("alert");
    expect(burst.cumDoi).toBe(900000);
    expect(burst.tickVol).toBe(88);
    expect(burst.signal).toEqual({
      leg: "CE",
      strike: 25800,
      entry: 120.5,
      sl: 100,
      target: 160,
      qty: 75,
      lots: 1,
      basis: "3x delta spike",
    });
  });

  test("maps snake_case burst and prefixed signal fields", () => {
    const burst = normalizeBurst({
      side: "put",
      time: "10:07",
      cum_doi: 500000,
      tick_vol: 64,
      severity: "critical",
      delta: "90000",
      signal: {
        signal_leg: "PE",
        signal_strike: 25600,
        signal_entry: 95,
        signal_sl: 80,
        signal_target: 130,
        signal_qty: 75,
        signal_lots: 1,
        signal_basis: "oi unwind",
      },
    });
    expect(burst.side).toBe("put");
    expect(burst.t).toBe("10:07");
    expect(burst.cumDoi).toBe(500000);
    expect(burst.tickVol).toBe(64);
    expect(burst.delta).toBe(90000);
    expect(burst.signal).toEqual({
      leg: "PE",
      strike: 25600,
      entry: 95,
      sl: 80,
      target: 130,
      qty: 75,
      lots: 1,
      basis: "oi unwind",
    });
  });

  test("coerces unknown side to call and unknown severity to watch", () => {
    const burst = normalizeBurst({ side: "sideways", severity: "meh" });
    expect(burst.side).toBe("call");
    expect(burst.severity).toBe("watch");
    // No backend id: a deterministic one is synthesised so repeated events do
    // not collapse into a single row.
    expect(burst.id).toBe("burst::call::");
    expect(burst.t).toBe("");
    expect(burst.delta).toBe(0);
    expect(burst.signal).toBeNull();
  });

  test("signal is null when the block is missing", () => {
    expect(normalizeBurst({ side: "call" }).signal).toBeNull();
    expect(normalizeBurst({ signal: null } as never).signal).toBeNull();
  });

  test("signal is null when incomplete (strike present, entry absent)", () => {
    const burst = normalizeBurst({
      signal: { leg: "CE", strike: 25800 },
    });
    expect(burst.signal).toBeNull();
  });

  test("signal is null when strike is absent", () => {
    const burst = normalizeBurst({
      signal: { leg: "PE", entry: 95 },
    });
    expect(burst.signal).toBeNull();
  });

  // 2026-11-27 verifier defect 1/4: the backend emits wall relocations with
  // `from`/`to`/`strike` (no `wall`) and coils with `range_pct`/`dist_pct`.
  // Dropping these fields made the live wall headline read "? → 25,500".
  test("carries wall relocation from/to and coil geometry, without inventing a wall", () => {
    const wall = normalizeBurst({
      id: "w1", type: "wall", side: "put", t: "11:20",
      from: 25_400, to: 25_500, strike: 25_500,
      flip: false, migration_strikes: 2,
    });
    expect(wall.from).toBe(25_400);
    expect(wall.to).toBe(25_500);
    expect(wall.flip).toBe(false);
    expect(wall.migration_strikes).toBe(2);
    expect(wall.wall).toBeUndefined(); // backend sends no `wall` on a relocation

    const coil = normalizeBurst({
      id: "c1", type: "coil", side: "call", t: "11:22",
      range_pct: 0.12, dist_pct: 0.03,
    });
    expect(coil.range_pct).toBe(0.12);
    expect(coil.dist_pct).toBe(0.03);
    expect(normalizeBurst({ id: "c2", type: "coil" }).range_pct).toBeUndefined();
  });
});

describe("fetchNiftyBursts (additive feed, never throws)", () => {
  test("returns the parsed list on 200", async () => {
    vi.mocked(fetchWithAuth).mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        bursts: [
          {
            id: "b1",
            side: "call",
            t: "10:04",
            severity: "alert",
            cum_doi: 900000,
            tick_vol: 88,
            signal: { leg: "CE", strike: 25800, entry: 120.5 },
          },
        ],
      }),
    } as unknown as Response);
    const bursts = await fetchNiftyBursts();
    expect(bursts).toHaveLength(1);
    expect(bursts[0].id).toBe("b1");
    expect(bursts[0].side).toBe("call");
    expect(bursts[0].severity).toBe("alert");
    expect(bursts[0].cumDoi).toBe(900000);
    expect(bursts[0].tickVol).toBe(88);
    expect(bursts[0].signal!.strike).toBe(25800);
    expect(vi.mocked(fetchWithAuth)).toHaveBeenCalledWith(
      expect.stringContaining("/api/reports/nifty/bursts"),
      { signal: undefined },
    );
  });

  test("returns [] on 500", async () => {
    vi.mocked(fetchWithAuth).mockResolvedValueOnce({
      ok: false,
      json: async () => ({ detail: "boom" }),
    } as unknown as Response);
    await expect(fetchNiftyBursts()).resolves.toEqual([]);
  });

  test("returns [] on malformed JSON", async () => {
    vi.mocked(fetchWithAuth).mockResolvedValueOnce({
      ok: true,
      json: async () => {
        throw new Error("bad json");
      },
    } as unknown as Response);
    await expect(fetchNiftyBursts()).resolves.toEqual([]);
  });

  test("returns [] when the response body has no bursts array", async () => {
    vi.mocked(fetchWithAuth).mockResolvedValueOnce({
      ok: true,
      json: async () => ({ nope: true }),
    } as unknown as Response);
    await expect(fetchNiftyBursts()).resolves.toEqual([]);
  });

  test("appends ?date= when a date is passed", async () => {
    vi.mocked(fetchWithAuth).mockResolvedValueOnce({
      ok: true,
      json: async () => ({ bursts: [] }),
    } as unknown as Response);
    await fetchNiftyBursts("2026-10-10");
    expect(vi.mocked(fetchWithAuth)).toHaveBeenCalledWith(
      expect.stringContaining("date=2026-10-10"),
      { signal: undefined },
    );
  });

  test("returns [] on network/abort failure", async () => {
    vi.mocked(fetchWithAuth).mockRejectedValueOnce(new Error("aborted"));
    await expect(fetchNiftyBursts()).resolves.toEqual([]);
  });
});

describe("fetchNiftyArmingHistory (recorded EOD arming, never throws)", () => {
  test("requests date+limit and normalizes the event list", async () => {
    vi.mocked(fetchWithAuth).mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        date: "2026-11-18",
        count: 1,
        events: [
          {
            id: "arm:2026-11-18:11:30",
            date: "2026-11-18",
            t: "2026-11-18T11:30:00+05:30",
            score: 8,
            max: 11,
            reasons: ["pressure up", "puts sold"],
            spot: 24512.4,
            phase: "historical",
          },
        ],
      }),
    } as unknown as Response);

    const history = await fetchNiftyArmingHistory("2026-11-18");

    expect(history.count).toBe(1);
    expect(history.events).toHaveLength(1);
    expect(history.events[0]).toEqual({
      id: "arm:2026-11-18:11:30",
      date: "2026-11-18",
      t: "2026-11-18T11:30:00+05:30",
      score: 8,
      max: 11,
      reasons: ["pressure up", "puts sold"],
      spot: 24512.4,
      phase: "historical",
    });
    expect(vi.mocked(fetchWithAuth)).toHaveBeenCalledWith(
      expect.stringMatching(
        /\/api\/reports\/nifty\/arming\?date=2026-11-18&limit=200$/,
      ),
    );
  });

  test("honours an explicit limit and abort signal", async () => {
    vi.mocked(fetchWithAuth).mockResolvedValueOnce({
      ok: true,
      json: async () => ({ date: "2026-11-18", count: 0, events: [] }),
    } as unknown as Response);
    const controller = new AbortController();

    await fetchNiftyArmingHistory("2026-11-18", 25, controller.signal);

    expect(vi.mocked(fetchWithAuth)).toHaveBeenCalledWith(
      expect.stringContaining("limit=25"),
      { signal: controller.signal },
    );
  });

  test("returns an empty history on a failed response", async () => {
    vi.mocked(fetchWithAuth).mockResolvedValueOnce({
      ok: false,
      status: 500,
      json: async () => ({ detail: "boom" }),
    } as unknown as Response);

    await expect(fetchNiftyArmingHistory("2026-11-18")).resolves.toEqual({
      date: "2026-11-18",
      count: 0,
      events: [],
    });
  });

  test("returns an empty history on malformed JSON / network failure", async () => {
    vi.mocked(fetchWithAuth).mockResolvedValueOnce({
      ok: true,
      json: async () => {
        throw new Error("bad json");
      },
    } as unknown as Response);
    await expect(fetchNiftyArmingHistory("2026-11-18")).resolves.toEqual({
      date: "2026-11-18",
      count: 0,
      events: [],
    });

    vi.mocked(fetchWithAuth).mockRejectedValueOnce(new Error("offline"));
    await expect(fetchNiftyArmingHistory("2026-11-18")).resolves.toEqual({
      date: "2026-11-18",
      count: 0,
      events: [],
    });
  });

  test("drops events without a timestamp", async () => {
    vi.mocked(fetchWithAuth).mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        date: "2026-11-18",
        count: 2,
        events: [
          { id: "ok", date: "2026-11-18", t: "2026-11-18T11:30:00+05:30", score: 6, max: 11, reasons: ["a"] },
          { id: "bad", date: "2026-11-18", t: "", score: 4, max: 11, reasons: [] },
        ],
      }),
    } as unknown as Response);

    const history = await fetchNiftyArmingHistory("2026-11-18");
    expect(history.events.map((event) => event.id)).toEqual(["ok"]);
  });

  test("forwards side: down/up pass through, missing or garbage side is dropped", async () => {
    vi.mocked(fetchWithAuth).mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        date: "2026-11-18",
        count: 4,
        events: [
          { id: "arm:down", date: "2026-11-18", t: "2026-11-18T10:00:00+05:30", score: 8, max: 11, reasons: ["puts bought"], spot: 24480, phase: "live", side: "down" },
          { id: "arm:up", date: "2026-11-18", t: "2026-11-18T10:05:00+05:30", score: 7, max: 11, reasons: ["puts sold"], spot: 24490, phase: "live", side: "up" },
          { id: "arm:legacy", date: "2026-11-18", t: "2026-11-18T10:10:00+05:30", score: 6, max: 11, reasons: ["puts sold"], spot: 24500, phase: "historical" },
          { id: "arm:garbage", date: "2026-11-18", t: "2026-11-18T10:15:00+05:30", score: 6, max: 11, reasons: [], spot: 24510, phase: "live", side: "sideways" },
        ],
      }),
    } as unknown as Response);

    const history = await fetchNiftyArmingHistory("2026-11-18");

    expect(history.events.map((event) => event.side)).toEqual(["down", "up", undefined, undefined]);
  });

  test("forwards ignition: boolean true/false pass through, missing or garbage is dropped", async () => {
    vi.mocked(fetchWithAuth).mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        date: "2026-11-18",
        count: 5,
        events: [
          { id: "arm:ignited", date: "2026-11-18", t: "2026-11-18T10:00:00+05:30", score: 8, max: 11, reasons: ["puts bought"], spot: 24480, phase: "live", ignition: true },
          { id: "arm:plain", date: "2026-11-18", t: "2026-11-18T10:05:00+05:30", score: 7, max: 11, reasons: ["puts sold"], spot: 24490, phase: "live", ignition: false },
          { id: "arm:legacy", date: "2026-11-18", t: "2026-11-18T10:10:00+05:30", score: 6, max: 11, reasons: ["puts sold"], spot: 24500, phase: "historical" },
          { id: "arm:garbage-str", date: "2026-11-18", t: "2026-11-18T10:15:00+05:30", score: 6, max: 11, reasons: [], spot: 24510, phase: "live", ignition: "yes" },
          { id: "arm:garbage-num", date: "2026-11-18", t: "2026-11-18T10:20:00+05:30", score: 6, max: 11, reasons: [], spot: 24520, phase: "live", ignition: 1 },
        ],
      }),
    } as unknown as Response);

    const history = await fetchNiftyArmingHistory("2026-11-18");

    expect(history.events.map((event) => event.ignition)).toEqual([
      true,
      false,
      undefined,
      undefined,
      undefined,
    ]);
  });
});

describe("fetchNiftyBlasts (unified spot/OI/volume feed, never throws)", () => {
  const okResponse = (payload: unknown) =>
    ({ ok: true, json: async () => payload }) as unknown as Response;
  const errorResponse = (status = 500, payload: unknown = { detail: "boom" }) =>
    ({ ok: false, status, json: async () => payload }) as unknown as Response;

  test("sends lookback_min, limit and an optional date", async () => {
    vi.mocked(fetchWithAuth).mockClear();
    vi.mocked(fetchWithAuth).mockResolvedValueOnce(okResponse({ blasts: [] }));
    await fetchNiftyBlasts(1440, 200, undefined, "2026-12-03");
    const url = String(vi.mocked(fetchWithAuth).mock.calls[0][0]);
    expect(url).toContain("/api/reports/nifty/blasts");
    expect(url).toContain("lookback_min=1440");
    expect(url).toContain("limit=200");
    expect(url).toContain("date=2026-12-03");
  });

  test("existing positional calls still work without a date", async () => {
    vi.mocked(fetchWithAuth).mockClear();
    vi.mocked(fetchWithAuth).mockResolvedValueOnce(okResponse({ blasts: [] }));
    await fetchNiftyBlasts(5, 40);
    const url = String(vi.mocked(fetchWithAuth).mock.calls[0][0]);
    expect(url).toContain("lookback_min=5");
    expect(url).toContain("limit=40");
    expect(url).not.toContain("date=");
  });

  test("passes the abort signal through", async () => {
    vi.mocked(fetchWithAuth).mockResolvedValueOnce(okResponse({ blasts: [] }));
    const controller = new AbortController();
    await fetchNiftyBlasts(5, 40, controller.signal);
    expect(vi.mocked(fetchWithAuth)).toHaveBeenCalledWith(
      expect.stringContaining("/api/reports/nifty/blasts"),
      { signal: controller.signal },
    );
  });

  test("parses the blasts list on 200", async () => {
    vi.mocked(fetchWithAuth).mockResolvedValueOnce(
      okResponse({
        blasts: [
          {
            kind: "oi",
            t: "2026-12-03T10:15:00+05:30",
            side: "CE",
            delta: 5,
            label: "CE OI +5M / 10s",
            detail: "build",
            severity: "alert",
            bias: "bull",
          },
        ],
      }),
    );
    const blasts = await fetchNiftyBlasts(1440, 200, undefined, "2026-12-03");
    expect(blasts).toHaveLength(1);
    expect(blasts[0].kind).toBe("oi");
    expect(blasts[0].side).toBe("CE");
  });

  test("returns [] on a failed response", async () => {
    vi.mocked(fetchWithAuth).mockResolvedValueOnce(errorResponse());
    await expect(fetchNiftyBlasts(1440, 200, undefined, "2026-12-03")).resolves.toEqual([]);
  });

  test("returns [] on malformed JSON and on a missing blasts array", async () => {
    vi.mocked(fetchWithAuth).mockResolvedValueOnce({
      ok: true,
      json: async () => {
        throw new Error("bad json");
      },
    } as unknown as Response);
    await expect(fetchNiftyBlasts()).resolves.toEqual([]);

    vi.mocked(fetchWithAuth).mockResolvedValueOnce(okResponse({ nope: true }));
    await expect(fetchNiftyBlasts()).resolves.toEqual([]);
  });

  test("returns [] on network/abort failure", async () => {
    vi.mocked(fetchWithAuth).mockRejectedValueOnce(new Error("aborted"));
    await expect(fetchNiftyBlasts()).resolves.toEqual([]);
  });
});

describe("normalizeReport intraday + emas (1-minute chart overlays)", () => {
  test("maps intraday candles and ema series", () => {
    const rep = normalizeReport({
      ...snakeReport,
      intraday: [
        { time: "2026-10-12T09:15:00", open: 25600, high: 25650, low: 25580, close: 25620 },
        { time: "2026-10-12T09:16:00", open: 25620, high: 25680, low: 25600, close: 25750.5 },
      ],
      emas: [
        { period: 9, data: [null, 25685.25] },
        { period: 20, data: [null, 25690.5] },
      ],
    });
    expect(rep.intraday).toHaveLength(2);
    expect(rep.intraday![0]).toEqual({
      time: "2026-10-12T09:15:00",
      open: 25600,
      high: 25650,
      low: 25580,
      close: 25620,
    });
    expect(rep.emas).toEqual([
      { period: 9, data: [null, 25685.25] },
      { period: 20, data: [null, 25690.5] },
    ]);
  });

  test("non-finite ema points become null, non-array stays undefined", () => {
    const rep = normalizeReport({
      ...snakeReport,
      intraday: [{ time: "t", open: 1, high: 2, low: 0, close: 1.5 }],
      emas: [{ period: 9, data: [null, "bad", Infinity, 100] }],
    });
    expect(rep.emas![0].data).toEqual([null, null, null, 100]);
    const bare = normalizeReport(snakeReport);
    expect(bare.intraday).toBeUndefined();
    expect(bare.emas).toBeUndefined();
  });

  test("strength block carries ema9 null-safe", () => {
    const rep = normalizeReport({
      ...snakeReport,
      strength: { verdict: "strong", score: 72.5, ema9: 25680.25, ema20: 25700, ema50: 25600, rsi: 61.3 },
    });
    expect(rep.strength!.ema9).toBe(25680.25);
    const partial = normalizeReport({
      ...snakeReport,
      strength: { verdict: "weak", ema9: "bad" },
    });
    expect(partial.strength!.ema9).toBeNull();
    expect(partial.strength!.ema20).toBeNull();
  });
});

describe("normalizeReport pivots (classic levels, null-safe)", () => {
  test("maps a full block, prev included", () => {
    const rep = normalizeReport({
      ...snakeReport,
      pivots: {
        type: "classic",
        pp: 22897.4, r1: 23157, r2: 23316.2, r3: 23500,
        s1: 22738, s2: 22478, s3: 22000,
        prev: { date: "2026-10-09", high: 23200, low: 22650.5, close: 23100 },
      },
    });
    expect(rep.pivots).toEqual({
      type: "classic",
      pp: 22897.4, r1: 23157, r2: 23316.2, r3: 23500,
      s1: 22738, s2: 22478, s3: 22000,
      prev: { date: "2026-10-09", high: 23200, low: 22650.5, close: 23100 },
    });
  });

  test("explicit null and absent both stay null (chart draws nothing)", () => {
    expect(normalizeReport({ ...snakeReport, pivots: null }).pivots).toBeNull();
    expect(normalizeReport(snakeReport).pivots).toBeNull();
  });

  test("partial payload keeps the levels it carries, missing ones null", () => {
    const rep = normalizeReport({
      ...snakeReport,
      pivots: { pp: 22897, s1: 22738 },
    });
    expect(rep.pivots).toEqual({
      type: "classic",
      pp: 22897, r1: null, r2: null, r3: null,
      s1: 22738, s2: null, s3: null,
      prev: null,
    });
  });

  test("non-finite and junk numeric fields become null", () => {
    const rep = normalizeReport({
      ...snakeReport,
      pivots: {
        pp: "22,000", // comma-grouped junk
        r1: Infinity,
        r2: NaN,
        r3: "bad",
        s1: null,
        s2: "",
        type: "weird",
      },
    });
    expect(rep.pivots?.pp).toBeNull();
    expect(rep.pivots?.r1).toBeNull();
    expect(rep.pivots?.r2).toBeNull();
    expect(rep.pivots?.r3).toBeNull();
    expect(rep.pivots?.s1).toBeNull();
    expect(rep.pivots?.s2).toBeNull();
    expect(rep.pivots?.type).toBe("weird"); // string passes through verbatim
  });

  test("prev is null-safe: junk date becomes null, junk prev block nulls out", () => {
    const rep = normalizeReport({
      ...snakeReport,
      pivots: {
        pp: 22897,
        prev: { date: 20261009, high: 23200, low: "bad", close: null },
      },
    });
    expect(rep.pivots?.prev).toEqual({ date: null, high: 23200, low: null, close: null });
    const prevless = normalizeReport({
      ...snakeReport,
      pivots: { pp: 22897, prev: "yesterday" },
    });
    expect(prevless.pivots?.prev).toBeNull();
  });

  test("non-object payloads (string, scalar) null out like absent", () => {
    expect(normalizeReport({ ...snakeReport, pivots: "none" }).pivots).toBeNull();
    expect(normalizeReport({ ...snakeReport, pivots: 42 }).pivots).toBeNull();
    expect(normalizeReport({ ...snakeReport, pivots: [] }).pivots).not.toBeNull();
  });
});

describe("fetchNiftyReplay (recorded EOD minute frames)", () => {
  test("normalizes every frame's report and sensex (null-safe)", async () => {
    vi.mocked(fetchWithAuth).mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        date: "2026-10-10",
        count: 2,
        interval_sec: 60,
        snapshots: [
          {
            t: "2026-10-10T09:15:00+05:30",
            fetched_at: "2026-10-10T09:15:12+05:30",
            report: {
              ...snakeReport,
              mode: "eod",
              spot: 25100,
              pcr_oi: 1.05,
              max_pain: 25200,
            },
            sensex: {
              symbol: "SENSEX",
              spot: 82000,
              pcr_oi: 1.4,
              pcr_vol: 0.9,
              max_pain: 81900,
              walls: {
                calls: [{ strike: 82500, oi: 1000 }],
                puts: [{ strike: 81500, oi: 1200 }],
              },
              ohlc: { open: 81900, high: 82100, low: 81800, close: 82000 },
              fetched_at: "2026-10-10T09:15:10+05:30",
            },
          },
          {
            t: "2026-10-10T09:16:00+05:30",
            fetched_at: "2026-10-10T09:16:11+05:30",
            report: { ...snakeReport, mode: "eod", spot: 25105 },
            sensex: null,
          },
        ],
      }),
    } as unknown as Response);
    const replay = await fetchNiftyReplay("2026-10-10");
    expect(replay).not.toBeNull();
    expect(replay!.date).toBe("2026-10-10");
    expect(replay!.count).toBe(2);
    expect(replay!.interval_sec).toBe(60);
    expect(replay!.snapshots).toHaveLength(2);

    const f0 = replay!.snapshots[0];
    expect(f0.t).toBe("2026-10-10T09:15:00+05:30");
    expect(f0.fetched_at).toBe("2026-10-10T09:15:12+05:30");
    // report went through normalizeReport (snake_case → camelCase)
    expect(f0.report.mode).toBe("eod");
    expect(f0.report.spot).toBe(25100);
    expect(f0.report.pcrOi).toBe(1.05);
    expect(f0.report.maxPain).toBe(25200);
    // sensex went through normalizeSensex
    expect(f0.sensex?.symbol).toBe("SENSEX");
    expect(f0.sensex?.spot).toBe(82000);
    expect(f0.sensex?.pcrOi).toBe(1.4);
    expect(f0.sensex?.maxPain).toBe(81900);

    const f1 = replay!.snapshots[1];
    expect(f1.report.spot).toBe(25105);
    expect(f1.sensex).toBeNull();

    expect(vi.mocked(fetchWithAuth)).toHaveBeenCalledWith(
      expect.stringContaining("/api/reports/nifty/replay?date=2026-10-10"),
      { signal: undefined },
    );
  });

  test("carries the gap journal and drops junk reason counts", async () => {
    vi.mocked(fetchWithAuth).mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        date: "2026-10-19",
        count: 1,
        interval_sec: 60,
        snapshots: [{ t: "10:33", report: snakeReport }],
        gap_reasons: { chainFailed: 41, timeout: 12, zero: 0, neg: -3, junk: "x" },
      }),
    } as unknown as Response);
    const replay = await fetchNiftyReplay("2026-10-19");
    expect(replay!.gap_reasons).toEqual({ chainFailed: 41, timeout: 12 });
  });

  test("leaves gap_reasons undefined when the day has no journal", async () => {
    vi.mocked(fetchWithAuth).mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        date: "2026-10-13",
        count: 0,
        interval_sec: 60,
        snapshots: [],
      }),
    } as unknown as Response);
    const replay = await fetchNiftyReplay("2026-10-13");
    expect(replay!.gap_reasons).toBeUndefined();
  });

  test("skips frames without a usable report envelope", async () => {
    vi.mocked(fetchWithAuth).mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        date: "2026-10-10",
        interval_sec: 60,
        snapshots: [
          { t: "09:15", report: snakeReport },
          { t: "09:16", report: null },
          { t: "09:17", report: "junk" },
          { t: "09:18" },
          null,
        ],
      }),
    } as unknown as Response);
    const replay = await fetchNiftyReplay("2026-10-10");
    expect(replay!.snapshots).toHaveLength(1);
    expect(replay!.snapshots[0].t).toBe("09:15");
  });

  test("tolerates an empty snapshots list", async () => {
    vi.mocked(fetchWithAuth).mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        date: "2026-10-11",
        count: 0,
        interval_sec: 60,
        snapshots: [],
      }),
    } as unknown as Response);
    await expect(fetchNiftyReplay("2026-10-11")).resolves.toEqual({
      date: "2026-10-11",
      count: 0,
      interval_sec: 60,
      snapshots: [],
    });
  });

  test("404 / missing-day envelope resolves null", async () => {
    vi.mocked(fetchWithAuth).mockResolvedValueOnce({
      ok: false,
      json: async () => ({ is_trading_day: false, detail: "No replay" }),
    } as unknown as Response);
    await expect(fetchNiftyReplay("2026-10-11")).resolves.toBeNull();
  });

  test("malformed JSON and network failure resolve null (never throws)", async () => {
    vi.mocked(fetchWithAuth).mockResolvedValueOnce({
      ok: true,
      json: async () => {
        throw new Error("bad json");
      },
    } as unknown as Response);
    await expect(fetchNiftyReplay("2026-10-11")).resolves.toBeNull();

    vi.mocked(fetchWithAuth).mockRejectedValueOnce(new Error("aborted"));
    await expect(fetchNiftyReplay("2026-10-11")).resolves.toBeNull();
  });
});

describe("fetchOptionsLive (generic underlying -> normalized report)", () => {
  test("builds the options-live URL and normalizes the payload", async () => {
    vi.mocked(fetchWithAuth).mockClear();
    vi.mocked(fetchWithAuth).mockResolvedValueOnce({
      ok: true,
      json: async () => ({ ...snakeReport, spot: 1450.25 }),
    } as unknown as Response);

    const report = await fetchOptionsLive("RELIANCE");

    expect(report.spot).toBe(1450.25);
    expect(report.pcrOi).toBe(0.6);
    expect(report.strikes).toHaveLength(1);
    expect(vi.mocked(fetchWithAuth)).toHaveBeenCalledWith(
      expect.stringContaining("/api/reports/options/RELIANCE/live"),
    );
    // No expiry selected -> no query string, and the fast path never asks for candles.
    expect(vi.mocked(fetchWithAuth).mock.calls[0][0]).not.toContain("?expiry=");
    expect(vi.mocked(fetchWithAuth).mock.calls[0][0]).not.toContain("candles=1");
  });

  test("encodes the underlying and the optional expiry", async () => {
    vi.mocked(fetchWithAuth).mockClear();
    vi.mocked(fetchWithAuth).mockResolvedValueOnce({
      ok: true,
      json: async () => snakeReport,
    } as unknown as Response);

    await fetchOptionsLive("NIFTY 50", "2026-10-29");

    const url = String(vi.mocked(fetchWithAuth).mock.calls[0][0]);
    expect(url).toContain("/api/reports/options/NIFTY%2050/live");
    expect(url).toContain("expiry=2026-10-29");
  });

  test("surfaces the backend detail instead of a generic failure", async () => {
    vi.mocked(fetchWithAuth).mockResolvedValueOnce({
      ok: false,
      json: async () => ({ detail: "RELIANCE option chain unavailable" }),
    } as unknown as Response);

    await expect(fetchOptionsLive("RELIANCE")).rejects.toThrow(
      "RELIANCE option chain unavailable",
    );
  });
});

describe("fetchOptionsLiveCandles (slow optional candle path)", () => {
  test("opts into candles=1 and still normalizes the payload", async () => {
    vi.mocked(fetchWithAuth).mockClear();
    vi.mocked(fetchWithAuth).mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        ...snakeReport,
        intraday: [
          {
            time: "2026-10-12T09:15:00+05:30",
            open: 1448,
            high: 1451,
            low: 1447,
            close: 1450,
            volume: 10,
          },
        ],
      }),
    } as unknown as Response);

    const report = await fetchOptionsLiveCandles("RELIANCE");

    const url = String(vi.mocked(fetchWithAuth).mock.calls[0][0]);
    expect(url).toContain("/api/reports/options/RELIANCE/live");
    expect(url).toContain("candles=1");
    expect(report.intraday).toHaveLength(1);
    expect(report.intraday?.[0].close).toBe(1450);
  });

  test("keeps the expiry alongside the candle flag", async () => {
    vi.mocked(fetchWithAuth).mockClear();
    vi.mocked(fetchWithAuth).mockResolvedValueOnce({
      ok: true,
      json: async () => snakeReport,
    } as unknown as Response);

    await fetchOptionsLiveCandles("SENSEX", "2026-10-29");

    const url = String(vi.mocked(fetchWithAuth).mock.calls[0][0]);
    expect(url).toContain("/api/reports/options/SENSEX/live");
    expect(url).toContain("candles=1");
    expect(url).toContain("expiry=2026-10-29");
  });
});

describe("generic options history (per-symbol endpoints)", () => {
  const okResponse = (payload: unknown) =>
    ({ ok: true, json: async () => payload }) as unknown as Response;
  const errorResponse = (status = 404, payload: unknown = { detail: "not found" }) =>
    ({ ok: false, status, json: async () => payload }) as unknown as Response;

  test("fetchOptionsTape builds the per-symbol URL and normalizes rows", async () => {
    vi.mocked(fetchWithAuth).mockClear();
    vi.mocked(fetchWithAuth).mockResolvedValueOnce(
      okResponse({
        date: "2026-10-28",
        interval_sec: 60,
        baseline_t: "2026-10-28T09:20:00+05:30",
        pcr_oi: 0.91,
        max_pain: 1450,
        walls: { calls: [{ strike: 1500, oi: 900 }], puts: [{ strike: 1400, oi: 1200 }] },
        rows: [
          {
            t: "2026-10-28T09:21:00+05:30",
            spot: 1450.5,
            call_doi: 1200,
            put_doi: -800,
            net: 400,
            atm_strike: 1450,
            atm_ce_ltp: 12.5,
            atm_pe_ltp: 9.75,
          },
        ],
      }),
    );

    const tape = await fetchOptionsTape("RELIANCE", "2026-10-28");

    const url = String(vi.mocked(fetchWithAuth).mock.calls[0][0]);
    expect(url).toContain("/api/reports/options/RELIANCE/tape");
    expect(url).toContain("date=2026-10-28");
    expect(tape?.date).toBe("2026-10-28");
    expect(tape?.interval_sec).toBe(60);
    expect(tape?.rows).toHaveLength(1);
    expect(tape?.rows[0].spot).toBe(1450.5);
    expect(tape?.rows[0].atm_ce_ltp).toBe(12.5);
    expect(tape?.walls).toEqual({ call: 1500, put: 1400 });
    expect(tape?.baseline_t).toBe("2026-10-28T09:20:00+05:30");
  });

  test("fetchOptionsTape omits the date param for today and returns null on failure", async () => {
    vi.mocked(fetchWithAuth).mockClear();
    vi.mocked(fetchWithAuth).mockResolvedValueOnce(okResponse({ rows: [] }));
    const tape = await fetchOptionsTape("SENSEX");
    expect(String(vi.mocked(fetchWithAuth).mock.calls[0][0])).not.toContain("date=");
    expect(tape?.rows).toEqual([]);

    vi.mocked(fetchWithAuth).mockResolvedValueOnce(errorResponse());
    await expect(fetchOptionsTape("SENSEX")).resolves.toBeNull();

    vi.mocked(fetchWithAuth).mockRejectedValueOnce(new Error("network"));
    await expect(fetchOptionsTape("SENSEX")).resolves.toBeNull();
  });

  // Contract change: absence is a 200-empty envelope (available: false), not
  // a 404. It must resolve to the same quiet null as the old 404 path so
  // callers keep their last-good tape instead of blanking it with rows: [].
  test("fetchOptionsTape maps the 200-empty absence envelope to null", async () => {
    vi.mocked(fetchWithAuth).mockResolvedValueOnce(
      okResponse({
        date: "2026-12-12",
        interval_sec: 60,
        baseline_t: null,
        rows: [],
        available: false,
        is_trading_day: false,
        message: "no SENSEX tape for 2026-12-12",
      }),
    );
    await expect(fetchOptionsTape("SENSEX", "2026-12-12")).resolves.toBeNull();
  });

  test("fetchOptionsChain10s asks for the summary and parses the points", async () => {
    vi.mocked(fetchWithAuth).mockClear();
    vi.mocked(fetchWithAuth).mockResolvedValueOnce(
      okResponse({
        date: "2026-10-28",
        count: 1,
        summary: [
          {
            t: "2026-10-28T09:21:00+05:30",
            spot: 1450.5,
            ce_oi: 1000,
            pe_oi: 1200,
            ce_vol: 50,
            pe_vol: 60,
            atm_strike: 1450,
            ce_prem: 12.5,
            pe_prem: 9.75,
          },
        ],
      }),
    );

    const points = await fetchOptionsChain10s("RELIANCE", "2026-10-28", 240);

    const url = String(vi.mocked(fetchWithAuth).mock.calls[0][0]);
    expect(url).toContain("/api/reports/options/RELIANCE/chain10s");
    expect(url).toContain("summary=1");
    expect(url).toContain("limit=240");
    expect(url).toContain("date=2026-10-28");
    expect(points).toHaveLength(1);
    expect(points[0].pe_oi).toBe(1200);
    expect(points[0].ce_prem).toBe(12.5);
  });

  test("fetchOptionsChain10s returns [] for a bad response", async () => {
    vi.mocked(fetchWithAuth).mockResolvedValueOnce(errorResponse(502));
    await expect(fetchOptionsChain10s("RELIANCE")).resolves.toEqual([]);
    vi.mocked(fetchWithAuth).mockRejectedValueOnce(new Error("boom"));
    await expect(fetchOptionsChain10s("RELIANCE")).resolves.toEqual([]);
  });

  test("fetchOptionsBursts parses both the wrapped and bare payloads", async () => {
    vi.mocked(fetchWithAuth).mockClear();
    vi.mocked(fetchWithAuth).mockResolvedValueOnce(
      okResponse({
        date: "2026-10-28",
        count: 1,
        interval_sec: 60,
        bursts: [
          {
            id: "b1",
            side: "put",
            t: "2026-10-28T10:05:00+05:30",
            delta: -1200,
            severity: "critical",
            spot: 1440,
          },
        ],
      }),
    );

    const bursts = await fetchOptionsBursts("RELIANCE", "2026-10-28");

    const url = String(vi.mocked(fetchWithAuth).mock.calls[0][0]);
    expect(url).toContain("/api/reports/options/RELIANCE/bursts");
    expect(url).toContain("date=2026-10-28");
    expect(bursts).toHaveLength(1);
    expect(bursts[0].side).toBe("put");
    expect(bursts[0].severity).toBe("critical");

    vi.mocked(fetchWithAuth).mockResolvedValueOnce(okResponse([]));
    await expect(fetchOptionsBursts("RELIANCE")).resolves.toEqual([]);
    vi.mocked(fetchWithAuth).mockResolvedValueOnce(errorResponse());
    await expect(fetchOptionsBursts("RELIANCE")).resolves.toEqual([]);
  });

  test("fetchOptionsBlasts forwards the lookback window and never throws", async () => {
    vi.mocked(fetchWithAuth).mockClear();
    vi.mocked(fetchWithAuth).mockResolvedValueOnce(
      okResponse({
        blasts: [
          {
            kind: "oi",
            t: "2026-10-28T10:05:00+05:30",
            side: "CE",
            delta: 900,
            label: "CE OI blast",
            detail: "x",
            severity: "alert",
            bias: "bull",
          },
        ],
      }),
    );

    const blasts = await fetchOptionsBlasts("SENSEX", 3, 10);

    const url = String(vi.mocked(fetchWithAuth).mock.calls[0][0]);
    expect(url).toContain("/api/reports/options/SENSEX/blasts");
    expect(url).toContain("lookback_min=3");
    expect(url).toContain("limit=10");
    expect(blasts).toHaveLength(1);
    expect(blasts[0].kind).toBe("oi");

    vi.mocked(fetchWithAuth).mockResolvedValueOnce(errorResponse(503));
    await expect(fetchOptionsBlasts("SENSEX")).resolves.toEqual([]);
  });

  test("fetchOptionsReplayDates parses dates and tolerates a missing endpoint", async () => {
    vi.mocked(fetchWithAuth).mockClear();
    vi.mocked(fetchWithAuth).mockResolvedValueOnce(
      okResponse({ dates: ["2026-10-28", "2026-10-27"] }),
    );

    await expect(fetchOptionsReplayDates("RELIANCE")).resolves.toEqual([
      "2026-10-28",
      "2026-10-27",
    ]);
    expect(String(vi.mocked(fetchWithAuth).mock.calls[0][0])).toContain(
      "/api/reports/options/RELIANCE/replay/dates",
    );

    vi.mocked(fetchWithAuth).mockResolvedValueOnce(errorResponse());
    await expect(fetchOptionsReplayDates("RELIANCE")).resolves.toEqual([]);
  });

  test("fetchOptionsReplay normalizes frames and gap reasons", async () => {
    vi.mocked(fetchWithAuth).mockClear();
    vi.mocked(fetchWithAuth).mockResolvedValueOnce(
      okResponse({
        date: "2026-10-28",
        count: 1,
        interval_sec: 60,
        gap_reasons: { chainFailed: 2, timeout: 0 },
        snapshots: [{ t: "2026-10-28T10:05:00+05:30", fetched_at: "", report: snakeReport }],
      }),
    );

    const replay = await fetchOptionsReplay("RELIANCE", "2026-10-28");

    expect(String(vi.mocked(fetchWithAuth).mock.calls[0][0])).toContain(
      "/api/reports/options/RELIANCE/replay?date=2026-10-28",
    );
    expect(replay?.snapshots).toHaveLength(1);
    expect(replay?.snapshots[0].report.spot).toBe(22363.35);
    expect(replay?.snapshots[0].sensex).toBeNull();
    expect(replay?.gap_reasons).toEqual({ chainFailed: 2 });

    vi.mocked(fetchWithAuth).mockResolvedValueOnce(errorResponse());
    await expect(fetchOptionsReplay("RELIANCE", "2026-10-28")).resolves.toBeNull();
  });

  test("fetchOptionsReplayMeta reads the playhead list only", async () => {
    vi.mocked(fetchWithAuth).mockClear();
    vi.mocked(fetchWithAuth).mockResolvedValueOnce(
      okResponse({
        date: "2026-10-28",
        count: 2,
        frames: [
          { t: "2026-10-28T09:20:00+05:30", spot: 1440 },
          { t: "2026-10-28T09:21:00+05:30" },
          { nope: true },
        ],
      }),
    );

    const meta = await fetchOptionsReplayMeta("RELIANCE", "2026-10-28");

    expect(String(vi.mocked(fetchWithAuth).mock.calls[0][0])).toContain("meta=1");
    expect(meta?.frames).toHaveLength(2);
    expect(meta?.count).toBe(2);
    expect(Number.isNaN(meta?.frames[1].spot)).toBe(true);

    vi.mocked(fetchWithAuth).mockRejectedValueOnce(new Error("offline"));
    await expect(fetchOptionsReplayMeta("RELIANCE", "2026-10-28")).resolves.toBeNull();
  });

  test("fetchOptionsReplayFrame sends the minute and normalizes the snapshot", async () => {
    vi.mocked(fetchWithAuth).mockClear();
    vi.mocked(fetchWithAuth).mockResolvedValueOnce(
      okResponse({
        snapshot: { t: "2026-10-28T10:05:00+05:30", fetched_at: "", report: snakeReport },
      }),
    );

    const frame = await fetchOptionsReplayFrame(
      "RELIANCE",
      "2026-10-28",
      "2026-10-28T10:05:00+05:30",
    );

    const url = String(vi.mocked(fetchWithAuth).mock.calls[0][0]);
    expect(url).toContain("/api/reports/options/RELIANCE/replay");
    expect(url).toContain("t=2026-10-28T10%3A05%3A00%2B05%3A30");
    expect(frame?.report.expiry).toBe("2026-10-13");

    vi.mocked(fetchWithAuth).mockResolvedValueOnce(okResponse({}));
    await expect(
      fetchOptionsReplayFrame("RELIANCE", "2026-10-28", "10:05"),
    ).resolves.toBeNull();
  });

  test("fetchOptionsSnapshot reads the recorded EOD report by date", async () => {
    vi.mocked(fetchWithAuth).mockClear();
    vi.mocked(fetchWithAuth).mockResolvedValueOnce(okResponse(snakeReport));

    const report = await fetchOptionsSnapshot("SENSEX", "2026-10-28");

    expect(String(vi.mocked(fetchWithAuth).mock.calls[0][0])).toContain(
      "/api/reports/options/SENSEX/snapshot?date=2026-10-28",
    );
    expect(report?.spot).toBe(22363.35);
    expect(report?.pcrOi).toBe(0.6);

    vi.mocked(fetchWithAuth).mockResolvedValueOnce(errorResponse());
    await expect(fetchOptionsSnapshot("SENSEX", "2026-10-28")).resolves.toBeNull();
  });

  test("fetchOptionsSnapshot throws ReportNoSnapshotError on the no-trading-day 404 envelope", async () => {
    vi.mocked(fetchWithAuth).mockClear();
    vi.mocked(fetchWithAuth).mockResolvedValueOnce(
      errorResponse(404, {
        detail: {
          is_trading_day: false,
          date: "2026-12-12",
          message: "no SENSEX snapshot for 2026-12-12",
        },
      }),
    );

    const err = await fetchOptionsSnapshot("SENSEX", "2026-12-12").catch((e: unknown) => e);

    expect(err).toBeInstanceOf(ReportNoSnapshotError);
    expect(err).toMatchObject({
      status: 404,
      code: "no_snapshot",
      date: "2026-12-12",
      message: "2026-12-12 was not a trading day — no snapshot recorded.",
    });
  });

  test("fetchOptionsSnapshot rejects on a genuine 500 instead of a quiet null", async () => {
    vi.mocked(fetchWithAuth).mockClear();
    vi.mocked(fetchWithAuth).mockResolvedValueOnce(
      errorResponse(500, { detail: "boom" }),
    );

    await expect(fetchOptionsSnapshot("SENSEX", "2026-12-12")).rejects.toThrow("boom");
  });

  test("fetchNiftyByDate resolves null on the 200-empty no-data envelope", async () => {
    vi.mocked(fetchWithAuth).mockClear();
    vi.mocked(fetchWithAuth).mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({
        date: "2026-12-12",
        available: false,
        is_trading_day: false,
        message: "no Nifty snapshot for 2026-12-12",
      }),
    } as unknown as Response);

    await expect(fetchNiftyByDate("2026-12-12")).resolves.toBeNull();
  });

  test("fetchNiftyByDate still throws ReportNoSnapshotError on the legacy Saturday 404 envelope", async () => {
    vi.mocked(fetchWithAuth).mockClear();
    vi.mocked(fetchWithAuth).mockResolvedValueOnce({
      ok: false,
      status: 404,
      json: async () => ({
        detail: {
          is_trading_day: false,
          date: "2026-12-12",
          message: "no Nifty snapshot for 2026-12-12",
        },
      }),
    } as unknown as Response);

    const err = await fetchNiftyByDate("2026-12-12").catch((e: unknown) => e);

    expect(err).toBeInstanceOf(ReportNoSnapshotError);
    expect(err).toMatchObject({ status: 404, code: "no_snapshot", date: "2026-12-12" });
  });

  test("fetchOptionsSnapshot appends tf only for a wider grid (exact URLs)", async () => {
    vi.mocked(fetchWithAuth).mockClear();
    vi.mocked(fetchWithAuth).mockResolvedValue(okResponse(snakeReport));

    await fetchOptionsSnapshot("SENSEX", "2026-10-28");
    const defaultUrl = String(vi.mocked(fetchWithAuth).mock.calls[0][0]);

    await fetchOptionsSnapshot("SENSEX", "2026-10-28", undefined, "1m");
    const oneMinuteUrl = String(vi.mocked(fetchWithAuth).mock.calls[1][0]);

    await fetchOptionsSnapshot("SENSEX", "2026-10-28", undefined, "5m");
    const wideUrl = String(vi.mocked(fetchWithAuth).mock.calls[2][0]);

    expect(oneMinuteUrl).toBe(defaultUrl);
    expect(defaultUrl.endsWith("/api/reports/options/SENSEX/snapshot?date=2026-10-28")).toBe(true);
    expect(wideUrl).toBe(`${defaultUrl}&tf=5m`);
  });

  test("snapshotNifty sends tf in the JSON body only for a wider grid", async () => {
    vi.mocked(fetchWithAuth).mockClear();
    vi.mocked(fetchWithAuth).mockResolvedValue(okResponse(snakeReport));

    await snapshotNifty();
    expect(vi.mocked(fetchWithAuth).mock.calls[0][1]).toEqual({ method: "POST" });

    await snapshotNifty(undefined, undefined, "1m");
    expect(vi.mocked(fetchWithAuth).mock.calls[1][1]).toEqual({ method: "POST" });

    await snapshotNifty(undefined, undefined, "5m");
    const wide = vi.mocked(fetchWithAuth).mock.calls[2][1] as RequestInit;
    expect(wide.method).toBe("POST");
    expect(wide.headers).toEqual({ "Content-Type": "application/json" });
    expect(JSON.parse(String(wide.body))).toEqual({ tf: "5m" });

    await snapshotNifty(undefined, "2026-11-27", "5m");
    const withExpiry = vi.mocked(fetchWithAuth).mock.calls[3][1] as RequestInit;
    expect(JSON.parse(String(withExpiry.body))).toEqual({ expiry: "2026-11-27", tf: "5m" });

    await snapshotNifty("2026-11-20", undefined, "15m");
    const withDate = vi.mocked(fetchWithAuth).mock.calls[4][1] as RequestInit;
    expect(JSON.parse(String(withDate.body))).toEqual({ date: "2026-11-20", tf: "15m" });
  });

  test("snapshotNifty sends expiry in the JSON body when tf is absent", async () => {
    vi.mocked(fetchWithAuth).mockClear();
    vi.mocked(fetchWithAuth).mockResolvedValue(okResponse(snakeReport));

    await snapshotNifty(undefined, "2026-11-27");

    const opts = vi.mocked(fetchWithAuth).mock.calls[0][1] as RequestInit;
    expect(opts.method).toBe("POST");
    expect(opts.headers).toEqual({ "Content-Type": "application/json" });
    expect(JSON.parse(String(opts.body))).toEqual({ expiry: "2026-11-27" });
  });

  test("snapshotNifty sends expiry in the JSON body when tf is 1m", async () => {
    vi.mocked(fetchWithAuth).mockClear();
    vi.mocked(fetchWithAuth).mockResolvedValue(okResponse(snakeReport));

    await snapshotNifty(undefined, "2026-11-27", "1m");

    const opts = vi.mocked(fetchWithAuth).mock.calls[0][1] as RequestInit;
    expect(opts.method).toBe("POST");
    expect(opts.headers).toEqual({ "Content-Type": "application/json" });
    expect(JSON.parse(String(opts.body))).toEqual({ expiry: "2026-11-27" });
  });

  test("snapshotNifty sends date in the JSON body when tf is 1m", async () => {
    vi.mocked(fetchWithAuth).mockClear();
    vi.mocked(fetchWithAuth).mockResolvedValue(okResponse(snakeReport));

    await snapshotNifty("2026-11-20", undefined, "1m");

    const opts = vi.mocked(fetchWithAuth).mock.calls[0][1] as RequestInit;
    expect(opts.method).toBe("POST");
    expect(opts.headers).toEqual({ "Content-Type": "application/json" });
    expect(JSON.parse(String(opts.body))).toEqual({ date: "2026-11-20" });
  });

  test("snapshotNifty sends date in the JSON body when tf is absent", async () => {
    vi.mocked(fetchWithAuth).mockClear();
    vi.mocked(fetchWithAuth).mockResolvedValue(okResponse(snakeReport));

    await snapshotNifty("2026-11-20");

    const opts = vi.mocked(fetchWithAuth).mock.calls[0][1] as RequestInit;
    expect(opts.method).toBe("POST");
    expect(opts.headers).toEqual({ "Content-Type": "application/json" });
    expect(JSON.parse(String(opts.body))).toEqual({ date: "2026-11-20" });
  });

  test("fetchOptionsTapeStatus returns the recorder block, null on failure", async () => {
    vi.mocked(fetchWithAuth).mockClear();
    vi.mocked(fetchWithAuth).mockResolvedValueOnce(
      okResponse({ date: "2026-10-28", recording: true, rows: 375, last_tick: "2026-10-28T15:29:00+05:30" }),
    );

    const status = await fetchOptionsTapeStatus("RELIANCE");

    expect(String(vi.mocked(fetchWithAuth).mock.calls[0][0])).toContain(
      "/api/reports/options/RELIANCE/tape/status",
    );
    expect(status?.recording).toBe(true);
    expect(status?.rows).toBe(375);

    vi.mocked(fetchWithAuth).mockResolvedValueOnce(errorResponse());
    await expect(fetchOptionsTapeStatus("RELIANCE")).resolves.toBeNull();
  });

  test("fetchOptionsExpiries lists the real exchange dates", async () => {
    vi.mocked(fetchWithAuth).mockClear();
    vi.mocked(fetchWithAuth).mockResolvedValueOnce(
      okResponse({
        underlying: "RELIANCE",
        expiries: [{ date: "2026-10-29" }, { date: "2026-11-26" }, { nope: 1 }],
      }),
    );

    const expiries = await fetchOptionsExpiries("RELIANCE");

    expect(String(vi.mocked(fetchWithAuth).mock.calls[0][0])).toContain(
      "/api/options/expiries/RELIANCE",
    );
    expect(expiries).toEqual(["2026-10-29", "2026-11-26"]);

    // A failed request must not read as "this symbol has no expiries" — that
    // told the user a truthful-looking lie about the exchange listing.
    vi.mocked(fetchWithAuth).mockResolvedValueOnce(errorResponse());
    await expect(fetchOptionsExpiries("RELIANCE")).rejects.toMatchObject({
      status: 404,
    });
  });

  test("fetchOptionsWalls builds the date-scoped URL and passes the payload through", async () => {
    vi.mocked(fetchWithAuth).mockClear();
    vi.mocked(fetchWithAuth).mockResolvedValueOnce(
      okResponse({
        symbol: "SENSEX",
        date: "2026-10-29",
        state: "BREAK",
        spot: 74096,
        max_pain: 73900,
        alert_eligible: true,
        alert: { wall: 74000, at: "2026-10-29T14:25:48+05:30", cooldown_min: 15 },
        calls: [{ strike: 74000, oi: 8169120, tracked: true }],
        puts: [{ strike: 73500, oi: 7940520 }],
        events: [{ at: "2026-10-29T14:25:48+05:30", kind: "BREAK", wall: 74000 }],
      }),
    );

    const walls = await fetchOptionsWalls("SENSEX", "2026-10-29");

    const url = String(vi.mocked(fetchWithAuth).mock.calls[0][0]);
    expect(url).toContain("/api/reports/options/SENSEX/walls");
    expect(url).toContain("date=2026-10-29");
    expect(walls?.state).toBe("BREAK");
    expect(walls?.alert?.wall).toBe(74000);
    expect(walls?.events?.[0].kind).toBe("BREAK");

    vi.mocked(fetchWithAuth).mockResolvedValueOnce(errorResponse());
    await expect(fetchOptionsWalls("SENSEX", "2026-10-29")).resolves.toBeNull();
  });

  test("fetchOptionsWalls sends the replay cutoff as at", async () => {
    vi.mocked(fetchWithAuth).mockClear();
    vi.mocked(fetchWithAuth).mockResolvedValueOnce(okResponse({ symbol: "NIFTY", state: "WATCH" }));

    await fetchOptionsWalls("NIFTY", "2026-10-29", "2026-10-29T09:16:00.291937+05:30");

    const url = String(vi.mocked(fetchWithAuth).mock.calls[0][0]);
    expect(url).toContain("/api/reports/options/NIFTY/walls");
    expect(decodeURIComponent(url)).toContain("at=2026-10-29T09:16:00.291937+05:30");
  });

  test("fetchOptionsWalls maps the 200-empty absence envelope to null", async () => {
    // No tape recorded for the date/cutoff: the backend answers 200-empty
    // (`available: false`) in the success shape so polling never logs a 404;
    // the fetcher must still read it as the quiet no-walls state (null),
    // never paint the zeroed payload over the report's own walls fallback.
    vi.mocked(fetchWithAuth).mockResolvedValueOnce(
      okResponse({
        symbol: "NIFTY",
        date: "2026-12-12",
        available: false,
        is_trading_day: false,
        message: "no NIFTY tape for 2026-12-12",
        state: "QUIET",
        spot: 0,
        calls: [],
        puts: [],
        call_wall: { strike: null, oi: 0 },
        put_wall: { strike: null, oi: 0 },
      }),
    );
    await expect(fetchOptionsWalls("NIFTY", "2026-12-12")).resolves.toBeNull();
  });

  test("fetchOptionsWalls requests the wall map only when asked", async () => {
    vi.mocked(fetchWithAuth).mockClear();
    vi.mocked(fetchWithAuth).mockResolvedValueOnce(okResponse({ symbol: "NIFTY", state: "WATCH" }));

    await fetchOptionsWalls("NIFTY", "2026-10-29", undefined, undefined, true);

    const url = String(vi.mocked(fetchWithAuth).mock.calls[0][0]);
    expect(url).toContain("map=1");
  });
});

describe("normalizeReport premium_edge (Black-76 fair value, null-safe)", () => {
  const fullEdge = {
    as_of: "  2026-11-30T12:00:00+05:30  ",
    expiry: " 2026-11-26 ",
    dte: 3,
    forward: { value: 25880.5, basis_pts: 9.2, basis_pct: "0.04", strikes_used: 12 },
    vol: {
      atm_iv: 16.4,
      hv30: 13.7,
      iv_hv: 1.2,
      expected_move_pts: 312.5,
      expected_move_pct: 1.21,
      source: "rv_cone_30",
      degraded: false,
    },
    atm: {
      strike: 25900,
      ce_ltp: 105.4,
      pe_ltp: 98.2,
      ce_fair: 92.1,
      pe_fair: 90.5,
      ce_rich_pct: 14.4,
      pe_rich_pct: 8.5,
      straddle_mkt: 203.6,
      straddle_fair: 182.6,
      straddle_rich_pct: 11.5,
    },
    warnings: ["  thin chain  ", "", 7, "hv30 from rv_cone_30"],
  };

  test("parses a full block field-by-field without re-scaling percentages", () => {
    const edge = normalizeReport({ ...snakeReport, premium_edge: fullEdge }).premium_edge;
    expect(edge).not.toBeNull();
    expect(edge!.as_of).toBe("2026-11-30T12:00:00+05:30");
    expect(edge!.expiry).toBe("2026-11-26");
    expect(edge!.dte).toBe(3);
    expect(edge!.forward).toEqual({
      value: 25880.5,
      basis_pts: 9.2,
      basis_pct: 0.04,
      strikes_used: 12,
    });
    expect(edge!.vol).toEqual({
      atm_iv: 16.4,
      hv30: 13.7,
      iv_hv: 1.2,
      expected_move_pts: 312.5,
      expected_move_pct: 1.21,
      source: "rv_cone_30",
      degraded: false,
    });
    expect(edge!.atm).toEqual({
      strike: 25900,
      ce_ltp: 105.4,
      pe_ltp: 98.2,
      ce_fair: 92.1,
      pe_fair: 90.5,
      ce_rich_pct: 14.4,
      pe_rich_pct: 8.5,
      straddle_mkt: 203.6,
      straddle_fair: 182.6,
      straddle_rich_pct: 11.5,
    });
    expect(edge!.warnings).toEqual(["thin chain", "hv30 from rv_cone_30"]);
    // Percent units stay as the backend sent them (19.6, not 0.196 or 1960).
    expect(edge!.vol.iv_hv).toBe(1.2);
    expect(edge!.atm.straddle_rich_pct).toBe(11.5);
  });

  test("absent, null, empty and malformed blocks all degrade to null", () => {
    expect(normalizeReport(snakeReport).premium_edge).toBeNull();
    expect(normalizeReport({ ...snakeReport, premium_edge: null }).premium_edge).toBeNull();
    expect(normalizeReport({ ...snakeReport, premium_edge: {} }).premium_edge).toBeNull();
    expect(normalizeReport({ ...snakeReport, premium_edge: "junk" }).premium_edge).toBeNull();
    expect(normalizeReport({ ...snakeReport, premium_edge: [] }).premium_edge).toBeNull();
    expect(normalizeReport({ ...snakeReport, premium_edge: 42 }).premium_edge).toBeNull();
  });

  test("partial payload degrades field-by-field, never throws", () => {
    const edge = normalizeReport({
      ...snakeReport,
      premium_edge: {
        as_of: "  ",
        expiry: 7,
        dte: NaN,
        forward: { value: "bad", basis_pts: Infinity, basis_pct: null, strikes_used: "oops" },
        vol: { hv30: 14.2, iv_hv: "", source: "unknown", degraded: "yes" },
        atm: { straddle_fair: 183, straddle_mkt: NaN, ce_rich_pct: null },
        warnings: "nope",
      },
    }).premium_edge;
    expect(edge).not.toBeNull();
    expect(edge!.as_of).toBeNull();
    expect(edge!.expiry).toBeNull();
    expect(edge!.dte).toBeNull();
    expect(edge!.forward).toEqual({
      value: null,
      basis_pts: null,
      basis_pct: null,
      strikes_used: 0,
    });
    expect(edge!.vol).toEqual({
      atm_iv: null,
      hv30: 14.2,
      iv_hv: null,
      expected_move_pts: null,
      expected_move_pct: null,
      source: null,
      degraded: false,
    });
    expect(edge!.atm.straddle_fair).toBe(183);
    expect(edge!.atm.straddle_mkt).toBeNull();
    expect(edge!.warnings).toEqual([]);
  });

  test("missing nested sections still expose three all-null sections", () => {
    const edge = normalizeReport({ ...snakeReport, premium_edge: { dte: 1 } }).premium_edge;
    expect(edge!.forward).toEqual({
      value: null,
      basis_pts: null,
      basis_pct: null,
      strikes_used: 0,
    });
    expect(edge!.vol.hv30).toBeNull();
    expect(edge!.vol.degraded).toBe(false);
    expect(edge!.atm.straddle_fair).toBeNull();
    expect(edge!.warnings).toEqual([]);
  });

  test("accepts camelCase aliases alongside snake_case", () => {
    const edge = normalizeReport({
      ...snakeReport,
      premium_edge: {
        asOf: "2026-11-30T12:00:00+05:30",
        forward: { basisPts: 9.2, strikesUsed: 4 },
        vol: { atmIv: 16.4, ivHv: 1.2 },
        atm: { straddleMkt: 219, straddleRichPct: 20 },
      },
    }).premium_edge;
    expect(edge!.as_of).toBe("2026-11-30T12:00:00+05:30");
    expect(edge!.forward.basis_pts).toBe(9.2);
    expect(edge!.forward.strikes_used).toBe(4);
    expect(edge!.vol.atm_iv).toBe(16.4);
    expect(edge!.vol.iv_hv).toBe(1.2);
    expect(edge!.atm.straddle_mkt).toBe(219);
    expect(edge!.atm.straddle_rich_pct).toBe(20);
  });
});

describe("normalizeReport premium_edge close/conflict fields", () => {
  const edgeOf = (premium_edge: Record<string, unknown>) => {
    const edge = normalizeReport({ ...snakeReport, premium_edge }).premium_edge;
    if (!edge) throw new Error("premium_edge did not normalize");
    return edge;
  };

  test("parses the last-live close and conflict fields", () => {
    const edge = edgeOf({
      spot: 25971.55,
      stale: true,
      as_of_mode: "  stale_close  ",
      trend_conflict: true,
      conflict: "  spot_above_call_wall  ",
      warnings: ["stale_close"],
    });
    expect(edge!.spot).toBe(25971.55);
    expect(edge!.stale).toBe(true);
    expect(edge!.as_of_mode).toBe("stale_close");
    expect(edge!.trend_conflict).toBe(true);
    expect(edge!.conflict).toBe("spot_above_call_wall");
    expect(edge!.warnings).toEqual(["stale_close"]);
  });

  test("accepts camelCase aliases alongside snake_case", () => {
    const edge = edgeOf({
      asOfMode: "stale_close",
      trendConflict: true,
      conflict: "spot_below_put_wall",
    });
    expect(edge!.as_of_mode).toBe("stale_close");
    expect(edge!.trend_conflict).toBe(true);
    expect(edge!.conflict).toBe("spot_below_put_wall");
  });

  test("missing fields default spot/as_of_mode/conflict to null and flags to false", () => {
    const edge = edgeOf({ dte: 1 });
    expect(edge!.spot).toBeNull();
    expect(edge!.stale).toBe(false);
    expect(edge!.as_of_mode).toBeNull();
    expect(edge!.trend_conflict).toBe(false);
    expect(edge!.conflict).toBeNull();
    expect(edge!.warnings).toEqual([]);
  });

  test("booleans are strict: only literal true counts", () => {
    const edge = edgeOf({
      stale: "true",
      trend_conflict: 1,
    });
    expect(edge!.stale).toBe(false);
    expect(edge!.trend_conflict).toBe(false);
    const falsy = edgeOf({ stale: false, trend_conflict: false });
    expect(falsy.stale).toBe(false);
    expect(falsy.trend_conflict).toBe(false);
  });

  test("strings are trimmed; empty/whitespace/non-strings become null", () => {
    const edge = edgeOf({
      as_of_mode: "   ",
      conflict: 7,
    });
    expect(edge!.as_of_mode).toBeNull();
    expect(edge!.conflict).toBeNull();
    const blank = edgeOf({ as_of_mode: "  ", conflict: "   " });
    expect(blank.as_of_mode).toBeNull();
    expect(blank.conflict).toBeNull();
  });

  test("spot is finite-or-null and never throws on junk", () => {
    expect(edgeOf({ spot: "25971.55" }).spot).toBe(25971.55);
    expect(edgeOf({ spot: NaN }).spot).toBeNull();
    expect(edgeOf({ spot: Infinity }).spot).toBeNull();
    expect(edgeOf({ spot: "not-a-number" }).spot).toBeNull();
    expect(edgeOf({ spot: null }).spot).toBeNull();
  });

  test("warnings drop non-strings and blanks, keeping trimmed values", () => {
    const edge = edgeOf({
      warnings: ["  stale_close  ", "", "   ", 5, null, "trend_conflict"],
    });
    expect(edge!.warnings).toEqual(["stale_close", "trend_conflict"]);
  });
});
