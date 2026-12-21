// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, render, screen, fireEvent } from "@solidjs/testing-library";
import { UIProvider } from "@/ui";
import type { JSX } from "solid-js";
import { SymbolLink } from "./SymbolLink";
import { SymbolDockContext } from "./symbolDockContext";

// The row-intent prefetch owns its own scheduler tests; here only the wiring
// into SymbolLink's shared hover/focus/press path matters.
const prefetchBox = vi.hoisted(() => ({
  prefetch: vi.fn(),
  cancel: vi.fn(),
  options: null as null | {
    symbol: () => string;
    market: () => string | undefined;
    enabled: () => boolean;
  },
}));
vi.mock("@/hooks/useChartPrefetch", () => ({
  useChartPrefetch: (options: NonNullable<typeof prefetchBox.options>) => {
    prefetchBox.options = options;
    return {
      prefetch: prefetchBox.prefetch,
      cancel: prefetchBox.cancel,
      active: () => false,
    };
  },
}));

function r(jsx: JSX.Element) {
  return render(() => <UIProvider>{jsx}</UIProvider>);
}

describe("SymbolLink", () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  test("renders the symbol as a TradingView link", () => {
    r(<SymbolLink symbol="RELIANCE" testId="sym-tv" />);
    const link = screen.getByTestId("sym-tv");
    expect(link).toHaveAttribute(
      "href",
      "https://www.tradingview.com/chart/?symbol=NSE%3ARELIANCE",
    );
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveTextContent("RELIANCE");
    // style.css hides `a[href*="tradingview.com"]` unless it carries this class.
    expect(link).toHaveClass("pattern-tv-link");
  });

  test("renders the chart icon by default (app-wide dock)", () => {
    r(<SymbolLink symbol="SBIN" testId="sym-tv" />);
    expect(screen.getByTestId("symbol-chart-SBIN")).toBeInTheDocument();
  });

  test("does not render the options icon unless showOptions is explicitly true", () => {
    r(<SymbolLink symbol="SBIN" testId="sym-tv" />);
    expect(screen.queryByTestId("symbol-options-SBIN")).toBeNull();
  });

  test("showChart={false} no longer cascades into the options icon", () => {
    r(<SymbolLink symbol="SBIN" testId="sym-tv" showChart={false} />);
    expect(screen.queryByTestId("symbol-options-SBIN")).toBeNull();
  });

  test("renders the options icon when showOptions is explicitly true", () => {
    r(<SymbolLink symbol="SBIN" testId="sym-tv" showOptions />);
    expect(screen.getByTestId("symbol-options-SBIN")).toBeInTheDocument();
  });

  test("strips an exchange prefix from the label without changing the TV destination", () => {
    r(<SymbolLink symbol="BSE:TATA" testId="sym-tv" />);
    const link = screen.getByTestId("sym-tv");
    expect(link).toHaveTextContent("TATA");
    expect(link).not.toHaveTextContent("BSE:");
    expect(link).toHaveAttribute("href", "https://www.tradingview.com/chart/?symbol=BSE%3ATATA");
  });

  test("strips a Yahoo suffix from the label and tags the TV symbol NSE", () => {
    r(<SymbolLink symbol="INFY.NS" testId="sym-tv" />);
    const link = screen.getByTestId("sym-tv");
    expect(link).toHaveTextContent("INFY");
    expect(link).not.toHaveTextContent(".NS");
    expect(link).toHaveAttribute("href", "https://www.tradingview.com/chart/?symbol=NSE%3AINFY");
  });

  test("uses the app-wide dock context when no handler is supplied", async () => {
    const open = vi.fn();
    r(
      <SymbolDockContext.Provider
        value={{ open, preview: vi.fn(), endPreview: vi.fn(), close: vi.fn(), pinned: false, setOutlet: vi.fn() }}
      >
        <SymbolLink symbol="SBIN" testId="sym-tv" chartTestId="sym-chart" />
      </SymbolDockContext.Provider>,
    );
    await fireEvent.click(screen.getByTestId("sym-chart"));
    expect(open).toHaveBeenCalledWith("SBIN");
  });

  test("a US market reaches the dock so the chart icon can route to ?market=usa", async () => {
    const open = vi.fn();
    r(
      <SymbolDockContext.Provider
        value={{ open, preview: vi.fn(), endPreview: vi.fn(), close: vi.fn(), pinned: false, setOutlet: vi.fn() }}
      >
        <SymbolLink symbol="AAPL" market="nasdaq" testId="sym-tv" chartTestId="sym-chart" />
      </SymbolDockContext.Provider>,
    );
    await fireEvent.click(screen.getByTestId("sym-chart"));
    expect(open).toHaveBeenCalledWith("AAPL", "chart", "nasdaq");
  });

  test("a US market preserves dotted symbols like BRK.B", async () => {
    const open = vi.fn();
    r(
      <SymbolDockContext.Provider
        value={{ open, preview: vi.fn(), endPreview: vi.fn(), close: vi.fn(), pinned: false, setOutlet: vi.fn() }}
      >
        <SymbolLink symbol="BRK.B" market="NYSE" testId="sym-tv" chartTestId="sym-chart" />
      </SymbolDockContext.Provider>,
    );
    await fireEvent.click(screen.getByTestId("sym-chart"));
    expect(open).toHaveBeenCalledWith("BRK.B", "chart", "NYSE");
  });

  test("an Indian market keeps the existing dock call shape", async () => {
    const open = vi.fn();
    r(
      <SymbolDockContext.Provider
        value={{ open, preview: vi.fn(), endPreview: vi.fn(), close: vi.fn(), pinned: false, setOutlet: vi.fn() }}
      >
        <SymbolLink symbol="RELIANCE" market="NSE" testId="sym-tv" chartTestId="sym-chart" />
      </SymbolDockContext.Provider>,
    );
    await fireEvent.click(screen.getByTestId("sym-chart"));
    expect(open).toHaveBeenCalledWith("RELIANCE");
  });

  test("the options icon forwards the market as well", async () => {
    const open = vi.fn();
    r(
      <SymbolDockContext.Provider
        value={{ open, preview: vi.fn(), endPreview: vi.fn(), close: vi.fn(), pinned: false, setOutlet: vi.fn() }}
      >
        <SymbolLink symbol="AAPL" market="NASDAQ" showOptions testId="sym-tv" />
      </SymbolDockContext.Provider>,
    );
    await fireEvent.click(screen.getByTestId("symbol-options-AAPL"));
    expect(open).toHaveBeenCalledWith("AAPL", "options", "NASDAQ");
  });

  test("chart icon opens the in-app chart and does not follow the link", async () => {
    const onOpen = vi.fn();
    const parent = vi.fn();
    r(
      <div onClick={parent}>
        <SymbolLink symbol="SBIN" testId="sym-tv" chartTestId="sym-chart" onOpen={onOpen} />
      </div>,
    );
    await fireEvent.click(screen.getByTestId("sym-chart"));
    expect(onOpen).toHaveBeenCalledWith("SBIN");
    expect(parent).not.toHaveBeenCalled();
  });

  test("chart prefetch fires on mouseenter and focus", () => {
    const onChartPrefetch = vi.fn();
    r(
      <SymbolLink
        symbol="SBIN"
        testId="sym-tv"
        chartTestId="sym-chart"
        onChartPrefetch={onChartPrefetch}
      />,
    );
    fireEvent.mouseEnter(screen.getByTestId("sym-chart"));
    expect(onChartPrefetch).toHaveBeenCalledWith("SBIN");
    fireEvent.focus(screen.getByTestId("sym-chart"));
    expect(onChartPrefetch).toHaveBeenCalledTimes(2);
    expect(onChartPrefetch).toHaveBeenLastCalledWith("SBIN");
  });

  test("clicking the chart still opens exactly once and never prefetches", async () => {
    const onOpen = vi.fn();
    const onChartPrefetch = vi.fn();
    r(
      <SymbolLink
        symbol="SBIN"
        testId="sym-tv"
        chartTestId="sym-chart"
        onOpen={onOpen}
        onChartPrefetch={onChartPrefetch}
      />,
    );
    await fireEvent.click(screen.getByTestId("sym-chart"));
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(onChartPrefetch).not.toHaveBeenCalled();
  });

  test("without onChartPrefetch the chart button stays a no-op prefetch target", async () => {
    const onOpen = vi.fn();
    r(<SymbolLink symbol="SBIN" testId="sym-tv" chartTestId="sym-chart" onOpen={onOpen} />);
    const chart = screen.getByTestId("sym-chart");
    fireEvent.mouseEnter(chart);
    fireEvent.focus(chart);
    await fireEvent.click(chart);
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  test("row hover/focus/press warm the chart intent and leaving cancels it", () => {
    prefetchBox.prefetch.mockClear();
    prefetchBox.cancel.mockClear();
    r(<SymbolLink symbol="SBIN" testId="sym-tv" />);
    const wrap = screen.getByTestId("sym-tv-wrap");
    fireEvent.mouseEnter(wrap);
    expect(prefetchBox.prefetch).toHaveBeenCalledTimes(1);
    fireEvent.focusIn(wrap);
    expect(prefetchBox.prefetch).toHaveBeenCalledTimes(2);
    fireEvent.pointerDown(wrap);
    expect(prefetchBox.prefetch).toHaveBeenLastCalledWith(true);
    fireEvent.mouseLeave(wrap);
    fireEvent.focusOut(wrap);
    expect(prefetchBox.cancel).toHaveBeenCalledTimes(2);
  });

  test("the hook reads the display symbol, the US market and the host-prefetch gate", () => {
    r(<SymbolLink symbol="NSE:SBIN" market="NSE" testId="sym-tv" />);
    expect(prefetchBox.options?.symbol()).toBe("SBIN");
    expect(prefetchBox.options?.market()).toBeUndefined();
    expect(prefetchBox.options?.enabled()).toBe(true);

    r(<SymbolLink symbol="AAPL" market="NASDAQ" testId="sym-tv" />);
    expect(prefetchBox.options?.market()).toBe("usa");

    // A host that owns its intent (Patterns at a non-default frame) keeps the
    // route prefetch out of the way instead of warming the wrong frame.
    r(<SymbolLink symbol="SBIN" testId="sym-tv" onChartPrefetch={vi.fn()} />);
    expect(prefetchBox.options?.enabled()).toBe(false);
  });

  test("hover fires the preview intent and its end", async () => {
    const onPreview = vi.fn();
    const onPreviewEnd = vi.fn();
    r(
      <SymbolLink
        symbol="SBIN"
        testId="sym-tv"
        onPreview={onPreview}
        onPreviewEnd={onPreviewEnd}
      />,
    );
    await fireEvent.mouseEnter(screen.getByTestId("sym-tv-wrap"));
    expect(onPreview).toHaveBeenCalledWith("SBIN", expect.any(MouseEvent));
    await fireEvent.mouseLeave(screen.getByTestId("sym-tv-wrap"));
    expect(onPreviewEnd).toHaveBeenCalledWith("SBIN");
  });

  test("does not render the copy button by default", () => {
    r(<SymbolLink symbol="RELIANCE" testId="sym-tv" />);
    expect(screen.queryByTestId("symbol-copy-RELIANCE")).toBeNull();
  });

  test("showCopy writes the symbol to the clipboard without following the TV link", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });

    r(<SymbolLink symbol="RELIANCE" showCopy testId="sym-tv" />);

    const copy = screen.getByTestId("symbol-copy-RELIANCE");
    await fireEvent.click(copy);
    expect(writeText).toHaveBeenCalledWith("RELIANCE");
  });

  test("copy is named Copy <SYMBOL> and writes the displayed ticker, not the feed symbol", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });

    r(<SymbolLink symbol="NSE:RELIANCE" showCopy testId="sym-tv" />);

    const copy = screen.getByTestId("symbol-copy-RELIANCE");
    expect(copy).toHaveAccessibleName("Copy RELIANCE");
    await fireEvent.click(copy);
    expect(writeText).toHaveBeenCalledWith("RELIANCE");
  });

  test("hovering the copy action ends the symbol preview instead of opening it", () => {
    const onPreviewEnd = vi.fn();
    r(<SymbolLink symbol="SBIN" showCopy onPreviewEnd={onPreviewEnd} testId="sym-tv" />);
    fireEvent.mouseEnter(screen.getByTestId("symbol-copy-SBIN"));
    expect(onPreviewEnd).toHaveBeenCalledWith("SBIN");
  });

  test("copy stops row propagation and never opens the dock or closes the chart", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    const open = vi.fn();
    const close = vi.fn();
    const row = vi.fn();
    vi.stubGlobal("navigator", { clipboard: { writeText } });

    r(
      <SymbolDockContext.Provider
        value={{ open, close, preview: vi.fn(), endPreview: vi.fn(), pinned: false, setOutlet: vi.fn() }}
      >
        <div onClick={row}>
          <SymbolLink symbol="BSE:TATA" showCopy testId="sym-tv" />
        </div>
      </SymbolDockContext.Provider>,
    );

    await fireEvent.click(screen.getByTestId("symbol-copy-TATA"));
    expect(writeText).toHaveBeenCalledWith("TATA");
    expect(row).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
    expect(close).not.toHaveBeenCalled();
  });
});

