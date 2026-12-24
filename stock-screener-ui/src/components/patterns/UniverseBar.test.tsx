// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@solidjs/testing-library";
import userEvent from "@testing-library/user-event";
import type { JobDTO, Universe } from "@/types/chartPatterns";
vi.mock("@/state/chartPatterns", () => ({
  LIVE_UNIVERSE: "live",
  fetchLiveStatus: vi.fn(),
  isLiveBellEnabled: vi.fn(() => false),
  setLiveBellEnabled: vi.fn(),
}));

import { fetchLiveStatus, setLiveBellEnabled } from "@/state/chartPatterns";
import { UniverseBar, formatLiveStatusText, type UniverseBarProps } from "./UniverseBar";

const mockedFetchLiveStatus = vi.mocked(fetchLiveStatus);

vi.mock("@/ui", async () => {
  const { mockSolidUi } = await import("@/test-utils/solidUiMock");
  const { typeSize } = await import("@/ui/typography");
  return { ...mockSolidUi(), typeSize };
});

const UNIVERSES: Universe[] = [
  { id: "universe", label: "Universe scan", count: 9700 },
  { id: "nifty50", label: "Nifty 50", count: 50 },
  { id: "nifty500", label: "Nifty 500", count: 500 },
];

function makeProps(overrides: Partial<UniverseBarProps> = {}): UniverseBarProps {
  return {
    universes: UNIVERSES,
    universe: "nifty50",
    setUniverse: vi.fn(),
    scan: vi.fn(),
    scanning: false,
    job: null,
    queuePosition: null,
    error: null,
    ...overrides,
  };
}

