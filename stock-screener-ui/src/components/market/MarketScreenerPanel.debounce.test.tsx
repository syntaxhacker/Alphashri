// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { UIProvider } from "@/ui";
import { MarketScreenerPanel } from "./MarketScreenerPanel";

/**
 * The panel's two high-frequency paths:
 * - free-text search -> snapshot `q` must ride the existing 250ms debounce
 *   instead of re-issuing a request per keystroke;
 * - suggestion-menu placement on window scroll/resize must coalesce into one
 *   measurement per animation frame.
 */
const mocks = vi.hoisted(() => ({
  navigate: vi.fn(),
  searchSymbols: vi.fn(async () => [{ symbol: "RELIANCE", name: "Reliance Industries" }]),
  surfacePasses: 0,
  filters: undefined as undefined | (() => Record<string, string>),
}));

vi.mock("@solidjs/router", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, useNavigate: () => mocks.navigate };
});

vi.mock("../common/symbolDockContext", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    useSymbolDock: () => ({
      preview: vi.fn(),
      endPreview: vi.fn(),
      open: vi.fn(),
      close: vi.fn(),
      pinned: false,
      setOutlet: vi.fn(),
      symbol: () => null,
    }),
  };
});

vi.mock("./useMarketSnapshotSolid", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    useMarketSnapshotSolid: (
      _universe: unknown,
      options?: { filters?: () => Record<string, string> },
    ) => {
      // The primary hook carries the panel's filter getter; the overall
      // (all-equity) call does not. Keep the latest one for assertions.
      if (options?.filters) mocks.filters = options.filters;
      return {
        snapshot: () => null,
        rows: () => [],
        total: () => 0,
        updateMode: () => null,
        asOf: () => null,
        isLoading: () => false,
        error: () => null,
        refresh: vi.fn(),
        stale: () => false,
        ageSec: () => null,
        warming: () => false,
        snapshotVersion: () => null,
      };
    },
  };
});

vi.mock("./usePatternSummary", () => ({
  usePatternSummary: () => ({ summary: () => new Map(), loading: () => false }),
}));

vi.mock("./surfacedRows", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./surfacedRows")>();
  return {
    ...actual,
    surfacedRows: (...args: Parameters<typeof actual.surfacedRows>) => {
      mocks.surfacePasses += 1;
      return actual.surfacedRows(...args);
    },
  };
});

vi.mock("../../api/symbols", () => ({ searchSymbols: mocks.searchSymbols }));

vi.mock("../../api/userConfigs", () => ({
  getUserConfig: vi.fn(async () => null),
  putUserConfig: vi.fn(async (_s: string, c: unknown) => c),
  deleteUserConfig: vi.fn(async () => ({ scope: "", deleted: true })),
  UserConfigError: class UserConfigError extends Error {
    status = 0;
    code = "";
    payload = undefined;
  },
}));

vi.mock("../../utils/loadEcharts", () => ({ loadEcharts: vi.fn() }));

vi.mock("../window/panels/marketSnapshotHub", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    acquireMarketSnapshot: () => ({
      hook: { rows: () => [] },
      refs: 1,
      dispose: vi.fn(),
      streamHealthy: () => false,
      streamVersion: () => null,
    }),
    releaseMarketSnapshot: vi.fn(),
    marketSnapshotStreamState: () => undefined,
  };
});

const params = () => mocks.filters?.() ?? {};

const renderPanel = () =>
  render(() => (
    <UIProvider>
      <MarketScreenerPanel />
    </UIProvider>
  ));

const searchInput = () => screen.getByTestId("market-search");

