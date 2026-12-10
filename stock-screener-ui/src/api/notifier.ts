/**
 * Global notifier client — PLAN §2.4 endpoints under `/api/notifications`.
 *
 * Transport + defensive normalization only (catalysts.ts idiom): polling,
 * unread state and toasts live in `src/state/notifierStore.ts`. Every GET goes
 * through `fetchWithAuth`; mutating calls clear the ETag cache so the next
 * read cannot revalidate against pre-ack state.
 */

import { fetchWithAuth } from "../state/auth";
import { ApiError, apiErrorFromResponse } from "./apiError";
import { API_BASE } from "./config";

export type NotifierSeverity = "info" | "warning" | "high" | "critical";

export const NOTIFIER_SEVERITIES = ["info", "warning", "high", "critical"] as const satisfies readonly NotifierSeverity[];

/** Rank for severity floors/toast gating; unknown severities rank below info. */
export function notifierSeverityRank(severity: string): number {
  return (NOTIFIER_SEVERITIES as readonly string[]).indexOf(severity);
}

export interface NotifierEvent {
  id: number;
  uuid: string | null;
  event_type: string;
  entity_kind: string;
  entity_id: string;
  symbol: string | null;
  sector: string | null;
  direction: string | null;
  severity: NotifierSeverity;
  title: string;
  body: string | null;
  /** Detector evidence parsed from `payload_json`; `{}` when absent/unparseable. */
  payload: Record<string, unknown>;
  /** Raw stored evidence text ("" when the backend sent an object or nothing). */
  payload_json: string;
  dedupe_key: string | null;
  user_id: number | null;
  source_job_id: string | null;
  occurred_at: string | null;
  created_at: string | null;
  updated_at: string | null;
  /** Per-user read state for the caller (plan §2.3 `notifier_reads`). */
  read: boolean;
  read_at: string | null;
}

export interface NotifierEventsParams {
  /** Opaque cursor from a previous response's `next_cursor` (older-page paging). */
  cursor?: string | null;
  limit?: number;
  type?: string;
  entity_kind?: string;
  unread_only?: boolean;
}

export interface NotifierEventsResponse {
  events: NotifierEvent[];
  unread_count: number;
  next_cursor: string | null;
}

export interface NotifierUnreadCountResponse {
  unread: number;
  today_count: number;
}

export interface NotifierAckResponse {
  id: number;
  read: boolean;
  read_at: string | null;
}

export interface NotifierReadAllResponse {
  acked: number;
}

export interface NotifierTypePref {
  enabled: boolean;
  min_severity: NotifierSeverity;
  toast: boolean;
  telegram: boolean;
}

/** Plan §2.5 `NotifierPrefsV1`: per-type delivery prefs + global switches. */
export interface NotifierPrefs {
  types: Record<string, NotifierTypePref>;
  cooldown_scale: number;
  /** Masked (`••••1234`) on reads; settable only via PUT. Never a raw credential here. */
  telegram_chat_ref: string | null;
}

export interface NotifierCatalogType {
  event_type: string;
  label: string;
  entity_kind: string | null;
  severity: NotifierSeverity;
  default_enabled: boolean;
  description: string | null;
  thresholds: Record<string, unknown> | null;
}

export interface NotifierCatalogResponse {
  types: NotifierCatalogType[];
}

const BASE = `${API_BASE}/api/notifications`;

type Raw = Record<string, unknown>;

function asObject(value: unknown): Raw | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Raw)
    : null;
}

function num(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const n = typeof value === "string" ? Number(value) : value;
  return typeof n === "number" && Number.isFinite(n) ? n : null;
}

function boundedCount(value: unknown): number | null {
  const n = num(value);
  return n === null ? null : Math.max(0, Math.trunc(n));
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value : null;
}

function boolOr(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback;
}

function severityOr(value: unknown, fallback: NotifierSeverity): NotifierSeverity {
  const candidate = text(value);
  return candidate !== null && notifierSeverityRank(candidate) >= 0
    ? (candidate as NotifierSeverity)
    : fallback;
}

function requiredText(value: unknown, path: string): string {
  const found = text(value);
  if (found === null) {
    throw new Error(`Notifier payload is malformed: ${path} is missing`);
  }
  return found;
}

