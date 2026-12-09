// @vitest-environment happy-dom
import { describe, expect, test } from "vitest";
import { compressToEncodedURIComponent } from "lz-string";
import {
  configToPayload,
  decodeConfig,
  encodeConfig,
  urlToPayload,
  type BacktestConfigInput,
} from "./useBacktestQueryParams";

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
    days: 180,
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
      days: 180,
      includeCosts: true,
      params: { custom_pct: 1.5, sl_pct: 2.0 },
    });
    expect(payload.strategy).toBe("unknown_strategy");
    expect(payload.params).toEqual({ custom_pct: 1.5, sl_pct: 2.0 });
  });
});
