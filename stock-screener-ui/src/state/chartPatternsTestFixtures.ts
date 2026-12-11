import { vi } from "vitest";

export async function chartPatternsApiMock() {
  const actual = await vi.importActual<typeof import("../api/chartPatterns")>("../api/chartPatterns");
  return {
    QueueFullError: actual.QueueFullError,
    buildPatternsQuery: actual.buildPatternsQuery,
    fetchTimeframes: vi.fn(),
    fetchUniverses: vi.fn(),
    fetchPatternCatalog: vi.fn(),
    startScan: vi.fn(),
    fetchJob: vi.fn(),
    fetchActiveJobs: vi.fn(),
    fetchResults: vi.fn(),
    fetchSummary: vi.fn(),
    fetchSymbolDetail: vi.fn(),
    fetchSymbolChart: vi.fn(),
    streamResults: vi.fn(),
    streamJobStatus: vi.fn(async (_id: unknown, handlers: { onError?: (e: Error) => void } = {}) => {
      handlers.onError?.(new Error("job stream unavailable"));
    }),
  };
}
