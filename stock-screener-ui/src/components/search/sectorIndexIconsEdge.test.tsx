// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { afterEach, describe, expect, test } from "vitest";
import { IndexIcon, type IndexIconProps } from "./IndexIcon";
import { SectorIcon, type SectorIconProps } from "./SectorIcon";
import {
  INDEX_ICON_FALLBACK,
  resolveIndexIconKey,
  type IndexIconKey,
} from "./indexIcons";
import {
  SECTOR_ICON_FALLBACK,
  SECTOR_ICON_KEYS,
  resolveSectorIconKey,
  type SectorIconKey,
} from "./sectorIcons";

const INDEX_KEYS: readonly IndexIconKey[] = [
  "trending-up",
  "landmark",
  "building",
  "wallet",
  "layers",
  "bar-chart",
  "activity",
  "globe",
  "cpu",
  "factory",
  "fallback",
];

function renderSector(props: SectorIconProps) {
  render(() => <SectorIcon {...props} />);
  return screen.getByTestId("sector-icon");
}

function renderIndex(props: IndexIconProps) {
  render(() => <IndexIcon {...props} />);
  return screen.getByTestId("index-icon");
}

function expectSinglePathNoTitle(svg: Element): string {
  expect(svg.querySelectorAll("path")).toHaveLength(1);
  expect(svg.querySelectorAll("title")).toHaveLength(0);
  expect(svg.querySelector("title")).toBeNull();
  const d = svg.querySelector("path")?.getAttribute("d") ?? "";
  expect(d.length).toBeGreaterThan(3);
  return d;
}

describe("resolveSectorIconKey — blank / punctuation-only input", () => {
  const blanks: readonly (string | null | undefined)[] = [
    null,
    undefined,
    "",
    "   ",
    " \t\n\r ",
    "\u00A0",
    "\u2003\u2009",
    "---",
    "///",
    "***",
    " \u00A0 ",
  ];
  for (const input of blanks) {
    test(`${JSON.stringify(input) ?? String(input)} -> fallback`, () => {
      expect(resolveSectorIconKey(input)).toBe(SECTOR_ICON_FALLBACK);
    });
  }
});

describe("resolveSectorIconKey — unicode names do not crash and fall back", () => {
  // No transliteration/dictionary contract beyond the English keywords: a
  // French or Hindi rendering of "energy"/"health technology" is unknown.
  const cases: readonly (readonly [string, SectorIconKey])[] = [
    ["Énergie", "fallback"],
    ["ÉNERGIE", "fallback"],
    ["ऊर्जा", "fallback"],
    ["स्वास्थ्य प्रौद्योगिकी", "fallback"],
    ["🚀", "fallback"],
    ["500", "fallback"],
  ];
  test.each(cases)("%s -> %s", (sector, expected) => {
    expect(resolveSectorIconKey(sector)).toBe(expected);
  });

  test("emoji prefix does not hide an English keyword", () => {
    expect(resolveSectorIconKey("🚀 Finance")).toBe("landmark");
    expect(resolveSectorIconKey("🔥 Energy")).toBe("fuel");
  });
});

describe("resolveSectorIconKey — case / spacing variants", () => {
  const cases: readonly (readonly [string, SectorIconKey])[] = [
    ["HEALTH TECHNOLOGY", "heart-pulse"],
    ["Health  Technology", "heart-pulse"],
    ["Health\tTechnology", "heart-pulse"],
    ["  hEaLtH   TeChNoLoGy  ", "heart-pulse"],
    ["CONSUMER NON-DURABLES", "shopping-bag"],
    ["Consumer  Non-Durables", "shopping-bag"],
    ["consumer non-durables", "shopping-bag"],
    ["NON-ENERGY MINERALS", "hammer"],
    ["Non Energy Minerals", "hammer"],
    ["NON_ENERGY", "hammer"],
    ["MEDIA", "megaphone"],
    ["  Finance  ", "landmark"],
  ];
  test.each(cases)("%s -> %s", (sector, expected) => {
    expect(resolveSectorIconKey(sector)).toBe(expected);
  });
});

