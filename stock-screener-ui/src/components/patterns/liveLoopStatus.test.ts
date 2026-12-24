import { describe, expect, test } from "vitest";
import {
  LIVE_LOOP_STALE_MS,
  formatLiveStatusDetail,
  formatLiveStatusText,
  liveLoopStatusView,
  liveSeedReasonLabel,
} from "./liveLoopStatus";

// 06:00:00Z = 11:30 IST.
const NOW = Date.parse("2026-12-24T06:00:00Z");
const ago = (seconds: number) => new Date(NOW - seconds * 1000).toISOString();

describe("liveLoopStatusView", () => {
  test("healthy loop: poll age, complete seeded coverage, detections/min and a green dot", () => {
    const view = liveLoopStatusView(
      {
        enabled: true,
        last_poll_at: ago(12),
        last_success_at: ago(10),
        ws_last_tick_at: ago(3),
        seeded_symbols: 3637,
        total_symbols: 3637,
        detections_per_min: 42,
        stall_count: 0,
        seed_pause_reason: null,
      },
      NOW,
    );
    expect(view).toMatchObject({
      state: "healthy",
      tone: "positive",
      text: "Live loop: poll 12s ago · seeded 3,637/3,637 · 42 det/min",
    });
    expect(view!.dotClass).toBe("bg-fin-positive");
    expect(view!.detail).toContain("last success 10s ago");
    expect(view!.detail).toContain("last WS tick 3s ago");
    expect(view!.detail).toContain("42 det/min");
    expect(view!.detail).not.toContain("0 stalls");
  });

  test("paused for budget names the human reason, the IST time, progress and never a green dot or fake zero", () => {
    const view = liveLoopStatusView(
      {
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
      },
      NOW,
    );
    expect(view!.state).toBe("paused");
    expect(view!.text).toBe(
      "Live loop paused · API budget reserve reached · 11:29 IST · seeded 120/501",
    );
    expect(view!.dotClass).toBe("bg-fin-warning");
    expect(view!.dotClass).not.toContain("positive");
    expect(view!.textClass).toBe("text-fin-warning");
    expect(view!.text).not.toContain("0 det/min");
    expect(view!.text).not.toContain("seeding 120/501");
    expect(view!.detail).toContain("381 queued");
    expect(view!.detail).toContain("last success 20s ago");
  });

  test("paused before any poll/counts still surfaces the reason and never 0/0", () => {
    const view = liveLoopStatusView(
      {
        enabled: true,
        seed_pause_reason: "api_budget_exhausted",
        seed_last_pass_at: ago(30),
        seeded_symbols: 0,
        total_symbols: 0,
        detections_per_min: 0,
        last_poll_at: null,
      },
      NOW,
    );
    expect(view!.state).toBe("paused");
    expect(view!.text).toBe("Live loop paused · API budget exhausted · 11:29 IST");
    expect(view!.text).not.toContain("starting");
    expect(view!.text).not.toContain("0/0");
    expect(view!.detail).toContain("seed progress not reported yet");
  });

  test("disabled reads off with a muted dot and no fake zeros", () => {
    const view = liveLoopStatusView(
      {
        enabled: false,
        seeded_symbols: 0,
        total_symbols: 0,
        detections_per_min: 0,
        stall_count: 0,
      },
      NOW,
    );
    expect(view).toMatchObject({
      state: "disabled",
      tone: "muted",
      text: "Live loop off",
      dotClass: "bg-fin-text-muted",
    });
    expect(view!.text).not.toContain("starting");
    expect(view!.detail).toContain("PATTERN_LIVE_ENABLED=0");
  });

  test("stall_count > 0 surfaces a stalled indicator with the stored last success", () => {
    const view = liveLoopStatusView(
      {
        enabled: true,
        last_poll_at: ago(12),
        last_success_at: ago(360),
        seeded_symbols: 3000,
        total_symbols: 3637,
        detections_per_min: 5,
        stall_count: 2,
      },
      NOW,
    );
    expect(view!.state).toBe("stalled");
    expect(view!.text).toBe(
      "Live loop stalled · 2 stalls · last success 6 min ago · seeded 3,000/3,637",
    );
    expect(view!.dotClass).toBe("bg-fin-warning");
    expect(view!.detail).toContain("2 stalls");
    expect(view!.detail).toContain("5 det/min");
  });

  test("a stale last_success_at is stale even while polls continue (not green/healthy)", () => {
    const view = liveLoopStatusView(
      {
        enabled: true,
        last_poll_at: ago(10),
        last_success_at: ago(LIVE_LOOP_STALE_MS / 1000 + 480),
        seeded_symbols: 3637,
        total_symbols: 3637,
        detections_per_min: 12,
        stall_count: 0,
      },
      NOW,
    );
    expect(view!.state).toBe("stale");
    expect(view!.text).toBe(
      "Live loop stale · last success 10 min ago · seeded 3,637/3,637",
    );
    expect(view!.dotClass).toBe("bg-fin-warning");
    expect(view!.dotClass).not.toContain("positive");
    expect(view!.detail).toContain("last poll 10s ago");
  });

  test("seed in progress shows seeded/total once and keeps the queue depth in the detail", () => {
    const view = liveLoopStatusView(
      {
        enabled: true,
        last_poll_at: ago(12),
        last_success_at: ago(11),
        seeded_symbols: 2140,
        total_symbols: 3637,
        seed_queue_depth: 1497,
        seed_pause_reason: null,
        detections_per_min: 42,
        stall_count: 0,
      },
      NOW,
    );
    expect(view!.state).toBe("seeding");
    expect(view!.text).toBe("Live loop: poll 12s ago · seeding 2,140/3,637 · 42 det/min");
    expect(view!.text.match(/2,140\/3,637/g)).toHaveLength(1);
    expect(view!.dotClass).toBe("bg-fin-primary");
    expect(view!.detail).toContain("1,497 queued");
  });

  test("stopped keeps the old stopped wording and still carries seeding progress", () => {
    const view = liveLoopStatusView(
      {
        enabled: true,
        last_poll_at: ago(600),
        seeded_symbols: 100,
        total_symbols: 200,
      },
      NOW,
    );
    expect(view!.state).toBe("stopped");
    expect(view!.text).toBe("Live loop stopped · last poll 10 min ago · seeded 100/200");
    expect(view!.dotClass).toBe("bg-fin-warning");
  });

  test("startup defaults (0 counts / 0 rate, no poll yet) are omitted rather than shown as zeros", () => {
    const view = liveLoopStatusView(
      {
        enabled: true,
        last_poll_at: ago(5),
        seeded_symbols: 0,
        total_symbols: 0,
        detections_per_min: 0,
      },
      NOW,
    );
    expect(view!.text).toBe("Live loop: poll 5s ago");
    expect(view!.text).not.toContain("0/0");
    expect(view!.text).not.toContain("0 det/min");
  });

  test("no status / invalid timestamp stays hidden or starting; empty strings for formatters", () => {
    expect(liveLoopStatusView(null, NOW)).toBeNull();
    expect(formatLiveStatusText(null, NOW)).toBe("");
    expect(formatLiveStatusDetail(null, NOW)).toBe("");
    expect(liveLoopStatusView({ last_poll_at: null }, NOW)!.state).toBe("starting");
    expect(formatLiveStatusText({ last_poll_at: "not-a-date" }, NOW)).toBe(
      "Live loop starting…",
    );
    expect(liveSeedReasonLabel("some_new_limit")).toBe("some new limit");
  });
});
