import { createEffect, createRoot, createSignal, onCleanup } from "solid-js";
import type { MarketUniverse } from "@/types/marketScreener";
import { API_BASE } from "@/api/config";
import { readSseStream } from "@/api/sse";
import { fetchWithAuth } from "@/state/auth";
import {
  useMarketSnapshotSolid,
  type UseMarketSnapshotResult,
} from "../../market/useMarketSnapshotSolid";

export interface MarketSnapshotEntry {
  hook: UseMarketSnapshotResult;
  refs: number;
  dispose: () => void;
}

const entries = new Map<MarketUniverse, MarketSnapshotEntry>();

/** Three consecutive failures engage backoff; each step doubles, capped at 5 min. */
const FAILURE_LIMIT = 3;
const BACKOFF_BASE_MS = 30_000;
const BACKOFF_MAX_MS = 300_000;

const [visible, setVisible] = createSignal(true);
let visibilityBound = false;

function documentVisible(): boolean {
  return document.visibilityState !== "hidden" && !document.hidden;
}

function bindVisibility(): void {
  if (visibilityBound || typeof document === "undefined") return;
  visibilityBound = true;
  document.addEventListener("visibilitychange", () => setVisible(documentVisible()));
}

/**
 * One snapshot hook (hence one fetch and one poll timer) per universe, shared
 * by every market heatmap window showing that universe. Each window keeps its
 * own universe selector; opening a second window on the same universe adds no
 * request, and minimising the last one disposes the root so its timer stops.
 *
 * The hook owns the cadence; this hub gates it. A hidden desk has no use for a
 * 5-second market scan, and a feed returning 401s must not be retried at that
 * rate — both are expressed as `enabled` flips, which also give us exactly one
 * immediate fetch on resume without a second timer of our own.
 */
export function acquireMarketSnapshot(
  universe: MarketUniverse,
  options: { deferCacheUntilEnabled?: boolean } = {},
): MarketSnapshotEntry {
  bindVisibility();
  let entry = entries.get(universe);
  if (!entry) {
    let created!: MarketSnapshotEntry;
    const dispose = createRoot((done) => {
      const [backedOff, setBackedOff] = createSignal(false);
      let failures = 0;
      let wasLoading = false;
      let backoffTimer: ReturnType<typeof setTimeout> | null = null;
      onCleanup(() => {
        if (backoffTimer != null) clearTimeout(backoffTimer);
        backoffTimer = null;
      });

      const hook = useMarketSnapshotSolid(() => universe, {
        enabled: () => visible() && !backedOff(),
        deferCacheUntilEnabled: options.deferCacheUntilEnabled,
      });

      // The hook clears `error` at the start of every fetch, so a plain error
      // effect would only ever see one failure at a time. Count at the load ->
      // settled edge instead; a successful settle clears the streak.
      createEffect(() => {
        const loading = hook.isLoading();
        const error = hook.error();
        if (loading) {
          wasLoading = true;
          return;
        }
        if (!wasLoading) return;
        wasLoading = false;
        if (!error) {
          failures = 0;
          return;
        }
        failures += 1;
        if (failures < FAILURE_LIMIT || backoffTimer != null) return;
        const delay = Math.min(
          BACKOFF_BASE_MS * 2 ** (failures - FAILURE_LIMIT),
          BACKOFF_MAX_MS,
        );
        failures = 0;
        setBackedOff(true);
        backoffTimer = setTimeout(() => {
          backoffTimer = null;
          setBackedOff(false);
        }, delay);
      });

      // One version-notify stream per entry, started with the root and aborted
      // on dispose (last release). A `snapshot` frame only nudges the hook's
      // existing conditional fetch (ETag revalidation, zero body on 304); the
      // poll cadence stays as the safety net, so a dead stream costs nothing.
      let streamStopped = false;
      let streamController: AbortController | null = null;
      let lastSeenVersion: string | null = null;
      let streamFallbackLogged = false;
      const logStreamFallbackOnce = (reason: string) => {
        if (streamFallbackLogged) return;
        streamFallbackLogged = true;
        console.debug(
          `[marketSnapshotHub] snapshot stream unavailable (${reason}); continuing on poll for ${universe}`,
        );
      };
      const frameVersion = (data: string): string | null => {
        try {
          const parsed = JSON.parse(data) as { version?: unknown };
          return typeof parsed.version === "string" && parsed.version !== "" ? parsed.version : null;
        } catch {
          return null;
        }
      };
      const runStream = async (): Promise<void> => {
        const url = `${API_BASE}/api/market/snapshot/stream?universe=${encodeURIComponent(universe)}`;
        while (!streamStopped) {
          const connection = new AbortController();
          streamController = connection;
          let resync = false;
          let failed = false;
          try {
            const response = await fetchWithAuth(url, {
              headers: { Accept: "text/event-stream" },
              signal: connection.signal,
            });
            if (streamStopped || connection.signal.aborted) return;
            if (response.status === 404) {
              // Gate off / old server: poll-only for this entry's lifetime.
              logStreamFallbackOnce("HTTP 404");
              return;
            }
            if (!response.ok || !response.body) {
              throw new Error(`snapshot SSE failed: HTTP ${response.status}`);
            }
            await readSseStream(
              response,
              (frame) => {
                if (streamStopped) return;
                if (frame.event === "connected") {
                  lastSeenVersion = frameVersion(frame.data);
                } else if (frame.event === "snapshot") {
                  const version = frameVersion(frame.data);
                  if (!version) return;
                  const alreadySeen = version === lastSeenVersion || version === hook.asOf();
                  lastSeenVersion = version;
                  if (!alreadySeen) hook.refresh(false);
                } else if (frame.event === "resync") {
                  resync = true;
                  connection.abort();
                }
                // heartbeat: liveness only — the poll below is the safety net.
              },
              { signal: connection.signal },
            );
          } catch {
            failed = true;
          }
          if (streamStopped) return;
          if (resync) {
            // Terminal server close: resync once, then reconnect; the new
            // `connected` frame reseeds the version.
            hook.refresh(false);
            continue;
          }
          logStreamFallbackOnce(failed ? "stream error" : "stream ended");
          return;
        }
      };
      void runStream();
      onCleanup(() => {
        streamStopped = true;
        streamController?.abort();
      });

      created = { hook, refs: 0, dispose: done };
      return done;
    });
    entry = created;
    entry.dispose = dispose;
    entries.set(universe, entry);
  }
  entry.refs += 1;
  return entry;
}

export function releaseMarketSnapshot(entry: MarketSnapshotEntry | null): void {
  if (!entry) return;
  entry.refs -= 1;
  if (entry.refs > 0) return;
  entry.dispose();
  for (const [universe, candidate] of entries) {
    if (candidate === entry) {
      entries.delete(universe);
      break;
    }
  }
}

/** Test-only teardown: no entry survives into the next desk mount. */
export function __resetMarketSnapshotHub(): void {
  for (const entry of entries.values()) entry.dispose();
  entries.clear();
  setVisible(true);
}
