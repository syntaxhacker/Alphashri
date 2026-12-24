import { createEffect, createRoot, createSignal, onCleanup, untrack, type Accessor } from "solid-js";
import type { MarketRow, MarketUniverse } from "@/types/marketScreener";
import { API_BASE } from "@/api/config";
import { readSseStream, type SseFrame } from "@/api/sse";
import {
  mapMarketRow,
  type SnapshotDeltaFrame,
  type SnapshotFullFrame,
} from "@/api/marketScreener";
import { fetchWithAuth } from "@/state/auth";
import {
  getSseLeaderState,
  startSseLeaderElection,
  subscribeSseLeader,
  type SseLeaderState,
} from "@/state/sseLeader";
import {
  MARKET_SAFETY_POLL_WHEN_HEALTHY_MS,
  useMarketSnapshotSolid,
  type UseMarketSnapshotResult,
} from "../../market/useMarketSnapshotSolid";

export interface MarketSnapshotEntry {
  hook: UseMarketSnapshotResult;
  refs: number;
  dispose: () => void;
  /** Stream health for this entry's universe (see `marketSnapshotStreamState`). */
  streamHealthy?: Accessor<boolean>;
  /** Latest version seen on this entry's stream. */
  streamVersion?: Accessor<string | null>;
  /**
   * Turns this entry's hook fetching on. A `streamOnly` acquire creates the
   * entry dormant (stream owned, hook never fetches/polls); the first data
   * acquire of the shared entry wakes it.
   */
  enableDataFetch?: () => void;
}

/** Per-universe stream signals, stable across hub entry lifetimes for a universe. */
export interface MarketSnapshotStreamState {
  healthy: Accessor<boolean>;
  version: Accessor<string | null>;
}

const entries = new Map<MarketUniverse, MarketSnapshotEntry>();

/** Three consecutive failures engage backoff; each step doubles, capped at 5 min. */
const FAILURE_LIMIT = 3;
const BACKOFF_BASE_MS = 30_000;
const BACKOFF_MAX_MS = 300_000;

/** No stream frame for this long aborts the connection and reconnects (server heartbeat is 15s). */
export const MARKET_SNAPSHOT_STREAM_WATCHDOG_MS = 35_000;
/** Stream reconnect backoff: exponential from this base, jittered, capped. */
export const MARKET_SNAPSHOT_STREAM_RECONNECT_BASE_MS = 6_000;
export const MARKET_SNAPSHOT_STREAM_RECONNECT_MAX_MS = 30_000;

interface StreamStateRecord {
  healthy: Accessor<boolean>;
  setHealthy: (value: boolean) => void;
  version: Accessor<string | null>;
  setVersion: (value: string | null) => void;
}

const streamStates = new Map<MarketUniverse, StreamStateRecord>();

function streamStateFor(universe: MarketUniverse): StreamStateRecord {
  let record = streamStates.get(universe);
  if (!record) {
    const [healthy, setHealthy] = createSignal(false);
    const [version, setVersion] = createSignal<string | null>(null);
    record = { healthy, setHealthy, version, setVersion };
    streamStates.set(universe, record);
  }
  return record;
}

/**
 * Per-universe stream state. `healthy` is true only while the stream is
 * connected, a frame arrived within `MARKET_SNAPSHOT_STREAM_WATCHDOG_MS`, and
 * the hub is not in fetch-failure backoff. `version` is the latest version
 * seen on the stream (connected seed, snapshot, or delta frame).
 */
export function marketSnapshotStreamState(
  universe: MarketUniverse,
): MarketSnapshotStreamState {
  const record = streamStateFor(universe);
  return { healthy: record.healthy, version: record.version };
}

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
 *
 * A `streamOnly` acquire owns just the SSE lifetime + stream state: the entry
 * hook stays dormant because the consumer runs its own data hook for the same
 * universe, and a second mount fetch for it would only duplicate that hook's
 * request. The first ordinary acquire of the shared entry wakes the hook.
 */