describe("UniverseBar", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockedFetchLiveStatus.mockResolvedValue(null);
  });
  afterEach(() => cleanup());

  test("renders a pill per universe", () => {
    render(() => <UniverseBar {...makeProps()} />);
    expect(screen.getByTestId("patterns-universe-bar")).toBeInTheDocument();
    expect(screen.getByTestId("patterns-universe-universe")).toBeInTheDocument();
    expect(screen.getByTestId("patterns-universe-nifty50")).toBeInTheDocument();
    expect(screen.getByTestId("patterns-universe-nifty500")).toBeInTheDocument();
  });

  test("keyboard: Tab moves across universe pills and Enter selects the focused universe", async () => {
    const user = userEvent.setup();
    const setUniverse = vi.fn();
    render(() => <UniverseBar {...makeProps({ setUniverse })} />);
    const first = screen.getByTestId("patterns-universe-universe");
    first.focus();
    await user.keyboard("{Enter}");
    expect(setUniverse).toHaveBeenLastCalledWith("universe");

    first.focus();
    await user.tab();
    expect(screen.getByTestId("patterns-universe-nifty50")).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(setUniverse).toHaveBeenLastCalledWith("nifty50");
  });

  test("count badge is omitted when the label already ends with the count", () => {
    render(() => (
      <UniverseBar {...makeProps({ universes: [{ id: "nifty50", label: "NIFTY 50", count: 50 }] })} />
    ));
    // Label only — no repeated "50" badge span.
    expect(screen.getByTestId("patterns-universe-nifty50").textContent).toBe("NIFTY 50");
  });

  test("count badge shows when the trailing label number differs from the count", () => {
    render(() => (
      <UniverseBar {...makeProps({ universes: [{ id: "nifty500", label: "NIFTY 500", count: 501 }] })} />
    ));
    expect(screen.getByTestId("patterns-universe-nifty500").textContent).toBe("NIFTY 500501");
  });

  test("count badge shows (formatted) for a non-numeric label", () => {
    render(() => (
      <UniverseBar
        {...makeProps({
          universes: [{ id: "all_equity_tradeable", label: "All NSE Tradeable Equity", count: 3637 }],
        })}
      />
    ));
    expect(screen.getByTestId("patterns-universe-all_equity_tradeable").textContent).toBe(
      "All NSE Tradeable Equity3,637",
    );
  });

  test("active universe count uses the badge primary ink without opacity dimming", () => {
    // Axe flagged the active count span (.opacity-90) below AA on the pill's
    // primary wash; the undimmed badge primary ink clears AA on the wash in
    // both themes (and matches the Custom pill count below it). Retargeted off
    // the default Nifty 50/50 pill: its badge is suppressed because the label
    // already ends with the count (see badge tests above), so use counts that render.
    render(() => (
      <UniverseBar
        {...makeProps({
          universes: [
            { id: "nifty50", label: "Nifty 50", count: 51 },
            { id: "universe", label: "Universe scan", count: 9700 },
          ],
        })}
      />
    ));
    const active = screen.getByTestId("patterns-universe-nifty50");
    const count = within(active).getByText("51");
    expect(count.className).toContain("text-[var(--ui-badge-primary-text)]");
    expect(count.className).not.toContain("opacity-90");
    const inactiveCount = within(screen.getByTestId("patterns-universe-universe")).getByText("9,700");
    expect(inactiveCount.className).toContain("text-fin-text-muted");
    expect(inactiveCount.className).not.toContain("opacity-90");
  });

  test("selecting a universe pill calls setUniverse", async () => {
    const props = makeProps();
    render(() => <UniverseBar {...props} />);
    fireEvent.click(screen.getByTestId("patterns-universe-nifty500"));
    expect(props.setUniverse).toHaveBeenCalledWith("nifty500");
  });

  test("scan again triggers scan and disables while scanning", async () => {
    const props = makeProps({ scanning: true });
    render(() => <UniverseBar {...props} />);
    const button = screen.getByTestId("patterns-scan-again");
    expect(button).toBeDisabled();
  });

  test("scanDisabled prop disables the scan action with aria-disabled and makes clicks inert", async () => {
    const props = makeProps({ scanDisabled: true });
    render(() => <UniverseBar {...props} />);
    const button = screen.getByTestId("patterns-scan-again");
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(button);
    expect(props.scan).not.toHaveBeenCalled();
  });

  test("shows the error status line", () => {
    render(() => <UniverseBar {...makeProps({ error: "Queue is full" })} />);
    expect(screen.getByTestId("patterns-status-line")).toHaveTextContent("Queue is full");
  });

  test("renders the custom pill and selects the custom scope", async () => {
    const props = makeProps({ customUniverse: "custom" });
    render(() => <UniverseBar {...props} />);
    fireEvent.click(screen.getByTestId("patterns-universe-custom"));
    expect(props.setUniverse).toHaveBeenCalledWith("custom");
  });

  test("labels the scan action with the custom symbol count", () => {
    render(() =>       <UniverseBar
        {...makeProps({ universe: "custom", customUniverse: "custom", customSymbolCount: 3 })}
      />);
    expect(screen.getByTestId("patterns-scan-again")).toHaveTextContent("Scan 3 symbols");
  });

  test("disables the scan action for an empty custom scope", () => {
    render(() =>       <UniverseBar
        {...makeProps({ universe: "custom", customUniverse: "custom", customSymbolCount: 0 })}
      />);
    expect(screen.getByTestId("patterns-scan-again")).toBeDisabled();
  });

  test("labels the scan action Scan again for a universe scope", () => {
    render(() => <UniverseBar {...makeProps({ universe: "nifty50" })} />);
    expect(screen.getByTestId("patterns-scan-again")).toHaveTextContent("Scan again");
    expect(screen.getByTestId("patterns-scan-again")).toBeEnabled();
    expect(screen.getByTestId("patterns-scan-again")).not.toHaveAttribute("aria-disabled");
  });

  test("uses the singular symbol label for a one-symbol custom set", () => {
    render(() =>       <UniverseBar
        {...makeProps({ universe: "custom", customUniverse: "custom", customSymbolCount: 1 })}
      />);
    expect(screen.getByTestId("patterns-scan-again")).toHaveTextContent("Scan 1 symbol");
    expect(screen.getByTestId("patterns-scan-again")).not.toHaveTextContent("symbols");
  });

  test("clicking scan calls the scan handler", async () => {
    const props = makeProps();
    render(() => <UniverseBar {...props} />);
    fireEvent.click(screen.getByTestId("patterns-scan-again"));
    expect(props.scan).toHaveBeenCalledTimes(1);
  });

  test("renders no status line when there is no error", () => {
    render(() => <UniverseBar {...makeProps({ error: null })} />);
    expect(screen.queryByTestId("patterns-status-line")).not.toBeInTheDocument();
  });

  test("shows the inline status only while a scan is live", () => {
    const running: JobDTO = {
      job_id: "cpj_1",
      universe: "nifty500",
      timeframe: "1D",
      status: "running",
      total: 500,
      done: 120,
      failed: 0,
      skipped: 0,
      queue_position: null,
      started_at: "2026-10-03T09:00:00",
      finished_at: null,
      data_through: null,
      error: null,
    };
    render(() => <UniverseBar {...makeProps({ job: running, scanning: true })} />);
    expect(screen.getByTestId("patterns-job-status-wrap")).toHaveAttribute("data-visible", "true");
  });

  test("hides the inline status once the scan is complete (stat strip owns it)", () => {
    const completed: JobDTO = {
      job_id: "cpj_2",
      universe: "nifty500",
      timeframe: "1D",
      status: "completed",
      total: 500,
      done: 500,
      failed: 0,
      skipped: 0,
      queue_position: null,
      started_at: "2026-10-03T09:00:00",
      finished_at: "2026-10-03T09:02:00",
      data_through: "2026-09-30",
      error: null,
    };
    render(() => <UniverseBar {...makeProps({ job: completed })} />);
    expect(screen.getByTestId("patterns-job-status-wrap")).toHaveAttribute("data-visible", "false");
  });

  test("the caller's tools are a sibling of the scope band, not a nested column", () => {
    render(() =>
      <UniverseBar {...makeProps({ actions: <div data-testid="probe-actions" /> })} />,
    );
    const bar = screen.getByTestId("patterns-universe-bar");
    const probe = screen.getByTestId("probe-actions");
    expect(bar).not.toContainElement(probe);
    expect(probe.parentElement).toBe(bar.parentElement);
  });

  test("the scan action shares the scope band with the pills", () => {
    render(() => <UniverseBar {...makeProps()} />);
    const bar = screen.getByTestId("patterns-universe-bar");
    expect(within(bar).getByTestId("patterns-universe-nifty50")).toBeInTheDocument();
    expect(within(bar).getByTestId("patterns-scan-again")).toBeInTheDocument();
  });

  test("scope pills carry the 24px touch floor below the narrow breakpoint only", () => {
    render(() => <UniverseBar {...makeProps()} />);
    // Bare pills are ~19px tall (py-[3px] + micro type); the floor is
    // variant-scoped so the desktop band keeps its dense height.
    for (const id of ["patterns-universe-nifty50", "patterns-universe-custom"]) {
      expect(screen.getByTestId(id).className).toContain("max-[899px]:min-h-6");
    }
    expect(screen.getByTestId("patterns-universe-nifty50").className).not.toMatch(/(^|\s)min-h-6(\s|$)/);
  });

  test("paste dialog is named by its title and the textarea has an accessible name", async () => {
    render(() => <UniverseBar {...makeProps({ onPasteSymbols: vi.fn() })} />);
    fireEvent.click(screen.getByTestId("patterns-paste-symbols"));

    const dialog = await screen.findByTestId("patterns-paste-modal");
    const title = within(dialog).getByText("Paste symbols");
    expect(dialog).toHaveAttribute("aria-labelledby", title.id);
    expect(dialog).not.toHaveAttribute("aria-label");
    expect(screen.getByTestId("patterns-paste-symbols-input")).toHaveAccessibleName(
      "Paste symbols",
    );
  });

  test("Escape closes the paste dialog", async () => {
    render(() => <UniverseBar {...makeProps({ onPasteSymbols: vi.fn() })} />);
    fireEvent.click(screen.getByTestId("patterns-paste-symbols"));
    expect(await screen.findByTestId("patterns-paste-modal")).toBeInTheDocument();

    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByTestId("patterns-paste-modal")).not.toBeInTheDocument();
  });

  test("Tab wraps inside the paste dialog", async () => {
    render(() => <UniverseBar {...makeProps({ onPasteSymbols: vi.fn() })} />);
    fireEvent.click(screen.getByTestId("patterns-paste-symbols"));
    const textarea = await screen.findByTestId("patterns-paste-symbols-input");
    fireEvent.input(textarea, { target: { value: "TCS, INFY" } });

    const apply = screen.getByTestId("patterns-paste-symbols-apply") as HTMLButtonElement;
    expect(apply).toBeEnabled();
    apply.focus();
    fireEvent.keyDown(apply, { key: "Tab" });
    expect(screen.getByLabelText("Close")).toHaveFocus();

    fireEvent.keyDown(document.activeElement as HTMLElement, { key: "Tab", shiftKey: true });
    expect(apply).toHaveFocus();
  });

  test("selecting the live pill calls setUniverse with live", async () => {
    const props = makeProps({
      universes: [...UNIVERSES, { id: "live", label: "Live Intraday", count: 2214 }],
    });
    render(() => <UniverseBar {...props} />);
    fireEvent.click(screen.getByTestId("patterns-universe-live"));
    expect(props.setUniverse).toHaveBeenCalledWith("live");
  });

  test("live scope disables the scan action, hides scan actions and shows the auto-update note", () => {
    render(() => (
      <UniverseBar
        {...makeProps({
          universes: [...UNIVERSES, { id: "live", label: "Live Intraday", count: 2214 }],
          universe: "live",
          scanActions: <div data-testid="probe-scan-actions" />,
        })}
      />
    ));
    expect(screen.getByTestId("patterns-universe-live")).toHaveTextContent("Live Intraday");
    expect(screen.getByTestId("patterns-scan-again")).toBeDisabled();
    // Live-disabled reads inactive: muted surface tokens, no orange fill.
    expect(screen.getByTestId("patterns-scan-again").className).toContain("bg-fin-surface-alt");
    expect(screen.getByTestId("patterns-scan-again").className).not.toContain("bg-fin-primary");
    expect(screen.getByTestId("patterns-live-note")).toHaveTextContent(
      "Live — updates automatically during market hours",
    );
    // A11y linkage: the note carries the id the disabled scan button points at.
    expect(screen.getByTestId("patterns-live-note")).toHaveAttribute("id", "patterns-live-note-text");
    expect(screen.getByTestId("patterns-scan-again")).toHaveAttribute(
      "aria-describedby",
      "patterns-live-note-text",
    );
    expect(screen.queryByTestId("probe-scan-actions")).not.toBeInTheDocument();
  });

  test("a custom liveUniverse id still gates the scan action and note linkage", () => {
    render(() => (
      <UniverseBar
        {...makeProps({
          universes: [{ id: "live2", label: "Live Two", count: 10 }],
          universe: "live2",
          liveUniverse: "live2",
        })}
      />
    ));
    expect(screen.getByTestId("patterns-scan-again")).toBeDisabled();
    expect(screen.getByTestId("patterns-scan-again")).toHaveAttribute(
      "aria-describedby",
      "patterns-live-note-text",
    );
    expect(screen.getByTestId("patterns-live-note")).toHaveAttribute("id", "patterns-live-note-text");
  });

  test("non-live scope shows scan actions, enables scan and renders no live note", () => {
    render(() => (
      <UniverseBar
        {...makeProps({ scanActions: <div data-testid="probe-scan-actions" /> })}
      />
    ));
    expect(screen.getByTestId("probe-scan-actions")).toBeInTheDocument();
    expect(screen.queryByTestId("patterns-live-note")).not.toBeInTheDocument();
    expect(screen.getByTestId("patterns-scan-again")).toBeEnabled();
    expect(screen.getByTestId("patterns-scan-again").className).toContain("bg-fin-primary");
    expect(screen.getByTestId("patterns-scan-again").className).not.toContain("bg-fin-surface-alt");
    expect(screen.getByTestId("patterns-scan-again")).not.toHaveAttribute("aria-describedby");
  });

  test("closing the paste dialog returns focus to its trigger", async () => {
    render(() => <UniverseBar {...makeProps({ onPasteSymbols: vi.fn() })} />);
    const trigger = screen.getByTestId("patterns-paste-symbols");
    trigger.focus();
    fireEvent.click(trigger);
    expect(await screen.findByTestId("patterns-paste-modal")).toBeInTheDocument();

    fireEvent.keyDown(document, { key: "Escape" });
    await Promise.resolve();
    expect(screen.queryByTestId("patterns-paste-modal")).not.toBeInTheDocument();
    expect(document.activeElement).toBe(trigger);
  });

  describe("live loop health badge", () => {
    const liveProps = () =>
      makeProps({
        universes: [...UNIVERSES, { id: "live", label: "Live Intraday", count: 0 }],
        universe: "live",
      });

    test("formatLiveStatusText renders poll age, seeded counts and detections/min", () => {
      const now = Date.parse("2026-12-15T10:00:12Z");
      expect(
        formatLiveStatusText(
          {
            last_poll_at: "2026-12-15T10:00:00Z",
            seeded_symbols: 2140,
            total_symbols: 3637,
            detections_per_min: 42,
          },
          now,
        ),
      ).toBe("Live loop: poll 12s ago · seeding 2,140/3,637 · 42 det/min");
      // Complete seeding omits the seeding segment.
      expect(
        formatLiveStatusText(
          { last_poll_at: "2026-12-15T10:00:00Z", seeded_symbols: 3637, total_symbols: 3637 },
          now,
        ),
      ).toBe("Live loop: poll 12s ago · seeded 3,637/3,637");
      // Stale (>120s) reads stopped, still carrying seeding progress.
      expect(
        formatLiveStatusText({ last_poll_at: "2026-12-15T09:55:12Z" }, now),
      ).toBe("Live loop stopped · last poll 5 min ago");
      expect(
        formatLiveStatusText(
          { last_poll_at: "2026-12-15T09:50:12Z", seeded_symbols: 100, total_symbols: 200 },
          now,
        ),
      ).toBe("Live loop stopped · last poll 10 min ago · seeded 100/200");
      expect(formatLiveStatusText({ last_poll_at: null }, now)).toBe("Live loop starting…");
      expect(formatLiveStatusText({ last_poll_at: "not-a-date" }, now)).toBe(
        "Live loop starting…",
      );
      expect(formatLiveStatusText(null, now)).toBe("");
    });

    test("renders the health badge in live scope from the status fetch", async () => {
      mockedFetchLiveStatus.mockResolvedValue({
        last_poll_at: new Date(Date.now() - 12_000).toISOString(),
        seeded_symbols: 2140,
        total_symbols: 3637,
        detections_per_min: 42,
      });
      render(() => <UniverseBar {...liveProps()} />);
      const badge = await screen.findByTestId("patterns-live-status");
      expect(badge).toHaveTextContent("seeding 2,140/3,637");
      expect(badge).toHaveTextContent("42 det/min");
      expect(badge.textContent).toMatch(/poll \d+s ago/);
    });

    test("hides the badge when the status fetch fails or returns null", async () => {
      mockedFetchLiveStatus.mockRejectedValueOnce(new Error("down"));
      render(() => <UniverseBar {...liveProps()} />);
      expect(await screen.findByTestId("patterns-live-note")).toBeInTheDocument();
      await Promise.resolve();
      await Promise.resolve();
      expect(screen.queryByTestId("patterns-live-status")).not.toBeInTheDocument();

      cleanup();
      mockedFetchLiveStatus.mockResolvedValue(null);
      render(() => <UniverseBar {...liveProps()} />);
      await Promise.resolve();
      await Promise.resolve();
      expect(screen.queryByTestId("patterns-live-status")).not.toBeInTheDocument();
    });

    test("polls every 60s while live and stops on unmount", async () => {
      vi.useFakeTimers();
      try {
        mockedFetchLiveStatus.mockResolvedValue({ last_poll_at: null });
        const { unmount } = render(() => <UniverseBar {...liveProps()} />);
        await vi.advanceTimersByTimeAsync(0);
        expect(mockedFetchLiveStatus).toHaveBeenCalledTimes(1);

        await vi.advanceTimersByTimeAsync(60_000);
        expect(mockedFetchLiveStatus).toHaveBeenCalledTimes(2);

        unmount();
        await vi.advanceTimersByTimeAsync(120_000);
        expect(mockedFetchLiveStatus).toHaveBeenCalledTimes(2);
      } finally {
        vi.useRealTimers();
      }
    });

    test("stale badge uses the warning tone", async () => {
      mockedFetchLiveStatus.mockResolvedValue({
        last_poll_at: new Date(Date.now() - 600_000).toISOString(),
      });
      render(() => <UniverseBar {...liveProps()} />);
      const badge = await screen.findByTestId("patterns-live-status");
      expect(badge).toHaveTextContent("Live loop stopped · last poll");
      expect(badge.className).toContain("text-fin-warning");
    });

    test("bell toggle flips pressed state and calls setLiveBellEnabled", async () => {
      const setBell = vi.mocked(setLiveBellEnabled);
      render(() => <UniverseBar {...liveProps()} />);
      const bell = screen.getByTestId("patterns-live-bell");
      expect(bell).toHaveAttribute("aria-pressed", "false");

      fireEvent.click(bell);
      expect(setBell).toHaveBeenCalledWith(true);
      expect(screen.getByTestId("patterns-live-bell")).toHaveAttribute("aria-pressed", "true");

      fireEvent.click(screen.getByTestId("patterns-live-bell"));
      expect(setBell).toHaveBeenCalledWith(false);
      expect(screen.getByTestId("patterns-live-bell")).toHaveAttribute("aria-pressed", "false");
    });

    test("pill group scrolls horizontally instead of wrapping", () => {
      render(() => <UniverseBar {...liveProps()} />);
      const group = screen.getByRole("group", { name: "Scan scope" });
      expect(group.className).toContain("overflow-x-auto");
      expect(group.className).toContain("flex-nowrap");
      expect(group.className).not.toContain("flex-wrap");
      expect(screen.getByTestId("patterns-universe-live").className).toContain("shrink-0");
    });
  });

  test("overflowing pill group gets a chevron that pages the strip", () => {
    render(() => <UniverseBar {...makeProps()} />);
    const group = screen.getByRole("group", { name: "Scan scope" }) as HTMLElement;
    // happy-dom has no layout: seed the overflow read the way the browser would.
    Object.defineProperty(group, "scrollWidth", { configurable: true, value: 400 });
    Object.defineProperty(group, "clientWidth", { configurable: true, value: 100 });
    group.scrollLeft = 0;
    fireEvent.scroll(group);

    const chevron = screen.getByTestId("patterns-universe-scroll");
    expect(chevron).toHaveAttribute("aria-label", "Scroll universes right");
    fireEvent.click(chevron);
    expect(group.scrollLeft).toBe(120);
    expect(chevron).toHaveAttribute("aria-label", "Scroll universes right");

    // Third page reaches the end: the same control now points back.
    fireEvent.click(chevron);
    fireEvent.scroll(group);
    fireEvent.click(chevron);
    fireEvent.scroll(group);
    expect(group.scrollLeft).toBe(360);
    expect(chevron).toHaveAttribute("aria-label", "Scroll universes left");
    fireEvent.click(chevron);
    expect(group.scrollLeft).toBe(240);
  });
});
