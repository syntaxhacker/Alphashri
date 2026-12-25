// @vitest-environment happy-dom
import { describe, expect, test, afterEach } from "vitest";
import { cleanup, renderHook, waitFor } from "@solidjs/testing-library";
import { compressToEncodedURIComponent, decompressFromEncodedURIComponent } from "lz-string";
import {
  configToPayload,
  configToShortUrl,
  decodeConfig,
  encodeConfig,
  parseBacktestQuery,
  payloadToUrl,
  sanitizeConfigPayload,
  urlToPayload,
  useBacktestQueryParams,
  type BacktestConfigInput,
} from "./useBacktestQueryParams";
import { BACKTEST_UNIVERSES } from "../../config/backtestUniverses";
import {
  DEFAULT_DAYS,
  MAX_BACKTEST_DAYS,
  getBacktestState,
  resetBacktestState,
  resetBacktestForHomeNav,
  isBacktestUrlConfigPinned,
  setDays,
  setParams,
  setSelectedStrategy,
  setSelectedSymbols,
  setSelectedVariation,
  setVariations,
} from "../../state/backtest";
import { getStrategyDefaults } from "../../config/backtestDefaults";
import { shortVariationId } from "../../utils/backtestVariationId";

// Exact reported shared link: ?p= value for short variation "20" + all 50 NIFTY50 symbols.
// Its lz-string form contains '+', so payloadToUrl percent-encodes it as '%2B'.
const C04_SHARED_P =
  "N4IgbiBcIEwAwgDQgM5RAUwLYEMD6AxgE4D2KayAnlANogCCAIvQHICSAoiwCpIPPsACgHkAStwDKfeiIAys4QAlhEwdIltWg%2Bmx7SAGmwkAhVgGk%2BxiR0v0AUvYC09AKrdhtuwDFdrAMI2yKYO3roSAGqWHLKWivTimuIxyH5sgrL0fH7C9LK6jJp8jKKiHIyMAJp8HGx%2BihyiALLCvMgc3A0suXwA4qL0Go18in6yHXXDjF5%2BpiwWyIpTo2xegSCK%2BbnZw-ku7LLhony1J7PzIGzcfscsXlXI%2BWw9Hsh2EgDqEh3RfHZswj4WHwzC16GYznwxnxGgAyIbIRrxNxsaH0fT1XLcRR8HiCa7IFgcL6yGosRh8YQsHr4kAid4NPpscnIUp5fxrExsPKrPgSRSiNj9RqA3nGXS8vaCOJNTLIK5SOX0bj0bIsCQueEgbiNQSRRXKr4cH5yjh1TXcS6sPjcUp6ZAuMb9AKNbYAXQAvkA";

const NIFTY50_SYMBOLS = [
  "ADANIENT", "ADANIPORTS", "APOLLOHOSP", "ASIANPAINT", "AXISBANK",
  "BSE", "BAJAJ-AUTO", "BAJFINANCE", "BAJAJFINSV", "BEL",
  "BHARTIARTL", "CIPLA", "COALINDIA", "DRREDDY", "EICHERMOT",
  "ETERNAL", "GRASIM", "HCLTECH", "HDFCBANK", "HDFCLIFE",
  "HINDALCO", "HINDUNILVR", "ICICIBANK", "ITC", "INFY",
  "INDIGO", "JSWSTEEL", "JIOFIN", "KOTAKBANK", "LT",
  "M&M", "MARUTI", "MAXHEALTH", "NTPC", "NESTLEIND",
  "ONGC", "POWERGRID", "RELIANCE", "SBILIFE", "SHRIRAMFIN",
  "SBIN", "SUNPHARMA", "TCS", "TATACONSUM", "TMPV",
  "TATASTEEL", "TECHM", "TITAN", "TRENT", "ULTRACEMCO",
];

// Backend orb get_params defaults (orb.py) — the values URL stripping must
// treat as defaults now that backtestDefaults is generated from the backend.
const ORB_BACKEND_DEFAULTS: BacktestConfigInput["params"] = {
  or_minutes: 45,
  timeframe: "5",
  sl_pct: 1.0,
  take_profit_pct: 1.2,
  trade_size: 100,
  cooldown_bars: 3,
  enable_shorts: false,
  breakout_buffer_pct: 0.3,
};

