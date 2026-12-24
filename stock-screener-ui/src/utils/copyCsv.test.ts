// @vitest-environment happy-dom
import { afterEach, describe, expect, test, vi } from "vitest";
import {
  CSV_MIME_TYPE,
  copyToClipboard,
  csvExportFilename,
  downloadCsv,
  toCsv,
  toSymbolList,
} from "./copyCsv";

describe("toCsv", () => {
  test("renders header from column keys and stringifies values", () => {
    const csv = toCsv(
      [
        { symbol: "RELIANCE", ltp: 2950.5, state: "armed" },
        { symbol: "TCS", ltp: 4050, state: "triggered" },
      ],
      [{ key: "symbol" }, { key: "ltp" }, { key: "state" }],
    );
    expect(csv).toBe("symbol,ltp,state\nRELIANCE,2950.5,armed\nTCS,4050,triggered");
  });

  test("uses header labels when provided", () => {
    const csv = toCsv([{ symbol: "RELIANCE" }], [{ key: "symbol", header: "Symbol" }]);
    expect(csv).toBe("Symbol\nRELIANCE");
  });

  test("infers columns from row keys when columns are omitted", () => {
    const csv = toCsv([{ a: 1, b: 2 }]);
    expect(csv).toBe("a,b\n1,2");
  });

  test("quotes fields containing commas", () => {
    const csv = toCsv([{ note: "a,b" }], [{ key: "note" }]);
    expect(csv).toBe('note\n"a,b"');
  });

  test("doubles quotes and wraps the field", () => {
    const csv = toCsv([{ note: 'say "hi"' }], [{ key: "note" }]);
    expect(csv).toBe('note\n"say ""hi"""');
  });

  test("quotes fields containing newlines", () => {
    const csv = toCsv([{ note: "line1\nline2" }], [{ key: "note" }]);
    expect(csv).toBe('note\n"line1\nline2"');
  });

  test("renders null/undefined as empty cells", () => {
    const csv = toCsv([{ a: null, b: undefined }], [{ key: "a" }, { key: "b" }]);
    expect(csv).toBe("a,b\n,");
  });

  test("renders false as the literal false, not an empty cell", () => {
    const csv = toCsv([{ volume_confirmed: false }], [{ key: "volume_confirmed" }]);
    expect(csv).toBe("volume_confirmed\nfalse");
  });

  test("renders derived columns through a value getter", () => {
    const csv = toCsv(
      [{ last_close: 120.5, end_price: 99 }],
      [{ key: "price", header: "Price", value: (row) => row.last_close ?? row.end_price }],
    );
    expect(csv).toBe("Price\n120.5");
  });
});

describe("csvExportFilename", () => {
  test("appends a filesystem-safe UTC timestamp", () => {
    expect(csvExportFilename("patterns-list", new Date("2026-12-24T10:15:30.123Z"))).toBe(
      "patterns-list-20261224-101530Z.csv",
    );
  });
});

describe("downloadCsv", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  test("downloads UTF-8 CSV without a BOM under the given filename", async () => {
    const blobs: Blob[] = [];
    const createObjectURL = vi.fn((blob: Blob): string => {
      blobs.push(blob);
      return "blob:csv";
    });
    const revokeObjectURL = vi.fn();
    const origCreate = URL.createObjectURL;
    const origRevoke = URL.revokeObjectURL;
    (URL as unknown as Record<string, unknown>).createObjectURL = createObjectURL;
    (URL as unknown as Record<string, unknown>).revokeObjectURL = revokeObjectURL;
    let downloaded = "";
    const click = vi
      .spyOn(HTMLAnchorElement.prototype, "click")
      .mockImplementation(function (this: HTMLAnchorElement) {
        downloaded = this.download;
      });
    try {
      expect(downloadCsv("patterns-list-20261224-101530Z.csv", "Symbol\n₹,x")).toBe(true);
      expect(downloaded).toBe("patterns-list-20261224-101530Z.csv");
      expect(createObjectURL).toHaveBeenCalledTimes(1);
      expect(blobs[0].type).toBe(CSV_MIME_TYPE);
      const text = await blobs[0].text();
      expect(text).toBe("Symbol\n₹,x");
      expect(text.charCodeAt(0)).not.toBe(0xfeff);
      expect(revokeObjectURL).toHaveBeenCalledWith("blob:csv");
    } finally {
      click.mockRestore();
      (URL as unknown as Record<string, unknown>).createObjectURL = origCreate;
      (URL as unknown as Record<string, unknown>).revokeObjectURL = origRevoke;
    }
  });
});