/**
 * One GET-ETag entry per URL (marketScreener.ts:615-637 precedent): a later
 * poll revalidates with `If-None-Match` and a 304 returns the cached body
 * instead of re-downloading. Entries exist only when the backend sends an
 * ETag — plan §2.5 notes the user_configs scope machinery supplies them.
 */
const etagCache = new Map<string, { etag: string; body: unknown }>();

/** Test/transport hygiene: forget cached validators (also runs after mutations). */
export function resetNotifierApiCache(): void {
  etagCache.clear();
}

async function readJsonBody(response: Response, label: string): Promise<unknown> {
  if (typeof response.text === "function") {
    const raw = await response.text();
    if (raw.trim() === "") return {};
    try {
      return JSON.parse(raw) as unknown;
    } catch {
      throw new Error(`${label} response was not valid JSON`);
    }
  }
  return response.json() as Promise<unknown>;
}

async function fetchNotifierGetJson(url: string, label: string, signal?: AbortSignal): Promise<unknown> {
  const cached = etagCache.get(url);
  const init: RequestInit = {
    ...(signal ? { signal } : {}),
    ...(cached ? { headers: { "If-None-Match": cached.etag } } : {}),
  };
  const response = await fetchWithAuth(url, init);
  // 304 is not `ok`, so it must be checked before the error delegation,
  // which would consume a body that does not exist (marketScreener.ts:655-657).
  if (response.status === 304) {
    if (!cached) {
      throw new ApiError(`${label} returned an invalid response (HTTP 304 with no cached result)`, 304);
    }
    return cached.body;
  }
  if (!response.ok) {
    throw await apiErrorFromResponse(response, label);
  }
  const body = await readJsonBody(response, label);
  const etag = response.headers?.get?.("ETag") ?? null;
  if (etag !== null && etag !== "") {
    etagCache.set(url, { etag, body });
  } else {
    etagCache.delete(url);
  }
  return body;
}

async function fetchNotifierMutationJson(
  url: string,
  method: "POST" | "PUT",
  body: unknown,
  label: string,
  signal?: AbortSignal,
): Promise<unknown> {
  const response = await fetchWithAuth(url, {
    method,
    ...(signal ? { signal } : {}),
    body: JSON.stringify(body ?? {}),
  });
  if (!response.ok) {
    throw await apiErrorFromResponse(response, label);
  }
  // A successful ack/prefs write changes every read below it; never let a
  // cached validator answer the next GET with pre-mutation state.
  etagCache.clear();
  return readJsonBody(response, label);
}

function parsePayload(raw: unknown): { payload: Record<string, unknown>; payloadJson: string } {
  if (typeof raw === "string") {
    if (raw.trim() === "") return { payload: {}, payloadJson: raw };
    try {
      const parsed = asObject(JSON.parse(raw) as unknown);
      return { payload: parsed ?? {}, payloadJson: raw };
    } catch {
      return { payload: {}, payloadJson: raw };
    }
  }
  const object = asObject(raw);
  if (object !== null) {
    return { payload: object, payloadJson: JSON.stringify(object) };
  }
  return { payload: {}, payloadJson: "" };
}

/**
 * An event without an id/type/entity/title cannot be rendered, linked or
 * acked — reject the payload instead of fabricating a partial event
 * (catalysts.ts normalizeRow precedent). Unknown severities degrade to
 * `info` so a new backend severity never blanks the whole feed.
 */
