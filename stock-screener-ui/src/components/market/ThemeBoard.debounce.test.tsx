// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, screen } from "@solidjs/testing-library";
import { afterEach, describe, expect, test, vi } from "vitest";
import { renderWithProviders } from "@/test-utils/renderWithProviders";
import { ThemeBoard } from "./ThemeBoard";

vi.stubGlobal("matchMedia", (query: string) => ({
  matches: query.includes("min-width: 900px"),
  media: query,
  onchange: null,
  addListener: () => {},
  removeListener: () => {},
  addEventListener: () => {},
  removeEventListener: () => {},
  dispatchEvent: () => false,
}) as unknown as MediaQueryList);

vi.mock("@/api/sector", () => ({
  fetchSectorGroups: () =>
    Promise.resolve({
      classify: "theme",
      period: "1D",
      market: "india",
      last_updated: "2026-11-28T00:00:00Z",
      groups: [
        {
          name: "Alpha",
          change: 1.5,
          stock_count: 3,
          advances: 2,
          declines: 1,
          slug: "alpha",
          near_high_pct: 40,
          near_low_pct: 10,
          median_pos_52w: 25,
        },
      ],
    }),
}));

vi.mock("@/api/rotation", () => ({
  fetchThemeDetail: () => Promise.resolve(null),
}));

const nextFrame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

const renderBoard = () =>
  renderWithProviders(() => <ThemeBoard rows={[]} overallRows={[]} />);

afterEach(cleanup);

describe("ThemeBoard — rAF-coalesced board measurement", () => {
  test("a resize burst measures the board once in the next frame", async () => {
    renderBoard();
    const board = await screen.findByTestId("theme-board");
    let reads = 0;
    Object.defineProperty(board, "scrollHeight", {
      configurable: true,
      get() {
        reads += 1;
        return 1000;
      },
    });
    Object.defineProperty(board, "clientHeight", {
      configurable: true,
      get() {
        reads += 1;
        return 200;
      },
    });
    for (let i = 0; i < 6; i += 1) window.dispatchEvent(new Event("resize"));
    expect(reads).toBe(0);
    await nextFrame();
    expect(reads).toBe(2);
    await nextFrame();
    expect(reads).toBe(2);
  });

  test("a scroll burst updates the bottom cue and overflow once in the next frame", async () => {
    renderBoard();
    const board = await screen.findByTestId("theme-board");
    let scrollTop = 0;
    let reads = 0;
    Object.defineProperty(board, "scrollHeight", {
      configurable: true,
      get() {
        reads += 1;
        return 1000;
      },
    });
    Object.defineProperty(board, "clientHeight", {
      configurable: true,
      get() {
        reads += 1;
        return 200;
      },
    });
    Object.defineProperty(board, "scrollTop", {
      configurable: true,
      get() {
        reads += 1;
        return scrollTop;
      },
    });

    fireEvent.scroll(board);
    fireEvent.scroll(board);
    fireEvent.scroll(board);
    expect(reads).toBe(0);
    await nextFrame();
    // One flush: bottom check (scrollTop + clientHeight + scrollHeight) plus
    // the overflow measure (scrollHeight + clientHeight) for the whole burst.
    expect(reads).toBe(5);
    expect(screen.getByTestId("theme-board-scroll-cue")).toBeInTheDocument();

    scrollTop = 800;
    fireEvent.scroll(board);
    await nextFrame();
    expect(screen.queryByTestId("theme-board-scroll-cue")).not.toBeInTheDocument();
  });

  test("unmount removes the resize listener and cancels the queued frame", async () => {
    const { unmount } = renderBoard();
    const board = await screen.findByTestId("theme-board");
    let reads = 0;
    Object.defineProperty(board, "scrollHeight", {
      configurable: true,
      get() {
        reads += 1;
        return 1000;
      },
    });
    Object.defineProperty(board, "clientHeight", {
      configurable: true,
      get() {
        reads += 1;
        return 200;
      },
    });
    window.dispatchEvent(new Event("resize"));
    unmount();
    await nextFrame();
    expect(reads).toBe(0);
    window.dispatchEvent(new Event("resize"));
    await nextFrame();
    expect(reads).toBe(0);
  });
});
