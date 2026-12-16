import { describe, expect, test } from "vitest";
import {
  INDIAN_MARKET_TREE,
  findIndiaNode,
  flattenIndiaLeaves,
  type IndiaTreeNode,
} from "./indianMarketTree";
import { isIndianIndex } from "./tvSymbols";
import { indexGroupOf } from "./indexGroups";

const rootById = (id: string): IndiaTreeNode =>
  INDIAN_MARKET_TREE.find((node) => node.id === id) ?? (() => { throw new Error(`missing root ${id}`); })();

const childrenOf = (id: string): IndiaTreeNode[] => rootById(id).children ?? [];

const walkAll = (nodes: readonly IndiaTreeNode[]): IndiaTreeNode[] =>
  nodes.flatMap((node) => [node, ...walkAll(node.children ?? [])]);

const BIG_IDS = [
  "NIFTY",
  "BANKNIFTY",
  "FINNIFTY",
  "MIDCPNIFTY",
  "NIFTYNXT50",
  "NIFTY100",
  "NIFTY200",
  "NIFTY500",
  "SENSEX",
  "BANKEX",
];

const SECTOR_LABELS = [
  "Commercial Services",
  "Communications",
  "Consumer Durables",
  "Consumer Non-Durables",
  "Consumer Services",
  "Distribution Services",
  "Electronic Technology",
  "Energy Minerals",
  "Finance",
  "Health Services",
  "Health Technology",
  "Industrial Services",
  "Miscellaneous",
  "Non-Energy Minerals",
  "Process Industries",
  "Producer Manufacturing",
  "Retail Trade",
  "Technology Services",
  "Transportation",
  "Utilities",
];

describe("INDIAN_MARKET_TREE roots", () => {
  test("has exactly 3 group roots in order with the fixed ids and labels", () => {
    expect(INDIAN_MARKET_TREE).toHaveLength(3);
    expect(INDIAN_MARKET_TREE.map((node) => [node.id, node.label, node.kind])).toEqual([
      ["indices", "Indices", "group"],
      ["sectors", "Sectors", "group"],
      ["themes", "Themes", "group"],
    ]);
    for (const root of INDIAN_MARKET_TREE) {
      expect(root.children?.length ?? 0).toBeGreaterThan(0);
    }
  });
});

describe("index leaves", () => {
  test("cover every tvSymbols Indian index (52) as canonical id/label leaves", () => {
    const leaves = childrenOf("indices");
    expect(leaves).toHaveLength(52);
    expect(leaves.map((node) => node.id)).toEqual(expect.arrayContaining([
      "NIFTY", "BANKNIFTY", "FINNIFTY", "INDIAVIX",
    ]));
    for (const leaf of leaves) {
      expect(leaf.kind, leaf.id).toBe("index");
      expect(leaf.label, leaf.id).toBe(leaf.id);
      expect(isIndianIndex(leaf.id), leaf.id).toBe(true);
    }
    expect(new Set(leaves.map((node) => node.id)).size).toBe(52);
  });

  test("put the indexGroups big set first in order, then the rest alphabetically", () => {
    const ids = childrenOf("indices").map((node) => node.id);
    expect(ids.slice(0, BIG_IDS.length)).toEqual(BIG_IDS);
    for (const id of BIG_IDS) expect(indexGroupOf(id), id).toBe("big");
    const rest = ids.slice(BIG_IDS.length);
    expect(rest).toHaveLength(42);
    expect(rest).toEqual([...rest].sort());
    for (const id of rest) expect(indexGroupOf(id), id).toBe("others");
    expect(childrenOf("indices").slice(0, BIG_IDS.length).every((n) => n.hint === "Big")).toBe(true);
  });
});

describe("sector leaves", () => {
  test("pin the 20 live snapshot sector strings, sorted, with sector: ids", () => {
    const leaves = childrenOf("sectors");
    expect(leaves.length).toBeGreaterThan(0);
    expect(leaves.map((node) => node.label)).toEqual(SECTOR_LABELS);
    expect(leaves.map((node) => node.label)).toEqual([...SECTOR_LABELS].sort());
    for (const leaf of leaves) {
      expect(leaf.kind, leaf.id).toBe("sector");
      expect(leaf.id, leaf.label).toBe(`sector:${leaf.label}`);
    }
    expect(new Set(leaves.map((node) => node.id)).size).toBe(leaves.length);
  });
});