export function normalizeNotifierEvent(raw: unknown, index: number): NotifierEvent {
  const row = asObject(raw);
  const path = `events[${index}]`;
  if (!row) throw new Error(`Notifier payload is malformed: ${path} must be an object`);
  const id = boundedCount(row.id);
  if (id === null) {
    throw new Error(`Notifier payload is malformed: ${path}.id is missing`);
  }
  const { payload, payloadJson } = parsePayload(row.payload_json ?? row.payload);
  const sector = text(row.sector);
  const symbol = text(row.symbol);
  return {
    id,
    uuid: text(row.uuid),
    event_type: requiredText(row.event_type ?? row.type ?? row.eventType, `${path}.event_type`),
    entity_kind:
      text(row.entity_kind ?? row.entityKind) ?? (sector !== null ? "sector" : "symbol"),
    entity_id: requiredText(
      row.entity_id ?? row.entityId ?? symbol ?? sector,
      `${path}.entity_id`,
    ),
    symbol,
    sector,
    direction: text(row.direction),
    severity: severityOr(row.severity, "info"),
    title: requiredText(row.title, `${path}.title`),
    body: text(row.body),
    payload,
    payload_json: payloadJson,
    dedupe_key: text(row.dedupe_key ?? row.dedupeKey),
    user_id: boundedCount(row.user_id ?? row.userId),
    source_job_id: text(row.source_job_id ?? row.sourceJobId),
    occurred_at: text(row.occurred_at ?? row.occurredAt),
    created_at: text(row.created_at ?? row.createdAt),
    updated_at: text(row.updated_at ?? row.updatedAt),
    read: boolOr(row.read ?? row.is_read ?? row.isRead, false),
    read_at: text(row.read_at ?? row.readAt),
  };
}

export function parseNotifierEventsResponse(raw: unknown): NotifierEventsResponse {
  const payload = asObject(raw);
  if (!payload) {
    throw new Error("Notifier payload is malformed: expected an object");
  }
  const rows = payload.events ?? payload.items;
  if (!Array.isArray(rows)) {
    throw new Error("Notifier payload is malformed: events must be an array");
  }
  const events = rows.map((row, index) => normalizeNotifierEvent(row, index));
  return {
    events,
    unread_count:
      boundedCount(payload.unread_count ?? payload.unreadCount ?? payload.unread) ??
      events.filter((event) => !event.read).length,
    next_cursor: text(payload.next_cursor ?? payload.nextCursor),
  };
}

export function parseNotifierUnreadCount(raw: unknown): NotifierUnreadCountResponse {
  const payload = asObject(raw);
  if (!payload) {
    throw new Error("Notifier payload is malformed: expected an object");
  }
  return {
    unread: boundedCount(payload.unread ?? payload.unread_count ?? payload.unreadCount) ?? 0,
    today_count: boundedCount(payload.today_count ?? payload.todayCount) ?? 0,
  };
}

function parseNotifierAck(raw: unknown, fallbackId: number): NotifierAckResponse {
  const payload = asObject(raw) ?? {};
  return {
    id: boundedCount(payload.id) ?? fallbackId,
    read: boolOr(payload.read, true),
    read_at: text(payload.read_at ?? payload.readAt),
  };
}

function parseNotifierReadAll(raw: unknown): NotifierReadAllResponse {
  const payload = asObject(raw) ?? {};
  return { acked: boundedCount(payload.acked) ?? 0 };
}

const TYPE_PREF_KEYS = ["enabled", "min_severity", "minSeverity", "toast", "telegram"] as const;

function looksLikeTypePref(value: unknown): boolean {
  const object = asObject(value);
  return object !== null && TYPE_PREF_KEYS.some((key) => key in object);
}

function unwrapPrefsRoot(raw: unknown, depth: number): Raw | null {
  const object = asObject(raw);
  if (object === null || depth > 4) return object === null ? null : object;
  if (
    "types" in object ||
    "by_type" in object ||
    "per_type" in object ||
    "event_types" in object ||
    "cooldown_scale" in object ||
    "cooldownScale" in object ||
    "telegram_chat_ref" in object ||
    Object.values(object).some(looksLikeTypePref)
  ) {
    return object;
  }
  // user_configs envelopes wrap the stored value ({value}/{prefs}/{data}).
  for (const key of ["prefs", "value", "data", "config"] as const) {
    if (key in object) {
      const unwrapped = unwrapPrefsRoot(object[key], depth + 1);
      if (unwrapped !== null) return unwrapped;
    }
  }
  return object;
}

function normalizeTypePref(raw: unknown): NotifierTypePref {
  const pref = asObject(raw) ?? {};
  return {
    enabled: boolOr(pref.enabled, true),
    min_severity: severityOr(pref.min_severity ?? pref.minSeverity, "info"),
    // Toast defaults on; the store still gates on severity >= high (§3.1).
    toast: boolOr(pref.toast, true),
    // Telegram is opt-in per user (§6.3) — never default it on.
    telegram: boolOr(pref.telegram, false),
  };
}

