// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { cleanup, render } from "@solidjs/testing-library";
import type { SpotlightPaletteProps } from "./SpotlightPalette";
import type { SpotlightIndex, SpotlightItem } from "./spotlightTypes";

// The palette is the boundary under test: capture the exact props
// GlobalSpotlight hands it (including onApply) and drive onApply with fake
// items, so a wiring regression in the translate switch cannot pass.
const mocks = vi.hoisted(() => ({
  props: null as SpotlightPaletteProps | null,
  renders: 0,
}));

vi.mock("./SpotlightPalette", () => ({
  SpotlightPalette: (paletteProps: SpotlightPaletteProps) => {
    mocks.props = paletteProps;
    mocks.renders += 1;
    return <div data-testid="mock-spotlight-palette" />;
  },
}));

import { GlobalSpotlight } from "./GlobalSpotlight";

// Widened locally so page/action fixtures compile whether or not the G1
// spotlightTypes extension (kind "page"/"action", path/actionId) has landed.
type FakeSpotlightItem = Omit<SpotlightItem, "kind"> & {
  kind: SpotlightItem["kind"] | "page" | "action";
  path?: string;
  actionId?: string;
};

function makeItem(overrides: Partial<FakeSpotlightItem> = {}): SpotlightItem {
  return {
    id: "stock:RELIANCE",
    kind: "stock",
    title: "Reliance Industries",
    symbol: "RELIANCE",
    keywords: "reliance industries reliance",
    ...overrides,
  } as unknown as SpotlightItem;
}

const index: SpotlightIndex = { items: [], builtAt: 1, universe: "india" };
const recents: SpotlightItem[] = [
  makeItem({ id: "stock:TCS", title: "Tata Consultancy Services", symbol: "TCS" }),
];

function renderGlobal(
  overrides: {
    open?: boolean;
    universe?: "india" | "usa";
    index?: SpotlightIndex | null;
    recents?: SpotlightItem[];
    withMarketItem?: boolean;
  } = {},
) {
  const onClose = vi.fn();
  const onNavigate = vi.fn();
  const onOpenSymbol = vi.fn();
  const onAction = vi.fn();
  const onMarketItem = overrides.withMarketItem === false ? undefined : vi.fn();
  render(() => (
    <GlobalSpotlight
      open={overrides.open ?? true}
      universe={overrides.universe ?? "india"}
      index={overrides.index === undefined ? index : overrides.index}
      recents={overrides.recents}
      onClose={onClose}
      onNavigate={onNavigate}
      onOpenSymbol={onOpenSymbol}
      onAction={onAction}
      onMarketItem={onMarketItem}
    />
  ));
  return { onClose, onNavigate, onOpenSymbol, onAction, onMarketItem };
}

function apply(item: SpotlightItem) {
  expect(mocks.props, "mock palette should have been rendered").not.toBeNull();
  mocks.props?.onApply(item);
}

beforeEach(() => {
  mocks.props = null;
  mocks.renders = 0;
});

afterEach(() => {
  cleanup();
});

