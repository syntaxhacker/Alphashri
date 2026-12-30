/**
 * Abnormal Radar subscriber store for `/screener/abnormal`.
 *
 * Each request kind (scan/events/playbook) has its own generation and controller:
 * switching universe, filters or symbol aborts the superseded flight and makes
 * its late response a no-op, so a stale universe/symbol can never paint over
 * newer state.
 */

import { isAbortError } from "../api/apiError";
import {
  fetchAbnormalEvents,
  fetchAbnormalPlaybook,
  fetchAbnormalScan,
  type AbnormalEventRow,
  type AbnormalEventsResponse,
  type AbnormalPlaybook,
  type AbnormalScanResponse,
} from "../api/abnormalRadar";
import { createSubscriber } from "./createSubscriber";
import { onSessionReset } from "./session";

const { subscribe, notify } = createSubscriber();
export { subscribe };

export interface AbnormalRadarState {
  scan: AbnormalScanResponse | null;
  events: AbnormalEventRow[];
  eventsResponse: AbnormalEventsResponse | null;
  playbook: AbnormalPlaybook | null;
  loading: boolean;
  error: string | null;
  selectedSymbol: string | null;
}

export let scan: AbnormalScanResponse | null = null;
export let events: AbnormalEventRow[] = [];
export let eventsResponse: AbnormalEventsResponse | null = null;
export let playbook: AbnormalPlaybook | null = null;
export let loading = false;
export let error: string | null = null;
export let selectedSymbol: string | null = null;

type LoadKind = "scan" | "events" | "playbook";

const active = new Set<LoadKind>();
let scanGeneration = 0;
let eventsGeneration = 0;
let playbookGeneration = 0;
let scanController: AbortController | null = null;
let eventsController: AbortController | null = null;
let playbookController: AbortController | null = null;

const FALLBACK_ERROR = "Failed to load abnormal radar data";

export function getAbnormalRadarState(): AbnormalRadarState {
  return { scan, events, eventsResponse, playbook, loading, error, selectedSymbol };
}

function patch(next: Partial<AbnormalRadarState>): void {
  let changed = false;
  if ("scan" in next && !Object.is(scan, next.scan)) {
    scan = next.scan ?? null;
    changed = true;
  }
  if ("events" in next && !Object.is(events, next.events)) {
    events = next.events ?? [];
    changed = true;
  }
  if ("eventsResponse" in next && !Object.is(eventsResponse, next.eventsResponse)) {
    eventsResponse = next.eventsResponse ?? null;
    changed = true;
  }
  if ("playbook" in next && !Object.is(playbook, next.playbook)) {
    playbook = next.playbook ?? null;
    changed = true;
  }
  if ("loading" in next && !Object.is(loading, next.loading)) {
    loading = Boolean(next.loading);
    changed = true;
  }
  if ("error" in next && !Object.is(error, next.error)) {
    error = next.error ?? null;
    changed = true;
  }
  if ("selectedSymbol" in next && !Object.is(selectedSymbol, next.selectedSymbol)) {
    selectedSymbol = next.selectedSymbol ?? null;
    changed = true;
  }
  if (changed) notify();
}

function errorMessage(err: unknown): string {
  return err instanceof Error && err.message ? err.message : FALLBACK_ERROR;
}

function syncLoading(): void {
  patch({ loading: active.size > 0 });
}

function abort(kind: LoadKind): void {
  if (kind === "scan") {
    scanController?.abort();
    scanController = null;
  } else if (kind === "events") {
    eventsController?.abort();
    eventsController = null;
  } else {
    playbookController?.abort();
    playbookController = null;
  }
}

function normalizeSymbol(value: string | null | undefined): string | null {
  const clean = (value ?? "").trim().toUpperCase();
  return clean || null;
}

/** Selecting a different symbol drops any in-flight or painted playbook for the old one. */
export function setSelectedSymbol(symbol: string | null): void {
  const next = normalizeSymbol(symbol);
  if (Object.is(selectedSymbol, next)) return;
  playbookGeneration += 1;
  abort("playbook");
  active.delete("playbook");
  patch({ selectedSymbol: next, playbook: null });
  syncLoading();
}

export async function loadScan(
  params: { universe?: string; severity?: string; state?: string } = {},
): Promise<void> {
  const generation = ++scanGeneration;
  abort("scan");
  const controller = new AbortController();
  scanController = controller;
  active.add("scan");
  patch({ loading: true, error: null });
  try {
    const result = await fetchAbnormalScan({ ...params, signal: controller.signal });
    if (generation !== scanGeneration || controller.signal.aborted) return;
    patch({ scan: result, error: null });
  } catch (err) {
    if (generation !== scanGeneration || controller.signal.aborted || isAbortError(err)) return;
    patch({ error: errorMessage(err) });
  } finally {
    if (generation === scanGeneration) {
      if (scanController === controller) scanController = null;
      active.delete("scan");
      syncLoading();
    }
  }
}

export async function loadEvents(
  params: { symbol?: string; severity?: string; limit?: number; offset?: number } = {},
): Promise<void> {
  const generation = ++eventsGeneration;
  abort("events");
  const controller = new AbortController();
  eventsController = controller;
  active.add("events");
  patch({ loading: true, error: null });
  try {
    const result = await fetchAbnormalEvents({ ...params, signal: controller.signal });
    if (generation !== eventsGeneration || controller.signal.aborted) return;
    patch({ events: result.items, eventsResponse: result, error: null });
  } catch (err) {
    if (generation !== eventsGeneration || controller.signal.aborted || isAbortError(err)) return;
    patch({ error: errorMessage(err) });
  } finally {
    if (generation === eventsGeneration) {
      if (eventsController === controller) eventsController = null;
      active.delete("events");
      syncLoading();
    }
  }
}

export async function loadPlaybook(symbol?: string): Promise<void> {
  const target = normalizeSymbol(symbol ?? selectedSymbol);
  if (!target) {
    patch({ error: "Select a symbol to load its playbook" });
    return;
  }
  setSelectedSymbol(target);
  const generation = ++playbookGeneration;
  abort("playbook");
  const controller = new AbortController();
  playbookController = controller;
  active.add("playbook");
  patch({ loading: true, error: null });
  try {
    const result = await fetchAbnormalPlaybook(target, controller.signal);
    if (generation !== playbookGeneration || controller.signal.aborted) return;
    patch({ playbook: result, error: null });
  } catch (err) {
    if (generation !== playbookGeneration || controller.signal.aborted || isAbortError(err)) return;
    patch({ error: errorMessage(err) });
  } finally {
    if (generation === playbookGeneration) {
      if (playbookController === controller) playbookController = null;
      active.delete("playbook");
      syncLoading();
    }
  }
}

/** Abort every in-flight request and restore the initial state. */
export function clear(): void {
  scanGeneration += 1;
  eventsGeneration += 1;
  playbookGeneration += 1;
  abort("scan");
  abort("events");
  abort("playbook");
  active.clear();
  patch({
    scan: null,
    events: [],
    eventsResponse: null,
    playbook: null,
    loading: false,
    error: null,
    selectedSymbol: null,
  });
}

export const __resetAbnormalRadar = clear;

onSessionReset(clear);