describe("SymbolLink inAppText — symbol body / ↗ inversion", () => {
  test("the symbol body is an in-app button, not a TV link, and fires the handler once", async () => {
    const onOpen = vi.fn();
    const row = vi.fn();
    r(
      <div onClick={row}>
        <SymbolLink symbol="RELIANCE" testId="sym" inAppText onOpen={onOpen} />
      </div>,
    );
    const text = screen.getByTestId("sym");
    expect(text.tagName).toBe("BUTTON");
    expect(text).toHaveAttribute("type", "button");
    expect(text).not.toHaveAttribute("href");
    expect(text).toHaveAccessibleName("Open RELIANCE chart");
    await fireEvent.click(text);
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(onOpen).toHaveBeenCalledWith("RELIANCE");
    // The row handler must not also fire — one click, one navigation.
    expect(row).not.toHaveBeenCalled();
  });

  test("symbol body is width-bound to its clipped container, never spilling onto sibling icons", () => {
    r(<SymbolLink symbol="RELIANCE" testId="sym" inAppText onOpen={vi.fn()} />);
    const text = screen.getByTestId("sym");
    expect(text.className).toContain("w-full");
    expect(text.className).toContain("max-w-full");
    expect(text.parentElement?.className).toContain("overflow-hidden");
  });

  test("onTextClick is the in-app action and wins over onOpen", async () => {
    const onTextClick = vi.fn();
    const onOpen = vi.fn();
    r(
      <SymbolLink
        symbol="RELIANCE"
        testId="sym"
        inAppText
        onTextClick={onTextClick}
        onOpen={onOpen}
      />,
    );
    await fireEvent.click(screen.getByTestId("sym"));
    expect(onTextClick).toHaveBeenCalledWith("RELIANCE", expect.any(MouseEvent));
    expect(onOpen).not.toHaveBeenCalled();
  });

  test("every icon sibling is shrink-0 so the symbol text takes the squeeze, never the icons", () => {
    r(<SymbolLink symbol="RELIANCE" testId="sym" showCopy showOptions onOpen={vi.fn()} />);
    expect(screen.getByTestId("symbol-copy-RELIANCE").className).toContain("shrink-0");
    // The ↗ and options buttons sit inside Tooltip wrappers — the wrapper span
    // is the actual flex item in SymbolLink's root, so it must not shrink.
    expect(screen.getByTestId("symbol-chart-RELIANCE").className).toContain("flex-shrink-0");
    expect(screen.getByTestId("symbol-options-RELIANCE").parentElement?.className).toContain("shrink-0");
  });

  test("↗ is a real TradingView anchor with an accessible name and stops propagation", async () => {
    const row = vi.fn();
    r(
      <div onClick={row}>
        <SymbolLink symbol="RELIANCE" testId="sym" inAppText onOpen={vi.fn()} />
      </div>,
    );
    const external = screen.getByTestId("symbol-tv-RELIANCE");
    expect(external.tagName).toBe("A");
    expect(external).toHaveAttribute(
      "href",
      "https://www.tradingview.com/chart/?symbol=NSE%3ARELIANCE",
    );
    expect(external).toHaveAttribute("target", "_blank");
    expect(external).toHaveAttribute("rel", "noopener noreferrer");
    expect(external).toHaveAccessibleName("Open RELIANCE on TradingView");
    await fireEvent.click(external);
    expect(row).not.toHaveBeenCalled();
  });

  test("the ↗ tooltip wrapper (the flex item) is shrink-0", () => {
    r(<SymbolLink symbol="RELIANCE" testId="sym" inAppText onOpen={vi.fn()} />);
    expect(screen.getByTestId("symbol-tv-RELIANCE").parentElement?.className).toContain("shrink-0");
  });
});

