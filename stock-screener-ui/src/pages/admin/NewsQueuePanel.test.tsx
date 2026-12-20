// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";

// The panel polls on mount; one immediate pass is enough to paint the fixtures.
vi.mock("@/hooks/usePolling", () => ({
  usePolling: (fn: () => unknown) => {
    void fn();
  },
}));

const { mockFetchWithAuth } = vi.hoisted(() => ({ mockFetchWithAuth: vi.fn() }));

vi.mock("../../components/auth/AuthProvider", () => ({
  useAuth: () => ({ fetchWithAuth: mockFetchWithAuth }),
}));

vi.mock("@/ui", async (importOriginal) => {
  const { uiLayoutStub } = await import("@/pages/solidTestStubs");
  return uiLayoutStub(await importOriginal<Record<string, unknown>>());
});

import { NewsQueuePanel } from "./NewsQueuePanel";

const status = (overrides: Record<string, unknown> = {}) => ({
  queue: { pending: 2, processing: 0, done: 0, failed: 1, total: 3 },
  needs_analysis: { broken_summary: 1, null_analysis: 0 },
  recent_failures: [
    { article_id: 9, headline: "Old failure", error: { detail: "detail from object" } },
  ],
  ...overrides,
});

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => cleanup());

describe("NewsQueuePanel error rendering", () => {
  it("texts object-shaped recent-failure errors instead of throwing", async () => {
    mockFetchWithAuth.mockResolvedValue({ ok: true, json: async () => status() });
    render(() => <NewsQueuePanel />);

    expect(await screen.findByText(/detail from object/)).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent("[object Object]");
  });

  it("texts an object-shaped action result error", async () => {
    mockFetchWithAuth.mockImplementation((url: string) => {
      if (String(url).includes("/process")) {
        return Promise.resolve({
          ok: true,
          json: async () => ({
            article_id: 7,
            headline: "Headline",
            error: { detail: "process exploded" },
          }),
        });
      }
      return Promise.resolve({ ok: true, json: async () => status() });
    });
    render(() => <NewsQueuePanel />);

    fireEvent.click(await screen.findByText("Process next"));
    const result = await screen.findByTestId("ofj-news-result");
    expect(result).toHaveTextContent("process exploded");
    expect(result).not.toHaveTextContent("[object Object]");
  });
});
