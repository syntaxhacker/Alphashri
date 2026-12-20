// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library";

// The panel polls on mount; capture the callback so a test can drive the next
// tick by hand, and run one immediate pass to paint the fixtures.
const { pollRef } = vi.hoisted(() => ({
  pollRef: { current: null as null | (() => unknown) },
}));

vi.mock("@/hooks/usePolling", () => ({
  usePolling: (fn: () => unknown) => {
    pollRef.current = fn;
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

const poll = async () => {
  await pollRef.current?.();
};

const ok = (body: unknown) => ({ ok: true, json: async () => body });

beforeEach(() => {
  vi.clearAllMocks();
  pollRef.current = null;
});

afterEach(() => cleanup());

describe("NewsQueuePanel states", () => {
  it("lists the queue stats, progress, actions and recent failures", async () => {
    mockFetchWithAuth.mockResolvedValue(ok(status()));
    render(() => <NewsQueuePanel />);

    expect(await screen.findByTestId("admin-news-queue-panel")).toBeInTheDocument();
    expect(screen.getByText("Pending")).toBeInTheDocument();
    expect(screen.getByText("Done")).toBeInTheDocument();
    expect(screen.getByText("Failed")).toBeInTheDocument();
    expect(screen.getByText("Total")).toBeInTheDocument();
    expect(screen.getByText(/1 \/ 3 \(33%\)/)).toBeInTheDocument();
    expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "33");
    expect(screen.getByRole("button", { name: "Enqueue broken" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Process next" })).toBeEnabled();
    expect(screen.getByText("1 broken · 0 null")).toBeInTheDocument();
    expect(screen.getByText(/\[9\] Old failure/)).toHaveTextContent("detail from object");
  });

  it("shows the empty state when nothing needs analysis", async () => {
    mockFetchWithAuth.mockResolvedValue(
      ok(
        status({
          queue: { pending: 0, processing: 0, done: 0, failed: 0, total: 0 },
          needs_analysis: { broken_summary: 0, null_analysis: 0 },
          recent_failures: [],
        }),
      ),
    );
    render(() => <NewsQueuePanel />);

    const empty = await screen.findByTestId("admin-news-queue-empty");
    expect(empty).toHaveTextContent("No articles need analysis. All summaries are up to date.");
    expect(screen.queryByTestId("admin-news-queue-panel")).not.toBeInTheDocument();
  });

  it("surfaces a failed poll as an error alert", async () => {
    mockFetchWithAuth
      .mockResolvedValueOnce(ok(status()))
      .mockRejectedValueOnce(new Error("network down"));
    render(() => <NewsQueuePanel />);
    await screen.findByTestId("admin-news-queue-panel");

    await poll();

    const alert = await screen.findByTestId("admin-news-queue-error");
    expect(alert).toHaveTextContent("network down");
  });

  it("clears the error when the next poll retries successfully", async () => {
    mockFetchWithAuth
      .mockResolvedValueOnce(ok(status()))
      .mockRejectedValueOnce(new Error("network down"))
      .mockResolvedValueOnce(ok(status()));
    render(() => <NewsQueuePanel />);
    await screen.findByTestId("admin-news-queue-panel");

    await poll();
    await screen.findByTestId("admin-news-queue-error");

    await poll();
    await waitFor(() =>
      expect(screen.queryByTestId("admin-news-queue-error")).not.toBeInTheDocument(),
    );
    expect(screen.getByTestId("admin-news-queue-panel")).toBeInTheDocument();
  });
});

describe("NewsQueuePanel error rendering", () => {
  it("texts object-shaped recent-failure errors instead of throwing", async () => {
    mockFetchWithAuth.mockResolvedValue(ok(status()));
    render(() => <NewsQueuePanel />);

    expect(await screen.findByText(/detail from object/)).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent("[object Object]");
  });

  it("texts an object-shaped action result error", async () => {
    mockFetchWithAuth.mockImplementation((url: string) => {
      if (String(url).includes("/process")) {
        return Promise.resolve(
          ok({
            article_id: 7,
            headline: "Headline",
            error: { detail: "process exploded" },
          }),
        );
      }
      return Promise.resolve(ok(status()));
    });
    render(() => <NewsQueuePanel />);

    fireEvent.click(await screen.findByText("Process next"));
    const result = await screen.findByTestId("ofj-news-result");
    expect(result).toHaveTextContent("process exploded");
    expect(result).not.toHaveTextContent("[object Object]");
  });
});