describe("resolveSectorIconKey — precedence pins", () => {
  test("Health Technology stays heart-pulse, not cpu", () => {
    expect(resolveSectorIconKey("Health Technology")).toBe("heart-pulse");
    expect(resolveSectorIconKey("Health Technology Services")).toBe("heart-pulse");
  });

  test("Consumer Non-Durables is shopping-bag, not utensils", () => {
    expect(resolveSectorIconKey("Consumer Non-Durables")).toBe("shopping-bag");
    // Contrast: only consumer *services* take the utensils glyph.
    expect(resolveSectorIconKey("Consumer Services")).toBe("utensils");
  });
});

describe("resolveSectorIconKey — Non-Energy separator variants", () => {
  const cases: readonly (readonly [string, SectorIconKey])[] = [
    ["Non-Energy Minerals", "hammer"],
    ["Non Energy Minerals", "hammer"],
    ["NonEnergy Minerals", "hammer"],
    ["NON-ENERGY", "hammer"],
    ["Non--Energy", "hammer"],
    ["Non - Energy", "hammer"],
    ["Non\u00A0Energy", "hammer"],
    ["Non–Energy Minerals", "hammer"], // en dash U+2013
    ["Non—Energy Minerals", "hammer"], // em dash U+2014
    ["Non−Energy", "hammer"], // minus sign U+2212
    ["Non/Energy Minerals", "hammer"],
    ["Non.Energy Minerals", "hammer"],
  ];
  test.each(cases)("%s -> %s", (sector, expected) => {
    expect(resolveSectorIconKey(sector)).toBe(expected);
  });
});

describe("resolveSectorIconKey — punctuation inside keyword phrases", () => {
  const cases: readonly (readonly [string, SectorIconKey])[] = [
    ["Capital/Markets", "chart"],
    ["Consumer/Services", "utensils"],
    ["Real.Estate", "building"],
    ["Health/Technology", "heart-pulse"],
    ["Oil & Gas", "fuel"],
    ["S&P 500", "fallback"],
  ];
  test.each(cases)("%s -> %s", (sector, expected) => {
    expect(resolveSectorIconKey(sector)).toBe(expected);
  });
});

describe("resolveSectorIconKey — very long input", () => {
  test("long matching and non-matching inputs resolve without crashing", () => {
    expect(resolveSectorIconKey("Health ".repeat(2000))).toBe("heart-pulse");
    expect(resolveSectorIconKey("X".repeat(10000))).toBe(SECTOR_ICON_FALLBACK);
  });
});

describe("resolveIndexIconKey — blank / prefix-only input", () => {
  const blanks: readonly (string | null | undefined)[] = [
    null,
    undefined,
    "",
    "   ",
    " \t\n ",
    "\u00A0",
    "index:",
    "index: ",
    "index:  \t",
    "INDEX:",
    "nse:",
    ":",
    "///",
    "🚀",
  ];
  for (const input of blanks) {
    test(`${JSON.stringify(input) ?? String(input)} -> fallback`, () => {
      expect(resolveIndexIconKey(input)).toBe(INDEX_ICON_FALLBACK);
    });
  }
});

describe("resolveIndexIconKey — prefixed ids and slashed titles", () => {
  const cases: readonly (readonly [string, IndexIconKey])[] = [
    ["index:", "fallback"],
    ["NSE:NIFTY", "trending-up"],
    ["nse:nifty", "trending-up"],
    ["index:NSE:NIFTY", "trending-up"],
    ["index : nifty500", "bar-chart"],
    ["NSE/NIFTY", "trending-up"],
    ["Nifty/Bank", "landmark"],
    ["Bank/Nifty", "landmark"],
    ["India/VIX", "activity"],
    ["S&P/500", "globe"],
    ["🚀NIFTY", "trending-up"],
    ["NIFTY Énergie", "trending-up"],
  ];
  test.each(cases)("%s -> %s", (sector, expected) => {
    expect(resolveIndexIconKey(sector)).toBe(expected);
  });

  test("non-Latin script titles fall back without crashing", () => {
    expect(resolveIndexIconKey("निफ्टी")).toBe(INDEX_ICON_FALLBACK);
    expect(resolveIndexIconKey("Énergie Index")).toBe(INDEX_ICON_FALLBACK);
  });
});