describe("SymbolLink dock intent prefetch (Lane C)", () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  test("chart-icon hover/focus calls dock prefetch on a surface with no host prop (non-Patterns)", async () => {
    const prefetch = vi.fn();
    const open = vi.fn();
    r(
      <SymbolDockContext.Provider
        value={{ open, preview: vi.fn(), endPreview: vi.fn(), close: vi.fn(), pinned: false, setOutlet: vi.fn(), prefetch }}
      >
        <SymbolLink symbol="SBIN" testId="sym-tv" chartTestId="sym-chart" />
      </SymbolDockContext.Provider>,
    );
    fireEvent.mouseEnter(screen.getByTestId("sym-chart"));
    expect(prefetch).toHaveBeenCalledTimes(1);
    expect(prefetch).toHaveBeenLastCalledWith("SBIN");
    fireEvent.focus(screen.getByTestId("sym-chart"));
    expect(prefetch).toHaveBeenCalledTimes(2);
    expect(prefetch).toHaveBeenLastCalledWith("SBIN");

    // Click still opens exactly once and never prefetches.
    await fireEvent.click(screen.getByTestId("sym-chart"));
    expect(open).toHaveBeenCalledTimes(1);
    expect(prefetch).toHaveBeenCalledTimes(2);
  });

  test("a host onChartPrefetch prop is authoritative: the global dock prefetch does not also fire", () => {
    const prefetch = vi.fn();
    const onChartPrefetch = vi.fn();
    r(
      <SymbolDockContext.Provider
        value={{ open: vi.fn(), preview: vi.fn(), endPreview: vi.fn(), close: vi.fn(), pinned: false, setOutlet: vi.fn(), prefetch }}
      >
        <SymbolLink
          symbol="SBIN"
          testId="sym-tv"
          chartTestId="sym-chart"
          onChartPrefetch={onChartPrefetch}
        />
      </SymbolDockContext.Provider>,
    );
    fireEvent.mouseEnter(screen.getByTestId("sym-chart"));
    expect(onChartPrefetch).toHaveBeenCalledTimes(1);
    expect(onChartPrefetch).toHaveBeenCalledWith("SBIN");
    expect(prefetch).not.toHaveBeenCalled();
    fireEvent.focus(screen.getByTestId("sym-chart"));
    expect(onChartPrefetch).toHaveBeenCalledTimes(2);
    expect(prefetch).not.toHaveBeenCalled();
  });

  test("a US market is forwarded to dock prefetch like the dock open call", () => {
    const prefetch = vi.fn();
    r(
      <SymbolDockContext.Provider
        value={{ open: vi.fn(), preview: vi.fn(), endPreview: vi.fn(), close: vi.fn(), pinned: false, setOutlet: vi.fn(), prefetch }}
      >
        <SymbolLink symbol="AAPL" market="NASDAQ" testId="sym-tv" chartTestId="sym-chart" />
      </SymbolDockContext.Provider>,
    );
    fireEvent.mouseEnter(screen.getByTestId("sym-chart"));
    expect(prefetch).toHaveBeenCalledWith("AAPL", "NASDAQ");
  });

  test("without a provider prefetch the chart button intent stays a no-op", async () => {
    const onOpen = vi.fn();
    r(<SymbolLink symbol="SBIN" testId="sym-tv" chartTestId="sym-chart" onOpen={onOpen} />);
    const chart = screen.getByTestId("sym-chart");
    fireEvent.mouseEnter(chart);
    fireEvent.focus(chart);
    await fireEvent.click(chart);
    expect(onOpen).toHaveBeenCalledTimes(1);
  });
});