/**
 * Tolerant read (user_configs precedent, plan §2.5): merged defaults may
 * arrive bare, wrapped in a scope envelope, or as direct per-type keys;
 * missing fields fall back to the defaults above instead of failing the load.
 */
export function parseNotifierPrefs(raw: unknown): NotifierPrefs {
  const root = unwrapPrefsRoot(raw, 0);
  if (root === null) {
    throw new Error("Notifier prefs payload is malformed: expected an object");
  }
  let typeSource: Raw = {};
  for (const key of ["types", "by_type", "per_type", "event_types"] as const) {
    const candidate = asObject(root[key]);
    if (candidate !== null) {
      typeSource = candidate;
      break;
    }
  }
  if (Object.keys(typeSource).length === 0) {
    for (const [key, value] of Object.entries(root)) {
      if (looksLikeTypePref(value)) typeSource[key] = value;
    }
  }
  const types: Record<string, NotifierTypePref> = {};
  for (const [eventType, pref] of Object.entries(typeSource)) {
    types[eventType] = normalizeTypePref(pref);
  }
  const cooldown = num(root.cooldown_scale ?? root.cooldownScale);
  return {
    types,
    cooldown_scale: cooldown !== null && cooldown > 0 ? cooldown : 1,
    telegram_chat_ref: text(
      root.telegram_chat_ref ?? root.telegramChatRef ?? root.telegram_chat_id,
    ),
  };
}

function normalizeCatalogType(raw: unknown, index: number): NotifierCatalogType {
  const row = asObject(raw);
  const path = `types[${index}]`;
  if (!row) throw new Error(`Notifier payload is malformed: ${path} must be an object`);
  const eventType = requiredText(
    row.event_type ?? row.type ?? row.id ?? row.key,
    `${path}.event_type`,
  );
  return {
    event_type: eventType,
    label: text(row.label ?? row.name) ?? eventType,
    entity_kind: text(row.entity_kind ?? row.entityKind),
    severity: severityOr(row.severity ?? row.default_severity ?? row.defaultSeverity, "info"),
    default_enabled: boolOr(row.default_enabled ?? row.defaultOn ?? row.default_on ?? row.enabled, true),
    description: text(row.description),
    thresholds: asObject(row.thresholds ?? row.threshold_descriptors ?? row.thresholdDescriptors),
  };
}

export function parseNotifierCatalog(raw: unknown): NotifierCatalogResponse {
  const rows = Array.isArray(raw) ? raw : (asObject(raw)?.types ?? asObject(raw)?.catalog);
  if (!Array.isArray(rows)) {
    throw new Error("Notifier payload is malformed: types must be an array");
  }
  return { types: rows.map((row, index) => normalizeCatalogType(row, index)) };
}

function eventsUrl(params: NotifierEventsParams): string {
  const query = new URLSearchParams();
  if (params.cursor) query.set("cursor", params.cursor);
  if (params.limit !== undefined) query.set("limit", String(Math.trunc(params.limit)));
  if (params.type) query.set("type", params.type);
  if (params.entity_kind) query.set("entity_kind", params.entity_kind);
  if (params.unread_only === true) query.set("unread_only", "true");
  const suffix = query.toString();
  return suffix === "" ? `${BASE}/events` : `${BASE}/events?${suffix}`;
}

/**
 * SSE stream URL (`GET /notifications/stream`); `cursor` is the opaque
 * resume cursor from the last `connected`/`notifier` frame `id:`.
 */
export function notifierStreamUrl(cursor: string | null): string {
  if (!cursor) return `${BASE}/stream`;
  return `${BASE}/stream?${new URLSearchParams({ cursor }).toString()}`;
}

/** Drawer feed, newest first; `cursor` pages to older events (plan §2.4). */
export async function fetchNotifierEvents(
  params: NotifierEventsParams = {},
  signal?: AbortSignal,
): Promise<NotifierEventsResponse> {
  const body = await fetchNotifierGetJson(eventsUrl(params), "Failed to load notifications", signal);
  return parseNotifierEventsResponse(body);
}

