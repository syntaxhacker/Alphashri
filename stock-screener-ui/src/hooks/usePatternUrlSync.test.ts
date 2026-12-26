import { describe, it, expect } from "vitest";
import {
  parsePatternParams,
  filterValuesEqual,
  parsePatternDockParams,
  serializePatternDockParams,
  serializeTableSortParam,
  sameDockSelection,
} from "./usePatternUrlSync";

describe("parsePatternParams", () => {
  it("maps every short key, including repeated arrays", () => {
    const params = new URLSearchParams(
      "universe=nifty50&tf=15m&pattern=ascending_channel&pattern=double_top" +
        "&family=reversal&direction=bullish&status=confirmed&quality=strong" +
        "&within=3&volume_confirmed=true&min_rr=1.5&base=90&range=20&sort=newest" +
        "&symbol=SBIN&symbol=TCS&q=bank",
    );

    expect(parsePatternParams(params)).toEqual({
      universe: "nifty50",
      timeframe: "15m",
      timeframes: ["15m"],
      view: null,
      indexGroup: null,
      members: null,
      lookback: null,
      tab: null,
      filters: {
        pattern_id: ["ascending_channel", "double_top"],
        family: ["reversal"],
        direction: ["bullish"],
        status: ["confirmed"],
        quality: "strong",
        formed_within_bars: 3,
        volume_confirmed: true,
        min_rr: 1.5,
        min_base_days: 90,
        max_range_pct: 20,
        sort: "newest",
        symbols: ["SBIN", "TCS"],
        q: "bank",
      },
    });
  });

  it("parses the filtered grid URL to the exact selection + filter payload", () => {
    const parsed = parsePatternParams(
      new URLSearchParams(
        "universe=all_equity_tradeable&avgvol=150&view=grid&tf=5m&direction=bullish",
      ),
    );
    expect(parsed).toEqual({
      universe: "all_equity_tradeable",
      timeframe: "5m",
      timeframes: ["5m"],
      view: "grid",
      indexGroup: null,
      members: null,
      lookback: null,
      tab: null,
      filters: { direction: ["bullish"], min_avg_volume_10d: 150 },
    });
  });

  it("trims q and ignores whitespace-only q", () => {
    expect(parsePatternParams(new URLSearchParams("q=%20%20bank%20")).filters.q).toBe("bank");
    expect(parsePatternParams(new URLSearchParams("q=%20%20%20")).filters.q).toBeUndefined();
    expect(parsePatternParams(new URLSearchParams("q=")).filters.q).toBeUndefined();
  });

  it("parses tf=all as the matrix all-timeframes sentinel with no concrete timeframe", () => {
    const parsed = parsePatternParams(new URLSearchParams("tf=all"));
    expect(parsed.matrixAllTimeframes).toBe(true);
    expect(parsed.timeframe).toBeNull();
    expect(parsed.timeframes).toBeNull();
  });

  it("keeps concrete timeframes alongside tf=all as the fallback selection", () => {
    const parsed = parsePatternParams(new URLSearchParams("tf=all,5m"));
    expect(parsed.matrixAllTimeframes).toBe(true);
    expect(parsed.timeframe).toBe("5m");
    expect(parsed.timeframes).toEqual(["5m"]);
  });

  it("omits the all sentinel for ordinary timeframe urls", () => {
    const parsed = parsePatternParams(new URLSearchParams("tf=5m,15m"));
    expect(parsed.matrixAllTimeframes).toBeUndefined();
    expect(parsed.timeframes).toEqual(["5m", "15m"]);
  });

  it("maps a lone symbol= to the singular symbol filter", () => {
    const parsed = parsePatternParams(new URLSearchParams("symbol=IRCON"));
    expect(parsed.filters.symbol).toBe("IRCON");
    expect(parsed.filters.symbols).toBeUndefined();
  });

  it("parses compact comma-separated symbols=a,b,c", () => {
    const parsed = parsePatternParams(new URLSearchParams("symbols=niacl,pwl,cupid"));
    expect(parsed.filters.symbols).toEqual(["NIACL", "PWL", "CUPID"]);
    expect(parsed.filters.symbol).toBeUndefined();
  });

  it("merges repeated symbol= with compact symbols=, deduped", () => {
    const parsed = parsePatternParams(new URLSearchParams("symbol=NIACL&symbols=niacl,PWL"));
    expect(parsed.filters.symbols).toEqual(["NIACL", "PWL"]);
  });

  it("hydrates a single-symbol custom scope into symbols= (round-trip)", () => {
    const parsed = parsePatternParams(new URLSearchParams("universe=custom&symbol=INFY"));
    expect(parsed.universe).toBe("custom");
    expect(parsed.filters.symbols).toEqual(["INFY"]);
    expect(parsed.filters.symbol).toBeUndefined();
  });

  it("keeps one symbol as the singular filter outside the custom scope", () => {
    const parsed = parsePatternParams(new URLSearchParams("universe=nifty50&symbol=INFY"));
    expect(parsed.filters.symbol).toBe("INFY");
    expect(parsed.filters.symbols).toBeUndefined();
  });

  it("parses compact patterns=/families=/directions=/statuses=", () => {
    const parsed = parsePatternParams(
      new URLSearchParams("patterns=double_bottom,flag&families=reversal&directions=bullish&statuses=confirmed,forming"),
    );
    expect(parsed.filters.pattern_id).toEqual(["double_bottom", "flag"]);
    expect(parsed.filters.family).toEqual(["reversal"]);
    expect(parsed.filters.direction).toEqual(["bullish"]);
    expect(parsed.filters.status).toEqual(["confirmed", "forming"]);
  });

  it("splits comma-separated plural aliases into individual values", () => {
    const families = parsePatternParams(new URLSearchParams("families=reversal,continuation"));
    expect(families.filters.family).toEqual(["reversal", "continuation"]);
    const directions = parsePatternParams(new URLSearchParams("directions=bullish,bearish"));
    expect(directions.filters.direction).toEqual(["bullish", "bearish"]);
    const merged = parsePatternParams(
      new URLSearchParams("families=reversal,continuation&family=harmonic&directions=BULLISH,NEUTRAL"),
    );
    expect(merged.filters.family).toEqual(["harmonic", "reversal", "continuation"]);
    expect(merged.filters.direction).toEqual(["bullish", "neutral"]);
  });

  it("folds known direction values to lowercase and drops unknown direction tokens", () => {
    expect(parsePatternParams(new URLSearchParams("direction=BULLISH")).filters.direction).toEqual(["bullish"]);
    expect(
      parsePatternParams(new URLSearchParams("direction=Bullish,bearish,NEUTRAL")).filters.direction,
    ).toEqual(["bullish", "bearish", "neutral"]);
    expect(
      parsePatternParams(new URLSearchParams("directions=BULLISH,Bearish&direction=SIDEWAYS")).filters.direction,
    ).toEqual(["bullish", "bearish"]);
    expect(parsePatternParams(new URLSearchParams("direction=sideways")).filters.direction).toBeUndefined();
  });

  it("parses the comma-separated setup= state list", () => {
    const parsed = parsePatternParams(new URLSearchParams("setup=armed,breakout"));
    expect(parsed.filters.display_statuses).toEqual(["armed", "breakout"]);
    expect(
      parsePatternParams(new URLSearchParams("setup=Armed,INVALID")).filters.display_statuses,
    ).toEqual(["armed", "invalid"]);
    expect(parsePatternParams(new URLSearchParams("setup=")).filters.display_statuses).toBeUndefined();
  });

  it("maps volume_confirmed=false and min_rr", () => {
    const parsed = parsePatternParams(
      new URLSearchParams("volume_confirmed=false&min_rr=2"),
    );
    expect(parsed.filters.volume_confirmed).toBe(false);
    expect(parsed.filters.min_rr).toBe(2);
  });

  it("ignores blank and unknown params, with blanks parsing as null", () => {
    const parsed = parsePatternParams(
      new URLSearchParams("universe=&tf=&within=&symbol=&foo=bar"),
    );
    expect(parsed).toEqual({ universe: null, timeframe: null, timeframes: null, view: null, indexGroup: null, members: null, lookback: null, tab: null, filters: {} });
  });

  it("parses multiple tf values from comma and repeated forms", () => {
    expect(parsePatternParams(new URLSearchParams("tf=5m,15m")).timeframes).toEqual(["5m", "15m"]);
    expect(parsePatternParams(new URLSearchParams("tf=5m&tf=15m")).timeframes).toEqual(["5m", "15m"]);
    expect(parsePatternParams(new URLSearchParams("tf=5m,15m")).timeframe).toBe("5m");
  });

  it("drops an invalid tf so the caller falls back to the default timeframe", () => {
    const parsed = parsePatternParams(new URLSearchParams("tf=banana"));
    expect(parsed.timeframe).toBeNull();
    expect(parsed.timeframes).toBeNull();
    expect(parsed.matrixAllTimeframes).toBeUndefined();
    expect(parsePatternParams(new URLSearchParams("tf=99m")).timeframe).toBeNull();
    expect(parsePatternParams(new URLSearchParams("tf=5mm")).timeframe).toBeNull();
    expect(parsePatternParams(new URLSearchParams("tf=m5")).timeframe).toBeNull();
    expect(parsePatternParams(new URLSearchParams("tf=5")).timeframe).toBeNull();
    expect(parsePatternParams(new URLSearchParams("tf=%20")).timeframe).toBeNull();
    expect(parsePatternParams(new URLSearchParams("tf=,")).timeframe).toBeNull();
  });

  it("keeps valid siblings of an invalid tf and makes the first valid one primary", () => {
    const parsed = parsePatternParams(new URLSearchParams("tf=banana,15m"));
    expect(parsed.timeframes).toEqual(["15m"]);
    expect(parsed.timeframe).toBe("15m");
    expect(parsePatternParams(new URLSearchParams("tf=5m,banana,15m")).timeframes).toEqual(["5m", "15m"]);
  });

  it("canonicalises timeframe case without conflating 1m (minute) and 1M (month)", () => {
    expect(parsePatternParams(new URLSearchParams("tf=1d")).timeframes).toEqual(["1D"]);
    expect(parsePatternParams(new URLSearchParams("tf=5M")).timeframes).toEqual(["5m"]);
    expect(parsePatternParams(new URLSearchParams("tf=15M")).timeframes).toEqual(["15m"]);
    expect(parsePatternParams(new URLSearchParams("tf=1m")).timeframes).toEqual(["1m"]);
    expect(parsePatternParams(new URLSearchParams("tf=1M")).timeframes).toEqual(["1M"]);
    expect(parsePatternParams(new URLSearchParams("tf=3H")).timeframes).toEqual(["3h"]);
  });

  it("dedupes timeframes after canonicalisation", () => {
    expect(parsePatternParams(new URLSearchParams("tf=5m,5M&tf=5m")).timeframes).toEqual(["5m"]);
  });

  it("accepts every timeframe in the canonical ladder", () => {
    for (const tf of ["1m", "3m", "5m", "10m", "15m", "30m", "1h", "2h", "3h", "4h", "1D", "1W", "1M", "6M", "1Y"]) {
      expect(parsePatternParams(new URLSearchParams(`tf=${tf}`)).timeframe).toBe(tf);
    }
  });

  it("parses uppercase ALL as the matrix sentinel, alone and repeated", () => {
    const parsed = parsePatternParams(new URLSearchParams("tf=ALL"));
    expect(parsed.matrixAllTimeframes).toBe(true);
    expect(parsed.timeframe).toBeNull();
    const repeated = parsePatternParams(new URLSearchParams("tf=all&tf=ALL&tf=5m"));
    expect(repeated.matrixAllTimeframes).toBe(true);
    expect(repeated.timeframes).toEqual(["5m"]);
  });

  it("keeps tf=all and view=list together (landed List-with-hint design)", () => {
    const parsed = parsePatternParams(new URLSearchParams("tf=all&view=list"));
    expect(parsed.matrixAllTimeframes).toBe(true);
    expect(parsed.view).toBe("list");
    expect(parsed.timeframe).toBeNull();
    expect(parsed.timeframes).toBeNull();
  });

  it("drops invalid concrete timeframes alongside tf=all, keeping the sentinel", () => {
    const parsed = parsePatternParams(new URLSearchParams("tf=all,banana&view=grid"));
    expect(parsed.matrixAllTimeframes).toBe(true);
    expect(parsed.timeframes).toBeNull();
    expect(parsed.view).toBe("grid");
  });

  it("canonicalises view/tab/igroup case", () => {
    expect(parsePatternParams(new URLSearchParams("view=LIST")).view).toBe("list");
    expect(parsePatternParams(new URLSearchParams("view=Grid")).view).toBe("grid");
    expect(parsePatternParams(new URLSearchParams("tab=WATCH")).tab).toBe("watch");
    expect(parsePatternParams(new URLSearchParams("igroup=BIG")).indexGroup).toBe("big");
  });

  it("uppercases a lone symbol and keeps it singular outside the custom scope", () => {
    const parsed = parsePatternParams(new URLSearchParams("symbol=reliance"));
    expect(parsed.filters.symbol).toBe("RELIANCE");
    expect(parsed.filters.symbols).toBeUndefined();
  });

  it("parses the results view", () => {
    expect(parsePatternParams(new URLSearchParams("view=grid")).view).toBe("grid");
    expect(parsePatternParams(new URLSearchParams("view=list")).view).toBe("list");
    expect(parsePatternParams(new URLSearchParams("view=matrix")).view).toBe("matrix");
    expect(parsePatternParams(new URLSearchParams("view=nope")).view).toBeNull();
  });

  it("parses the index group filter", () => {
    expect(parsePatternParams(new URLSearchParams("igroup=big")).indexGroup).toBe("big");
    expect(parsePatternParams(new URLSearchParams("igroup=others")).indexGroup).toBe("others");
    expect(parsePatternParams(new URLSearchParams("igroup=all")).indexGroup).toBe("all");
    expect(parsePatternParams(new URLSearchParams("igroup=nope")).indexGroup).toBeNull();
  });

  it("parses the open index-members drawer", () => {
    expect(parsePatternParams(new URLSearchParams("members=nifty")).members).toBe("NIFTY");
    expect(parsePatternParams(new URLSearchParams("members=")).members).toBeNull();
  });

  it("parses lookback as an integer", () => {
    expect(parsePatternParams(new URLSearchParams("lookback=250")).lookback).toBe(250);
    expect(parsePatternParams(new URLSearchParams("")).lookback).toBeNull();
    expect(parsePatternParams(new URLSearchParams("lookback=abc")).lookback).toBeNull();
  });

  it("parses relvol/volm into the volume scan filters and ignores blanks/non-numbers", () => {
    expect(parsePatternParams(new URLSearchParams("relvol=1.5")).filters.min_rel_volume).toBe(1.5);
    expect(parsePatternParams(new URLSearchParams("volm=5")).filters.min_volume_m).toBe(5);
    expect(parsePatternParams(new URLSearchParams("relvol=")).filters.min_rel_volume).toBeUndefined();
    expect(parsePatternParams(new URLSearchParams("volm=")).filters.min_volume_m).toBeUndefined();
    expect(parsePatternParams(new URLSearchParams("relvol=abc")).filters.min_rel_volume).toBeUndefined();
    expect(parsePatternParams(new URLSearchParams("volm=abc")).filters.min_volume_m).toBeUndefined();
  });

  it("parses avgvol into the 10d avg volume filter and ignores blanks/non-numbers", () => {
    expect(parsePatternParams(new URLSearchParams("avgvol=150")).filters.min_avg_volume_10d).toBe(150);
    expect(parsePatternParams(new URLSearchParams("avgvol=12.5")).filters.min_avg_volume_10d).toBe(12.5);
    expect(parsePatternParams(new URLSearchParams("avgvol=")).filters.min_avg_volume_10d).toBeUndefined();
    expect(parsePatternParams(new URLSearchParams("avgvol=abc")).filters.min_avg_volume_10d).toBeUndefined();
    expect(parsePatternParams(new URLSearchParams("avgvol=0")).filters.min_avg_volume_10d).toBeUndefined();
    expect(parsePatternParams(new URLSearchParams("avgvol=-5")).filters.min_avg_volume_10d).toBeUndefined();
    expect(parsePatternParams(new URLSearchParams("avgvol=Infinity")).filters.min_avg_volume_10d).toBeUndefined();
  });

  it("parses hist into patterns-per-symbol and ignores blanks/non-positive", () => {
    expect(parsePatternParams(new URLSearchParams("hist=3")).filters.history).toBe(3);
    expect(parsePatternParams(new URLSearchParams("hist=5")).filters.history).toBe(5);
    expect(parsePatternParams(new URLSearchParams("hist=")).filters.history).toBeUndefined();
    expect(parsePatternParams(new URLSearchParams("hist=abc")).filters.history).toBeUndefined();
    expect(parsePatternParams(new URLSearchParams("hist=0")).filters.history).toBeUndefined();
  });

  it("parses the sequence params, lowercasing the step-status CSV", () => {
    const parsed = parsePatternParams(
      new URLSearchParams("seq=1&seqgap=5&seqbars=3&seqstatus=Confirmed,forming"),
    );
    expect(parsed.filters.sequence).toBe(true);
    expect(parsed.filters.sequence_gap_days).toBe(5);
    expect(parsed.filters.sequence_max_bars).toBe(3);
    expect(parsed.filters.sequence_step_status).toEqual(["confirmed", "forming"]);
  });

  it("treats only seq=1/true as on and ignores blank/non-numeric sequence ints", () => {
    expect(parsePatternParams(new URLSearchParams("seq=true")).filters.sequence).toBe(true);
    expect(parsePatternParams(new URLSearchParams("seq=0")).filters.sequence).toBeUndefined();
    expect(parsePatternParams(new URLSearchParams("seq=yes")).filters.sequence).toBeUndefined();
    expect(parsePatternParams(new URLSearchParams("seqgap=abc")).filters.sequence_gap_days).toBeUndefined();
    expect(parsePatternParams(new URLSearchParams("seqbars=")).filters.sequence_max_bars).toBeUndefined();
    expect(parsePatternParams(new URLSearchParams("seqstatus=")).filters.sequence_step_status).toBeUndefined();
  });

  it("accepts only on-ladder lookback values and treats the rest as Auto", () => {
    expect(parsePatternParams(new URLSearchParams("lookback=250")).lookback).toBe(250);
    expect(parsePatternParams(new URLSearchParams("lookback=60")).lookback).toBe(60);
    expect(parsePatternParams(new URLSearchParams("lookback=1000")).lookback).toBe(1000);
    expect(parsePatternParams(new URLSearchParams("lookback=1")).lookback).toBeNull();
    expect(parsePatternParams(new URLSearchParams("lookback=99999")).lookback).toBeNull();
    expect(parsePatternParams(new URLSearchParams("lookback=750")).lookback).toBeNull();
  });

  it("clamps an over-cap saved lookback to the parsed timeframe's largest allowed option", () => {
    expect(parsePatternParams(new URLSearchParams("tf=1M&lookback=1000")).lookback).toBe(120);
    expect(parsePatternParams(new URLSearchParams("tf=1W&lookback=1000")).lookback).toBe(500);
    expect(parsePatternParams(new URLSearchParams("tf=1M&lookback=120")).lookback).toBe(120);
    expect(parsePatternParams(new URLSearchParams("tf=1D&lookback=1000")).lookback).toBe(1000);
  });
});