function orbInput(params: BacktestConfigInput["params"]): BacktestConfigInput {
  return {
    selectedStrategy: "orb",
    selectedVariation: null,
    selectedSymbols: [],
    days: DEFAULT_DAYS,
    includeCosts: true,
    params,
  };
}

describe("backtest URL payload round-trip", () => {
  test("encodeConfig shortens keys and decodeConfig expands them back", () => {
    const encoded = encodeConfig({ strategy: "orb", symbols: ["RELIANCE"], days: 120 });
    expect(decodeConfig(encoded)).toEqual({
      strategy: "orb",
      symbols: ["RELIANCE"],
      days: 120,
    });
  });

  test("urlToPayload is null without the p param", () => {
    expect(urlToPayload(new URLSearchParams(""))).toBeNull();
    expect(urlToPayload(new URLSearchParams("?other=1"))).toBeNull();
  });

  // The spec-shaped payload is hand-compressed ({ s, y }) rather than run
  // through encodeConfig. expandKeys must still map the short keys, otherwise
  // every URL-driven symbol is silently dropped.
  test("short-key payloads decode to full keys", () => {
    const enc = compressToEncodedURIComponent(JSON.stringify({ s: "orb", y: ["RELIANCE"] }));
    expect(urlToPayload(new URLSearchParams(`?p=${enc}`))).toEqual({
      strategy: "orb",
      symbols: ["RELIANCE"],
    });
  });

  test("a corrupt payload decodes to null instead of throwing", () => {
    expect(urlToPayload(new URLSearchParams("?p=not-valid-lz"))).toBeNull();
  });

  test("plain query parameters load a readable config without compression", () => {
    expect(
      urlToPayload(
        new URLSearchParams("?strategy=pattern_trade&symbols=WAAREEENER&days=365"),
      ),
    ).toEqual({
      strategy: "pattern_trade",
      symbols: ["WAAREEENER"],
      days: 365,
    });
  });

  test("plain query accepts repeated/comma symbols, pattern shortcut and costs flag", () => {
    expect(
      urlToPayload(
        new URLSearchParams(
          "?strategy=pattern_trade&symbol=waareeener&symbol=TCS&pattern=bear_flag&includeCosts=false",
        ),
      ),
    ).toEqual({
      strategy: "pattern_trade",
      symbols: ["WAAREEENER", "TCS"],
      includeCosts: false,
      params: { pattern_id: "bear_flag" },
    });
  });

  test("payloadToUrl percent-encodes '+' so shared links stay intact", () => {
    // This payload's compressed form contains '+'.
    const url = payloadToUrl({ strategy: "pattern_trade", symbols: ["WAAREEENER"], days: 365 });
    expect(url).not.toBeNull();
    expect(url!.slice(2)).not.toContain("+");
    expect(urlToPayload(new URLSearchParams(url!))).toEqual({
      strategy: "pattern_trade",
      symbols: ["WAAREEENER"],
      days: 365,
    });
  });

  test("encodeConfig/decodeConfig round-trip payloads whose compressed form contains '+' (%2B)", () => {
    const payload = {
      variation: "20",
      strategy: "ema_cross",
      symbols: NIFTY50_SYMBOLS,
    };
    const compressed = encodeConfig(payload);
    expect(compressed).toContain("+");
    const url = payloadToUrl(payload)!;
    expect(url).toContain("%2B");
    expect(decodeConfig(new URLSearchParams(url).get("p")!)).toEqual(payload);
    expect(urlToPayload(new URLSearchParams(url))).toEqual(payload);
  });

  test("decodes the reported 50-symbol %2B shared link without falling back to ORB", () => {
    const search = new URLSearchParams(`?p=${C04_SHARED_P}`);
    expect(decodeConfig(C04_SHARED_P)).toEqual({
      variation: "20",
      strategy: "ema_cross",
      symbols: NIFTY50_SYMBOLS,
    });
    const parsed = parseBacktestQuery(search, { variationIds: new Set(["20"]) });
    expect(parsed.source).toBe("p");
    expect(parsed.issues).toEqual([]);
    expect(parsed.payload?.variation).toBe("20");
    expect(parsed.payload?.strategy).toBe("ema_cross");
    expect(parsed.payload?.symbols).toHaveLength(50);
    expect(parsed.payload?.symbols).toEqual(NIFTY50_SYMBOLS);
  });

  test("malformed percent escapes in p= return null instead of throwing", () => {
    expect(decodeConfig("%E0%A4%A")).toBeNull();
    expect(urlToPayload(new URLSearchParams("?p=%E0%A4%A"))).toBeNull();
  });

  test("sl_pct and stop_loss_pct round-trip as distinct keys", () => {
    const params = { sl_pct: 2.0, stop_loss_pct: 0.7, tp_pct: 3.0, take_profit_pct: 4.0 };
    expect(decodeConfig(encodeConfig({ strategy: "orb", params }))).toEqual({
      strategy: "orb",
      params,
    });
  });

  test("breakout_buffer_pct round-trips through the URL payload", () => {
    const params = { breakout_buffer_pct: 0.9 };
    expect(decodeConfig(encodeConfig({ strategy: "orb", params }))).toEqual({
      strategy: "orb",
      params,
    });
  });

  test("params encode by full key, not a hand short-code map", () => {
    const encoded = encodeConfig({ params: { stop_loss_pct: 0.7, timeframe: "15" } });
    const json = JSON.parse(decompressFromEncodedURIComponent(encoded));
    expect(json.r).toEqual({ stop_loss_pct: 0.7, timeframe: "15" });
  });

  test("timeframe string and number round-trip preserving type", () => {
    const asString = decodeConfig(encodeConfig({ params: { timeframe: "5" } }));
    expect(asString?.params?.timeframe).toBe("5");
    expect(typeof asString?.params?.timeframe).toBe("string");

    const asNumber = decodeConfig(encodeConfig({ params: { timeframe: 5 } }));
    expect(asNumber?.params?.timeframe).toBe(5);
    expect(typeof asNumber?.params?.timeframe).toBe("number");
  });

  test("DEFAULT_DAYS (2190) is stripped from the payload; 180 is now non-default", () => {
    expect(DEFAULT_DAYS).toBe(2190);
    expect(configToPayload(orbInput({ ...ORB_BACKEND_DEFAULTS }))).toEqual({});
    expect(configToPayload({ ...orbInput({ ...ORB_BACKEND_DEFAULTS }), days: 180 }).days).toBe(180);
  });
});

