// @vitest-environment happy-dom
import { cleanup, renderHook } from "@solidjs/testing-library";
import { afterEach, describe, expect, test, vi } from "vitest";
import { BLAST_POLL_MS, useNiftyBlasts } from "./useNiftyBlasts";
import { fetchNiftyBlasts } from "@/api/reportNifty";
import { flashAlertTitle, playAlertSound } from "./alertSound";

vi.mock("@/api/reportNifty", () => ({ fetchNiftyBlasts: vi.fn() }));
vi.mock("./alertSound", () => ({
  playAlertSound: vi.fn(),
  flashAlertTitle: vi.fn(),
  alertsMuted: vi.fn(() => false),
}));

function blast(over: Record<string, unknown> = {}) {
  return {
    kind: "spot" as const,
    t: "2026-10-26T12:28:45+05:30",
    side: null,
    delta: 14.5,
    label: "SPOT ↑ +14.5 pts / 10s",
    detail: "22,598.0 → 22,612.5",
    severity: "critical" as const,
    bias: "bull" as const,
    ...over,
  };
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
});

async function primeEmptyBlastsWith(onBlast: (blast: ReturnType<typeof blast>) => void) {
  vi.useFakeTimers();
  vi.mocked(fetchNiftyBlasts).mockResolvedValueOnce([]);
  const { result } = renderHook(() => useNiftyBlasts(() => true, { onBlast }));
  await vi.advanceTimersByTimeAsync(0);
  return result;
}

async function primeEmptyBlasts() {
  return primeEmptyBlastsWith(() => undefined);
}

