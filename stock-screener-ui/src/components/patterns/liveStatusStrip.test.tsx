// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { cleanup, screen, waitFor } from "@solidjs/testing-library";
import type { PatternSummary, Universe } from "@/types/chartPatterns";
import type { LiveLoopStatus } from "@/state/chartPatterns";
import { renderWithProviders } from "@/test-utils/renderWithProviders";

vi.mock("@/state/chartPatterns", () => ({
  LIVE_UNIVERSE: "live",
  fetchLiveStatus: vi.fn(),
  isLiveBellEnabled: vi.fn(() => false),
  setLiveBellEnabled: vi.fn(),
  isLiveUniverse: (value: string | null | undefined) => {
    const v = value?.trim().toLowerCase();
    return v === "live" || v === "live intraday";
  },
}));

import { fetchLiveStatus } from "@/state/chartPatterns";
import { UniverseBar } from "./UniverseBar";
import { ScanStats } from "./ScanStats";

const mockedFetchLiveStatus = vi.mocked(fetchLiveStatus);

const UNIVERSES: Universe[] = [{ id: "live", label: "Live Intraday", count: 2214 }];
const SUMMARY: PatternSummary = {
  scanned: 500,
  patterns: 12,
  in_view: 8,
  confirmed: 5,
  bullish: 7,
  bearish: 3,
  data_through: "2026-09-30",
};

// 06:00:00Z = 11:30 IST.
const NOW = Date.parse("2026-12-24T06:00:00Z");
const ago = (seconds: number) => new Date(NOW - seconds * 1000).toISOString();

async function renderStrip(status: LiveLoopStatus) {
  mockedFetchLiveStatus.mockResolvedValue(status);
  renderWithProviders(() => (
    <>
      <UniverseBar
        universes={UNIVERSES}
        universe="live"
        setUniverse={vi.fn()}
        scan={vi.fn()}
        scanning={false}
        job={null}
        queuePosition={null}
        error={null}
      />
      <ScanStats summary={SUMMARY} universe={() => "live"} />
    </>
  ));
  const badge = await screen.findByTestId("patterns-live-status");
  await waitFor(() =>
    expect(screen.getByTestId("patterns-stat-scanned")).toHaveTextContent("Seeded"),
  );
  return {
    badge,
    seededCell: screen.getByTestId("patterns-stat-scanned"),
    dot: screen.getByTestId("patterns-live-status-dot"),
  };
}