const encodedPayload = (raw: unknown) =>
  `?p=${compressToEncodedURIComponent(JSON.stringify(raw))}`;

describe("malformed p= payloads are validated, never thrown", () => {
  test.each([
    ["symbols string", { y: "NIFTY" }],
    ["strategy number", { s: 123 }],
    ["symbols object", { y: { a: 1 } }],
  ])("rejects %s", (_label, raw) => {
    expect(() => urlToPayload(new URLSearchParams(encodedPayload(raw)))).not.toThrow();
    expect(urlToPayload(new URLSearchParams(encodedPayload(raw)))).toBeNull();
    const parsed = parseBacktestQuery(new URLSearchParams(encodedPayload(raw)));
    expect(parsed.payload).toBeNull();
    expect(parsed.issues.length).toBeGreaterThan(0);
  });

  test("non-object JSON payloads are rejected", () => {
    for (const raw of [null, 42, "text", [1, 2]]) {
      expect(sanitizeConfigPayload(raw).valid).toBe(false);
    }
  });

  test("keeps valid fields and reports the bad ones", () => {
    const parsed = parseBacktestQuery(
      new URLSearchParams(encodedPayload({ s: "orb", y: ["RELIANCE", 42, "tcs"], d: "abc" })),
    );
    expect(parsed.payload).toEqual({ strategy: "orb", symbols: ["RELIANCE", "TCS"] });
    expect(parsed.issues.join(" ")).toMatch(/symbol/i);
    expect(parsed.issues.join(" ")).toMatch(/days/i);
  });

  test("drops non-primitive param values", () => {
    const parsed = parseBacktestQuery(
      new URLSearchParams(encodedPayload({ r: { sl_pct: { nested: 1 }, timeframe: [1] } })),
    );
    expect(parsed.payload).toBeNull();
    expect(parsed.issues.length).toBeGreaterThan(0);
  });

  test("normalizes and clamps days", () => {
    expect(urlToPayload(new URLSearchParams(encodedPayload({ d: "365" })))?.days).toBe(365);
    expect(urlToPayload(new URLSearchParams(encodedPayload({ d: 45.9 })))?.days).toBe(45);
    expect(urlToPayload(new URLSearchParams(encodedPayload({ d: 1e9 })))?.days).toBe(
      MAX_BACKTEST_DAYS,
    );
    expect(urlToPayload(new URLSearchParams(encodedPayload({ d: -5 })))?.days).toBe(1);
    expect(urlToPayload(new URLSearchParams(encodedPayload({ d: "abc" })))).toBeNull();
    expect(urlToPayload(new URLSearchParams(encodedPayload({ d: {} })))).toBeNull();
  });

  test("normalizes enum options and clamps numbers to the generated schema", () => {
    const payload = urlToPayload(
      new URLSearchParams(
        encodedPayload({
          s: "trendline_fvg",
          r: {
            timeframe: "15",
            side: "sideways",
            min_touches: -5,
            max_hold_bars: 999999,
          },
        }),
      ),
    );
    expect(payload?.params).toEqual({
      timeframe: "1D",
      side: "both",
      min_touches: 2,
      max_hold_bars: 500,
    });
  });

  test("normalizes cost flags and drops unreadable ones", () => {
    expect(urlToPayload(new URLSearchParams(encodedPayload({ c: "yes" })))?.includeCosts).toBe(true);
    expect(urlToPayload(new URLSearchParams(encodedPayload({ c: "0" })))?.includeCosts).toBe(false);
    expect(urlToPayload(new URLSearchParams(encodedPayload({ c: "maybe" })))).toBeNull();
  });

  test("drops unknown strategy ids together with their params", () => {
    const parsed = parseBacktestQuery(
      new URLSearchParams(encodedPayload({ s: "unknown_strategy_xyz", r: { sl_pct: 2 } })),
    );
    expect(parsed.payload).toBeNull();
    expect(parsed.issues.join(" ")).toContain("unknown_strategy_xyz");
  });

  test("drops unknown variation ids when the registry is available", () => {
    const search = new URLSearchParams("?variation=does-not-exist-123");
    expect(urlToPayload(search)).toEqual({ variation: "does-not-exist-123" });
    const parsed = parseBacktestQuery(search, { variationIds: new Set(["real-id"]) });
    expect(parsed.payload).toBeNull();
    expect(parsed.issues.join(" ")).toContain("does-not-exist-123");
  });

  test("drops unknown pattern shortcut ids", () => {
    expect(urlToPayload(new URLSearchParams("?pattern=not_a_pattern"))).toBeNull();
    expect(urlToPayload(new URLSearchParams("?pattern=bear_flag"))).toEqual({
      params: { pattern_id: "bear_flag" },
    });
  });
});