describe("resolveIndexIconKey — VIX variants", () => {
  const cases: readonly (readonly [string, IndexIconKey])[] = [
    ["India VIX", "activity"],
    ["INDIA VIX", "activity"],
    ["INDIAVIX", "activity"],
    ["vix", "activity"],
    ["VIX", "activity"],
    ["CBOE:VIX", "activity"],
    ["VIX Index", "activity"],
    ["index:vix", "activity"],
  ];
  test.each(cases)("%s -> %s", (input, expected) => {
    expect(resolveIndexIconKey(input)).toBe(expected);
  });
});

describe("resolveIndexIconKey — SPX variants", () => {
  const cases: readonly (readonly [string, IndexIconKey])[] = [
    ["spx", "globe"],
    ["SPX", "globe"],
    ["SPX500", "globe"],
    ["SPX500?", "globe"],
    ["index:SPX", "globe"],
    ["index:spx", "globe"],
    ["spx:500", "globe"],
    ["S&P 500", "globe"],
    // A bare 500 bucket other than the S&P is not globe via spx.
    ["NIFTY500", "bar-chart"],
  ];
  test.each(cases)("%s -> %s", (input, expected) => {
    expect(resolveIndexIconKey(input)).toBe(expected);
  });
});

describe("sector/index icon rendering — sizes", () => {
  afterEach(() => cleanup());

  test.each([12, 14, 16, 18, 20, 24])("size %s passes through on both icons", (size) => {
    const sector = renderSector({ iconKey: "cpu", size });
    expect(sector).toHaveAttribute("width", String(size));
    expect(sector).toHaveAttribute("height", String(size));
    expectSinglePathNoTitle(sector);
    cleanup();

    const index = renderIndex({ iconKey: "cpu", size });
    expect(index).toHaveAttribute("width", String(size));
    expect(index).toHaveAttribute("height", String(size));
    expectSinglePathNoTitle(index);
    cleanup();
  });

  test("huge sizes pass through without crashing (caller-chosen, no clamp)", () => {
    for (const size of [256, 9999]) {
      const sector = renderSector({ iconKey: "fuel", size });
      expect(sector).toHaveAttribute("width", String(size));
      expect(sector).toHaveAttribute("height", String(size));
      cleanup();
      const index = renderIndex({ iconKey: "cpu", size });
      expect(index).toHaveAttribute("width", String(size));
      expect(index).toHaveAttribute("height", String(size));
      cleanup();
    }
  });

  test.each([0, -1, -16])("non-positive size %s defaults to 16 on both icons", (size) => {
    const sector = renderSector({ iconKey: "cpu", size });
    expect(sector).toHaveAttribute("width", "16");
    expect(sector).toHaveAttribute("height", "16");
    expectSinglePathNoTitle(sector);
    cleanup();

    const index = renderIndex({ iconKey: "cpu", size });
    expect(index).toHaveAttribute("width", "16");
    expect(index).toHaveAttribute("height", "16");
    expectSinglePathNoTitle(index);
    cleanup();
  });

  test.each([Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY])(
    "non-finite size %s defaults to 16 on both icons",
    (size) => {
      const sector = renderSector({ iconKey: "heart-pulse", size });
      expect(sector).toHaveAttribute("width", "16");
      expect(sector).toHaveAttribute("height", "16");
      expectSinglePathNoTitle(sector);
      cleanup();

      const index = renderIndex({ iconKey: "activity", size });
      expect(index).toHaveAttribute("width", "16");
      expect(index).toHaveAttribute("height", "16");
      expectSinglePathNoTitle(index);
      cleanup();
    },
  );

  test("omitted size defaults to 16 on both icons", () => {
    expect(renderSector({ iconKey: "cpu" })).toHaveAttribute("width", "16");
    cleanup();
    expect(renderIndex({ iconKey: "cpu" })).toHaveAttribute("width", "16");
  });
});

