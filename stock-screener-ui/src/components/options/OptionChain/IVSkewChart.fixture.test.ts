import { describe, expect, it } from "vitest";
import { apiRoute } from "../../../../tests/mocks/routeHelper";
import { setupOptionsMocks } from "../../../../tests/mocks/apiResponses";
import { smilePoints, type OptionSide } from "@/utils/optionsAnalyticsMath";
import { buildSmileSeries } from "./IVSkewChart";

type Handler = (route: { fulfill: (response: { body: string }) => Promise<void> }) => Promise<void>;

/** Read the very responses the E2E evidence lane installs on the page. */
async function fixtureBody(path: string): Promise<any> {
  const handlers = new Map<string, Handler>();
  const page = {
    route: async (pattern: RegExp, handler: Handler) => {
      handlers.set(pattern.source, handler);
    },
  };
  await setupOptionsMocks(page as never);
  const handler = handlers.get(apiRoute(path).source);
  expect(handler, `missing ${path} route in options fixture`).toBeDefined();
  let body: any;
  await handler!({
    fulfill: async (response) => {
      body = JSON.parse(response.body);
    },
  });
  return body;
}

function ivPoints(chain: any[], side: OptionSide) {
  return chain.map((row) => {
    const leg = side === "CE" ? row.ce : row.pe;
    return {
      strike: row.strike,
      moneyness: null,
      iv: leg?.option_greeks?.iv ?? null,
      delta: leg?.option_greeks?.delta ?? null,
      oi: leg?.market_data?.oi ?? null,
      ltp: leg?.market_data?.ltp ?? null,
    };
  });
}

describe("options IV-skew E2E fixture", () => {
  it("leaves at least three OTM points on each side after the real smile filter", async () => {
    const chain = await fixtureBody("options/chain");
    const spotResponse = await fixtureBody("options/spot");
    expect(spotResponse.spot).toBe(chain.spot);

    // A line with a single point and symbol:"none" paints no ink at all — the
    // P0 blank-chart regression. The filter must leave a drawable ladder.
    for (const side of ["CE", "PE"] as const) {
      const points = smilePoints(ivPoints(chain.chain, side), chain.spot, side);
      expect(points.length, `${side} must have >=3 OTM points`).toBeGreaterThanOrEqual(3);
      expect(points.every((p) => p.iv > 0)).toBe(true);
      expect(points.every((p) => (side === "CE" ? p.delta! > 0 : p.delta! < 0))).toBe(true);
    }
  });

  it("keeps both plotted series non-empty and distinct at the fixture spot", async () => {
    const chain = await fixtureBody("options/chain");
    const series = buildSmileSeries(chain.chain, chain.spot);
    const ceStrikes = series.strikes.filter((_, i) => series.ce[i] != null);
    const peStrikes = series.strikes.filter((_, i) => series.pe[i] != null);

    expect(ceStrikes.length).toBeGreaterThanOrEqual(2);
    expect(peStrikes.length).toBeGreaterThanOrEqual(2);
    expect(ceStrikes).toEqual([24000, 24100, 24200]);
    expect(peStrikes).toEqual([23700, 23800, 23900]);
    expect(series.ce.every((v) => v == null || v > 0)).toBe(true);
    expect(series.pe.every((v) => v == null || v > 0)).toBe(true);
    expect(new Set([...ceStrikes, ...peStrikes]).size).toBe(6);
  });
});
