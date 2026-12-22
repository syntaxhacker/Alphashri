// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { cleanup, screen } from "@solidjs/testing-library";
import { renderWithProviders } from "@/test-utils/renderWithProviders";
import { createSignal } from "solid-js";
import type { JobDTO, Universe } from "@/types/chartPatterns";

vi.mock("@/state/chartPatterns", () => ({
  LIVE_UNIVERSE: "live",
  fetchLiveStatus: vi.fn(),
  isLiveBellEnabled: vi.fn(() => false),
  setLiveBellEnabled: vi.fn(),
}));

import { fetchLiveStatus } from "@/state/chartPatterns";
import { UniverseBar, type UniverseBarProps } from "./UniverseBar";

const UNIVERSES: Universe[] = [{ id: "nifty500", label: "Nifty 500", count: 500 }];

const RUNNING_JOB: JobDTO = {
  job_id: "cpj_loading",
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

function makeProps(overrides: Partial<UniverseBarProps> = {}): UniverseBarProps {
  return {
    universes: UNIVERSES,
    universe: "nifty500",
    setUniverse: vi.fn(),
    scan: vi.fn(),
    scanning: false,
    job: null,
    queuePosition: null,
    error: null,
    ...overrides,
  };
}

/** Every live region the toolbar actually exposes (roles, regardless of nesting). */
const liveRegionCount = () =>
  screen.queryAllByRole("alert").length + screen.queryAllByRole("status").length;

describe("UniverseBar error alert", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(fetchLiveStatus).mockResolvedValue(null);
  });
  afterEach(() => cleanup());

  test("[pre-fix guard] the production shape (error null) renders no alert region", () => {
    // PatternsPage wires toolbarError = () => null today, so this is what
    // production actually mounts.
    renderWithProviders(() => <UniverseBar {...makeProps()} />);
    expect(screen.queryAllByRole("alert")).toHaveLength(0);
  });

  test("[pre-fix guard] a wired error renders exactly one alert", () => {
    renderWithProviders(() => <UniverseBar {...makeProps({ error: "Queue is full" })} />);
    const alerts = screen.queryAllByRole("alert");
    expect(alerts).toHaveLength(1);
    expect(screen.getByTestId("patterns-status-line")).toHaveTextContent("Queue is full");
  });

  test("an error suppresses the job status so the toolbar has one live region total", () => {
    renderWithProviders(() => (
      <UniverseBar
        {...makeProps({ scanning: true, job: RUNNING_JOB, error: "Queue is full" })}
      />
    ));
    // The fix: alert + status together would be two announcements; the
    // status strip yields (hidden from layout, so also from the a11y tree).
    expect(liveRegionCount()).toBe(1);
    expect(screen.queryAllByRole("alert")).toHaveLength(1);
    expect(screen.queryAllByRole("status")).toHaveLength(0);
    expect(screen.getByTestId("patterns-job-status-wrap")).toHaveAttribute(
      "data-visible",
      "false",
    );
  });

  test("clearing a reactive error re-exposes the job status on the same mounted tree", async () => {
    const [error, setError] = createSignal<string | null>("Queue is full");
    // Explicit JSX props (not a spread object) so `error` stays a reactive getter.
    renderWithProviders(() => (
      <UniverseBar
        universes={UNIVERSES}
        universe="nifty500"
        setUniverse={vi.fn()}
        scan={vi.fn()}
        scanning
        job={RUNNING_JOB}
        queuePosition={null}
        error={error()}
      />
    ));
    const wrap = screen.getByTestId("patterns-job-status-wrap");
    expect(wrap).toHaveAttribute("data-visible", "false");
    expect(liveRegionCount()).toBe(1);

    setError(null);
    await vi.waitFor(() => expect(wrap).toHaveAttribute("data-visible", "true"));
    expect(screen.queryAllByRole("alert")).toHaveLength(0);
  });

  test("[pre-fix guard] without an error a running scan still shows its status strip", () => {
    renderWithProviders(() => <UniverseBar {...makeProps({ scanning: true, job: RUNNING_JOB })} />);
    expect(screen.queryAllByRole("alert")).toHaveLength(0);
    expect(screen.getByTestId("patterns-job-status-wrap")).toHaveAttribute(
      "data-visible",
      "true",
    );
  });
});