describe("sector/index icon rendering — single path, no <title>, for every key", () => {
  afterEach(() => cleanup());

  test("every sector key renders exactly one path and no title element", () => {
    for (const iconKey of SECTOR_ICON_KEYS) {
      const svg = renderSector({ iconKey });
      expect(svg).toHaveAttribute("data-icon-key", iconKey);
      expectSinglePathNoTitle(svg);
      cleanup();
    }
  });

  test("every index key renders exactly one path and no title element", () => {
    for (const iconKey of INDEX_KEYS) {
      const svg = renderIndex({ iconKey });
      expect(svg).toHaveAttribute("data-icon-key", iconKey);
      expectSinglePathNoTitle(svg);
      cleanup();
    }
  });

  test("shared-glyph sector branches (heart-pulse / chart) also render one path, no title", () => {
    const heart = renderSector({ sector: "Health Technology" });
    expect(heart).toHaveAttribute("data-icon-key", "heart-pulse");
    expectSinglePathNoTitle(heart);
    cleanup();

    const chart = renderSector({ sector: "Capital Markets" });
    expect(chart).toHaveAttribute("data-icon-key", "chart");
    expectSinglePathNoTitle(chart);
  });
});

describe("sector/index icon rendering — fallback glyphs are distinct", () => {
  afterEach(() => cleanup());

  test("sector fallback path differs from index fallback path", () => {
    const sectorUnknown = renderSector({ sector: "Totally Unknown Sector XYZ" });
    expect(sectorUnknown).toHaveAttribute("data-icon-key", "fallback");
    const sectorD = expectSinglePathNoTitle(sectorUnknown);
    cleanup();

    const sectorExplicit = renderSector({ iconKey: "fallback" });
    expect(expectSinglePathNoTitle(sectorExplicit)).toBe(sectorD);
    cleanup();

    const indexUnknown = renderIndex({ indexId: "NO_SUCH_INDEX_XYZ" });
    expect(indexUnknown).toHaveAttribute("data-icon-key", "fallback");
    const indexD = expectSinglePathNoTitle(indexUnknown);
    cleanup();

    const indexExplicit = renderIndex({ iconKey: "fallback" });
    expect(expectSinglePathNoTitle(indexExplicit)).toBe(indexD);
    expect(indexD).not.toBe(sectorD);
  });
});

describe("icon rendering — explicit iconKey precedence", () => {
  afterEach(() => cleanup());

  test("SectorIcon iconKey wins over sector, including a reactive sector change", () => {
    expect(renderSector({ iconKey: "plane", sector: "Health Technology" })).toHaveAttribute(
      "data-icon-key",
      "plane",
    );
    cleanup();

    let setSector!: (v: string | null) => void;
    function Harness() {
      const [sector, set] = createSignal<string | null>("Finance");
      setSector = set;
      return <SectorIcon iconKey="cpu" sector={sector()} />;
    }
    render(() => <Harness />);
    const svg = screen.getByTestId("sector-icon");
    expect(svg).toHaveAttribute("data-icon-key", "cpu");
    setSector("Health Technology");
    expect(svg).toHaveAttribute("data-icon-key", "cpu");
    expectSinglePathNoTitle(svg);
  });

  test("IndexIcon iconKey wins over indexId and title", () => {
    expect(
      renderIndex({ iconKey: "globe", indexId: "BANKNIFTY", title: "Bank Nifty" }),
    ).toHaveAttribute("data-icon-key", "globe");
    cleanup();
    expect(renderIndex({ iconKey: "activity", indexId: "sp500" })).toHaveAttribute(
      "data-icon-key",
      "activity",
    );
  });
});

describe("icon rendering — blank indexId falls back to title (pinned fix)", () => {
  afterEach(() => cleanup());

  const blanks = ["", "   ", "\t\n", "\u00A0", " \u2003 "] as const;
  for (const indexId of blanks) {
    test(`indexId ${JSON.stringify(indexId)} + title India VIX -> activity`, () => {
      const svg = renderIndex({ indexId, title: "India VIX" });
      expect(svg).toHaveAttribute("data-icon-key", "activity");
      expectSinglePathNoTitle(svg);
    });
  }

  test("null indexId uses a slashed title", () => {
    expect(renderIndex({ indexId: null, title: "India/VIX" })).toHaveAttribute(
      "data-icon-key",
      "activity",
    );
    cleanup();
    expect(renderIndex({ indexId: " ", title: "S&P/500" })).toHaveAttribute(
      "data-icon-key",
      "globe",
    );
    cleanup();
    expect(renderIndex({ indexId: "NSE:NIFTY" })).toHaveAttribute(
      "data-icon-key",
      "trending-up",
    );
  });
});