describe("toSymbolList", () => {
  test("joins symbols with commas", () => {
    expect(toSymbolList([{ symbol: "RELIANCE" }, { symbol: "TCS" }])).toBe(
      "NSE:RELIANCE,NSE:TCS",
    );
  });

  test("supports a custom key and skips blanks", () => {
    expect(
      toSymbolList([{ ticker: "AAA" }, { ticker: "" }, { ticker: "BBB" }], "ticker"),
    ).toBe("NSE:AAA,NSE:BBB");
  });

  test("does not double-prefix an already-prefixed symbol", () => {
    expect(toSymbolList([{ symbol: "NSE:INFY" }])).toBe("NSE:INFY");
  });

  test("preserves a non-default exchange prefix instead of forcing NSE", () => {
    expect(toSymbolList([{ symbol: "BSE:TATA" }])).toBe("BSE:TATA");
    expect(toSymbolList([{ symbol: "NASDAQ:AAPL" }, { symbol: "NSE:INFY" }])).toBe(
      "NASDAQ:AAPL,NSE:INFY",
    );
  });

  test("converts a Yahoo suffix to its TV symbol", () => {
    expect(toSymbolList([{ symbol: "RELIANCE.NS" }])).toBe("NSE:RELIANCE");
  });

  test("honours a custom exchange prefix", () => {
    expect(toSymbolList([{ symbol: "AAPL" }], "symbol", "NASDAQ:")).toBe("NASDAQ:AAPL");
  });

  test("prefix can be disabled", () => {
    expect(toSymbolList([{ symbol: "INFY" }], "symbol", "")).toBe("INFY");
  });

  test("returns an empty string for no rows", () => {
    expect(toSymbolList([])).toBe("");
  });

  test("dedupes symbols keeping first occurrence, after TV normalization", () => {
    // Matrix-All flattens one symbol per section; a TradingView paste list
    // is a set, so repeats (incl. the same symbol written as a Yahoo
    // suffix) collapse to their first occurrence in order.
    expect(
      toSymbolList([
        { symbol: "RELIANCE" },
        { symbol: "TCS" },
        { symbol: "RELIANCE.NS" },
        { symbol: "RELIANCE" },
        { symbol: "INFY" },
        { symbol: "TCS" },
      ]),
    ).toBe("NSE:RELIANCE,NSE:TCS,NSE:INFY");
  });
});

describe("copyToClipboard", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  test("uses navigator.clipboard when available", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    await expect(copyToClipboard("hello")).resolves.toBe(true);
    expect(writeText).toHaveBeenCalledWith("hello");
  });

  test("resolves false when navigator.clipboard rejects", async () => {
    const writeText = vi.fn().mockRejectedValue(new Error("denied"));
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    await expect(copyToClipboard("hello")).resolves.toBe(false);
  });

  test("falls back to execCommand when clipboard is unavailable", async () => {
    vi.stubGlobal("navigator", {});
    const execCommand = vi.fn().mockReturnValue(true);
    Object.defineProperty(document, "execCommand", {
      value: execCommand,
      configurable: true,
      writable: true,
    });
    await expect(copyToClipboard("fallback")).resolves.toBe(true);
    expect(execCommand).toHaveBeenCalledWith("copy");
  });

  test("resolves false when the fallback fails", async () => {
    vi.stubGlobal("navigator", {});
    const execCommand = vi.fn().mockReturnValue(false);
    Object.defineProperty(document, "execCommand", {
      value: execCommand,
      configurable: true,
      writable: true,
    });
    await expect(copyToClipboard("fallback")).resolves.toBe(false);
  });
});
