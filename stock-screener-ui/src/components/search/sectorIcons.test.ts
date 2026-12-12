import { describe, expect, test } from "vitest";
import {
  SECTOR_ICON_FALLBACK,
  SECTOR_ICON_KEYS,
  resolveSectorIconKey,
  type SectorIconKey,
} from "./sectorIcons";

describe("SECTOR_ICON_KEYS contract", () => {
  test("lists every key exactly once, in the documented order", () => {
    expect([...SECTOR_ICON_KEYS]).toEqual([
      "landmark",
      "cpu",
      "heart-pulse",
      "fuel",
      "shopping-bag",
      "utensils",
      "truck",
      "factory",
      "flask",
      "plug",
      "building",
      "megaphone",
      "radio",
      "leaf",
      "plane",
      "hammer",
      "wallet",
      "chart",
      "box",
      "globe",
      "fallback",
    ]);
    expect(new Set(SECTOR_ICON_KEYS).size).toBe(SECTOR_ICON_KEYS.length);
  });

  test("SECTOR_ICON_FALLBACK is the fallback key", () => {
    expect(SECTOR_ICON_FALLBACK).toBe("fallback");
    expect(SECTOR_ICON_KEYS).toContain(SECTOR_ICON_FALLBACK);
  });
});

// Realistic NSE500 / ICB-style sector names. Consumer Non-Durables shares
// shopping-bag with Consumer Durables (both are consumer goods; only
// Consumer Services / food-related names take utensils), and Commercial
// Services takes building (commercial offices) alongside Real Estate.
const NSE500_SECTOR_MATRIX: readonly (readonly [string, SectorIconKey])[] = [
  ["Finance", "landmark"],
  ["Technology Services", "cpu"],
  ["Electronic Technology", "cpu"],
  ["Health Technology", "heart-pulse"],
  ["Health Services", "heart-pulse"],
  ["Energy Minerals", "fuel"],
  ["Non-Energy Minerals", "hammer"],
  ["Consumer Durables", "shopping-bag"],
  ["Consumer Non-Durables", "shopping-bag"],
  ["Consumer Services", "utensils"],
  ["Retail Trade", "shopping-bag"],
  ["Distribution Services", "truck"],
  ["Transportation", "truck"],
  ["Industrial Services", "factory"],
  ["Producer Manufacturing", "factory"],
  ["Process Industries", "flask"],
  ["Utilities", "plug"],
  ["Power Generation", "plug"],
  ["Commercial Services", "building"],
  ["Miscellaneous", "box"],
  ["Communications", "radio"],
  ["Real Estate", "building"],
  ["Media", "megaphone"],
];

describe("resolveSectorIconKey NSE500 sector matrix", () => {
  test.each(NSE500_SECTOR_MATRIX)("%s -> %s", (sector, expected) => {
    expect(resolveSectorIconKey(sector)).toBe(expected);
  });
});

describe("resolveSectorIconKey keyword branches", () => {
  const cases: readonly (readonly [string, SectorIconKey])[] = [
    // Finance subdivision: bank > investment > capital-markets > generic financ.
    ["Banking", "landmark"],
    ["Investment Services", "wallet"],
    ["Investment Bank", "landmark"],
    ["Capital Markets", "chart"],
    ["Financial Services", "landmark"],
    // Health / technology.
    ["Pharmaceuticals", "heart-pulse"],
    ["Biotech", "heart-pulse"],
    ["Medical Devices", "heart-pulse"],
    ["Software", "cpu"],
    ["Semiconductor", "cpu"],
    ["Computer Services", "cpu"],
    // Energy vs non-energy minerals.
    ["Oil and Gas", "fuel"],
    ["Natural Gas", "fuel"],
    ["Non-Energy Minerals", "hammer"],
    ["Non Energy Minerals", "hammer"],
    // Consumer.
    ["Food Processing", "utensils"],
    ["Restaurants", "utensils"],
    // Transport: airline before generic transport.
    ["Airlines", "plane"],
    ["Aviation", "plane"],
    ["Airline Transportation", "plane"],
    ["Logistics", "truck"],
    // Distribution before generic consumer goods: without the early rule this
    // would take shopping-bag via "consumer" instead of truck.
    ["Consumer Distribution", "truck"],
    // Industry / materials.
    ["Machinery", "factory"],
    ["Electrical Equipment", "factory"],
    ["Chemicals", "flask"],
    ["Basic Materials", "flask"],
    ["Metals and Mining", "hammer"],
    ["Mining", "hammer"],
    // Utilities / property / media / telecom / agriculture / generic.
    ["Construction", "building"],
    ["Entertainment", "megaphone"],
    ["Telecommunications", "radio"],
    ["Agriculture", "leaf"],
    ["Agricultural Services", "leaf"],
    ["Global Markets", "globe"],
    ["International", "globe"],
  ];

  test.each(cases)("%s -> %s", (sector, expected) => {
    expect(resolveSectorIconKey(sector)).toBe(expected);
  });

  test("every documented key is reachable from some sector name", () => {
    const reachable = new Set<SectorIconKey>([
      ...NSE500_SECTOR_MATRIX.map(([sector]) => resolveSectorIconKey(sector)),
      ...cases.map(([sector]) => resolveSectorIconKey(sector)),
      resolveSectorIconKey(null),
    ]);
    expect(reachable).toEqual(new Set(SECTOR_ICON_KEYS));
  });
});

describe("resolveSectorIconKey empty and unknown input", () => {
  test("blank, null, undefined and unknown names fall back", () => {
    expect(resolveSectorIconKey(null)).toBe(SECTOR_ICON_FALLBACK);
    expect(resolveSectorIconKey(undefined)).toBe(SECTOR_ICON_FALLBACK);
    expect(resolveSectorIconKey("")).toBe(SECTOR_ICON_FALLBACK);
    expect(resolveSectorIconKey("   ")).toBe(SECTOR_ICON_FALLBACK);
    expect(resolveSectorIconKey(" \t\n ")).toBe(SECTOR_ICON_FALLBACK);
    expect(resolveSectorIconKey("Zzunknownsector")).toBe(SECTOR_ICON_FALLBACK);
  });
});

describe("resolveSectorIconKey case-insensitivity", () => {
  test("upper, lower and mixed case resolve identically", () => {
    for (const [sector, expected] of NSE500_SECTOR_MATRIX) {
      expect(resolveSectorIconKey(sector.toUpperCase())).toBe(expected);
      expect(resolveSectorIconKey(sector.toLowerCase())).toBe(expected);
    }
    expect(resolveSectorIconKey("  hEaLtH TeChNoLoGy  ")).toBe("heart-pulse");
    expect(resolveSectorIconKey("NON-ENERGY MINERALS")).toBe("hammer");
    expect(resolveSectorIconKey("non_energy minerals")).toBe("hammer");
    expect(resolveSectorIconKey("MEDIA")).toBe("megaphone");
  });
});
