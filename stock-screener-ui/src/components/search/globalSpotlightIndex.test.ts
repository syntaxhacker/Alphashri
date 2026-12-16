import { describe, expect, test } from "vitest";
import {
  SPOTLIGHT_ACTIONS,
  SPOTLIGHT_PAGES,
  buildGlobalSpotlightIndex,
  globalSpotlightPageActionItems,
} from "./globalSpotlightIndex";
import { querySpotlightIndex } from "./spotlightRanking";
import type { SpotlightIndex } from "./spotlightTypes";

const byId = (index: SpotlightIndex, id: string) => index.items.find((item) => item.id === id);
const pagePath = (id: string) => SPOTLIGHT_PAGES.find((page) => page.id === id)?.path;

describe("SPOTLIGHT_PAGES routes", () => {
  test("ships exactly the 20 briefed pages, spot-checking the key routes", () => {
    expect(SPOTLIGHT_PAGES).toHaveLength(20);
    expect(pagePath("home")).toBe("/home");
    expect(pagePath("screener")).toBe("/screener");
    // Market is the `market` tab id in ScreenerPage, addressable as /screener/market.
    expect(pagePath("market")).toBe("/screener/market");
    expect(pagePath("sector")).toBe("/sector");
    expect(pagePath("patterns")).toBe("/patterns");
    expect(pagePath("backtest")).toBe("/backtest");
    expect(pagePath("paper")).toBe("/paper");
    expect(pagePath("bots")).toBe("/bots");
    expect(pagePath("strategies")).toBe("/strategies");
    expect(pagePath("strategy-runner")).toBe("/strategy-runner");
    expect(pagePath("options")).toBe("/options");
    expect(pagePath("index-report")).toBe("/report/index");
    expect(pagePath("profit")).toBe("/report/profit");
    expect(pagePath("news")).toBe("/news");
    expect(pagePath("settings")).toBe("/settings");
    expect(pagePath("admin")).toBe("/admin");
    expect(pagePath("agri")).toBe("/agri");
    expect(pagePath("orderflow")).toBe("/orderflow");
    expect(pagePath("replay")).toBe("/replay");
    expect(pagePath("chart")).toBe("/chart");
  });

  test("has unique ids and paths and no /poc route", () => {
    expect(new Set(SPOTLIGHT_PAGES.map((page) => page.id)).size).toBe(SPOTLIGHT_PAGES.length);
    expect(new Set(SPOTLIGHT_PAGES.map((page) => page.path)).size).toBe(SPOTLIGHT_PAGES.length);
    for (const page of SPOTLIGHT_PAGES) {
      expect(page.path.startsWith("/poc")).toBe(false);
      expect(page.path.startsWith("/")).toBe(true);
      expect(page.label.trim()).toBeTruthy();
    }
  });
});

describe("SPOTLIGHT_ACTIONS", () => {
  test("ships exactly the two universe-switch actions", () => {
    expect(SPOTLIGHT_ACTIONS).toEqual([
      { id: "switch-universe-india", label: "Switch search universe to India" },
      { id: "switch-universe-usa", label: "Switch search universe to USA" },
    ]);
  });
});

