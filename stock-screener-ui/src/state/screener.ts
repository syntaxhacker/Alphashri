import { createSubscriber } from "./createSubscriber";
import {
  fetchSwing52wPayload,
  normalizeSwing52wPayload,
  SWING_52W_HIGH_SECTION,
  SWING_52W_LOW_SECTION,
  type FetchSwing52wParams,
  type Swing52wExpectancyEvidence,
  type Swing52wHonesty,
  type Swing52wPayload,
  type Swing52wSectionData,
  type Swing52wSwingGate,
} from "../api/screener";
import { isAbortError } from "../api/apiError";

export interface Swing52wStoreState {
  high: Swing52wSectionData;
  low: Swing52wSectionData;
  honesty: Swing52wHonesty;
  isLoading: boolean;
  error: string | null;
  loaded: boolean;
}

export const EMPTY_SWING52W_HONESTY: Swing52wHonesty = {
  source: null,
  as_of: null,
  delay_label: null,
  stale: false,
  stale_reason: null,
  range_updated_at: null,
  warning: null,
};

function emptySection(id: "high" | "low"): Swing52wSectionData {
  return {
    id,
    label: id === "high" ? SWING_52W_HIGH_SECTION : SWING_52W_LOW_SECTION,
    rows: [],
    trade_expression: null,
    expectancy_evidence: null,
    swing_gate: null,
  };
}

export function emptySwing52wState(): Swing52wStoreState {
  return {
    high: emptySection("high"),
    low: emptySection("low"),
    honesty: { ...EMPTY_SWING52W_HONESTY },
    isLoading: false,
    error: null,
    loaded: false,
  };
}

export let swing52wState: Swing52wStoreState = emptySwing52wState();

const { subscribe: subscribeSwing52w, notify: notifySwing52w } = createSubscriber();
export { subscribeSwing52w };

function commit(next: Swing52wStoreState): void {
  swing52wState = next;
  notifySwing52w();
}

export function setSwing52wPayload(payload: Swing52wPayload | null, screener?: string | null): void {
  const normalized = normalizeSwing52wPayload(payload, screener);
  commit({
    high: normalized.high,
    low: normalized.low,
    honesty: normalized.honesty,
    isLoading: false,
    error: null,
    loaded: true,
  });
}

export function setSwing52wLoading(isLoading: boolean): void {
  commit({ ...swing52wState, isLoading });
}

export function setSwing52wError(error: string | null): void {
  commit({ ...swing52wState, isLoading: false, error, loaded: true });
}

export function resetSwing52w(): void {
  ++loadSequence;
  inFlight?.abort();
  inFlight = null;
  commit(emptySwing52wState());
}

let inFlight: AbortController | null = null;
let loadSequence = 0;

/** Single-flight load with abort + sequence guard so a slow response cannot overwrite a newer switch. */
export async function loadSwing52w(params: FetchSwing52wParams = {}): Promise<void> {
  inFlight?.abort();
  const controller = new AbortController();
  inFlight = controller;
  const seq = ++loadSequence;
  setSwing52wLoading(true);
  try {
    const payload = await fetchSwing52wPayload({ ...params, signal: controller.signal });
    if (seq !== loadSequence) return;
    setSwing52wPayload(payload, params.screener);
  } catch (error) {
    if (seq !== loadSequence || isAbortError(error)) return;
    setSwing52wError(error instanceof Error ? error.message : "Failed to load 52W swing screener");
  } finally {
    if (seq === loadSequence) {
      inFlight = null;
      if (swing52wState.isLoading) setSwing52wLoading(false);
    }
  }
}

/** Null/unavailable indicators render "—", never a fabricated 0. */
export function formatSwingIndicator(
  value: number | null | undefined,
  digits = 2,
  suffix = "",
): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "—";
  return `${value.toFixed(digits)}${suffix}`;
}

export interface SwingGateBadge {
  label: string;
  tone: "success" | "error" | "muted";
}

/** Only the HIGH cash-long surface can show a pass/fail badge; an absent gate is never a pass. */
export function swingGateBadge(gate: Swing52wSwingGate | null | undefined): SwingGateBadge {
  if (gate == null || gate.passed == null || typeof gate.passed !== "boolean") {
    return { label: "Gate —", tone: "muted" };
  }
  return gate.passed
    ? { label: "Gate PASS", tone: "success" }
    : { label: "Gate FAIL", tone: "error" };
}

export function swingEvidenceSummary(evidence: Swing52wExpectancyEvidence | null): string | null {
  if (!evidence) return null;
  const parts: string[] = [];
  const train = swingEvidenceValue(evidence.train);
  const heldout = swingEvidenceValue(evidence.heldout ?? evidence.held_out);
  const full = swingEvidenceValue(evidence.full);
  if (train !== null) parts.push(`Train ${train}`);
  if (heldout !== null) parts.push(`Held-out ${heldout}`);
  if (full !== null) parts.push(`Full ${full}`);
  return parts.length > 0 ? parts.join(" · ") : null;
}

function swingEvidenceValue(value: Swing52wExpectancyEvidence["train"]): string | null {
  if (typeof value === "number") return Number.isFinite(value) ? `${value > 0 ? "+" : ""}${value.toFixed(3)}%` : null;
  if (!value || typeof value !== "object") return null;
  const pct = value.expectancy_pct ?? value.mean_pct;
  if (typeof pct !== "number" || !Number.isFinite(pct)) return null;
  return `${pct > 0 ? "+" : ""}${pct.toFixed(3)}%`;
}

export function swingHonestyItems(honesty: Swing52wHonesty): Array<{ label: string; value: string }> {
  const dash = "—";
  return [
    { label: "Source", value: honesty.source || dash },
    { label: "As of", value: honesty.as_of || dash },
    { label: "Delay", value: honesty.delay_label || dash },
    { label: "Range updated", value: honesty.range_updated_at || dash },
  ];
}