describe("p= precedence over plain params", () => {
  const validP = compressToEncodedURIComponent(JSON.stringify({ d: 120, y: ["TCS"] }));

  test("a fully valid p= wins", () => {
    const parsed = parseBacktestQuery(
      new URLSearchParams(`?strategy=trendline_fvg&days=30&p=${validP}`),
    );
    expect(parsed.source).toBe("p");
    expect(parsed.payload).toEqual({ days: 120, symbols: ["TCS"] });
  });

  test("a fully valid p= suppresses issues from shadowed plain params", () => {
    const parsed = parseBacktestQuery(new URLSearchParams(`?days=abc&p=${validP}`));
    expect(parsed.source).toBe("p");
    expect(parsed.issues).toEqual([]);
  });

  test("a corrupt p= falls back to plain params", () => {
    const parsed = parseBacktestQuery(
      new URLSearchParams("?strategy=trendline_fvg&days=30&p=not-valid-lz"),
    );
    expect(parsed.source).toBe("plain");
    expect(parsed.payload).toEqual({ strategy: "trendline_fvg", days: 30 });
    expect(parsed.issues.length).toBeGreaterThan(0);
  });

  test("a partially invalid p= falls back to plain params", () => {
    const badP = compressToEncodedURIComponent(
      JSON.stringify({ d: { nested: true }, y: ["TCS"] }),
    );
    const parsed = parseBacktestQuery(
      new URLSearchParams(`?strategy=trendline_fvg&days=30&p=${badP}`),
    );
    expect(parsed.source).toBe("plain");
    expect(parsed.payload).toEqual({ strategy: "trendline_fvg", days: 30 });
  });

  test("a partially invalid p= without plain params keeps its valid fields", () => {
    const badP = compressToEncodedURIComponent(JSON.stringify({ s: "orb", d: {} }));
    const parsed = parseBacktestQuery(new URLSearchParams(`?p=${badP}`));
    expect(parsed.source).toBe("p");
    expect(parsed.payload).toEqual({ strategy: "orb" });
  });
});

