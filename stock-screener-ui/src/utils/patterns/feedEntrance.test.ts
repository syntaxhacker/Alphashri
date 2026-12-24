// @vitest-environment happy-dom
import { afterEach, describe, expect, test, vi } from "vitest";

// Anime binds performance.now at module load, so the clock must be faked
// before the imports below are evaluated (hoisted runs first).
vi.hoisted(() => {
  vi.useFakeTimers({
    toFake: [
      "setTimeout",
      "clearTimeout",
      "setInterval",
      "clearInterval",
      "requestAnimationFrame",
      "cancelAnimationFrame",
      "performance",
    ],
  });
});

import {
  FEED_ENTRANCE_MAX_ROWS,
  playFeedDisclosure,
  playFeedEntrance,
  playFeedExit,
  playFeedFlash,
  prefersReducedMotion,
} from "./feedEntrance";

function row(): HTMLElement {
  const element = document.createElement("div");
  document.body.appendChild(element);
  return element;
}

describe("feedEntrance", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  test("a batch ends fully visible after the timeline runs", async () => {
    const first = row();
    const second = row();
    const handle = playFeedEntrance([first, second], { reducedMotion: false });

    // Hidden synchronously so the row never flashes at its final paint first.
    expect(first.style.opacity).toBe("0");
    expect(first.style.transform).toContain("translateY(8px)");

    await vi.advanceTimersByTimeAsync(2000);

    expect(handle.finished).toBe(true);
    expect(first.style.opacity).toBe("1");
    expect(second.style.opacity).toBe("1");
  });

  test("reduced motion jumps to the final state without a timeline", () => {
    const onComplete = vi.fn();
    const element = row();
    const handle = playFeedEntrance([element], { reducedMotion: true, onComplete });

    expect(handle.finished).toBe(true);
    expect(element.style.opacity).toBe("1");
    expect(element.style.transform).toBe("");
    expect(onComplete).toHaveBeenCalledTimes(1);
  });

  test("reads the prefers-reduced-motion media query", () => {
    const original = window.matchMedia;
    try {
      window.matchMedia = vi.fn().mockReturnValue({ matches: true }) as unknown as typeof window.matchMedia;
      expect(prefersReducedMotion()).toBe(true);
      window.matchMedia = vi.fn().mockReturnValue({ matches: false }) as unknown as typeof window.matchMedia;
      expect(prefersReducedMotion()).toBe(false);
    } finally {
      window.matchMedia = original;
    }
  });

  test("caps the animated rows and settles the overflow instantly", () => {
    const rows = Array.from({ length: FEED_ENTRANCE_MAX_ROWS + 3 }, row);
    playFeedEntrance(rows, { reducedMotion: false });

    expect(rows[0]!.style.opacity).toBe("0");
    expect(rows[FEED_ENTRANCE_MAX_ROWS]!.style.opacity).toBe("1");
    expect(rows[FEED_ENTRANCE_MAX_ROWS + 2]!.style.opacity).toBe("1");
  });

  test("cancel settles every row and stops later updates", async () => {
    const element = row();
    const handle = playFeedEntrance([element], {
      reducedMotion: false,
      finalOpacity: () => 0.75,
    });
    handle.cancel();

    expect(element.style.opacity).toBe("0.75");
    expect(element.style.transform).toBe("");
    await vi.advanceTimersByTimeAsync(2000);
    expect(element.style.opacity).toBe("0.75");
  });

  test("disclosure expands and collapses to a settled state", async () => {
    const detail = row();
    playFeedDisclosure(detail, true);
    expect(detail.style.overflow).toBe("hidden");
    await vi.advanceTimersByTimeAsync(1000);
    expect(detail.style.height).toBe("auto");
    expect(detail.style.opacity).toBe("1");

    playFeedDisclosure(detail, false);
    await vi.advanceTimersByTimeAsync(1000);
    expect(detail.style.height).toBe("0px");
    expect(detail.style.opacity).toBe("0");
  });

  test("disclosure respects reduced motion", () => {
    const detail = row();
    const handle = playFeedDisclosure(detail, true, { reducedMotion: true });

    expect(handle.finished).toBe(true);
    expect(detail.style.height).toBe("auto");
    expect(detail.style.opacity).toBe("1");
  });

  test("cancelling a disclosure settles its target state", () => {
    const detail = row();
    const handle = playFeedDisclosure(detail, true);
    handle.cancel();

    expect(detail.style.height).toBe("auto");
    expect(detail.style.opacity).toBe("1");
  });

  test("exit collapses rows and settles them hidden", async () => {
    const element = row();
    const onComplete = vi.fn();
    const handle = playFeedExit([element], { onComplete });

    await vi.advanceTimersByTimeAsync(1000);

    expect(handle.finished).toBe(true);
    expect(onComplete).toHaveBeenCalledTimes(1);
    expect(element.style.height).toBe("0px");
    expect(element.style.opacity).toBe("0");
  });

  test("exit respects reduced motion", () => {
    const element = row();
    const onComplete = vi.fn();
    const handle = playFeedExit([element], { reducedMotion: true, onComplete });

    expect(handle.finished).toBe(true);
    expect(onComplete).toHaveBeenCalledTimes(1);
    expect(element.style.height).toBe("0px");
    expect(element.style.opacity).toBe("0");
  });

  test("flash dips and restores the value opacity", async () => {
    const element = row();
    const handle = playFeedFlash([element]);

    await vi.advanceTimersByTimeAsync(1000);

    expect(handle.finished).toBe(true);
    expect(element.style.opacity).toBe("");
  });

  test("flash respects reduced motion", () => {
    const element = row();
    const handle = playFeedFlash([element], { reducedMotion: true });

    expect(handle.finished).toBe(true);
    expect(element.style.opacity).toBe("");
  });
});