describe("globalSpotlightPageActionItems", () => {
  test("page items carry path, subtitle and lowercase keywords from label+id+path+aliases", () => {
    const items = globalSpotlightPageActionItems();
    const home = items.find((item) => item.id === "page:home");
    expect(home).toMatchObject({
      kind: "page",
      title: "Home",
      subtitle: "/home",
      path: "/home",
    });
    expect(home?.keywords).toBe(home?.keywords.toLowerCase());
    expect(home?.keywords).toContain("home");
    expect(home?.keywords).toContain("/home");

    const sector = items.find((item) => item.id === "page:sector");
    expect(sector?.keywords).toContain("sector analysis");

    const paper = items.find((item) => item.id === "page:paper");
    expect(paper?.title).toBe("Paper");
    expect(paper?.keywords).toContain("paper trading");
  });

  test("chart page keeps its briefed subtitle instead of the path", () => {
    const chart = globalSpotlightPageActionItems().find((item) => item.id === "page:chart");
    expect(chart).toMatchObject({
      kind: "page",
      title: "Chart",
      subtitle: "open a symbol",
      path: "/chart",
    });
  });

  test("action items carry actionId and fold description into subtitle/keywords", () => {
    const items = globalSpotlightPageActionItems();
    const india = items.find((item) => item.id === "action:switch-universe-india");
    expect(india).toMatchObject({
      kind: "action",
      title: "Switch search universe to India",
      actionId: "switch-universe-india",
    });
    expect(india?.keywords).toContain("switch search universe to india");
    expect(india?.keywords).toContain("switch-universe-india");

    const [custom] = globalSpotlightPageActionItems(
      undefined,
      [],
      [{ id: "do-x", label: "Do X", description: "Runs the X thing" }],
    );
    expect(custom).toMatchObject({
      id: "action:do-x",
      kind: "action",
      title: "Do X",
      subtitle: "Runs the X thing",
      actionId: "do-x",
    });
    expect(custom.keywords).toContain("runs the x thing");
  });

  test("returns pages then actions, 22 items by default", () => {
    const items = globalSpotlightPageActionItems();
    expect(items).toHaveLength(SPOTLIGHT_PAGES.length + SPOTLIGHT_ACTIONS.length);
    expect(items.slice(0, SPOTLIGHT_PAGES.length).every((item) => item.kind === "page")).toBe(true);
    expect(items.slice(SPOTLIGHT_PAGES.length).every((item) => item.kind === "action")).toBe(true);
  });

  test("universe scopes the switch actions; omitted universe keeps both", () => {
    const actionIds = (items: ReturnType<typeof globalSpotlightPageActionItems>) =>
      items.filter((item) => item.kind === "action").map((item) => item.id);
    expect(actionIds(globalSpotlightPageActionItems("india"))).toEqual([
      "action:switch-universe-usa",
    ]);
    expect(actionIds(globalSpotlightPageActionItems("usa"))).toEqual([
      "action:switch-universe-india",
    ]);
    expect(actionIds(globalSpotlightPageActionItems())).toEqual([
      "action:switch-universe-india",
      "action:switch-universe-usa",
    ]);
  });

  test("custom pages/actions override the defaults; blank entries are skipped", () => {
    const items = globalSpotlightPageActionItems(
      "india",
      [
        { id: "xray", label: "Xray", path: "/xray", aliases: ["Extra"] },
        { id: " ", label: "Blank", path: "/blank" },
        { id: "no-path", label: "No Path", path: " " },
      ],
      [{ id: "do-x", label: "Do X" }],
    );
    expect(items.map((item) => item.id)).toEqual(["page:xray", "action:do-x"]);
    expect(items[0]).toMatchObject({ subtitle: "/xray", path: "/xray" });
    expect(items[0]?.keywords).toContain("extra");
  });

  test("duplicate page/action ids dedupe with the first winning", () => {
    const items = globalSpotlightPageActionItems(
      undefined,
      [
        { id: "home", label: "Home", path: "/home" },
        { id: "home", label: "Home Again", path: "/dup" },
      ],
      [
        { id: "act", label: "Act" },
        { id: "act", label: "Act Again" },
      ],
    );
    expect(items.map((item) => item.id)).toEqual(["page:home", "action:act"]);
    expect(items[0]?.title).toBe("Home");
  });
});

