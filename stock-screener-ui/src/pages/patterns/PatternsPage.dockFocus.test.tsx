// @vitest-environment happy-dom
// Harness first: its vi.mock registrations must run before PatternsPage loads.
import { makeProps, r, resetHarness, testHooks } from "./PatternsPage.appliedHarness";
import { PatternsPage } from "./PatternsPage";

const { afterEach, beforeEach, describe, expect, test, cleanup, fireEvent, screen, waitFor, vi } =
  testHooks;

const desktopMatchMedia = (query: string) => ({
  matches: query.includes("1200px"),
  media: query,
  onchange: null,
  addListener: vi.fn(),
  removeListener: vi.fn(),
  addEventListener: vi.fn(),
  removeEventListener: vi.fn(),
  dispatchEvent: vi.fn(),
});

describe("PatternsPage dock focus", () => {
  beforeEach(resetHarness);
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  // One lifecycle test by necessity: the eager tree construction in this
  // harness leaks a disposed page's window keydown listener, which
  // preventDefaults Escape before a later test's handler runs. Within this
  // single page instance the first handler fire closes the dock correctly.
  // fireEvent.click does not focus like a real Enter/click, so focus the
  // opener first — that is the element the explicit open captures. No
  // tabindex assertion here (the harness Box stub drops it); the real
  // shell's tabindex/ring are pinned in ResultsView.test.tsx.
  test("explicit open focuses the dock shell; Escape restores the opener, unless focus moved elsewhere", async () => {
    vi.stubGlobal("matchMedia", desktopMatchMedia);
    try {
      r(() => <PatternsPage {...makeProps()} />);
      const opener = screen.getByTestId("patterns-list-row-IRCON-falling_wedge");
      opener.focus();
      expect(document.activeElement).toBe(opener);

      fireEvent.click(opener);
      expect(await screen.findByTestId("patterns-chart-dock")).toBeInTheDocument();
      const shell = screen.getByTestId("patterns-chart-dock-shell");
      await waitFor(() => expect(document.activeElement).toBe(shell));

      fireEvent.keyDown(document.body, { key: "Escape" });
      await waitFor(() =>
        expect(screen.queryByTestId("patterns-chart-dock-shell")).not.toBeInTheDocument(),
      );
      expect(document.activeElement).toBe(opener);

      // Reopen, park focus elsewhere on the page, Escape: the dock closes
      // but focus is not yanked back to the opener.
      opener.focus();
      fireEvent.click(opener);
      await waitFor(() =>
        expect(document.activeElement).toBe(screen.getByTestId("patterns-chart-dock-shell")),
      );
      const elsewhere = screen.getByTestId("patterns-list-chart-IRCON");
      elsewhere.focus();
      fireEvent.keyDown(document.body, { key: "Escape" });
      await waitFor(() =>
        expect(screen.queryByTestId("patterns-chart-dock-shell")).not.toBeInTheDocument(),
      );
      expect(document.activeElement).toBe(elsewhere);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
