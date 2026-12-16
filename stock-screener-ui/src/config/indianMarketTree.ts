export type IndiaTreeKind = "group" | "index" | "sector" | "theme";

export interface IndiaTreeNode {
  id: string;
  label: string;
  kind: IndiaTreeKind;
  hint?: string;
  children?: IndiaTreeNode[];
}

// Canonical ids from `INDEX_TV_SYMBOLS` in tvSymbols.ts (isIndianIndex);
// big-group ids first in indexGroups.ts order, the rest alphabetical.
const BIG_INDEX_IDS = [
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
] as const;

const OTHER_INDEX_IDS = [
  "INDIAVIX",
  "NIFTYAUTO",
  "NIFTYCAPMKT",
  "NIFTYCEMENT",
  "NIFTYCHEMICALS",
  "NIFTYCOMMODITIES",
  "NIFTYCONSDUR",
  "NIFTYCONSUMPTION",
  "NIFTYCPSE",
  "NIFTYDEFENCE",
  "NIFTYDIGITAL",
  "NIFTYENERGY",
  "NIFTYEV",
  "NIFTYFMCG",
  "NIFTYHOUSING",
  "NIFTYINFRA",
  "NIFTYINTERNET",
  "NIFTYIT",
  "NIFTYMEDIA",
  "NIFTYMETAL",
  "NIFTYMFG",
  "NIFTYMIDCAP100",
  "NIFTYMIDCAP150",
  "NIFTYMIDCAP50",
  "NIFTYMNC",
  "NIFTYMOBILITY",
  "NIFTYNEWCONS",
  "NIFTYNONCYC",
  "NIFTYOILGAS",
  "NIFTYPHARMA",
  "NIFTYPSE",
  "NIFTYPSUBANK",
  "NIFTYPVTBANK",
  "NIFTYRAILWAYS",
  "NIFTYREALTY",
  "NIFTYRURAL",
  "NIFTYSERV",
  "NIFTYSMLCAP100",
  "NIFTYSMLCAP250",
  "NIFTYSMLCAP50",
  "NIFTYTOTALMKT",
  "NIFTYTRANSLOG",
] as const;

const BIG_INDEX_ID_SET: ReadonlySet<string> = new Set(BIG_INDEX_IDS);

// Exact TradingView sector strings from GET /api/market/snapshot?universe=all_equity
// (row `sector` values and the payload `sectors` aggregate agree), sorted.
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
] as const;

export const INDIAN_MARKET_TREE: IndiaTreeNode[] = [
  {
    id: "indices",
    label: "Indices",
    kind: "group",
    children: [...BIG_INDEX_IDS, ...OTHER_INDEX_IDS].map((id) => ({
      id,
      label: id,
      kind: "index" as const,
      ...(BIG_INDEX_ID_SET.has(id) ? { hint: "Big" } : {}),
    })),
  },
  {
    id: "sectors",
    label: "Sectors",
    kind: "group",
    children: SECTOR_LABELS.map((label) => ({
      id: `sector:${label}`,
      label,
      kind: "sector" as const,
    })),
  },
  {
    id: "themes",
    label: "Themes",
    kind: "group",
    children: [
      { id: "theme:psu-banks", label: "PSU Banks", kind: "theme" as const, hint: "PSU bank stocks" },
      { id: "theme:defence", label: "Defence", kind: "theme" as const, hint: "Defence and aerospace stocks" },
      { id: "theme:railways", label: "Railways", kind: "theme" as const, hint: "Railway and rail-infra stocks" },
      { id: "theme:capex", label: "Capex", kind: "theme" as const, hint: "Capital goods stocks" },
      {
        id: "theme:ev-auto-ancillaries",
        label: "EV & Auto Ancillaries",
        kind: "theme" as const,
        hint: "EV and auto ancillary stocks",
      },
      {
        id: "theme:ai-infrastructure",
        label: "AI Infrastructure",
        kind: "theme" as const,
        hint: "AI infrastructure stocks",
      },
      { id: "theme:green-energy", label: "Green Energy", kind: "theme" as const, hint: "Renewable and green energy stocks" },
      { id: "theme:fintech", label: "Fintech", kind: "theme" as const, hint: "Fintech and payments stocks" },
      { id: "theme:consumption", label: "Consumption", kind: "theme" as const, hint: "Consumer stocks" },
    ],
  },
];

export function flattenIndiaLeaves(tree: readonly IndiaTreeNode[]): IndiaTreeNode[] {
  const leaves: IndiaTreeNode[] = [];
  const walk = (nodes: readonly IndiaTreeNode[]): void => {
    for (const node of nodes) {
      if (node.kind === "group") {
        walk(node.children ?? []);
      } else {
        leaves.push(node);
      }
    }
  };
  walk(tree);
  return leaves;
}

export function findIndiaNode(
  tree: readonly IndiaTreeNode[],
  id: string,
): IndiaTreeNode | null {
  for (const node of tree) {
    if (node.id === id) return node;
    const found = node.children ? findIndiaNode(node.children, id) : null;
    if (found) return found;
  }
  return null;
}