describe("buildGlobalSpotlightIndex", () => {
  test("empty rows still yields every page and action item", () => {
    const index = buildGlobalSpotlightIndex({ rows: [] });
    expect(index.items).toHaveLength(SPOTLIGHT_PAGES.length + SPOTLIGHT_ACTIONS.length);
    expect(byId(index, "page:home")?.kind).toBe("page");
    expect(byId(index, "page:market")).toMatchObject({ path: "/screener/market" });
    expect(byId(index, "action:switch-universe-usa")).toMatchObject({
      kind: "action",
      actionId: "switch-universe-usa",
    });
    expect(index.items.some((item) => item.path?.startsWith("/poc"))).toBe(false);
  });

  test("orders globals first, then market items, and passes universe/builtAt through", () => {
    const index = buildGlobalSpotlightIndex({
      universe: "india",
      rows: [{ symbol: "RELIANCE", name: "Reliance Industries", sector: "Energy", exchange: "NSE" }],
      themes: [{ name: "AI", memberCount: 3 }],
      indices: [
        { id: "nifty50", title: "Nifty 50", universe: "india", memberCount: 50 },
        { id: "sp500", title: "S&P 500", universe: "usa", memberCount: 500 },
      ],
      now: 12345,
    });

    expect(index.universe).toBe("india");
    expect(index.builtAt).toBe(12345);

    // India-scoped: only the switch-to-USA action survives.
    const globalCount = SPOTLIGHT_PAGES.length + 1;
    expect(index.items[0]?.id).toBe("page:home");
    expect(index.items[SPOTLIGHT_PAGES.length]?.id).toBe("action:switch-universe-usa");
    expect(index.items[globalCount]?.id).toBe("stock:NSE:RELIANCE");

    expect(byId(index, "sector:Energy")).toMatchObject({ kind: "sector", memberCount: 1 });
    expect(byId(index, "theme:AI")).toMatchObject({ kind: "theme", memberCount: 3 });
    expect(byId(index, "index:nifty50")).toMatchObject({ kind: "index", title: "Nifty 50" });
    // Universe scoping comes from buildSpotlightIndex: the USA index is out.
    expect(byId(index, "index:sp500")).toBeUndefined();
  });

  // Regression (global-spotlight e2e test 6): typing "universe" while on
  // India must seed the USA switch active. Both switch actions tie on that
  // token and title-asc puts "...to India" first, so the no-op switch to the
  // current universe must not be in a universe-scoped index at all.
  test("query 'universe' puts the switch-away action first for the current universe", () => {
    const indiaIndex = buildGlobalSpotlightIndex({ universe: "india", rows: [] });
    expect(byId(indiaIndex, "action:switch-universe-india")).toBeUndefined();
    const indiaFlat = querySpotlightIndex(indiaIndex, "universe").flatMap((group) => group.items);
    expect(indiaFlat[0]?.id).toBe("action:switch-universe-usa");

    const usaIndex = buildGlobalSpotlightIndex({ universe: "usa", rows: [] });
    expect(byId(usaIndex, "action:switch-universe-usa")).toBeUndefined();
    const usaFlat = querySpotlightIndex(usaIndex, "universe").flatMap((group) => group.items);
    expect(usaFlat[0]?.id).toBe("action:switch-universe-india");

    // Unscoped builds keep both actions (nothing to switch away from yet).
    const unscoped = buildGlobalSpotlightIndex({ rows: [] });
    expect(byId(unscoped, "action:switch-universe-india")).toBeDefined();
    expect(byId(unscoped, "action:switch-universe-usa")).toBeDefined();
  });

  test("defaults universe to empty and preserves an explicit now of 0", () => {
    expect(buildGlobalSpotlightIndex({ rows: [], now: 0 })).toMatchObject({
      builtAt: 0,
      universe: "",
    });
    const timed = buildGlobalSpotlightIndex({ rows: [] });
    expect(typeof timed.builtAt).toBe("number");
    expect(timed.builtAt).toBeGreaterThan(0);
    expect(
      buildGlobalSpotlightIndex({ rows: [], universe: "usa", now: 7 }).universe,
    ).toBe("usa");
  });

  test("custom pages/actions replace the defaults while market items remain", () => {
    const index = buildGlobalSpotlightIndex({
      rows: [{ symbol: "AAPL", exchange: "NASDAQ" }],
      pages: [{ id: "only", label: "Only", path: "/only" }],
      actions: [],
      now: 1,
    });
    expect(byId(index, "page:only")).toMatchObject({ kind: "page", path: "/only" });
    expect(byId(index, "page:home")).toBeUndefined();
    expect(index.items.some((item) => item.kind === "action")).toBe(false);
    expect(byId(index, "stock:NASDAQ:AAPL")?.kind).toBe("stock");
  });

  test("dedupes by id across the merge with global items first", () => {
    const index = buildGlobalSpotlightIndex({
      rows: [{ symbol: "AAPL", exchange: "NASDAQ" }],
      pages: [
        { id: "only", label: "Only", path: "/only" },
        { id: "only", label: "Only Again", path: "/again" },
      ],
      actions: [{ id: "act", label: "Act" }],
      now: 1,
    });
    const ids = index.items.map((item) => item.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(byId(index, "page:only")?.title).toBe("Only");
    expect(ids.indexOf("page:only")).toBeLessThan(ids.indexOf("stock:NASDAQ:AAPL"));
  });

  test("is pure: input rows/pages/actions are not mutated", () => {
    const rows = [{ symbol: "TCS", name: "Tata Consultancy", sector: "IT", exchange: "NSE" }];
    const pages = [{ id: "only", label: "Only", path: "/only", aliases: ["Extra"] }];
    const actions = [{ id: "act", label: "Act", description: "Does it" }];
    const before = structuredClone({ rows, pages, actions });
    buildGlobalSpotlightIndex({ rows, pages, actions, now: 1 });
    expect({ rows, pages, actions }).toEqual(before);
    expect(SPOTLIGHT_PAGES).toHaveLength(20);
  });
});
