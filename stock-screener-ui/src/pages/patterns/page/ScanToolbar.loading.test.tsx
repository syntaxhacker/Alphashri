// @vitest-environment happy-dom
/**
 * Scan cache chip in-flight guard: Force refresh is a scan request, so a
 * second click while one is being scheduled/running must not queue another.
 */
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import type { JobDTO, Universe } from "@/types/chartPatterns";

vi.mock("@/ui", async () => {
  const { mockSolidUi } = await import("@/test-utils/solidUiMock");
  const { typeSize } = await import("@/ui/typography");
  return { ...mockSolidUi(), typeSize };
});

import { ScanToolbar, type ScanToolbarProps } from "./ScanToolbar";

const UNIVERSES: Universe[] = [{ id: "nifty50", label: "Nifty 50", count: 50 }];

function makeJob(overrides: Partial<JobDTO> = {}): JobDTO {
  return {
    job_id: "cpj_reused",
    universe: "nifty50",
    timeframe: "1D",
    status: "completed",
    total: 50,
    done: 50,
    failed: 0,
    skipped: 0,
    queue_position: null,
    started_at: "2026-09-30T09:00:00",
    finished_at: "2026-09-30T09:04:00",
    data_through: "2026-09-30",
    error: null,
    reused: true,
    reused_age_sec: 720,
    ...overrides,
  };
}

function makeProps(overrides: Partial<ScanToolbarProps> = {}): ScanToolbarProps {
  return {
    universes: () => UNIVERSES,
    universe: () => "nifty50",
    setUniverse: vi.fn(),
    customUniverse: () => "custom",
    customSymbolCount: () => 0,
    selectSymbols: vi.fn(),
    scan: vi.fn(),
    scanning: () => false,
    job: () => makeJob(),
    queuePosition: () => null,
    error: () => null,
    forceRefresh: vi.fn(),
    showCacheChip: () => true,
    actions: <div data-testid="probe-actions" />,
    ...overrides,
  };
}

describe("ScanCacheChip in-flight guard", () => {
  afterEach(() => cleanup());

  test("a double click while the scan is in flight queues one scan", () => {
    const [scanning, setScanning] = createSignal(false);
    const forceRefresh = vi.fn(() => setScanning(true));
    render(() => (
      <ScanToolbar {...makeProps({ scanning, forceRefresh })} />
    ));

    const button = screen.getByTestId("patterns-scan-reused-force");
    fireEvent.click(button);
    fireEvent.click(button);

    expect(forceRefresh).toHaveBeenCalledTimes(1);
  });

  test("Force refresh is disabled once a scan is already running", () => {
    const forceRefresh = vi.fn();
    render(() => (
      <ScanToolbar {...makeProps({ scanning: () => true, forceRefresh })} />
    ));

    const button = screen.getByTestId("patterns-scan-reused-force");
    expect(button).toBeDisabled();
    fireEvent.click(button);
    expect(forceRefresh).not.toHaveBeenCalled();
  });
});