/** Bell badge poll — cheap indexed count only, no event payload (plan §3.1). */
export async function fetchNotifierUnreadCount(
  signal?: AbortSignal,
): Promise<NotifierUnreadCountResponse> {
  const body = await fetchNotifierGetJson(
    `${BASE}/unread-count`,
    "Failed to load notification count",
    signal,
  );
  return parseNotifierUnreadCount(body);
}

/** Ack one event; idempotent server-side (plan §2.4). */
export async function ackNotifierEvent(
  id: number,
  signal?: AbortSignal,
): Promise<NotifierAckResponse> {
  const body = await fetchNotifierMutationJson(
    `${BASE}/events/${Math.trunc(id)}/read`,
    "POST",
    {},
    "Failed to mark notification as read",
    signal,
  );
  return parseNotifierAck(body, Math.trunc(id));
}

/** Ack everything visible, optionally bounded by `up_to_id` (plan §2.4). */
export async function ackAllNotifierEvents(
  upToId?: number | null,
  signal?: AbortSignal,
): Promise<NotifierReadAllResponse> {
  const body = await fetchNotifierMutationJson(
    `${BASE}/events/read-all`,
    "POST",
    upToId == null ? {} : { up_to_id: Math.trunc(upToId) },
    "Failed to mark notifications as read",
    signal,
  );
  return parseNotifierReadAll(body);
}

/** Merged defaults + stored per-user prefs (plan §2.4/§2.5). */
export async function fetchNotifierPrefs(signal?: AbortSignal): Promise<NotifierPrefs> {
  const body = await fetchNotifierGetJson(`${BASE}/prefs`, "Failed to load notification preferences", signal);
  return parseNotifierPrefs(body);
}

/**
 * Strict write (plan §2.5): only the canonical v1 keys are sent, so an
 * unknown field in the caller's object can never widen the stored schema.
 * Backend `PrefsIn`/`TypePrefIn` are `extra="forbid"`, so nested type prefs
 * are rebuilt key-by-key too (a drawer-shaped row carrying `type`/`label`
 * must not 422 the save); absent keys stay absent for the backend merge.
 */
export async function saveNotifierPrefs(
  prefs: NotifierPrefs,
  signal?: AbortSignal,
): Promise<NotifierPrefs> {
  const canonicalTypes: Record<string, NotifierTypePref> = {};
  for (const [typeId, pref] of Object.entries(prefs.types ?? {})) {
    const source = (pref ?? {}) as Partial<NotifierTypePref>;
    const clean: Partial<NotifierTypePref> = {};
    // `!= null` (not `!== undefined`): explicit null — possible via a cast or
    // drawer row despite the non-nullable TS type — must also stay absent.
    // The backend merges with exclude_unset, so a sent null writes None into
    // the stored blob and then fails the non-nullable TypePrefOut response;
    // an omitted key preserves the stored/default value instead. Falsy but
    // real values (false, "info") still pass: only null/undefined are excluded.
    if (source.enabled != null) clean.enabled = source.enabled;
    if (source.min_severity != null) clean.min_severity = source.min_severity;
    if (source.toast != null) clean.toast = source.toast;
    if (source.telegram != null) clean.telegram = source.telegram;
    canonicalTypes[typeId] = clean as NotifierTypePref;
  }
  const canonical: NotifierPrefs = {
    types: canonicalTypes,
    cooldown_scale: prefs.cooldown_scale,
    telegram_chat_ref: prefs.telegram_chat_ref,
  };
  const body = await fetchNotifierMutationJson(
    `${BASE}/prefs`,
    "PUT",
    canonical,
    "Failed to save notification preferences",
    signal,
  );
  return parseNotifierPrefs(body);
}

/** Event-type catalog feeding the prefs matrix (plan §2.4/§4.3). */
export async function fetchNotifierCatalog(
  signal?: AbortSignal,
): Promise<NotifierCatalogResponse> {
  const body = await fetchNotifierGetJson(`${BASE}/catalog`, "Failed to load notification types", signal);
  return parseNotifierCatalog(body);
}