describe("patterns live status strip", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  test("healthy: poll age, complete seeded coverage, detections/min, green dot and detail", async () => {
    const { badge, dot, seededCell } = await renderStrip({
      enabled: true,
      last_poll_at: ago(12),
      last_success_at: ago(10),
      ws_last_tick_at: ago(3),
      seeded_symbols: 3637,
      total_symbols: 3637,
      detections_per_min: 42,
      stall_count: 0,
      seed_pause_reason: null,
    });
    expect(badge.textContent).toBe(
      "Live loop: poll 12s ago · seeded 3,637/3,637 · 42 det/min",
    );
    expect(badge).toHaveAttribute("data-live-state", "healthy");
    expect(dot.className).toContain("bg-fin-positive");
    expect(badge.getAttribute("title")).toContain("last success 10s ago");
    expect(badge.getAttribute("title")).toContain("last WS tick 3s ago");
    expect(seededCell).toHaveTextContent("3,637 / 3,637");
  });

  test("paused (budget): human reason + IST time + seeded progress, warning dot and queue detail", async () => {
    const { badge, dot, seededCell } = await renderStrip({
      enabled: true,
      seed_pause_reason: "api_budget_reserve",
      seed_last_pass_at: ago(45),
      last_poll_at: ago(20),
      last_success_at: ago(20),
      seeded_symbols: 120,
      total_symbols: 501,
      seed_queue_depth: 381,
      detections_per_min: 0,
      stall_count: 0,
    });
    expect(badge.textContent).toBe(
      "Live loop paused · API budget reserve reached · 11:29 IST · seeded 120/501",
    );
    expect(badge).toHaveAttribute("data-live-state", "paused");
    expect(badge.className).toContain("text-fin-warning");
    expect(dot.className).toContain("bg-fin-warning");
    expect(dot.className).not.toContain("bg-fin-positive");
    expect(badge.textContent).not.toContain("det/min");
    expect(badge.getAttribute("title")).toContain("381 queued");
    expect(seededCell).toHaveTextContent("120 / 501");
  });

  test("paused before any status counts: reason still shows, no starting copy, no fake 0 / 0", async () => {
    const { badge, dot, seededCell } = await renderStrip({
      enabled: true,
      seed_pause_reason: "api_budget_exhausted",
      seed_last_pass_at: ago(30),
      seeded_symbols: 0,
      total_symbols: 0,
      seed_queue_depth: 0,
      detections_per_min: 0,
      last_poll_at: null,
    });
    expect(badge.textContent).toBe("Live loop paused · API budget exhausted · 11:29 IST");
    expect(badge.textContent).not.toContain("starting");
    expect(badge.textContent).not.toContain("0/0");
    expect(dot.className).not.toContain("bg-fin-positive");
    expect(badge.getAttribute("title")).toContain("seed progress not reported yet");
    expect(seededCell).toHaveTextContent("—");
    expect(seededCell).not.toHaveTextContent("0 / 0");
  });

  test("disabled: off line with muted dot and no fake zeros", async () => {
    const { badge, dot, seededCell } = await renderStrip({
      enabled: false,
      last_poll_at: null,
      seeded_symbols: 0,
      total_symbols: 0,
      detections_per_min: 0,
      stall_count: 0,
    });
    expect(badge.textContent).toBe("Live loop off");
    expect(badge).toHaveAttribute("data-live-state", "disabled");
    expect(dot.className).toContain("bg-fin-text-muted");
    expect(dot.className).not.toContain("bg-fin-positive");
    expect(badge.getAttribute("title")).toContain("PATTERN_LIVE_ENABLED=0");
    expect(seededCell).toHaveTextContent("—");
    expect(seededCell).not.toHaveTextContent("0 / 0");
  });

  test("stalled: stall_count > 0 shows a stalled indicator and last-success age", async () => {
    const { badge, dot, seededCell } = await renderStrip({
      enabled: true,
      last_poll_at: ago(12),
      last_success_at: ago(360),
      seeded_symbols: 3000,
      total_symbols: 3637,
      detections_per_min: 5,
      stall_count: 2,
    });
    expect(badge.textContent).toBe(
      "Live loop stalled · 2 stalls · last success 6 min ago · seeded 3,000/3,637",
    );
    expect(badge).toHaveAttribute("data-live-state", "stalled");
    expect(dot.className).toContain("bg-fin-warning");
    expect(dot.className).not.toContain("bg-fin-positive");
    expect(badge.getAttribute("title")).toContain("2 stalls");
    expect(seededCell).toHaveTextContent("3,000 / 3,637");
  });

  test("stale last_success_at: never green/healthy while poll timestamp is fresh", async () => {
    const { badge, dot, seededCell } = await renderStrip({
      enabled: true,
      last_poll_at: ago(10),
      last_success_at: ago(600),
      seeded_symbols: 3637,
      total_symbols: 3637,
      detections_per_min: 12,
      stall_count: 0,
    });
    expect(badge.textContent).toBe(
      "Live loop stale · last success 10 min ago · seeded 3,637/3,637",
    );
    expect(badge).toHaveAttribute("data-live-state", "stale");
    expect(dot.className).toContain("bg-fin-warning");
    expect(dot.className).not.toContain("bg-fin-positive");
    expect(badge.getAttribute("title")).toContain("last poll 10s ago");
    expect(seededCell).toHaveTextContent("3,637 / 3,637");
  });

  test("seed in progress: one seeded/total progress segment, queue depth in detail", async () => {
    const { badge, dot, seededCell } = await renderStrip({
      enabled: true,
      last_poll_at: ago(12),
      last_success_at: ago(11),
      seeded_symbols: 2140,
      total_symbols: 3637,
      seed_queue_depth: 1497,
      seed_pause_reason: null,
      detections_per_min: 42,
      stall_count: 0,
    });
    expect(badge.textContent).toBe(
      "Live loop: poll 12s ago · seeding 2,140/3,637 · 42 det/min",
    );
    expect(badge.textContent.match(/2,140\/3,637/g)).toHaveLength(1);
    expect(badge).toHaveAttribute("data-live-state", "seeding");
    expect(dot.className).toContain("bg-fin-primary");
    expect(badge.getAttribute("title")).toContain("1,497 queued");
    expect(seededCell).toHaveTextContent("2,140 / 3,637");
  });

  test("startup defaults: no fake 0/0 coverage or 0 det/min before status reports", async () => {
    const { badge, seededCell } = await renderStrip({
      enabled: true,
      last_poll_at: ago(5),
      seeded_symbols: 0,
      total_symbols: 0,
      detections_per_min: 0,
    });
    expect(badge.textContent).toBe("Live loop: poll 5s ago");
    expect(badge.textContent).not.toContain("0/0");
    expect(badge.textContent).not.toContain("0 det/min");
    expect(seededCell).toHaveTextContent("—");
    expect(seededCell).not.toHaveTextContent("0 / 0");
  });
});
