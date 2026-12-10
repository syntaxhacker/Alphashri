// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
vi.mock("@/ui", async () => {
  const { mockSolidUi } = await import("@/test-utils/solidUiMock");
  const { typeSize } = await import("@/ui/typography");
  return { ...mockSolidUi(), typeSize };
});
import { SymbolTvLink } from "./SymbolTvLink";

describe("SymbolTvLink", () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  test("builds the TradingView URL from the symbol (default NSE market)", () => {
    render(() => <SymbolTvLink symbol="IRCON" testId="tv-IRCON">IRCON</SymbolTvLink>);

    const link = screen.getByTestId("tv-IRCON");
    expect(link).toHaveAttribute(
      "href",
      "https://www.tradingview.com/chart/?symbol=NSE%3AIRCON",
    );
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
    expect(link).toHaveAttribute("aria-label", "Open IRCON on TradingView");
    expect(link).toHaveClass("pattern-tv-link");
    expect(link).toHaveTextContent("IRCON");
  });

  test("forwards tvSymbol as a bare-ticker override (US listing resolves server-side)", () => {
    render(() => <SymbolTvLink symbol="AAPL" tvSymbol="AAPL" testId="tv-usa">AAPL</SymbolTvLink>);

    const link = screen.getByTestId("tv-usa");
    expect(link).toHaveAttribute(
      "href",
      "https://www.tradingview.com/chart/?symbol=AAPL",
    );
  });

  test("forwards market hint to the TradingView symbol", () => {
    render(() => <SymbolTvLink symbol="AAPL" market="NASDAQ" testId="tv-nasdaq">AAPL</SymbolTvLink>);

    const link = screen.getByTestId("tv-nasdaq");
    expect(link).toHaveAttribute(
      "href",
      "https://www.tradingview.com/chart/?symbol=NASDAQ%3AAAPL",
    );
  });

  test("maps Indian index symbols to their exchange (SENSEX → BSE)", () => {
    render(() => <SymbolTvLink symbol="SENSEX" testId="tv-sensex">SENSEX</SymbolTvLink>);

    const link = screen.getByTestId("tv-sensex");
    expect(link).toHaveAttribute(
      "href",
      "https://www.tradingview.com/chart/?symbol=BSE%3ASENSEX",
    );
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
  });

  test("renders custom children as the link label", () => {
    render(() => <SymbolTvLink symbol="IRCON" testId="tv-custom">
        <span data-testid="label">Custom Label</span>
      </SymbolTvLink>);
    expect(screen.getByTestId("label")).toHaveTextContent("Custom Label");
    expect(screen.getByTestId("tv-custom")).toHaveTextContent("Custom Label");
  });

  test("showCopy adds a copy button that writes the display symbol without following the TV link", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    const parentOnClick = vi.fn();
    render(() => <div data-testid="wrap" onClick={parentOnClick}>
        <SymbolTvLink symbol="NSE:RELIANCE" testId="tv-copy" showCopy>RELIANCE</SymbolTvLink>
      </div>);

    const copy = screen.getByTestId("symbol-copy-RELIANCE");
    expect(copy).toHaveAttribute("aria-label", "Copy RELIANCE");
    await fireEvent.click(copy);
    expect(writeText).toHaveBeenCalledWith("RELIANCE");
    expect(parentOnClick).not.toHaveBeenCalled();
  });

  test("clicking the link stops propagation and does not bubble", async () => {
    const parentOnClick = vi.fn();
    render(() => <div data-testid="wrap" onClick={parentOnClick}>
        <SymbolTvLink symbol="NIFTY" testId="tv-nifty">NIFTY</SymbolTvLink>
      </div>);

    await fireEvent.click(screen.getByTestId("tv-nifty"));
    expect(parentOnClick).not.toHaveBeenCalled();
  });
});
