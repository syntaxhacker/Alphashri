// @vitest-environment happy-dom
import { describe, expect, test } from "vitest";
import { compressToEncodedURIComponent, decompressFromEncodedURIComponent } from "lz-string";
import {
  configToPayload,
  decodeConfig,
  encodeConfig,
  payloadToUrl,
  urlToPayload,
  type BacktestConfigInput,
} from "./useBacktestQueryParams";
import { DEFAULT_DAYS } from "../../state/backtest";
import { getStrategyDefaults } from "../../config/backtestDefaults";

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

  test("DEFAULT_DAYS (90) is stripped from the payload; 180 is now non-default", () => {
    expect(DEFAULT_DAYS).toBe(90);
    expect(configToPayload(orbInput({ ...ORB_BACKEND_DEFAULTS }))).toEqual({});
    expect(configToPayload({ ...orbInput({ ...ORB_BACKEND_DEFAULTS }), days: 180 }).days).toBe(180);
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