describe("SymbolLink width chain — TV and plain branches ellipsize inside clipped cells", () => {
  afterEach(() => cleanup());

  test("TV-link anchor is width-bound (w-full max-w-full) like the button branches", () => {
    r(<SymbolLink symbol="RELIANCE" testId="sym-tv" />);
    const link = screen.getByTestId("sym-tv");
    expect(link.className).toContain("w-full");
    expect(link.className).toContain("max-w-full");
    expect(link.className).toContain("overflow-hidden");
    expect(link.className).toContain("min-w-0");
    // Custom children (SymbolTvLink) have no inner truncate Text, so the
    // anchor itself must ellipsize instead of wrapping over sibling icons.
    expect(link.className).toContain("whitespace-nowrap");
    expect(link.className).toContain("text-ellipsis");
    expect(link.parentElement?.className).toContain("min-w-0");
    expect(link.parentElement?.className).toContain("flex-1");
    expect(link.parentElement?.className).toContain("overflow-hidden");
  });

  test("plain-text branch is width-bound (block w-full max-w-full min-w-0)", () => {
    r(<SymbolLink symbol="RELIANCE" testId="sym-plain" tvLink={false} showChart={false} />);
    const text = screen.getByTestId("sym-plain");
    expect(text.className).toContain("block");
    expect(text.className).toContain("w-full");
    expect(text.className).toContain("max-w-full");
    expect(text.className).toContain("min-w-0");
    expect(text.parentElement?.className).toContain("overflow-hidden");
  });

  test("copy action renders at its pinned 16px and never shrinks", () => {
    r(<SymbolLink symbol="RELIANCE" showCopy testId="sym-tv" />);
    const copy = screen.getByTestId("symbol-copy-RELIANCE");
    expect(copy.className).toContain("shrink-0");
    expect(copy.getAttribute("style")).toMatch(/width:\s*16px/);
    expect(copy.getAttribute("style")).toMatch(/min-height:\s*16px/);
  });
});