describe("configToPayload default stripping (backend defaults)", () => {
  test("params equal to backend orb defaults are stripped entirely", () => {
    expect(configToPayload(orbInput({ ...ORB_BACKEND_DEFAULTS }))).toEqual({});
  });

  test("only non-default backend params survive stripping", () => {
    const payload = configToPayload(
      orbInput({ ...ORB_BACKEND_DEFAULTS, sl_pct: 2.0, breakout_buffer_pct: 0.9 }),
    );
    expect(payload.params).toEqual({ sl_pct: 2.0, breakout_buffer_pct: 0.9 });
    expect(payload.strategy).toBe("orb");
  });

  test("unknown strategy params are preserved (no defaults to strip against)", () => {
    const payload = configToPayload({
      selectedStrategy: "unknown_strategy",
      selectedVariation: null,
      selectedSymbols: [],
      days: DEFAULT_DAYS,
      includeCosts: true,
      params: { custom_pct: 1.5, sl_pct: 2.0 },
    });
    expect(payload.strategy).toBe("unknown_strategy");
    expect(payload.params).toEqual({ custom_pct: 1.5, sl_pct: 2.0 });
  });

  // ema_cross generated default timeframe is the number 5; a select/URL
  // value carries it as the string "5" and must still strip as default.
  test("numeric-string timeframe strips against a numeric generated default (ema_cross)", () => {
    const payload = configToPayload({
      selectedStrategy: "ema_cross",
      selectedVariation: null,
      selectedSymbols: [],
      days: DEFAULT_DAYS,
      includeCosts: true,
      params: { ...getStrategyDefaults("ema_cross"), timeframe: "5" },
    });
    expect(payload.params).toBeUndefined();
  });

  test("numeric timeframe strips against a string generated default (orb)", () => {
    const payload = configToPayload(orbInput({ ...ORB_BACKEND_DEFAULTS, timeframe: 5 }));
    expect(payload).toEqual({});
  });

  test("non-default numeric-string timeframe is preserved as a string", () => {
    const payload = configToPayload({
      selectedStrategy: "ema_cross",
      selectedVariation: null,
      selectedSymbols: [],
      days: DEFAULT_DAYS,
      includeCosts: true,
      params: { ...getStrategyDefaults("ema_cross"), timeframe: "15" },
    });
    expect(payload.params).toEqual({ timeframe: "15" });
  });
});

const VARIATION_UUID = "810a61e5-60ee-4ae4-ac7b-320863b108dc";
const VARIATIONS = [
  {
    id: VARIATION_UUID,
    internal_id: 9,
    name: "EMA 9/21 Cross Template",
    strategy_type: "EMA_CROSS",
    description: "",
    is_template: true,
    is_default: false,
    ema_fast_period: 9,
    ema_slow_period: 21,
  },
];
const knownIds = () => new Set(VARIATIONS.flatMap((v) => [v.id, shortVariationId(v)]));