describe("theme leaves", () => {
  test("provide at least 8 unique curated themes with hints, including AI Infrastructure", () => {
    const leaves = childrenOf("themes");
    expect(leaves.length).toBeGreaterThanOrEqual(8);
    expect(leaves).toHaveLength(9);
    expect(new Set(leaves.map((node) => node.id)).size).toBe(leaves.length);
    expect(leaves.map((node) => node.label)).toEqual(expect.arrayContaining([
      "PSU Banks",
      "Defence",
      "Railways",
      "Capex",
      "EV & Auto Ancillaries",
      "AI Infrastructure",
      "Green Energy",
      "Fintech",
      "Consumption",
    ]));
    for (const leaf of leaves) {
      expect(leaf.kind, leaf.id).toBe("theme");
      expect(leaf.id, leaf.id).toMatch(/^theme:[a-z0-9-]+$/);
      expect(leaf.hint?.trim(), leaf.id).toBeTruthy();
    }
    expect(findIndiaNode(INDIAN_MARKET_TREE, "theme:ai-infrastructure")?.label).toBe("AI Infrastructure");
  });
});

describe("flattenIndiaLeaves and findIndiaNode", () => {
  test("flatten returns leaf-kind nodes only, excluding all group roots", () => {
    const leaves = flattenIndiaLeaves(INDIAN_MARKET_TREE);
    expect(leaves).toHaveLength(81);
    expect(leaves.every((node) => node.kind !== "group")).toBe(true);
    expect(leaves.map((node) => node.id)).not.toEqual(
      expect.arrayContaining(["indices", "sectors", "themes"]),
    );
    expect(leaves.filter((n) => n.kind === "index")).toHaveLength(52);
    expect(leaves.filter((n) => n.kind === "sector")).toHaveLength(20);
    expect(leaves.filter((n) => n.kind === "theme")).toHaveLength(9);
  });

  test("flatten recurses nested groups and skips childless groups", () => {
    const tree: IndiaTreeNode[] = [
      { id: "g", label: "G", kind: "group", children: [
        { id: "x", label: "X", kind: "index" },
        { id: "g2", label: "G2", kind: "group", children: [] },
      ]},
    ];
    expect(flattenIndiaLeaves(tree).map((n) => n.id)).toEqual(["x"]);
    expect(flattenIndiaLeaves([])).toEqual([]);
  });

  test("find returns the node on a hit (leaf and group) and null on a miss", () => {
    expect(findIndiaNode(INDIAN_MARKET_TREE, "NIFTY")?.label).toBe("NIFTY");
    expect(findIndiaNode(INDIAN_MARKET_TREE, "sector:Finance")?.kind).toBe("sector");
    expect(findIndiaNode(INDIAN_MARKET_TREE, "sectors")?.kind).toBe("group");
    expect(findIndiaNode(INDIAN_MARKET_TREE, "theme:psu-banks")?.label).toBe("PSU Banks");
    expect(findIndiaNode(INDIAN_MARKET_TREE, "no-such-node")).toBeNull();
    expect(findIndiaNode(INDIAN_MARKET_TREE, "sector:Energy")).toBeNull();
    expect(findIndiaNode([], "NIFTY")).toBeNull();
  });
});

describe("whole-tree invariants", () => {
  test("has no duplicate ids anywhere when walking the full tree", () => {
    const all = walkAll(INDIAN_MARKET_TREE);
    expect(all).toHaveLength(84);
    const ids = all.map((node) => node.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  test("every leaf kind matches its root group", () => {
    expect(childrenOf("indices").every((n) => n.kind === "index")).toBe(true);
    expect(childrenOf("sectors").every((n) => n.kind === "sector")).toBe(true);
    expect(childrenOf("themes").every((n) => n.kind === "theme")).toBe(true);
  });
});