describe("GlobalSpotlight", () => {
  test("forwards open, universe, index, recents and onClose to the palette verbatim", () => {
    const { onClose } = renderGlobal({ universe: "usa", recents });
    expect(mocks.props?.open).toBe(true);
    expect(mocks.props?.universe).toBe("usa");
    expect(mocks.props?.index).toBe(index);
    expect(mocks.props?.recents).toBe(recents);
    expect(mocks.props?.onClose).toBe(onClose);
  });

  test("forwards a closed palette with null index and omitted recents verbatim", () => {
    renderGlobal({ open: false, index: null });
    expect(mocks.props?.open).toBe(false);
    expect(mocks.props?.index).toBeNull();
    expect(mocks.props?.recents).toBeUndefined();
  });

  test("page item navigates to its path", () => {
    const { onNavigate, onOpenSymbol, onAction, onMarketItem } = renderGlobal();
    const item = makeItem({
      id: "page:deepvalue",
      kind: "page",
      title: "Deep Value",
      path: "/screener?tab=deepvalue",
    });
    apply(item);
    expect(onNavigate).toHaveBeenCalledTimes(1);
    expect(onNavigate.mock.calls[0][0]).toBe("/screener?tab=deepvalue");
    expect(onOpenSymbol).not.toHaveBeenCalled();
    expect(onAction).not.toHaveBeenCalled();
    expect(onMarketItem).not.toHaveBeenCalled();
  });

  test("page item without a path navigates to its symbol", () => {
    const { onNavigate } = renderGlobal();
    apply(makeItem({ id: "page:screener", kind: "page", title: "Screener", symbol: "RELIANCE" }));
    expect(onNavigate).toHaveBeenCalledTimes(1);
    expect(onNavigate.mock.calls[0][0]).toBe("RELIANCE");
  });

  test("page item without path or symbol navigates to /screener", () => {
    const { onNavigate } = renderGlobal();
    apply(makeItem({ id: "page:screener", kind: "page", title: "Screener", symbol: undefined }));
    expect(onNavigate).toHaveBeenCalledTimes(1);
    expect(onNavigate.mock.calls[0][0]).toBe("/screener");
  });

  test("action item with an explicit actionId dispatches that id and the item", () => {
    const { onAction, onNavigate, onOpenSymbol } = renderGlobal();
    const item = makeItem({
      id: "action:stale-id",
      kind: "action",
      title: "Toggle theme",
      actionId: "toggle-theme",
    });
    apply(item);
    expect(onAction).toHaveBeenCalledTimes(1);
    expect(onAction.mock.calls[0][0]).toBe("toggle-theme");
    expect(onAction.mock.calls[0][1]).toBe(item);
    expect(onNavigate).not.toHaveBeenCalled();
    expect(onOpenSymbol).not.toHaveBeenCalled();
  });

  test("action item without an actionId derives it from the id prefix", () => {
    const { onAction } = renderGlobal();
    const item = makeItem({
      id: "action:refresh-market",
      kind: "action",
      title: "Refresh market",
    });
    apply(item);
    expect(onAction).toHaveBeenCalledTimes(1);
    expect(onAction.mock.calls[0][0]).toBe("refresh-market");
    expect(onAction.mock.calls[0][1]).toBe(item);
  });

  test("action item with an unprefixed id and no actionId dispatches the id unchanged", () => {
    const { onAction } = renderGlobal();
    const item = makeItem({ id: "refresh-market", kind: "action", title: "Refresh market" });
    apply(item);
    expect(onAction).toHaveBeenCalledTimes(1);
    expect(onAction.mock.calls[0][0]).toBe("refresh-market");
    expect(onAction.mock.calls[0][1]).toBe(item);
  });

  test("stock item opens the symbol with the identical item", () => {
    const { onOpenSymbol, onNavigate, onAction, onMarketItem } = renderGlobal();
    const item = makeItem({ kind: "stock" });
    apply(item);
    expect(onOpenSymbol).toHaveBeenCalledTimes(1);
    expect(onOpenSymbol.mock.calls[0][0]).toBe(item);
    expect(onNavigate).not.toHaveBeenCalled();
    expect(onAction).not.toHaveBeenCalled();
    expect(onMarketItem).not.toHaveBeenCalled();
  });

  test("etf item opens the symbol with the identical item", () => {
    const { onOpenSymbol, onNavigate, onAction, onMarketItem } = renderGlobal();
    const item = makeItem({
      id: "etf:NIFTYBEES",
      kind: "etf",
      title: "Nippon India ETF",
      symbol: "NIFTYBEES",
    });
    apply(item);
    expect(onOpenSymbol).toHaveBeenCalledTimes(1);
    expect(onOpenSymbol.mock.calls[0][0]).toBe(item);
    expect(onNavigate).not.toHaveBeenCalled();
    expect(onAction).not.toHaveBeenCalled();
    expect(onMarketItem).not.toHaveBeenCalled();
  });

  test("sector item goes to onMarketItem when provided", () => {
    const { onMarketItem, onNavigate, onOpenSymbol } = renderGlobal();
    const item = makeItem({
      id: "sector:Banks",
      kind: "sector",
      title: "Banks",
      sector: "Banks",
      symbol: undefined,
    });
    apply(item);
    expect(onMarketItem).toHaveBeenCalledTimes(1);
    expect(onMarketItem?.mock.calls[0][0]).toBe(item);
    expect(onNavigate).not.toHaveBeenCalled();
    expect(onOpenSymbol).not.toHaveBeenCalled();
  });

  test("theme item goes to onMarketItem when provided", () => {
    const { onMarketItem, onNavigate, onOpenSymbol } = renderGlobal();
    const item = makeItem({
      id: "theme:AI",
      kind: "theme",
      title: "Artificial Intelligence",
      symbol: undefined,
    });
    apply(item);
    expect(onMarketItem).toHaveBeenCalledTimes(1);
    expect(onMarketItem?.mock.calls[0][0]).toBe(item);
    expect(onNavigate).not.toHaveBeenCalled();
    expect(onOpenSymbol).not.toHaveBeenCalled();
  });

  test("index item goes to onMarketItem when provided", () => {
    const { onMarketItem, onNavigate, onOpenSymbol } = renderGlobal();
    const item = makeItem({
      id: "index:NIFTY",
      kind: "index",
      title: "Nifty 50",
      symbol: "NIFTY",
    });
    apply(item);
    expect(onMarketItem).toHaveBeenCalledTimes(1);
    expect(onMarketItem?.mock.calls[0][0]).toBe(item);
    expect(onNavigate).not.toHaveBeenCalled();
    expect(onOpenSymbol).not.toHaveBeenCalled();
  });

  test("sector item without onMarketItem navigates to the market page", () => {
    const { onNavigate, onOpenSymbol, onAction } = renderGlobal({ withMarketItem: false });
    apply(
      makeItem({
        id: "sector:Banks",
        kind: "sector",
        title: "Banks",
        sector: "Banks",
        symbol: undefined,
      }),
    );
    expect(onNavigate).toHaveBeenCalledTimes(1);
    expect(onNavigate.mock.calls[0][0]).toBe("/screener/market");
    expect(onOpenSymbol).not.toHaveBeenCalled();
    expect(onAction).not.toHaveBeenCalled();
  });

  test("theme item without onMarketItem navigates to the market page", () => {
    const { onNavigate, onOpenSymbol, onAction } = renderGlobal({ withMarketItem: false });
    apply(
      makeItem({
        id: "theme:AI",
        kind: "theme",
        title: "Artificial Intelligence",
        symbol: undefined,
      }),
    );
    expect(onNavigate).toHaveBeenCalledTimes(1);
    expect(onNavigate.mock.calls[0][0]).toBe("/screener/market");
    expect(onOpenSymbol).not.toHaveBeenCalled();
    expect(onAction).not.toHaveBeenCalled();
  });

  test("index item without onMarketItem navigates to the market page", () => {
    const { onNavigate, onOpenSymbol, onAction } = renderGlobal({ withMarketItem: false });
    apply(makeItem({ id: "index:NIFTY", kind: "index", title: "Nifty 50", symbol: "NIFTY" }));
    expect(onNavigate).toHaveBeenCalledTimes(1);
    expect(onNavigate.mock.calls[0][0]).toBe("/screener/market");
    expect(onOpenSymbol).not.toHaveBeenCalled();
    expect(onAction).not.toHaveBeenCalled();
  });
});