describe("short backtest variation ids in shared links", () => {
  afterEach(() => {
    cleanup();
    resetBacktestState();
    window.history.replaceState(null, "", "/backtest");
  });

  test("configToPayload writes short ids for both short and legacy UUID state", () => {
    const base = {
      ...orbInput({ ...ORB_BACKEND_DEFAULTS }),
      selectedStrategy: "ema_cross",
    };
    expect(configToPayload({ ...base, selectedVariation: "9" }, VARIATIONS).variation).toBe("9");
    expect(configToPayload({ ...base, selectedVariation: VARIATION_UUID }, VARIATIONS).variation).toBe("9");
  });

  test("parseBacktestQuery accepts short ids and legacy UUIDs, drops unknown ids", () => {
    const shortP = `?p=${compressToEncodedURIComponent(JSON.stringify({ v: "9", y: ["TCS"] }))}`;
    const legacyP = `?p=${compressToEncodedURIComponent(JSON.stringify({ v: VARIATION_UUID, y: ["TCS"] }))}`;
    const badP = `?p=${compressToEncodedURIComponent(JSON.stringify({ v: "999", y: ["TCS"] }))}`;

    expect(parseBacktestQuery(new URLSearchParams(shortP), { variationIds: knownIds() }).payload)
      .toEqual({ variation: "9", symbols: ["TCS"] });
    expect(parseBacktestQuery(new URLSearchParams(legacyP), { variationIds: knownIds() }).payload)
      .toEqual({ variation: VARIATION_UUID, symbols: ["TCS"] });
    expect(parseBacktestQuery(new URLSearchParams(badP), { variationIds: knownIds() }).issues.join(" "))
      .toContain("999");
  });

  test("hydrates a legacy UUID p= link into short state and rewrites the URL with the short id", async () => {
    const shared = `?p=${compressToEncodedURIComponent(
      JSON.stringify({ v: VARIATION_UUID, y: ["HDFCBANK"], s: "ema_cross" }),
    )}`;
    setVariations(VARIATIONS as never);
    window.history.replaceState(null, "", `/backtest${shared}`);

    renderHook(() => useBacktestQueryParams());

    await waitFor(() => expect(getBacktestState().selectedVariation).toBe("9"));
    expect(getBacktestState().selectedStrategy).toBe("ema_cross");
    expect(getBacktestState().params.ema_fast_period).toBe(9);
    expect(getBacktestState().selectedSymbols).toEqual(["HDFCBANK"]);

    await waitFor(() => {
      const encoded = new URLSearchParams(window.location.search).get("p");
      expect(decodeConfig(encoded ?? "")?.variation).toBe("9");
    });
  });

  test("hydrates a short-id p= link with strategy and param mapping", async () => {
    const shared = `?p=${compressToEncodedURIComponent(
      JSON.stringify({ v: "9", y: ["TCS"], r: { stop_loss_pct: 1 } }),
    )}`;
    setVariations(VARIATIONS as never);
    window.history.replaceState(null, "", `/backtest${shared}`);

    renderHook(() => useBacktestQueryParams());

    await waitFor(() => expect(getBacktestState().selectedVariation).toBe("9"));
    expect(getBacktestState().selectedStrategy).toBe("ema_cross");
    expect(getBacktestState().params.ema_slow_period).toBe(21);
    expect(getBacktestState().params.stop_loss_pct).toBe(1);
    expect(getBacktestState().selectedSymbols).toEqual(["TCS"]);
  });

  test("setSelectedVariation with a legacy UUID writes the short id to the URL", async () => {
    setVariations(VARIATIONS as never);
    window.history.replaceState(null, "", "/backtest");
    renderHook(() => useBacktestQueryParams());
    setSelectedVariation(VARIATION_UUID);

    await waitFor(() => {
      const encoded = new URLSearchParams(window.location.search).get("p");
      expect(decodeConfig(encoded ?? "")?.variation).toBe("9");
    });
  });
});