describe("icon rendering — reactive prop swaps", () => {
  afterEach(() => cleanup());

  test("SectorIcon swaps glyph when sector changes (incl. shared-glyph branches)", () => {
    let setSector!: (v: string | null) => void;
    function Harness() {
      const [sector, set] = createSignal<string | null>("Finance");
      setSector = set;
      return <SectorIcon sector={sector()} />;
    }
    render(() => <Harness />);

    const sequence: readonly (readonly [string | null, SectorIconKey])[] = [
      ["Finance", "landmark"],
      ["Health Technology", "heart-pulse"],
      ["Technology Services", "cpu"],
      ["Capital Markets", "chart"],
      ["Consumer Non-Durables", "shopping-bag"],
      [null, "fallback"],
      ["Health Technology", "heart-pulse"],
    ];
    const seenPaths = new Set<string>();
    for (const [sector, expected] of sequence) {
      setSector(sector);
      // Branch swaps (hand-authored <-> shared glyph) replace the <svg> node,
      // so re-query instead of holding the mount-time element.
      const svg = screen.getByTestId("sector-icon");
      expect(svg).toHaveAttribute("data-icon-key", expected);
      const d = expectSinglePathNoTitle(svg);
      if (expected !== "fallback") seenPaths.add(d);
    }
    // Distinct keys along the way produced distinct glyphs (no stale path).
    expect(seenPaths.size).toBe(5);
  });

  test("IndexIcon swaps glyph when indexId changes, and blanking it falls back to title", () => {
    let setId!: (v: string | null) => void;
    function Harness() {
      const [id, set] = createSignal<string | null>("NIFTY");
      setId = set;
      return <IndexIcon indexId={id()} title="India VIX" />;
    }
    render(() => <Harness />);
    const svg = screen.getByTestId("index-icon");
    expect(svg).toHaveAttribute("data-icon-key", "trending-up");
    setId("   ");
    expect(svg).toHaveAttribute("data-icon-key", "activity");
    setId("BANKNIFTY");
    expect(svg).toHaveAttribute("data-icon-key", "landmark");
    setId(null);
    expect(svg).toHaveAttribute("data-icon-key", "activity");
    expectSinglePathNoTitle(svg);
  });

  test("both icons react to a changed size prop", () => {
    let setSectorSize!: (v: number) => void;
    function SectorHarness() {
      const [size, set] = createSignal(12);
      setSectorSize = set;
      return <SectorIcon iconKey="cpu" size={size()} />;
    }
    render(() => <SectorHarness />);
    const sectorSvg = screen.getByTestId("sector-icon");
    expect(sectorSvg).toHaveAttribute("width", "12");
    setSectorSize(24);
    expect(sectorSvg).toHaveAttribute("width", "24");
    expect(sectorSvg).toHaveAttribute("height", "24");
    setSectorSize(0);
    expect(sectorSvg).toHaveAttribute("width", "16");

    cleanup();

    let setIndexSize!: (v: number) => void;
    function IndexHarness() {
      const [size, set] = createSignal(12);
      setIndexSize = set;
      return <IndexIcon iconKey="cpu" size={size()} />;
    }
    render(() => <IndexHarness />);
    const indexSvg = screen.getByTestId("index-icon");
    expect(indexSvg).toHaveAttribute("width", "12");
    setIndexSize(24);
    expect(indexSvg).toHaveAttribute("width", "24");
    expect(indexSvg).toHaveAttribute("height", "24");
    setIndexSize(-4);
    expect(indexSvg).toHaveAttribute("width", "16");
    expectSinglePathNoTitle(indexSvg);
  });
});