export function acquireMarketSnapshot(
  universe: MarketUniverse,
  options: { deferCacheUntilEnabled?: boolean; streamOnly?: boolean } = {},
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

      const streamState = streamStateFor(universe);
      streamState.setHealthy(false);
      streamState.setVersion(null);
      const [leaderState, setLeaderState] = createSignal<SseLeaderState>(getSseLeaderState());
      const stopLeaderElection = startSseLeaderElection();
      const unsubscribeLeader = subscribeSseLeader((next) => setLeaderState(next));
      setLeaderState(getSseLeaderState());
      const [dataWanted, setDataWanted] = createSignal(!options.streamOnly);
      const hook = useMarketSnapshotSolid(() => universe, {
        enabled: () => dataWanted() && visible() && !backedOff(),
        deferCacheUntilEnabled: options.deferCacheUntilEnabled,
        // Same wire format (hence same URL/cache key) as the Market panel, so
        // hub and panel conditional fetches share one payload-cache entry.
        wireFormat: "columns",
        streamHealthy: streamState.healthy,
        safetyPollWhenHealthyMs: MARKET_SAFETY_POLL_WHEN_HEALTHY_MS,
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

      // One stream per entry, started with the root and aborted on dispose
      // (last release). Full/delta frames are applied to the hook directly;
      // legacy version-only `snapshot` frames nudge its conditional fetch
      // (ETag revalidation, zero body on 304). Reconnects back off
      // exponentially (404 gate-off stays terminal poll-only), and a watchdog
      // aborts any connection that goes quiet past the window below.
      let streamStopped = false;
      let streamAllowed = false;
      let streamTerminal = false;
      let streamLoopId = 0;
      let streamController: AbortController | null = null;
      let lastSeenVersion: string | null = null;
      let lastSequence: number | null = null;
      let streamConnected = false;
      let streamLastFrameAt = 0;
      let streamFallbackLogged = false;
      let watchdogTimer: ReturnType<typeof setTimeout> | null = null;
      let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
      let resolveReconnectWait: (() => void) | null = null;
      const logStreamFallbackOnce = (reason: string) => {
        if (streamFallbackLogged) return;
        streamFallbackLogged = true;
        console.debug(
          `[marketSnapshotHub] snapshot stream unavailable (${reason}); continuing on poll for ${universe}`,
        );
      };
      const publishStreamHealth = () => {
        streamState.setHealthy(
          streamConnected &&
            !untrack(backedOff) &&
            Date.now() - streamLastFrameAt < MARKET_SNAPSHOT_STREAM_WATCHDOG_MS,
        );
      };
      createEffect(() => {
        backedOff();
        publishStreamHealth();
      });
      const clearWatchdog = () => {
        if (watchdogTimer != null) {
          clearTimeout(watchdogTimer);
          watchdogTimer = null;
        }
      };
      const frameRecord = (data: string): Record<string, unknown> | null => {
        try {
          const parsed = JSON.parse(data) as unknown;
          return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)
            ? (parsed as Record<string, unknown>)
            : null;
        } catch {
          return null;
        }
      };
      const strField = (rec: Record<string, unknown>, key: string): string | null =>
        typeof rec[key] === "string" && rec[key] !== "" ? (rec[key] as string) : null;
      const numField = (rec: Record<string, unknown>, key: string): number | null =>
        typeof rec[key] === "number" && Number.isFinite(rec[key] as number)
          ? (rec[key] as number)
          : null;
      // Stream rows arrive in REST wire shape (snake_case) unless the producer
      // already emits mapped rows; map only the recognisably raw ones.
      const RAW_ROW_KEYS = [
        "relative_volume",
        "market_cap_cr",
        "market_cap_usd_b",
        "cap_tier",
        "change_1m",
        "change_5m",
        "perf_w",
        "perf_1m",
        "high_52w",
        "low_52w",
        "pos_52w",
        "pe_ratio",
        "avg_volume",
        "value_traded",
        "to_52w_high_pct",
        "from_52w_low_pct",
        "sma_count",
      ] as const;
      const normalizeStreamRows = (value: unknown): MarketRow[] => {
        if (!Array.isArray(value)) return [];
        // Already-mapped rows (camelCase producers) need no rebuild: mapping
        // every frame would allocate a fresh array per notify for nothing.
        const needsMapping = value.some(
          (row) =>
            row !== null &&
            typeof row === "object" &&
            RAW_ROW_KEYS.some((key) => key in (row as Record<string, unknown>)),
        );
        if (!needsMapping) return value as MarketRow[];
        return value.map((row) => {
          if (row === null || typeof row !== "object") return row as MarketRow;
          const rec = row as Record<string, unknown>;
          return RAW_ROW_KEYS.some((key) => key in rec)
            ? mapMarketRow(rec as Parameters<typeof mapMarketRow>[0])
            : (rec as unknown as MarketRow);
        });
      };
      const stringDeletes = (value: unknown): string[] => {
        if (!Array.isArray(value)) return [];
        // The wire already sends strings: hand the frame's own array through
        // instead of filtering a copy on every notify.
        return value.every((item) => typeof item === "string")
          ? (value as string[])
          : value.filter((item): item is string => typeof item === "string");
      };
      const frameAggregates = (rec: Record<string, unknown>) =>
        rec.aggregates !== null && typeof rec.aggregates === "object"
          ? (rec.aggregates as SnapshotFullFrame["aggregates"])
          : null;
      const frameFacets = (rec: Record<string, unknown>) =>
        rec.facets !== null && typeof rec.facets === "object"
          ? (rec.facets as SnapshotFullFrame["facets"])
          : null;
      const runStream = async (loopId: number): Promise<void> => {
        const url = `${API_BASE}/api/market/snapshot/stream?universe=${encodeURIComponent(universe)}`;
        let reconnectAttempt = 0;
        while (!streamStopped && streamAllowed && loopId === streamLoopId) {
          const connection = new AbortController();
          streamController = connection;
          let resync = false;
          let failed = false;
          let terminal404 = false;
          let watchdogFired = false;
          const armWatchdog = () => {
            clearWatchdog();
            watchdogTimer = setTimeout(() => {
              watchdogTimer = null;
              watchdogFired = true;
              streamConnected = false;
              publishStreamHealth();
              connection.abort();
            }, MARKET_SNAPSHOT_STREAM_WATCHDOG_MS);
          };
          try {
            const response = await fetchWithAuth(url, {
              headers: { Accept: "text/event-stream" },
              signal: connection.signal,
            });
            if (streamStopped || !streamAllowed || loopId !== streamLoopId || connection.signal.aborted) return;
            if (response.status === 404) {
              // Gate off / old server: poll-only for this entry's lifetime.
              terminal404 = true;
              streamTerminal = true;
              logStreamFallbackOnce("HTTP 404");
            } else {
              if (!response.ok || !response.body) {
                throw new Error(`snapshot SSE failed: HTTP ${response.status}`);
              }
              reconnectAttempt = 0;
              streamConnected = true;
              streamLastFrameAt = Date.now();
              armWatchdog();
              publishStreamHealth();
              await readSseStream(
                response,
                (frame: SseFrame) => {
                  if (streamStopped || !streamAllowed || loopId !== streamLoopId) return;
                  streamLastFrameAt = Date.now();
                  streamConnected = true;
                  armWatchdog();
                  publishStreamHealth();
                  if (frame.event === "connected") {
                    const rec = frameRecord(frame.data);
                    const version = rec ? strField(rec, "version") : null;
                    const sequence = rec ? numField(rec, "sequence") : null;
                    lastSeenVersion = version;
                    if (sequence !== null) lastSequence = sequence;
                    streamState.setVersion(version);
                  } else if (frame.event === "snapshot") {
                    const rec = frameRecord(frame.data);
                    if (!rec) return;
                    const version = strField(rec, "version");
                    const sequence = numField(rec, "sequence");
                    if (Array.isArray(rec.rows) && version && sequence !== null) {
                      if (lastSequence !== null && sequence <= lastSequence) return;
                      const rows = normalizeStreamRows(rec.rows);
                      const full: SnapshotFullFrame = {
                        version,
                        sequence,
                        as_of: strField(rec, "as_of") ?? version,
                        total: numField(rec, "total") ?? rows.length,
                        rows,
                        aggregates: frameAggregates(rec),
                        facets: frameFacets(rec),
                        universe,
                      };
                      if (hook.applyExternalFrame(full)) {
                        lastSeenVersion = version;
                        lastSequence = sequence;
                        streamState.setVersion(version);
                      }
                      return;
                    }
                    // Legacy version-only frame: nudge the conditional fetch.
                    if (!version) return;
                    const alreadySeen =
                      version === lastSeenVersion ||
                      version === hook.asOf() ||
                      version === hook.snapshotVersion();
                    lastSeenVersion = version;
                    streamState.setVersion(version);
                    if (!alreadySeen) hook.refresh(false);
                  } else if (frame.event === "snapshot_delta") {
                    const rec = frameRecord(frame.data);
                    if (!rec) return;
                    const version = strField(rec, "version");
                    const sequence = numField(rec, "sequence");
                    const baseVersion = strField(rec, "base_version");
                    const currentVersion =
                      hook.snapshotVersion() ?? hook.asOf() ?? lastSeenVersion;
                    const chainOk =
                      version !== null &&
                      sequence !== null &&
                      baseVersion !== null &&
                      baseVersion === currentVersion &&
                      (lastSequence === null || sequence === lastSequence + 1);
                    if (!chainOk) {
                      resync = true;
                      connection.abort();
                      return;
                    }
                    const delta: SnapshotDeltaFrame = {
                      version: version as string,
                      sequence: sequence as number,
                      base_version: baseVersion as string,
                      as_of: strField(rec, "as_of") ?? (version as string),
                      total: numField(rec, "total") ?? hook.total(),
                      upserts: normalizeStreamRows(rec.upserts),
                      deletes: stringDeletes(rec.deletes),
                      aggregates: frameAggregates(rec),
                      facets: frameFacets(rec),
                      universe,
                    };
                    if (hook.applyExternalFrame(delta)) {
                      lastSeenVersion = version;
                      lastSequence = sequence;
                      streamState.setVersion(version);
                    } else {
                      resync = true;
                      connection.abort();
                    }
                  } else if (frame.event === "resync") {
                    resync = true;
                    connection.abort();
                  }
                  // heartbeat: liveness only (watchdog re-armed above).
                },
                { signal: connection.signal },
              );
            }
          } catch {
            failed = true;
          }
          clearWatchdog();
          if (streamStopped || !streamAllowed || loopId !== streamLoopId) return;
          streamConnected = false;
          publishStreamHealth();
          if (terminal404) return;
          if (resync) {
            // Terminal server close (or a broken delta chain): refetch once,
            // then reconnect immediately; the new `connected` frame reseeds
            // version/sequence, so the next delta must chain from it.
            lastSequence = null;
            hook.refresh(false);
            continue;
          }
          logStreamFallbackOnce(
            failed ? "stream error" : watchdogFired ? "stream watchdog timeout" : "stream ended",
          );
          const capped = Math.min(
            MARKET_SNAPSHOT_STREAM_RECONNECT_BASE_MS * 2 ** reconnectAttempt,
            MARKET_SNAPSHOT_STREAM_RECONNECT_MAX_MS,
          );
          reconnectAttempt += 1;
          const delay = Math.min(
            capped * (0.9 + Math.random() * 0.4),
            MARKET_SNAPSHOT_STREAM_RECONNECT_MAX_MS,
          );
          await new Promise<void>((resolve) => {
            let settled = false;
            const finish = () => {
              if (settled) return;
              settled = true;
              resolveReconnectWait = null;
              resolve();
            };
            resolveReconnectWait = finish;
            reconnectTimer = setTimeout(() => {
              reconnectTimer = null;
              finish();
            }, delay);
          });
        }
      };
      const stopStreamLoop = () => {
        streamAllowed = false;
        streamLoopId += 1;
        streamController?.abort();
        streamController = null;
        clearWatchdog();
        if (reconnectTimer != null) {
          clearTimeout(reconnectTimer);
          reconnectTimer = null;
        }
        const finishWait = resolveReconnectWait;
        resolveReconnectWait = null;
        finishWait?.();
        streamConnected = false;
        streamState.setHealthy(false);
      };
      const reconcileStream = (leader: SseLeaderState) => {
        const allowed =
          !streamStopped &&
          !streamTerminal &&
          visible() &&
          leader.isLeader &&
          leader.visible;
        if (allowed) {
          if (!streamAllowed) {
            streamAllowed = true;
            const loopId = ++streamLoopId;
            void runStream(loopId);
          }
        } else {
          stopStreamLoop();
        }
      };
      createEffect(() => {
        reconcileStream(leaderState());
      });
      reconcileStream(leaderState());
      onCleanup(() => {
        streamStopped = true;
        stopStreamLoop();
        unsubscribeLeader();
        stopLeaderElection();
      });

      created = {
        hook,
        refs: 0,
        dispose: done,
        streamHealthy: streamState.healthy,
        streamVersion: streamState.version,
        enableDataFetch: () => setDataWanted(true),
      };
      return done;
    });
    entry = created;
    entry.dispose = dispose;
    entries.set(universe, entry);
  }
  // A data consumer sharing a stream-only entry wakes its hook; a stream-only
  // acquire of an already-fetching entry never downgrades it.
  if (!options.streamOnly) entry.enableDataFetch?.();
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
  for (const record of streamStates.values()) {
    record.setHealthy(false);
    record.setVersion(null);
  }
  streamStates.clear();
  setVisible(true);
}