describe("short backtest share URLs", () => {
  const nifty50 = [...BACKTEST_UNIVERSES.nifty50];
  const presetState = (overrides: Partial<BacktestConfigInput> = {}): BacktestConfigInput => ({
    selectedStrategy: "orb",
    selectedVariation: null,
    selectedSymbols: nifty50,
    days: DEFAULT_DAYS,
    includeCosts: true,
    params: { ...ORB_BACKEND_DEFAULTS },
    ...overrides,
  });
  const lockedVariations = [
    ...VARIATIONS,
    {
      id: "2f0c1e7e-b444-4669-8cb7-c110c515b139",
      internal_id: 20,
      name: "EMA 9/21 C04 (1:2)",
      strategy_type: "EMA_CROSS",
      is_template: false,
      is_default: false,
      params_json: { risk_reward: "1:2", timeframe: 5, locked: true },
    },
  ];

  afterEach(() => {
    cleanup();
    resetBacktestState();
    window.history.replaceState(null, "", "/backtest");
  });

  test.each(["nifty50", "nifty100", "nifty200", "nifty500"] as const)(
    "u=%s expands to the exact backend constituent list",
    (id) => {
      const parsed = parseBacktestQuery(new URLSearchParams(`?u=${id}`));
      expect(parsed.payload).toEqual({ symbols: [...BACKTEST_UNIVERSES[id]] });
      expect(parsed.issues).toEqual([]);
    },
  );

  test("parses u/v/s/d/t together and keeps v/s/d/t optional", () => {
    expect(
      urlToPayload(
        new URLSearchParams("?u=NIFTY50&v=9&s=ema_cross&d=180&t=15"),
        { variationIds: knownIds() },
      ),
    ).toEqual({
      symbols: nifty50,
      variation: "9",
      strategy: "ema_cross",
      days: 180,
      params: { timeframe: 15 },
    });
    expect(urlToPayload(new URLSearchParams("?v=22"))).toEqual({ variation: "22" });
    expect(urlToPayload(new URLSearchParams("?u=nifty50&d=45"))).toEqual({
      symbols: nifty50,
      days: 45,
    });
  });

  test("unknown u is ignored without an issue, and plain symbols still apply", () => {
    expect(parseBacktestQuery(new URLSearchParams("?u=not-a-preset"))).toEqual({
      payload: null,
      issues: [],
      source: null,
    });
    expect(parseBacktestQuery(new URLSearchParams("?u=not-a-preset&symbol=TCS")).payload).toEqual({
      symbols: ["TCS"],
    });
  });

  test("a fully valid p= still wins over short parameters", () => {
    const validP = compressToEncodedURIComponent(JSON.stringify({ d: 120, y: ["TCS"] }));
    const parsed = parseBacktestQuery(new URLSearchParams(`?u=nifty50&v=9&d=30&p=${validP}`));
    expect(parsed.source).toBe("p");
    expect(parsed.payload).toEqual({ days: 120, symbols: ["TCS"] });
  });

  test("canonicalizes a preset universe plus locked variation to a ~20-char URL", () => {
    const qs = configToShortUrl(
      presetState({
        selectedStrategy: "ema_cross",
        selectedVariation: "20",
        params: { ema_fast_period: 9, ema_slow_period: 21, risk_reward: "1:2", timeframe: 5 },
      }),
      lockedVariations,
    );
    expect(qs).toBe("u=nifty50&v=20");
    expect(qs!.length).toBeLessThan(30);
    expect(urlToPayload(new URLSearchParams(qs!))).toEqual({
      symbols: nifty50,
      variation: "20",
    });
  });

  test("omits defaults and includes only overridden s/d/t", () => {
    expect(configToShortUrl(presetState())).toBe("u=nifty50");
    expect(configToShortUrl(presetState({ days: 180 }))).toBe("u=nifty50&d=180");
    expect(
      configToShortUrl(
        presetState({
          selectedStrategy: "ema_cross",
          params: { ...getStrategyDefaults("ema_cross"), timeframe: "15" },
        }),
      ),
    ).toBe("u=nifty50&s=ema_cross&t=15");
    expect(
      configToShortUrl(
        presetState({
          selectedVariation: "9",
          params: { ...getStrategyDefaults("ema_cross"), timeframe: 15 },
        }),
        VARIATIONS,
      ),
    ).toBe("u=nifty50&v=9&t=15");
  });

  test("keeps ?p= encoding for custom symbols, costs off or non-timeframe overrides", () => {
    expect(configToShortUrl(presetState({ selectedSymbols: ["TCS", "NETWEB"] }))).toMatch(/^p=/);
    expect(configToShortUrl(presetState({ includeCosts: false }))).toMatch(/^p=/);
    expect(configToShortUrl(presetState({ params: { ...ORB_BACKEND_DEFAULTS, sl_pct: 2 } }))).toMatch(
      /^p=/,
    );
    const custom = configToShortUrl(presetState({ selectedSymbols: ["TCS", "NETWEB"] }))!;
    expect(decodeConfig(new URLSearchParams(custom).get("p")!)?.symbols).toEqual([
      "TCS",
      "NETWEB",
    ]);
  });

  test("hydrates ?u=nifty50&v=9&d=180 and rewrites the URL to the same short form", async () => {
    setVariations(VARIATIONS as never);
    window.history.replaceState(null, "", "/backtest?u=nifty50&v=9&d=180");
    const { result } = renderHook(() => useBacktestQueryParams());

    await waitFor(() => expect(getBacktestState().selectedVariation).toBe("9"));
    expect(getBacktestState().selectedStrategy).toBe("ema_cross");
    expect(getBacktestState().params.ema_fast_period).toBe(9);
    expect(getBacktestState().days).toBe(180);
    expect(getBacktestState().selectedSymbols).toEqual(nifty50);
    expect(result.issues()).toEqual([]);

    await waitFor(() =>
      expect(window.location.search).toBe("?u=nifty50&v=9&d=180"),
    );
  });

  test("hydrates ?v=9 alone with the default symbols and no notice", async () => {
    setVariations(VARIATIONS as never);
    window.history.replaceState(null, "", "/backtest?v=9");
    const { result } = renderHook(() => useBacktestQueryParams());

    await waitFor(() => expect(getBacktestState().selectedVariation).toBe("9"));
    expect(getBacktestState().selectedSymbols).toEqual(["NETWEB", "SBILIFE"]);
    expect(result.issues()).toEqual([]);
  });

  test("canonicalizes after a symbol edit and restores ?u= for a reordered preset", async () => {
    setVariations(VARIATIONS as never);
    window.history.replaceState(null, "", "/backtest?u=nifty50&v=9");
    renderHook(() => useBacktestQueryParams());
    await waitFor(() => expect(window.location.search).toBe("?u=nifty50&v=9"));

    setSelectedSymbols(["TCS", "RELIANCE"]);
    await waitFor(() => {
      const p = new URLSearchParams(window.location.search);
      expect(p.get("u")).toBeNull();
      expect(decodeConfig(p.get("p") ?? "")?.symbols).toEqual(["TCS", "RELIANCE"]);
    });

    setSelectedSymbols([...nifty50].reverse());
    await waitFor(() => expect(window.location.search).toBe("?u=nifty50&v=9"));
  });
});