describe("parsePatternParams — table sort (tsort)", () => {
  it("parses compact and repeated tsort entries in order", () => {
    expect(parsePatternParams(new URLSearchParams("tsort=bars_ago:asc")).tableSort).toEqual([
      { id: "bars_ago", desc: false },
    ]);
    expect(
      parsePatternParams(new URLSearchParams("tsort=confidence:desc,bars_ago:asc")).tableSort,
    ).toEqual([
      { id: "confidence", desc: true },
      { id: "bars_ago", desc: false },
    ]);
    expect(
      parsePatternParams(new URLSearchParams("tsort=confidence:DESC&tsort=symbol:ASC")).tableSort,
    ).toEqual([
      { id: "confidence", desc: true },
      { id: "symbol", desc: false },
    ]);
  });

  it("drops unknown columns / malformed entries and keeps valid siblings", () => {
    expect(
      parsePatternParams(new URLSearchParams("tsort=banana:asc,confidence:desc,nope,price:sideways")).tableSort,
    ).toEqual([{ id: "confidence", desc: true }]);
    expect(parsePatternParams(new URLSearchParams("tsort=confidence")).tableSort).toBeUndefined();
    expect(parsePatternParams(new URLSearchParams("tsort=confidence:")).tableSort).toBeUndefined();
    expect(parsePatternParams(new URLSearchParams("tsort=:asc")).tableSort).toBeUndefined();
  });

  it("dedupes column ids keeping the first entry", () => {
    expect(
      parsePatternParams(new URLSearchParams("tsort=confidence:asc,confidence:desc")).tableSort,
    ).toEqual([{ id: "confidence", desc: false }]);
  });

  it("omits tableSort for blank/all-invalid tsort (falls back to the rail seed)", () => {
    expect(parsePatternParams(new URLSearchParams("")).tableSort).toBeUndefined();
    expect(parsePatternParams(new URLSearchParams("tsort=")).tableSort).toBeUndefined();
    expect(parsePatternParams(new URLSearchParams("tsort=banana:asc")).tableSort).toBeUndefined();
  });

  it("round-trips every valid column and both directions through serialize → parse", () => {
    const columns = [
      "symbol",
      "pattern",
      "confidence",
      "breakout_score",
      "direction",
      "status",
      "quality",
      "gap52w",
      "range_pos",
      "bars_ago",
      "price",
      "chg",
      "to_trigger",
    ];
    for (const column of columns) {
      for (const desc of [false, true]) {
        const sorting = [{ id: column, desc }];
        const encoded = serializeTableSortParam(sorting, "distance");
        expect(encoded).toBe(`${column}:${desc ? "desc" : "asc"}`);
        const parsed = parsePatternParams(new URLSearchParams({ tsort: encoded! })).tableSort;
        expect(parsed).toEqual(sorting);
      }
    }
  });

  it("omits the default rail seed and round-trips multi-sort", () => {
    expect(serializeTableSortParam([{ id: "confidence", desc: true }], "confidence")).toBeNull();
    expect(serializeTableSortParam([{ id: "bars_ago", desc: false }], "newest")).toBeNull();
    expect(serializeTableSortParam([], "distance")).toBeNull();
    expect(serializeTableSortParam(undefined, "confidence")).toBeNull();
    expect(serializeTableSortParam([{ id: "bars_ago", desc: true }], "newest")).toBe(
      "bars_ago:desc",
    );
    const multi = [
      { id: "bars_ago", desc: true },
      { id: "confidence", desc: true },
    ];
    const encoded = serializeTableSortParam(multi, "confidence")!;
    expect(encoded).toBe("bars_ago:desc,confidence:desc");
    expect(parsePatternParams(new URLSearchParams({ tsort: encoded })).tableSort).toEqual(multi);
  });
});