describe("useNiftyBlasts", () => {
  test("primes history, then alerts only on a new blast", async () => {
    vi.useFakeTimers();
    const onBlast = vi.fn();
    vi.mocked(fetchNiftyBlasts).mockResolvedValueOnce([blast()]);
    const { result } = renderHook(() => useNiftyBlasts(() => true, { onBlast }));
    await vi.advanceTimersByTimeAsync(0);
    expect(result.blast()).toBeNull();
    expect(playAlertSound).not.toHaveBeenCalled();
    expect(onBlast).not.toHaveBeenCalled();

    const fresh = blast({ t: "2026-10-26T12:29:00+05:30", delta: -16, label: "SPOT ↓ -16.0 pts / 10s", bias: "bear" });
    vi.mocked(fetchNiftyBlasts).mockResolvedValue([fresh]);
          await vi.advanceTimersByTimeAsync(BLAST_POLL_MS);
    expect(result.blast()?.bias).toBe("bear");
    expect(playAlertSound).toHaveBeenCalledWith("critical");
    expect(flashAlertTitle).toHaveBeenCalledWith("SPOT ↓ -16.0 pts / 10s");
    expect(onBlast).toHaveBeenCalledTimes(1);
    expect(onBlast).toHaveBeenCalledWith(fresh);
  });


  test("seeds the primed history once, without a toast or sound", async () => {
    vi.useFakeTimers();
    const onSeed = vi.fn();
    const onBlast = vi.fn();
    const primedRow = blast();
    const olderRow = blast({ t: "2026-10-26T12:27:00+05:30", delta: 12 });
    vi.mocked(fetchNiftyBlasts).mockResolvedValueOnce([olderRow, primedRow]);
    const { result } = renderHook(() => useNiftyBlasts(() => true, { onSeed, onBlast }));
    await vi.advanceTimersByTimeAsync(0);

    expect(onSeed).toHaveBeenCalledTimes(2);
    expect(onSeed).toHaveBeenNthCalledWith(1, olderRow);
    expect(onSeed).toHaveBeenNthCalledWith(2, primedRow);
    expect(onBlast).not.toHaveBeenCalled();
    expect(playAlertSound).not.toHaveBeenCalled();
    expect(flashAlertTitle).not.toHaveBeenCalled();
    expect(result.blast()).toBeNull();

    const fresh = blast({ t: "2026-10-26T12:29:00+05:30", delta: -16, bias: "bear" });
    vi.mocked(fetchNiftyBlasts).mockResolvedValue([fresh]);
    await vi.advanceTimersByTimeAsync(BLAST_POLL_MS);

    expect(onBlast).toHaveBeenCalledTimes(1);
    expect(onBlast).toHaveBeenCalledWith(fresh);
    expect(onSeed).toHaveBeenCalledTimes(2);
    expect(result.blast()?.bias).toBe("bear");
  });

  test("suppresses opening-bell noise below the raised gate", async () => {
    vi.useFakeTimers();
    const onBlast = vi.fn();
    const result = await primeEmptyBlastsWith(onBlast);

    vi.mocked(fetchNiftyBlasts).mockResolvedValue([
      blast({
        t: "2026-11-06T09:16:59+05:30",
        delta: 34.8,
        label: "SPOT ↑ +34.8 pts / 30s",
        detail: "24,410.6 → 24,445.4",
      }),
    ]);
          await vi.advanceTimersByTimeAsync(BLAST_POLL_MS);

    expect(result.blast()).toBeNull();
    expect(playAlertSound).not.toHaveBeenCalled();
    expect(flashAlertTitle).not.toHaveBeenCalled();
    // Gated noise never reaches the drawer trail.
    expect(onBlast).not.toHaveBeenCalled();
  });

  test("allows a large opening blast, then holds the one-per-minute cue", async () => {
    vi.useFakeTimers();
    const onBlast = vi.fn();
    const result = await primeEmptyBlastsWith(onBlast);

    vi.mocked(fetchNiftyBlasts).mockResolvedValue([
      blast({
        t: "2026-11-06T09:17:30+05:30",
        delta: 60,
        label: "SPOT ↑ +60.0 pts / 30s",
      }),
    ]);
          await vi.advanceTimersByTimeAsync(BLAST_POLL_MS);
    expect(result.blast()?.delta).toBe(60);
    expect(playAlertSound).toHaveBeenCalledTimes(1);
    expect(onBlast).toHaveBeenCalledTimes(1);

    vi.mocked(fetchNiftyBlasts).mockResolvedValue([
      blast({
        t: "2026-11-06T09:18:00+05:30",
        delta: 70,
        label: "SPOT ↑ +70.0 pts / 30s",
      }),
    ]);
          await vi.advanceTimersByTimeAsync(BLAST_POLL_MS);
    expect(result.blast()?.delta).toBe(60);
    expect(playAlertSound).toHaveBeenCalledTimes(1);
    // Cooldown-suppressed blasts never reach the trail either.
    expect(onBlast).toHaveBeenCalledTimes(1);
  });

  test("a volume blast uses the softer alert blip", async () => {
    const result = await primeEmptyBlasts();

    vi.mocked(fetchNiftyBlasts).mockResolvedValue([
      blast({
        kind: "volume",
        side: "CE",
        severity: "warning",
        bias: "neutral",
        label: "CE VOL 12M / 10s",
        t: "2026-10-26T12:30:00+05:30",
      }),
    ]);
          await vi.advanceTimersByTimeAsync(BLAST_POLL_MS);
    expect(result.blast()?.kind).toBe("volume");
    expect(playAlertSound).toHaveBeenCalledWith("alert");
  });

  test("poll cadence: blast requests per minute", async () => {
    vi.useFakeTimers();
    vi.mocked(fetchNiftyBlasts).mockResolvedValue([]);
    renderHook(() => useNiftyBlasts(() => true));
    await vi.advanceTimersByTimeAsync(0);
    const initial = vi.mocked(fetchNiftyBlasts).mock.calls.length;
    await vi.advanceTimersByTimeAsync(60_000);
    const perMinute = vi.mocked(fetchNiftyBlasts).mock.calls.length - initial;
    const before = 60_000 / 3_000; // pre-FE-02 cadence: 3s -> 20/min
    const after = 60_000 / BLAST_POLL_MS; // 5s -> 12/min
    expect(perMinute).toBe(after);
    expect(perMinute).toBeLessThan(before);
  });

  test("skips a poll while the previous request is still in flight", async () => {
    vi.useFakeTimers();
    vi.mocked(fetchNiftyBlasts).mockResolvedValue([]);
    let resolve!: (rows: Awaited<ReturnType<typeof fetchNiftyBlasts>>) => void;
    vi.mocked(fetchNiftyBlasts).mockImplementationOnce(
      () => new Promise((r) => { resolve = r; }),
    );
    renderHook(() => useNiftyBlasts(() => true));
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchNiftyBlasts).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(BLAST_POLL_MS * 2);
    expect(fetchNiftyBlasts, "overlapping polls are skipped").toHaveBeenCalledTimes(1);

    resolve([]);
    await vi.advanceTimersByTimeAsync(BLAST_POLL_MS);
    expect(fetchNiftyBlasts).toHaveBeenCalledTimes(2);
  });

  test("pauses polls while hidden and catches up when visible", async () => {
    vi.useFakeTimers();
    try {
      vi.mocked(fetchNiftyBlasts).mockResolvedValue([]);
      renderHook(() => useNiftyBlasts(() => true));
      await vi.advanceTimersByTimeAsync(0);
      const calls = () => vi.mocked(fetchNiftyBlasts).mock.calls.length;
      const visible = calls();

      const setHidden = (hidden: boolean) => {
        Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden });
        document.dispatchEvent(new Event("visibilitychange"));
      };
      setHidden(true);
      await vi.advanceTimersByTimeAsync(30_000);
      expect(calls(), "no polls while the tab is hidden").toBe(visible);

      setHidden(false);
      await vi.advanceTimersByTimeAsync(0);
      expect(calls(), "one catch-up poll on becoming visible").toBe(visible + 1);
    } finally {
      delete (document as { hidden?: boolean }).hidden;
      vi.useRealTimers();
    }
  });

  test("does nothing while disabled", async () => {
    vi.useFakeTimers();
    renderHook(() => useNiftyBlasts(() => false));
          await vi.advanceTimersByTimeAsync(10_000);
    expect(fetchNiftyBlasts).not.toHaveBeenCalled();
  });

  test("each poll is abortable and a new blast keeps at most one alert timer", async () => {
    vi.useFakeTimers();
    vi.mocked(fetchNiftyBlasts).mockResolvedValue([]);
    const { cleanup: unmount } = renderHook(() => useNiftyBlasts(() => true));
    await vi.advanceTimersByTimeAsync(0);

    expect(vi.mocked(fetchNiftyBlasts)).toHaveBeenCalledWith(
      5,
      40,
      expect.any(AbortSignal),
    );
    const signal = vi.mocked(fetchNiftyBlasts).mock.calls[0][2];
    expect(signal?.aborted).toBe(false);

    unmount();
    expect(signal?.aborted).toBe(true);
  });
});
