// @vitest-environment happy-dom
/**
 * IndexMembersDrawer search debounce: typing rebuilds the whole member grid, so
 * the filter term trails the keystrokes while the input stays instant; a
 * pending filter timer is cleared on unmount.
 */
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import { createSignal } from "solid-js";

vi.mock("@/ui", async () => {
  const { mockSolidUi } = await import("@/test-utils/solidUiMock");
  const { typeSize } = await import("@/ui/typography");
  return { ...mockSolidUi(), typeSize };
});

const fetchIndexMembers = vi.fn();
vi.mock("@/api/chartPatterns", () => ({
  fetchIndexMembers: (...args: unknown[]) => fetchIndexMembers(...args),
}));

import {
  INDEX_MEMBERS_FILTER_DEBOUNCE_MS,
  IndexMembersDrawer,
} from "./IndexMembersDrawer";

const MEMBERS = {
  index: "NIFTY",
  label: "NIFTY 50",
  count: 3,
  symbols: ["RELIANCE", "TCS", "INFY"],
};

async function renderLoaded() {
  const view = render(() => <IndexMembersDrawer open indexId="NIFTY" onClose={vi.fn()} />);
  await screen.findByTestId("index-member-row-RELIANCE");
  return view;
}

describe("IndexMembersDrawer search debounce", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    fetchIndexMembers.mockResolvedValue(MEMBERS);
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  test("rapid typing filters once, with the final term, after the window", async () => {
    await renderLoaded();
    vi.useFakeTimers();
    const search = screen.getByTestId("index-members-search");

    // "I" alone would keep RELIANCE and INFY; "IN" keeps only INFY.
    fireEvent.input(search, { target: { value: "I" } });
    fireEvent.input(search, { target: { value: "IN" } });

    // The input paints immediately; the grid has not been rebuilt yet.
    expect(search).toHaveValue("IN");
    expect(screen.getByTestId("index-member-row-RELIANCE")).toBeInTheDocument();

    vi.advanceTimersByTime(INDEX_MEMBERS_FILTER_DEBOUNCE_MS - 1);
    expect(screen.getByTestId("index-member-row-RELIANCE")).toBeInTheDocument();

    vi.advanceTimersByTime(1);
    expect(screen.getByTestId("index-member-row-INFY")).toBeInTheDocument();
    expect(screen.queryByTestId("index-member-row-RELIANCE")).not.toBeInTheDocument();
    expect(screen.queryByTestId("index-member-row-TCS")).not.toBeInTheDocument();
  });

  test("unmount clears the pending filter timer", async () => {
    const { unmount } = await renderLoaded();
    vi.useFakeTimers();
    fireEvent.input(screen.getByTestId("index-members-search"), { target: { value: "IN" } });
    expect(vi.getTimerCount()).toBeGreaterThan(0);

    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  test("reopening never filters the fresh members with the previous search term", async () => {
    function Harness() {
      const [open, setOpen] = createSignal(true);
      return (
        <>
          <button type="button" data-testid="reopen" onClick={() => setOpen(true)}>
            reopen
          </button>
          <IndexMembersDrawer
            open={open()}
            indexId="NIFTY"
            onClose={() => setOpen(false)}
          />
        </>
      );
    }

    vi.useFakeTimers();
    render(() => <Harness />);
    // Resolve the members request without advancing the debounce window.
    await vi.advanceTimersByTimeAsync(0);
    expect(screen.getByTestId("index-member-row-RELIANCE")).toBeInTheDocument();

    fireEvent.input(screen.getByTestId("index-members-search"), { target: { value: "TCS" } });
    vi.advanceTimersByTime(INDEX_MEMBERS_FILTER_DEBOUNCE_MS);
    expect(screen.queryByTestId("index-member-row-RELIANCE")).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId("index-members-close"));
    fireEvent.click(screen.getByTestId("reopen"));
    await vi.advanceTimersByTimeAsync(0);

    // The input is empty again, so the freshly loaded members must be
    // unfiltered immediately — not after the stale term's debounce settles.
    expect(screen.getByTestId("index-member-row-RELIANCE")).toBeInTheDocument();
    expect(screen.getByTestId("index-member-row-INFY")).toBeInTheDocument();
    expect(screen.getByTestId("index-members-search")).toHaveValue("");

    await vi.advanceTimersByTimeAsync(INDEX_MEMBERS_FILTER_DEBOUNCE_MS);
    expect(screen.getByTestId("index-member-row-RELIANCE")).toBeInTheDocument();
  });
});
