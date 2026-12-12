import { describe, expect, it } from "vitest";
import { INDEX_ICON_FALLBACK, resolveIndexIconKey, type IndexIconKey } from "./indexIcons";

describe("resolveIndexIconKey — known index ids", () => {
  const cases: Array<[string, IndexIconKey]> = [
    // India headline + sector nifties: the generic nifty fallthrough.
    ["NIFTY", "trending-up"],
    ["NIFTYIT", "trending-up"],
    // No heart-pulse key in the set, so pharma falls through to trending-up.
    ["NIFTYPHARMA", "trending-up"],
    // Specific buckets must win over that fallthrough.
    ["BANKNIFTY", "landmark"],
    ["FINNIFTY", "wallet"],
    ["MIDCPNIFTY", "layers"],
    ["NIFTY500", "bar-chart"],
    ["SENSEX", "building"],
    ["INDIAVIX", "activity"],
    // US indices.
    ["sp500", "globe"],
    ["SP500", "globe"],
    ["nasdaq100", "cpu"],
    ["dow30", "factory"],
  ];

  for (const [input, expected] of cases) {
    it(`${input} -> ${expected}`, () => {
      expect(resolveIndexIconKey(input)).toBe(expected);
    });
  }
});

describe("resolveIndexIconKey — precedence over broader buckets", () => {
  const cases: Array<[string, IndexIconKey]> = [
    // Contains "500" but is not the S&P 500.
    ["NIFTY500", "bar-chart"],
    ["NIFTY100", "bar-chart"],
    ["NIFTY200", "bar-chart"],
    ["NIFTYTOTALMKT", "bar-chart"],
    // Bank spellings, incl. exchange-prefixed BANKEX under BSE.
    ["NIFTYBANK", "landmark"],
    ["BANKEX", "landmark"],
    ["BSEBANKEX", "landmark"],
    ["NIFTYMIDCAP100", "layers"],
    // Documented choice: defence is sovereign/state-linked -> landmark.
    ["NIFTYDEFENCE", "landmark"],
    ["NDX", "cpu"],
    ["DJIA", "factory"],
  ];

  for (const [input, expected] of cases) {
    it(`${input} -> ${expected}`, () => {
      expect(resolveIndexIconKey(input)).toBe(expected);
    });
  }
});

describe("resolveIndexIconKey — display titles", () => {
  const cases: Array<[string, IndexIconKey]> = [
    ["Nifty 50", "trending-up"],
    ["Nifty Bank", "landmark"],
    ["Nifty Midcap 100", "layers"],
    ["Nifty Total Market", "bar-chart"],
    ["BSE Sensex", "building"],
    ["India VIX", "activity"],
    ["S&P 500", "globe"],
    ["Nasdaq-100", "cpu"],
    ["Dow Jones Industrial Average", "factory"],
  ];

  for (const [input, expected] of cases) {
    it(`${input} -> ${expected}`, () => {
      expect(resolveIndexIconKey(input)).toBe(expected);
    });
  }
});

describe("resolveIndexIconKey — normalisation", () => {
  const cases: Array<[string, IndexIconKey]> = [
    ["index:nifty500", "bar-chart"],
    ["INDEX:NIFTY500", "bar-chart"],
    ["index:nse:midcpnifty", "layers"],
    ["nse:banknifty", "landmark"],
    ["bse:sensex", "building"],
    ["  NIFTY500  ", "bar-chart"],
    ["  banknifty  ", "landmark"],
    ["NiFtY", "trending-up"],
    ["  India VIX ", "activity"],
  ];

  for (const [input, expected] of cases) {
    it(`${JSON.stringify(input)} -> ${expected}`, () => {
      expect(resolveIndexIconKey(input)).toBe(expected);
    });
  }
});

describe("resolveIndexIconKey — fallback", () => {
  it("exposes the fallback key constant", () => {
    expect(INDEX_ICON_FALLBACK).toBe("fallback");
  });

  for (const input of [null, undefined, "", "   ", "index:"] as const) {
    it(`${JSON.stringify(input) ?? String(input)} -> fallback`, () => {
      expect(resolveIndexIconKey(input)).toBe(INDEX_ICON_FALLBACK);
    });
  }

  for (const input of ["UNKNOWNXYZ", "FTSE100", "ACMEINDEX"]) {
    it(`${input} -> fallback`, () => {
      expect(resolveIndexIconKey(input)).toBe(INDEX_ICON_FALLBACK);
    });
  }
});
