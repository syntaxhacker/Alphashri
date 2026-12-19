import { describe, expect, test } from "vitest";
import {
  formatTradeEntryLabel,
  formatTradeExitLabel,
  formatTradePrice,
  isBuyTradeSide,
  tradeSideWord,
} from "./tradeAnnotations";

describe("trade execution annotation helpers", () => {
  test("side classification accepts LONG/SHORT and BUY/SELL", () => {
    expect(isBuyTradeSide("LONG")).toBe(true);
    expect(isBuyTradeSide("BUY")).toBe(true);
    expect(isBuyTradeSide(undefined)).toBe(true);
    expect(isBuyTradeSide("SHORT")).toBe(false);
    expect(isBuyTradeSide("SELL")).toBe(false);
    expect(tradeSideWord("SELL")).toBe("SHORT");
    expect(tradeSideWord("BUY")).toBe("LONG");
  });

  test("formats prices with grouped Indian digits and two decimals", () => {
    expect(formatTradePrice(3132.3)).toBe("3,132.30");
    expect(formatTradePrice(123456.789)).toBe("1,23,456.79");
    expect(formatTradePrice(99)).toBe("99.00");
    expect(formatTradePrice(null)).toBe("—");
    expect(formatTradePrice(Number.NaN)).toBe("—");
  });

  test("entry label names ENTRY, side and fill price", () => {
    expect(formatTradeEntryLabel({ side: "SHORT", entry_price: 3132.3 })).toBe(
      "ENTRY SHORT 3,132.30",
    );
    expect(formatTradeEntryLabel({ side: "BUY", entry_price: 100 })).toBe(
      "ENTRY LONG 100.00",
    );
    expect(
      formatTradeEntryLabel({ side: "LONG", entry_price: 100 }, { withPrice: false }),
    ).toBe("ENTRY LONG");
  });

  test("exit label names EXIT, reason and fill price", () => {
    expect(formatTradeExitLabel({ exit_reason: "EOD", exit_price: 3162.05 })).toBe(
      "EXIT EOD 3,162.05",
    );
    expect(formatTradeExitLabel({ exit_reason: "TP", exit_price: 120 })).toBe(
      "EXIT TP 120.00",
    );
    expect(formatTradeExitLabel({ exit_reason: "sl", exit_price: 90 })).toBe(
      "EXIT SL 90.00",
    );
    // Exit price falls back to entry price; missing reason still yields a clean label.
    expect(formatTradeExitLabel({ entry_price: 100 })).toBe("EXIT 100.00");
    expect(
      formatTradeExitLabel({ exit_reason: "EOD", exit_price: 101 }, { withPrice: false }),
    ).toBe("EXIT EOD");
  });
});