describe("clean Backtest home vs explicit URL config", () => {
  const reportedShared = encodedPayload({ y: ["CUPID"], r: { stop_loss_pct: 1 }, s: "ema_cross" });

  afterEach(() => {
    cleanup();
    resetBacktestState();
    window.history.replaceState(null, "", "/backtest");
  });

  test("plain /backtest nav resets an unpinned edited session and keeps URL clean", async () => {
    setVariations(VARIATIONS as never);
    window.history.replaceState(null, "", "/backtest");
    const first = renderHook(() => useBacktestQueryParams());
    setSelectedStrategy("ema_cross");
    setSelectedSymbols(["CUPID"]);
    setParams({ ...getStrategyDefaults("ema_cross"), stop_loss_pct: 1 });
    setDays(30);

    await waitFor(() => expect(new URLSearchParams(window.location.search).get("p")).toBeTruthy());
    first.cleanup();

    // Sidebar Backtest link navigates to plain /backtest and resets the unpinned session.
    window.history.replaceState(null, "", "/backtest");
    resetBacktestForHomeNav();
    renderHook(() => useBacktestQueryParams());
    await waitFor(() => expect(getBacktestState().selectedStrategy).toBe("orb"));
    expect(getBacktestState().selectedSymbols).toEqual(["NETWEB", "SBILIFE"]);
    expect(getBacktestState().days).toBe(DEFAULT_DAYS);
    expect(getBacktestState().params.stop_loss_pct).toBeUndefined();
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(window.location.search).toBe("");
  });

  test("reported ?p= link hydrates exactly and stays pinned across in-tab nav back", async () => {
    setVariations(VARIATIONS as never);
    window.history.replaceState(null, "", `/backtest${reportedShared}`);
    const first = renderHook(() => useBacktestQueryParams());
    await waitFor(() => expect(getBacktestState().selectedStrategy).toBe("ema_cross"));
    expect(getBacktestState().selectedSymbols).toEqual(["CUPID"]);
    expect(getBacktestState().params.stop_loss_pct).toBe(1);
    first.cleanup();

    window.history.replaceState(null, "", "/backtest");
    renderHook(() => useBacktestQueryParams());
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(getBacktestState().selectedStrategy).toBe("ema_cross");
    expect(getBacktestState().selectedSymbols).toEqual(["CUPID"]);
    expect(window.location.search).toBe("");
  });

  test("editing after an explicit ?p= load unpins so home nav resets to defaults", async () => {
    setVariations(VARIATIONS as never);
    window.history.replaceState(null, "", `/backtest${reportedShared}`);
    const first = renderHook(() => useBacktestQueryParams());
    await waitFor(() => expect(getBacktestState().selectedSymbols).toEqual(["CUPID"]));

    setSelectedSymbols(["TATASTEEL"]);
    await waitFor(() => {
      expect(decodeConfig(new URLSearchParams(window.location.search).get("p") ?? "")?.symbols).toEqual(
        ["TATASTEEL"],
      );
    });
    expect(isBacktestUrlConfigPinned()).toBe(false);
    first.cleanup();

    window.history.replaceState(null, "", "/backtest");
    resetBacktestForHomeNav();
    renderHook(() => useBacktestQueryParams());
    await waitFor(() => expect(getBacktestState().selectedStrategy).toBe("orb"));
    expect(getBacktestState().selectedSymbols).toEqual(["NETWEB", "SBILIFE"]);
  });
});
