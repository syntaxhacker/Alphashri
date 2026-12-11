import { beforeEach, describe, expect, test, vi, type Mock } from "vitest";
import {
  SPOTLIGHT_INDICES,
  clearSpotlightIndexMembersCache,
  loadSpotlightIndexMembers,
  spotlightIndexById,
  type SpotlightIndexMembersFetcher,
} from "./spotlightIndices";
import { isIndianIndex } from "./tvSymbols";
import { fetchIndexMembers } from "@/api/chartPatterns";
import { fetchMarketConnections } from "@/api/marketConnections";

vi.mock("@/api/chartPatterns", () => ({ fetchIndexMembers: vi.fn() }));
vi.mock("@/api/marketConnections", () => ({ fetchMarketConnections: vi.fn() }));

const mockFetchIndexMembers = fetchIndexMembers as Mock<
  typeof fetchIndexMembers
>;
const mockFetchMarketConnections = fetchMarketConnections as Mock<
  typeof fetchMarketConnections
>;

const BIG_INDIA_IDS = [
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

const indiaDefs = () => SPOTLIGHT_INDICES.filter((def) => def.universe === "india");
const usaDefs = () => SPOTLIGHT_INDICES.filter((def) => def.universe === "usa");

beforeEach(() => {
  vi.resetAllMocks();
  clearSpotlightIndexMembersCache();
});

describe("SPOTLIGHT_INDICES registry", () => {
  test("has 55 unique ids: 52 india + 3 usa, unique case-insensitively", () => {
    expect(SPOTLIGHT_INDICES).toHaveLength(55);
    expect(indiaDefs()).toHaveLength(52);
    expect(usaDefs()).toHaveLength(3);
    const ids = SPOTLIGHT_INDICES.map((def) => def.id);
    expect(new Set(ids).size).toBe(ids.length);
    const folded = ids.map((id) => id.toLowerCase());
    expect(new Set(folded).size).toBe(folded.length);
  });

  test("india defs are exactly the isIndianIndex set, big ids first", () => {
    for (const def of indiaDefs()) {
      expect(isIndianIndex(def.id), def.id).toBe(true);
      expect(def.title, def.id).toBe(def.id);
      expect(def.memberCount, def.id).toBeNull();
    }
    expect(indiaDefs().slice(0, BIG_INDIA_IDS.length).map((def) => def.id)).toEqual(
      BIG_INDIA_IDS,
    );
    expect(indiaDefs().map((def) => def.id)).toContain("INDIAVIX");
  });

  test("usa defs wrap the audited us_index_members keys, labels and counts", () => {
    expect(usaDefs()).toEqual([
      { id: "sp500", title: "S&P 500", universe: "usa", memberCount: 503 },
      { id: "nasdaq100", title: "Nasdaq-100", universe: "usa", memberCount: 101 },
      {
        id: "dow30",
        title: "Dow Jones Industrial Average",
        universe: "usa",
        memberCount: 30,
      },
    ]);
  });
});

describe("spotlightIndexById", () => {
  test("resolves india symbols and usa backend keys case-insensitively", () => {
    expect(spotlightIndexById("NIFTY")?.universe).toBe("india");
    expect(spotlightIndexById("nifty")?.id).toBe("NIFTY");
    expect(spotlightIndexById(" SP500 ")?.id).toBe("sp500");
    expect(spotlightIndexById("Nasdaq100")?.id).toBe("nasdaq100");
    expect(spotlightIndexById("index:DOW30")?.id).toBe("dow30");
  });

  test("returns undefined for unknown, blank and non-string ids", () => {
    expect(spotlightIndexById("RELIANCE")).toBeUndefined();
    expect(spotlightIndexById("")).toBeUndefined();
    expect(spotlightIndexById("  ")).toBeUndefined();
    expect(spotlightIndexById(undefined)).toBeUndefined();
    expect(spotlightIndexById(null)).toBeUndefined();
  });
});

describe("loadSpotlightIndexMembers with a custom fetcher", () => {
  test("passes the resolved def to the fetcher and normalizes its symbols", async () => {
    const fetcher = vi.fn<SpotlightIndexMembersFetcher>(async () => [
      " reliance ",
      "tcs",
      "",
      "RELIANCE",
      "INFY",
    ]);
    await expect(loadSpotlightIndexMembers("nifty", fetcher)).resolves.toEqual([
      "RELIANCE",
      "TCS",
      "INFY",
    ]);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher.mock.calls[0][0]).toMatchObject({ id: "NIFTY", universe: "india" });
  });

  test("memoises per def id and returns copies callers cannot poison", async () => {
    const fetcher = vi.fn<SpotlightIndexMembersFetcher>(async () => ["RELIANCE"]);
    const first = await loadSpotlightIndexMembers("NIFTY", fetcher);
    first.push("HACKED");
    await expect(loadSpotlightIndexMembers("NIFTY", fetcher)).resolves.toEqual([
      "RELIANCE",
    ]);
    await expect(loadSpotlightIndexMembers("TCS-UNKNOWN", fetcher)).resolves.toEqual([]);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  test("a rejected fetch resolves [] and is retried, not memoised", async () => {
    const fetcher = vi
      .fn<SpotlightIndexMembersFetcher>()
      .mockRejectedValueOnce(new Error("boom"))
      .mockResolvedValueOnce(["RELIANCE"]);
    await expect(loadSpotlightIndexMembers("NIFTY", fetcher)).resolves.toEqual([]);
    await expect(loadSpotlightIndexMembers("NIFTY", fetcher)).resolves.toEqual([
      "RELIANCE",
    ]);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  test("unknown ids resolve [] without calling the fetcher", async () => {
    const fetcher = vi.fn<SpotlightIndexMembersFetcher>(async () => ["RELIANCE"]);
    await expect(loadSpotlightIndexMembers("NOPE", fetcher)).resolves.toEqual([]);
    await expect(loadSpotlightIndexMembers("", fetcher)).resolves.toEqual([]);
    expect(fetcher).not.toHaveBeenCalled();
  });
});

describe("loadSpotlightIndexMembers default fetchers (mocked api clients)", () => {
  test("india loads symbols from GET /index/{id}/members via fetchIndexMembers", async () => {
    mockFetchIndexMembers.mockResolvedValue({
      index: "NIFTY",
      label: "NIFTY 50",
      count: 2,
      symbols: ["RELIANCE", "TCS"],
    });
    await expect(loadSpotlightIndexMembers("NIFTY")).resolves.toEqual([
      "RELIANCE",
      "TCS",
    ]);
    expect(mockFetchIndexMembers).toHaveBeenCalledWith("NIFTY");
    expect(mockFetchMarketConnections).not.toHaveBeenCalled();
  });

  test("usa loads snapshot-present members from the us connections node", async () => {
    mockFetchMarketConnections.mockResolvedValue({
      meta: {},
      edges: [],
      nodes: [
        {
          id: "SP500",
          label: "S&P 500",
          kind: "index",
          members_count: 503,
          in_snapshot_count: 2,
          mcap_cr: null,
          empty: false,
          members: [
            { symbol: "AAPL", mcap_cr: null, sector: null },
            { symbol: "MSFT", mcap_cr: null, sector: null },
          ],
        },
        {
          id: "NASDAQ100",
          label: "Nasdaq-100",
          kind: "index",
          members_count: 101,
          in_snapshot_count: 0,
          mcap_cr: null,
          empty: true,
          members: [],
        },
      ],
    });
    await expect(loadSpotlightIndexMembers("sp500")).resolves.toEqual(["AAPL", "MSFT"]);
    expect(mockFetchMarketConnections).toHaveBeenCalledTimes(1);
    expect(mockFetchMarketConnections.mock.calls[0][0]).toMatchObject({
      universe: "us",
    });
    expect(mockFetchIndexMembers).not.toHaveBeenCalled();
    // Missing node in the payload is an empty result, not a throw.
    await expect(loadSpotlightIndexMembers("dow30")).resolves.toEqual([]);
  });

  test("a rejected default fetch resolves [] for both universes", async () => {
    mockFetchIndexMembers.mockRejectedValue(new Error("503"));
    mockFetchMarketConnections.mockRejectedValue(new Error("503"));
    await expect(loadSpotlightIndexMembers("NIFTY")).resolves.toEqual([]);
    await expect(loadSpotlightIndexMembers("sp500")).resolves.toEqual([]);
  });
});
