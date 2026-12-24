import { describe, expect, test } from "vitest";
import { toCsv } from "@/utils/copyCsv";
import { PATTERNS_CSV_COLUMNS, PATTERNS_MATRIX_CSV_COLUMNS } from "./csvColumns";

/** Minimal RFC 4180 parser (quoted fields, doubled quotes, embedded CR/LF). */
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  let index = 0;
  while (index < text.length) {
    const ch = text[index];
    if (quoted) {
      if (ch === '"') {
        if (text[index + 1] === '"') {
          field += '"';
          index += 2;
          continue;
        }
        quoted = false;
        index += 1;
        continue;
      }
      field += ch;
      index += 1;
      continue;
    }
    if (ch === '"') {
      quoted = true;
      index += 1;
      continue;
    }
    if (ch === ",") {
      row.push(field);
      field = "";
      index += 1;
      continue;
    }
    if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[index + 1] === "\n") index += 1;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
      index += 1;
      continue;
    }
    field += ch;
    index += 1;
  }
  row.push(field);
  rows.push(row);
  return rows;
}

describe("PATTERNS_CSV_COLUMNS", () => {
  const keys = PATTERNS_CSV_COLUMNS.map((column) => column.key);

  test("omits the API-stripped risk columns instead of exporting permanent blanks", () => {
    for (const key of ["breakout_level", "target", "stop", "rr"]) {
      expect(keys).not.toContain(key);
    }
    expect(keys).toContain("confidence");
  });

  test("includes the visible score/price fields that are on the wire", () => {
    // Export-what-you-see additions: every key below exists on PatternHitDTO.
    for (const key of ["breakout_score", "to_52w_high", "range_pos", "start_price", "end_price", "pct_to_trigger"]) {
      expect(keys).toContain(key);
    }
  });

  test("mirrors the visible List table columns first, in table order and labels", () => {
    expect(PATTERNS_CSV_COLUMNS.slice(0, 13).map((column) => column.header)).toEqual([
      "Symbol",
      "Pattern",
      "Score",
      "BO",
      "Dir",
      "Status",
      "Q",
      "52W gap %",
      "Pos %",
      "Age",
      "Price",
      "Chg %",
      "To trigger",
    ]);
  });

  test("a production-shaped item yields no blank risk cells", () => {
    // The API returns breakout_score but strips the four price-level risk fields.
    const item = Object.fromEntries(keys.map((key) => [key, "x"]));
    const csv = toCsv(
      [{ ...item, symbol: "RELIANCE", breakout_score: 62.1, confidence: 78.4 }],
      PATTERNS_CSV_COLUMNS,
    );
    const [header, row] = csv.split("\n");
    for (const label of ["Breakout", "Target", "Stop", "R:R"]) {
      expect(header.split(",")).not.toContain(label);
    }
    expect(row.split(",").every((cell) => cell !== "")).toBe(true);
  });

  test("golden CSV for a fixed hit set with tricky values", () => {
    const hits: Array<Record<string, unknown>> = [
      {
        symbol: "IRCON",
        pattern_name: 'Falling, Wedge "A"\nLine ₹',
        confidence: 78.4,
        breakout_score: 62.1,
        direction: "bullish",
        status: "confirmed",
        quality: "strong",
        to_52w_high: 12.3,
        range_pos: 42,
        bars_ago: 3,
        last_close: 2950.5,
        end_price: 112.6,
        day_change_pct: 1.25,
        pct_to_trigger: -2.5,
        pattern_id: "falling_wedge",
        family: "reversal",
        timeframe: "1D",
        start_date: "2026-04-26",
        end_date: "2026-09-26",
        volume_confirmed: true,
        start_price: 129.8,
      },
      {
        symbol: 'SYM,"Q"',
        pattern_name: "Cup & Handle\n₹",
        confidence: null,
        breakout_score: null,
        direction: "bearish",
        status: "forming",
        quality: null,
        to_52w_high: null,
        range_pos: null,
        bars_ago: null,
        last_close: null,
        end_price: null,
        day_change_pct: null,
        pct_to_trigger: null,
        pattern_id: "cup_handle",
        family: "continuation",
        timeframe: "1W",
        start_date: null,
        end_date: null,
        volume_confirmed: false,
        start_price: null,
      },
    ];
    const header =
      "Symbol,Pattern,Score,BO,Dir,Status,Q,52W gap %,Pos %,Age,Price,Chg %,To trigger,Pattern ID,Family,Timeframe,Start,End,Vol confirmed,Start price,End price";
    const row1 =
      'IRCON,"Falling, Wedge ""A""\nLine ₹",78.4,62.1,bullish,confirmed,strong,12.3,42,3,2950.5,1.25,-2.5,falling_wedge,reversal,1D,2026-04-26,2026-09-26,true,129.8,112.6';
    const row2 =
      '"SYM,""Q""","Cup & Handle\n₹",,,bearish,forming,,,,,,,,cup_handle,continuation,1W,,,false,,';
    const csv = toCsv(hits, PATTERNS_CSV_COLUMNS);

    expect(csv).toBe([header, row1, row2].join("\n"));
    expect(csv.charCodeAt(0)).not.toBe(0xfeff);
    expect(parseCsv(csv)).toEqual([
      header.split(","),
      [
        "IRCON",
        'Falling, Wedge "A"\nLine ₹',
        "78.4",
        "62.1",
        "bullish",
        "confirmed",
        "strong",
        "12.3",
        "42",
        "3",
        "2950.5",
        "1.25",
        "-2.5",
        "falling_wedge",
        "reversal",
        "1D",
        "2026-04-26",
        "2026-09-26",
        "true",
        "129.8",
        "112.6",
      ],
      [
        'SYM,"Q"',
        "Cup & Handle\n₹",
        "",
        "",
        "bearish",
        "forming",
        "",
        "",
        "",
        "",
        "",
        "",
        "",
        "cup_handle",
        "continuation",
        "1W",
        "",
        "",
        "false",
        "",
        "",
      ],
    ]);
  });

  test("matrix columns lead with Timeframe and round-trip the same row data", () => {
    const hit = {
      symbol: "IRCON",
      pattern_name: "Falling Wedge",
      confidence: 78.4,
      breakout_score: 62.1,
      direction: "bullish",
      status: "confirmed",
      quality: "strong",
      to_52w_high: 12.3,
      range_pos: 42,
      bars_ago: 3,
      last_close: 2950.5,
      end_price: 112.6,
      day_change_pct: 1.25,
      pct_to_trigger: -2.5,
      pattern_id: "falling_wedge",
      family: "reversal",
      timeframe: "15m",
      start_date: "2026-04-26",
      end_date: "2026-09-26",
      volume_confirmed: true,
      start_price: 129.8,
    };
    const parsed = parseCsv(toCsv([hit], PATTERNS_MATRIX_CSV_COLUMNS));
    expect(parsed[0][0]).toBe("Timeframe");
    expect(parsed[0]).toHaveLength(PATTERNS_CSV_COLUMNS.length);
    expect(parsed[0].filter((header) => header === "Timeframe")).toHaveLength(1);
    const row = Object.fromEntries(parsed[0].map((header, i) => [header, parsed[1][i]]));
    expect(row.Timeframe).toBe("15m");
    expect(row.Symbol).toBe("IRCON");
    expect(row.Pattern).toBe("Falling Wedge");
    expect(row.Price).toBe("2950.5");
    expect(row["Start price"]).toBe("129.8");
  });

  test("round-trips very long values, CR/LF and unicode through a CSV parser", () => {
    const longUnicode = `${"₹LONG,".repeat(2000)}tail`;
    const mixed = 'line1\r\nline2\rline3, "quoted" ₹';
    const csv = toCsv(
      [
        { symbol: "LONG", note: longUnicode },
        { symbol: "MIXED", note: mixed },
      ],
      [
        { key: "symbol", header: "Symbol" },
        { key: "note", header: "Note" },
      ],
    );
    const parsed = parseCsv(csv);
    expect(parsed[0]).toEqual(["Symbol", "Note"]);
    expect(parsed[1]).toEqual(["LONG", longUnicode]);
    expect(parsed[2]).toEqual(["MIXED", mixed]);
  });
});