describe("MarketScreenerPanel — debounce", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.filters = undefined;
    mocks.surfacePasses = 0;
    window.history.replaceState({}, "", "/");
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  test("a keystroke burst reaches the snapshot as one settled q", () => {
    vi.useFakeTimers();
    renderPanel();

    fireEvent.input(searchInput(), { target: { value: "r" } });
    fireEvent.input(searchInput(), { target: { value: "re" } });
    fireEvent.input(searchInput(), { target: { value: "rel" } });

    // Nothing travels inside the settle window.
    expect(params()).not.toHaveProperty("q");
    vi.advanceTimersByTime(249);
    expect(params()).not.toHaveProperty("q");
    vi.advanceTimersByTime(1);
    expect(params()).toEqual({ q: "rel" });
  });

  test("later input restarts the window and a superseded query never ships", () => {
    vi.useFakeTimers();
    renderPanel();
    const input = searchInput();

    fireEvent.input(input, { target: { value: "re" } });
    vi.advanceTimersByTime(200);
    fireEvent.input(input, { target: { value: "rel" } });
    // 300ms after "re" but only 100ms after "rel": the stale "re" must not ship.
    vi.advanceTimersByTime(100);
    expect(params()).not.toHaveProperty("q");
    vi.advanceTimersByTime(150);
    expect(params()).toEqual({ q: "rel" });

    fireEvent.input(input, { target: { value: "reli" } });
    vi.advanceTimersByTime(249);
    expect(params()).toEqual({ q: "rel" });
    vi.advanceTimersByTime(1);
    expect(params()).toEqual({ q: "reli" });
  });

  test("clearing the search drops q after the same window", () => {
    vi.useFakeTimers();
    renderPanel();
    const input = searchInput();
    fireEvent.input(input, { target: { value: "rel" } });
    vi.advanceTimersByTime(250);
    expect(params()).toEqual({ q: "rel" });

    fireEvent.input(input, { target: { value: "" } });
    expect(params()).toEqual({ q: "rel" });
    vi.advanceTimersByTime(250);
    expect(params()).not.toHaveProperty("q");
  });

  test("keystroke bursts run one filtered-rows pass; the input stays immediate", () => {
    vi.useFakeTimers();
    renderPanel();
    const input = searchInput() as HTMLInputElement;
    const before = mocks.surfacePasses;

    fireEvent.input(input, { target: { value: "r" } });
    fireEvent.input(input, { target: { value: "re" } });
    fireEvent.input(input, { target: { value: "rel" } });

    // The controlled input reflects every keystroke at once…
    expect(input.value).toBe("rel");
    // …while the O(n) predicate + sort behind it has not run yet.
    expect(mocks.surfacePasses).toBe(before);
    vi.advanceTimersByTime(249);
    expect(mocks.surfacePasses).toBe(before);
    vi.advanceTimersByTime(1);
    expect(mocks.surfacePasses).toBe(before + 1);
  });

  test("scroll/resize bursts measure the suggestion menu once per frame and stop after close", async () => {
    vi.useFakeTimers();
    let frameId = 0;
    const frames: Array<{ id: number; callback: FrameRequestCallback }> = [];
    const cancelled = new Set<number>();
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
      frameId += 1;
      frames.push({ id: frameId, callback });
      return frameId;
    });
    vi.stubGlobal("cancelAnimationFrame", (id: number) => cancelled.add(id));
    const drainFrames = () => {
      for (const frame of frames.splice(0)) {
        if (!cancelled.has(frame.id)) frame.callback(0);
      }
    };

    const view = renderPanel();
    fireEvent.input(searchInput(), { target: { value: "re" } });
    // Suggestions settle on the same 250ms debounce, then resolve.
    await vi.advanceTimersByTimeAsync(250);
    await Promise.resolve();
    expect(screen.getByTestId("market-search-suggestions")).toBeInTheDocument();
    // Frames queued by the mount are not this menu's.
    drainFrames();

    const input = searchInput();
    const rect = vi.fn(
      () =>
        ({
          top: 0,
          bottom: 28,
          left: 8,
          right: 188,
          width: 180,
          height: 28,
          x: 8,
          y: 0,
          toJSON: () => ({}),
        }) as DOMRect,
    );
    input.getBoundingClientRect = rect;

    for (let i = 0; i < 5; i += 1) window.dispatchEvent(new Event("scroll"));
    window.dispatchEvent(new Event("resize"));
    // Six events schedule work but never measure synchronously.
    expect(rect).not.toHaveBeenCalled();
    drainFrames();
    // …and coalesce into exactly one measurement.
    expect(rect).toHaveBeenCalledTimes(1);

    // A pending frame is cancelled by id on unmount, not merely left unrun.
    window.dispatchEvent(new Event("scroll"));
    expect(frames).toHaveLength(1);
    const pendingFrameId = frames[0]!.id;
    view.unmount();
    expect(cancelled.has(pendingFrameId)).toBe(true);
    drainFrames();
    expect(rect).toHaveBeenCalledTimes(1);
  });
});