describe("parsePatternParams — chart dock selection (chart/ctf/asof/cfrom)", () => {
  it("parses a full dock link with canonical symbol and timeframe", () => {
    expect(
      parsePatternParams(
        new URLSearchParams(
          "chart=ircon&ctf=5M&asof=2026-09-30T14%3A30&cfrom=2026-06-01",
        ),
      ).dock,
    ).toEqual({
      symbol: "IRCON",
      timeframe: "5m",
      asOf: "2026-09-30T14:30",
      fromDate: "2026-06-01",
    });
  });

  it("defaults omitted ctf/asof/cfrom to null (page primary / live)", () => {
    expect(parsePatternParams(new URLSearchParams("chart=IRCON")).dock).toEqual({
      symbol: "IRCON",
      timeframe: null,
      asOf: null,
      fromDate: null,
    });
  });

  it("parses canonical timeframe case without merging 1m and 1M", () => {
    expect(parsePatternDockParams(new URLSearchParams("chart=IRCON&ctf=15M"))?.timeframe).toBe("15m");
    expect(parsePatternDockParams(new URLSearchParams("chart=IRCON&ctf=1m"))?.timeframe).toBe("1m");
    expect(parsePatternDockParams(new URLSearchParams("chart=IRCON&ctf=1M"))?.timeframe).toBe("1M");
  });

  it("drops an invalid symbol with its orphan frame keys", () => {
    expect(parsePatternParams(new URLSearchParams("chart=&ctf=5m&asof=2026-09-30")).dock).toBeUndefined();
    expect(parsePatternParams(new URLSearchParams("chart=bad%20symbol")).dock).toBeUndefined();
    expect(parsePatternParams(new URLSearchParams("chart=!!!")).dock).toBeUndefined();
    expect(parsePatternParams(new URLSearchParams("ctf=5m&asof=2026-09-30")).dock).toBeUndefined();
  });

  it("falls back to the page primary on an invalid ctf and to live on bad/ reversed frames", () => {
    expect(parsePatternDockParams(new URLSearchParams("chart=IRCON&ctf=banana"))?.timeframe).toBeNull();
    expect(parsePatternDockParams(new URLSearchParams("chart=IRCON&ctf=all"))?.timeframe).toBeNull();
    expect(
      parsePatternDockParams(new URLSearchParams("chart=IRCON&asof=not-a-date")),
    ).toMatchObject({ asOf: null, fromDate: null });
    expect(
      parsePatternDockParams(new URLSearchParams("chart=IRCON&cfrom=2026-99-99")),
    ).toMatchObject({ asOf: null, fromDate: null });
    // From after As-of is an invalid replay window: fall back to live.
    expect(
      parsePatternDockParams(
        new URLSearchParams("chart=IRCON&asof=2026-06-01T10%3A00&cfrom=2026-09-30T10%3A00"),
      ),
    ).toMatchObject({ asOf: null, fromDate: null });
    expect(
      parsePatternDockParams(
        new URLSearchParams("chart=IRCON&asof=2026-09-30T10%3A00&cfrom=2026-06-01T10%3A00"),
      ),
    ).toMatchObject({ asOf: "2026-09-30T10:00", fromDate: "2026-06-01T10:00" });
  });

  it("round-trips a dock selection through serialize → parse, omitting defaults", () => {
    const dock = {
      symbol: "IRCON",
      timeframe: "15m",
      asOf: "2026-09-30T14:30",
      fromDate: "2026-06-01",
    };
    const encoded = serializePatternDockParams(dock, "1D");
    expect(encoded).toEqual({
      chart: "IRCON",
      ctf: "15m",
      asof: "2026-09-30T14:30",
      cfrom: "2026-06-01",
    });
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(encoded)) if (value != null) params.set(key, value);
    expect(parsePatternParams(params).dock).toEqual(dock);

    // Primary-timeframe chart omits ctf and parses as null (= page primary),
    // which still matches the concrete selection through sameDockSelection.
    const sameTfSelection = { ...dock, timeframe: "1D" as const };
    const sameTf = serializePatternDockParams(sameTfSelection, "1D");
    expect(sameTf.ctf).toBeNull();
    const sameTfParams = new URLSearchParams({ chart: sameTf.chart!, asof: sameTf.asof!, cfrom: sameTf.cfrom! });
    const parsedSame = parsePatternParams(sameTfParams).dock!;
    expect(parsedSame).toEqual({ symbol: "IRCON", timeframe: null, asOf: dock.asOf, fromDate: dock.fromDate });
    expect(sameDockSelection(parsedSame, sameTfSelection, "1D")).toBe(true);
    expect(sameDockSelection(parsedSame, sameTfSelection, "5m")).toBe(false);

    // Closed or invalid dock clears every key.
    expect(serializePatternDockParams(null, "1D")).toEqual({
      chart: null,
      ctf: null,
      asof: null,
      cfrom: null,
    });
    expect(
      serializePatternDockParams({ ...dock, symbol: "bad symbol" }, "1D").chart,
    ).toBeNull();
  });
});

describe("filterValuesEqual", () => {
  it("compares arrays order-insensitively", () => {
    expect(filterValuesEqual(["TCS", "SBIN"], ["SBIN", "TCS"])).toBe(true);
    expect(filterValuesEqual(["SBIN"], ["SBIN", "TCS"])).toBe(false);
    expect(filterValuesEqual("a", "a")).toBe(true);
    expect(filterValuesEqual("a", "b")).toBe(false);
  });
});
