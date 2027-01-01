import { Show, createEffect, createMemo, createSignal, onCleanup, onMount } from "solid-js";
import { API_BASE } from "@/api/config";
import {
  ActionIcon,
  Alert,
  Badge,
  Box,
  Button,
  CopyButton,
  Loader,
  NumberInput,
  Select,
  Stack,
  Text,
  ToolbarRow,
} from "@/ui";
import { Icon } from "../../components/common/Icons";
import { AdminPatternChart } from "./AdminPatternChart";
import SymbolAutocomplete from "@/components/common/SymbolAutocomplete";
import { useAuth } from "../../components/auth/AuthProvider";

const MONO = "font-mono tabular-nums text-ui-micro";

/* ------------------------------------------------------------------ */
/* Types (mirror the backend contract in api/admin_pattern_params.py) */
/* ------------------------------------------------------------------ */

interface PatternParam {
  label: string;
  current: number | string | boolean;
  type: "number" | "integer" | "float" | "bool";
  min?: number;
  max?: number;
  step?: number;
  source_file: string;
}

interface PatternCatalogEntry {
  label: string;
  params: Record<string, PatternParam>;
}

interface PatternParamsResponse {
  catalog: Record<string, PatternCatalogEntry>;
  overrides: Record<string, Record<string, number | string | boolean>>;
}

interface PreviewHit {
  symbol: string;
  time?: string | null;
  price?: number | null;
  [key: string]: unknown;
}

interface MetaTimeframe {
  id?: unknown;
  label?: unknown;
  minutes?: unknown;
  native?: unknown;
  source_tf?: unknown;
}

interface TimeframeOption {
  value: string;
  label: string;
}

interface PreviewResponse {
  count: number;
  hits: PreviewHit[];
  params_used: Record<string, number | string>;
  source: string;
  candles?: Array<{ t: string; open: number; high: number; low: number; close: number }>;
  shape?: {
    l: number; b1: number; p: number; b2: number; r: number;
    l_y: number; b1_y: number; p_y: number; b2_y: number; r_y: number;
  } | null;
  levels?: Array<{ label: string; value: number; color?: string }>;
}

/* ------------------------------------------------------------------ */
/* Constants                                                          */
/* ------------------------------------------------------------------ */

const TIMEFRAMES = ["1m", "5m", "15m", "30m", "1h", "4h", "1D"] as const;

const SYMBOLS = [
  "NIFTY",
  "SENSEX",
  "MNQ=F",
  "MGC=F",
  "CL=F",
  "MES=F",
  "RELIANCE",
  "TCS",
  "HDFCBANK",
  "INFY",
  "ICICIBANK",
  "HINDUNILVR",
  "ITC",
  "SBIN",
  "BHARTIARTL",
  "BAJFINANCE",
  "KOTAKBANK",
  "LT",
  "AXISBANK",
  "HCLTECH",
  "SUNPHARMA",
  "TATAMOTORS",
  "TATASTEEL",
  "ULTRACEMCO",
  "NTPC",
  "ONGC",
  "POWERGRID",
] as const;

const DATA_SOURCE_OPTIONS = [
  { value: "catalog", label: "Catalog" },
  { value: "telegram", label: "Telegram alerts" },
] as const;

const TELEGRAM_SYMBOLS = ["NIFTY", "SENSEX"] as const;

const FAMILIES = [
  { key: "all", label: "All families" },
  { key: "wm", label: "W/M structure" },
  { key: "pre", label: "PRE" },
  { key: "reversal", label: "Reversal" },
  { key: "continuation", label: "Continuation" },
  { key: "consolidation", label: "Consolidation" },
  { key: "cup-handle", label: "Cup & Handle" },
  { key: "candlestick", label: "Candlestick" },
  { key: "gaps", label: "Gaps" },
  { key: "harmonics", label: "Harmonics" },
  { key: "quality", label: "Quality tiers" },
] as const;

function patternFamily(patternKey: string, label: string): string {
  const key = (patternKey + " " + label).toLowerCase();
  if (/double.?(top|bottom)|w.?m|wm.?structure/.test(key)) return "wm";
  if (/pre.?market|pre.?open|premarket/.test(key)) return "pre";
  if (/head.?shoulder|triple.?(top|bottom)|reversal/.test(key)) return "reversal";
  if (/flag|pennant|wedge|triangle|continuation/.test(key)) return "continuation";
  if (/rectangle|range|channel|consolidation/.test(key)) return "consolidation";
  if (/cup.?handle/.test(key)) return "cup-handle";
  if (/doji|hammer|engulfing|harami|candlestick/.test(key)) return "candlestick";
  if (/gap/.test(key)) return "gaps";
  if (/bat|gartley|butterfly|crab|harmonic/.test(key)) return "harmonics";
  if (/quality|tier/.test(key)) return "quality";
  return "other";
}

/* ------------------------------------------------------------------ */
/* Helpers                                                            */
/* ------------------------------------------------------------------ */

function istTime(iso: string): string {
  try {
    return new Date(iso).toLocaleString(undefined, {
      timeZone: "Asia/Kolkata",
      day: "2-digit",
      month: "short",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return iso;
  }
}

function formatValue(value: number | string | boolean | undefined): string {
  if (value === undefined || value === null) return "—";
  if (typeof value === "boolean") return value ? "On" : "Off";
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return "—";
    return Number.isInteger(value) ? String(value) : value.toFixed(2);
  }
  return String(value);
}

function nonEmptyText(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function minutesToTf(minutes: unknown): string | undefined {
  if (typeof minutes !== "number" || !Number.isFinite(minutes) || minutes <= 0) return undefined;
  if (minutes % 1440 === 0) return `${minutes / 1440}D`;
  if (minutes % 60 === 0) return `${minutes / 60}h`;
  return `${minutes}m`;
}

/** /meta returns TFSpec objects; accept legacy string entries too. */
function normalizeMetaTimeframes(raw: unknown): TimeframeOption[] {
  if (!Array.isArray(raw)) return [];
  const out: TimeframeOption[] = [];
  const seen = new Set<string>();
  for (const entry of raw) {
    let value: string | undefined;
    let label: string | undefined;
    if (typeof entry === "string") {
      value = nonEmptyText(entry);
      label = value;
    } else if (entry && typeof entry === "object") {
      const tf = entry as MetaTimeframe;
      const fallback = minutesToTf(tf.minutes);
      value = nonEmptyText(tf.id) ?? nonEmptyText(tf.label) ?? fallback;
      label = nonEmptyText(tf.label) ?? nonEmptyText(tf.id) ?? fallback;
    }
    if (!value || !label || seen.has(value)) continue;
    seen.add(value);
    out.push({ value, label });
  }
  return out;
}

function hitField(hit: PreviewHit | undefined, keys: string[]): string | undefined {
  if (!hit) return undefined;
  for (const key of keys) {
    const text = nonEmptyText(hit[key]);
    if (text) return text;
  }
  return undefined;
}

/* ------------------------------------------------------------------ */
/* Panel                                                              */
/* ------------------------------------------------------------------ */

export function AdminPatternParamsPanel() {
  const { fetchWithAuth } = useAuth();

  const [catalog, setCatalog] = createSignal<Record<string, PatternCatalogEntry>>({});
  const [serverOverrides, setServerOverrides] = createSignal<
    Record<string, Record<string, number | string | boolean>>
  >({});
  // Local edits keyed by pattern_key -> param_key -> value. Starts empty;
  // effective value = local edit ?? server override ?? catalog default.
  const [edits, setEdits] = createSignal<Record<string, Record<string, number | string | boolean>>>({});

  const [symbol, setSymbol] = createSignal("NIFTY");
  const [timeframe, setTimeframe] = createSignal("15m");
  const [family, setFamily] = createSignal("all");
  const [dataSource, setDataSource] = createSignal("catalog");

  const telegramAvailable = createMemo(() =>
    (TELEGRAM_SYMBOLS as readonly string[]).includes(symbol().trim().toUpperCase()),
  );

  createEffect(() => {
    if (!telegramAvailable() && dataSource() !== "catalog") setDataSource("catalog");
  });

  const [loading, setLoading] = createSignal(true);
  const [loadError, setLoadError] = createSignal<string | null>(null);
  const [actionError, setActionError] = createSignal<string | null>(null);

  const [previewing, setPreviewing] = createSignal(false);
  const [previewResult, setPreviewResult] = createSignal<PreviewResponse | null>(null);
  const [previewError, setPreviewError] = createSignal<string | null>(null);
  const [timeframeOptionsFromMeta, setTimeframeOptionsFromMeta] = createSignal<
    TimeframeOption[] | undefined
  >(undefined);

  const [saving, setSaving] = createSignal(false);
  const [resetting, setResetting] = createSignal(false);
  const [paramsOverflow, setParamsOverflow] = createSignal(false);
  let paramsScrollEl: HTMLDivElement | undefined;

  const syncParamsOverflow = () => {
    const el = paramsScrollEl;
    if (el) setParamsOverflow(el.scrollHeight - el.clientHeight > 2);
  };

  onMount(() => {
    const el = paramsScrollEl;
    if (!el || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(syncParamsOverflow);
    observer.observe(el);
    onCleanup(() => observer.disconnect());
  });

  /* ------------------------------------------------------------------ */
  /* Data loading                                                       */
  /* ------------------------------------------------------------------ */

  onMount(() => {
    let active = true;
    setLoading(true);
    setLoadError(null);
    fetchWithAuth(`${API_BASE}/api/admin/pattern-params`, {
      headers: { "Content-Type": "application/json" },
    })
      .then(async (res) => {
        if (!active) return;
        if (!res.ok) {
          const body = await res.json().catch(() => ({}));
          throw new Error(typeof body === "object" && body && "detail" in body ? String((body as { detail?: unknown }).detail) : `HTTP ${res.status}`);
        }
        return res.json();
      })
      .then((data: unknown) => {
        if (!active) return;
        const body = data as PatternParamsResponse;
        setCatalog(body.catalog ?? {});
        setServerOverrides(body.overrides ?? {});
      })
      .catch((err: unknown) => {
        if (active) setLoadError(err instanceof Error ? err.message : "Failed to load pattern parameters");
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    onCleanup(() => {
      active = false;
    });
  });

  // Fetch meta endpoint for canonical timeframes, with safe local fallback
  createEffect(() => {
    fetchWithAuth(`${API_BASE}/api/admin/pattern-params/meta`)
      .then((res) => {
        if (!res.ok) throw new Error("meta not available");
        return res.json();
      })
      .then((data: unknown) => {
        const tfOptions = normalizeMetaTimeframes((data as { timeframes?: unknown } | null)?.timeframes);
        setTimeframeOptionsFromMeta(tfOptions.length > 0 ? tfOptions : undefined);
      })
      .catch(() => {
        // Safe local fallback: use existing frontend TIMEFRAMES constant
        setTimeframeOptionsFromMeta(undefined);
      });
  });

  /* ------------------------------------------------------------------ */
  /* Derived views                                                      */
  /* ------------------------------------------------------------------ */

  const familiesOptions = createMemo(() =>
    FAMILIES.map((f) => ({ value: f.key, label: f.label })),
  );

  const timeframeOptions = createMemo(
    () => timeframeOptionsFromMeta() ?? TIMEFRAMES.map((tf) => ({ value: tf, label: tf })),
  );

  /** Pattern keys in the selected family, sorted by label. */
  const familyPatternKeys = createMemo(() => {
    const cat = catalog();
    const f = family();
    return Object.entries(cat)
      .filter(([_key, entry]) => f === "all" || patternFamily(_key, entry.label) === f)
      .sort((a, b) => a[1].label.localeCompare(b[1].label))
      .map(([key]) => key);
  });

  /** Edits merged with server overrides for a given pattern/param. */
  const effectiveOverrides = createMemo(() => {
    const s = serverOverrides();
    const e = edits();
    const out: Record<string, Record<string, number | string | boolean>> = {};
    for (const [pk, params] of Object.entries(s)) {
      out[pk] = { ...params };
    }
    for (const [pk, params] of Object.entries(e)) {
      if (!out[pk]) out[pk] = {};
      for (const [paramKey, val] of Object.entries(params)) {
        out[pk][paramKey] = val;
      }
    }
    return out;
  });

  /** Effective value for a param: local edit > server override > catalog default. */
  const effectiveValue = (
    patternKey: string,
    paramKey: string,
  ): number | string | boolean => {
    const e = edits()[patternKey]?.[paramKey];
    if (e !== undefined) return e;
    const s = serverOverrides()[patternKey]?.[paramKey];
    if (s !== undefined) return s;
    return catalog()[patternKey]?.params[paramKey]?.current ?? "—";
  };

  /** Is this param overridden (locally or on server)? */
  const isOverridden = (patternKey: string, paramKey: string): boolean => {
    const e = edits()[patternKey]?.[paramKey];
    if (e !== undefined) return true;
    return serverOverrides()[patternKey]?.[paramKey] !== undefined;
  };

  /** Catalog default value for a param. */
  const defaultValue = (
    patternKey: string,
    paramKey: string,
  ): number | string | boolean => {
    return catalog()[patternKey]?.params[paramKey]?.current ?? "—";
  };

  const hasEdits = createMemo(() => Object.values(edits()).some((p) => Object.keys(p).length > 0));
  const editCount = createMemo(() => Object.values(edits()).reduce((n, p) => n + Object.keys(p).length, 0));

  const patternParams = createMemo(() => {
    const cat = catalog();
    const keys = familyPatternKeys();
    return keys.map((pk) => ({ key: pk, entry: cat[pk]! }));
  });

  const savedOverridesCount = createMemo(() =>
    Object.values(serverOverrides()).reduce((n, params) => n + Object.keys(params).length, 0),
  );

  createEffect(() => {
    patternParams();
    queueMicrotask(syncParamsOverflow);
  });

  const previewChartMeta = createMemo(() => {
    const result = previewResult();
    const hit = result?.hits?.[0];
    const kind = hitField(hit, ["kind"])?.toUpperCase();
    const rawSetup = hitField(hit, ["pattern_name"]);
    const setup = kind && rawSetup?.toUpperCase().startsWith(`${kind} `)
      ? rawSetup.slice(kind.length).trim()
      : rawSetup;
    const grade = hitField(hit, ["grade", "quality_grade", "quality_badge"]);
    const setupLabel = [setup, grade].filter(Boolean).join(" · ") || undefined;
    const decisionTs = hitField(hit, ["time", "timestamp", "ts"]) ?? result?.candles?.at(-1)?.t;
    return { kind, setupLabel, decisionTs };
  });

  /* ------------------------------------------------------------------ */
  /* Handlers                                                           */
  /* ------------------------------------------------------------------ */

  const handleParamChange = (patternKey: string, paramKey: string, value: number | string | boolean) => {
    setActionError(null);
    setEdits((prev) => {
      const next = { ...prev };
      if (!next[patternKey]) next[patternKey] = {};
      next[patternKey][paramKey] = value;
      return next;
    });
  };

  const handleParamReset = (patternKey: string, paramKey: string) => {
    setActionError(null);
    setEdits((prev) => {
      const next = { ...prev };
      if (next[patternKey]) {
        delete next[patternKey][paramKey];
        if (Object.keys(next[patternKey]).length === 0) delete next[patternKey];
      }
      return next;
    });
  };

  const handleLoad = async () => {
    let active = true;
    setLoading(true);
    setLoadError(null);
    try {
      const res = await fetchWithAuth(`${API_BASE}/api/admin/pattern-params`, {
        headers: { "Content-Type": "application/json" },
      });
      if (!active) return;
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(typeof body === "object" && body && "detail" in body ? String((body as { detail?: unknown }).detail) : `HTTP ${res.status}`);
      }
      const data = (await res.json()) as PatternParamsResponse;
      if (active) {
        setCatalog(data.catalog ?? {});
        setServerOverrides(data.overrides ?? {});
        setEdits({});
      }
    } catch (err) {
      if (active) setLoadError(err instanceof Error ? err.message : "Failed to load pattern parameters");
    } finally {
      if (active) setLoading(false);
    }
  };

  const handlePreview = async (patternKey: string) => {
    setPreviewing(true);
    setPreviewError(null);
    setPreviewResult(null);
    setActionError(null);
    try {
      const body = {
        symbol: symbol(),
        timeframe: timeframe(),
        pattern_key: patternKey,
        overrides: effectiveOverrides()[patternKey] ?? {},
        ...(telegramAvailable() && dataSource() === "telegram" ? { source: "telegram" } : {}),
      };
      const res = await fetchWithAuth(`${API_BASE}/api/admin/pattern-params/preview`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        const errBody = await res.json().catch(() => ({}));
        throw new Error(typeof errBody === "object" && errBody && "detail" in errBody ? String((errBody as { detail?: unknown }).detail) : `HTTP ${res.status}`);
      }
      const result = (await res.json()) as PreviewResponse;
      setPreviewResult(result);
    } catch (err) {
      setPreviewError(err instanceof Error ? err.message : "Preview failed");
    } finally {
      setPreviewing(false);
    }
  };

  const handleSave = async () => {
    if (!hasEdits()) return;
    setSaving(true);
    setActionError(null);
    try {
      const res = await fetchWithAuth(`${API_BASE}/api/admin/pattern-params`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ overrides: edits() }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(typeof body === "object" && body && "detail" in body ? String((body as { detail?: unknown }).detail) : `HTTP ${res.status}`);
      }
      const result = (await res.json()) as { ok?: boolean; overrides?: Record<string, Record<string, number | string>> };
      if (result.ok && result.overrides) {
        setServerOverrides(result.overrides);
        setEdits({});
      }
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Failed to save overrides");
    } finally {
      setSaving(false);
    }
  };

  const handleReset = async () => {
    setResetting(true);
    setActionError(null);
    try {
      const res = await fetchWithAuth(`${API_BASE}/api/admin/pattern-params`, {
        method: "DELETE",
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(typeof body === "object" && body && "detail" in body ? String((body as { detail?: unknown }).detail) : `HTTP ${res.status}`);
      }
      setServerOverrides({});
      setEdits({});
      // Confirm with the server what the defaults are (re-fetch catalog)
      await handleLoad();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Failed to reset overrides");
    } finally {
      setResetting(false);
    }
  };

  /* ------------------------------------------------------------------ */
  /* Render                                                             */
  /* ------------------------------------------------------------------ */

  return (
    <Stack gap={4} className="h-full min-h-0 overflow-hidden" data-testid="admin-pattern-params-panel">
      {/* Top control row */}
      <ToolbarRow gap={4} wrap className="shrink-0 px-1 py-[2px]" data-testid="admin-params-controls">
        <Box className="flex min-w-0 flex-col gap-1">
          <Text size="xs" c="dimmed" fw={600}>Symbol</Text>
          <SymbolAutocomplete
            value={symbol()}
            onChange={setSymbol}
            testid="admin-params-symbol"
            extraOptions={[...SYMBOLS]}
            size="sm"
          />
        </Box>

        <Box className="flex min-w-0 flex-col gap-1">
          <Text size="xs" c="dimmed" fw={600}>Timeframe</Text>
          <Select
            size="sm"
            data={timeframeOptions()}
            value={timeframe()}
            onChange={(value) => setTimeframe(value ?? "15m")}
            data-testid="admin-params-timeframe"
            w={96}
          />
        </Box>

        <Show when={telegramAvailable()}>
          <Box className="flex min-w-0 flex-col gap-1">
            <Text size="xs" c="dimmed" fw={600}>Data source</Text>
            <Select
              size="sm"
              data={DATA_SOURCE_OPTIONS.map((o) => ({ value: o.value, label: o.label }))}
              value={dataSource()}
              onChange={(value) => setDataSource(value ?? "catalog")}
              data-testid="admin-params-source"
              w={132}
            />
          </Box>
        </Show>

        <Box className="flex min-w-0 flex-col gap-1">
          <Text size="xs" c="dimmed" fw={600}>Pattern family</Text>
          <Select
            size="sm"
            data={familiesOptions()}
            value={family()}
            onChange={(value) => setFamily(value ?? "all")}
            data-testid="admin-params-family"
            w={140}
          />
        </Box>

        <Text size="xs" c="dimmed" className="shrink-0">
          {patternParams().length} pattern(s) · {editCount()} edit(s) pending
        </Text>
      </ToolbarRow>

      {/* Load error */}
      <Show when={loadError()}>
        <Alert color="error" data-testid="admin-params-load-error">
          {loadError()}
        </Alert>
      </Show>

      {/* Pattern parameters */}
      <Box
        ref={(el: HTMLDivElement) => { paramsScrollEl = el; }}
        role="region"
        aria-label="Pattern parameters"
        tabIndex={0}
        className="flex-1 min-h-[200px] overflow-y-auto overscroll-contain border-y border-fin-border/40"
        style={{ "scrollbar-gutter": "stable" }}
        data-testid="admin-params-scroll"
      >
        <Show when={loading() && Object.keys(catalog()).length === 0}>
          <Box className="flex items-center gap-1 p-2">
            <Loader size="xs" />
            <Text size="xs" c="dimmed">Loading pattern parameters…</Text>
          </Box>
        </Show>
        <Show when={!loading()}>
          <Show when={patternParams().length === 0}>
            <Box className="p-2">
              <Text size="xs" c="dimmed" data-testid="admin-params-empty">
                No patterns found for the selected family.
              </Text>
            </Box>
          </Show>
          <Show when={patternParams().length > 0}>
            <Stack gap={2} className="px-1">
              {patternParams().map(({ key: patternKey, entry }) => {
                const params = Object.entries(entry.params);
                return (
                  <Box
                    key={patternKey}
                    className="border border-fin-border/50 rounded-[6px] bg-fin-surface/50 overflow-hidden"
                    data-testid={`admin-params-pattern-${patternKey}`}
                  >
                    <Box className="flex items-center justify-between gap-2 px-2 py-[2px] bg-fin-surface-alt/50 border-b border-fin-border/40 shrink-0">
                      <Text size="xs" fw={700} data-testid={`admin-params-pattern-label-${patternKey}`}>
                        {entry.label}
                      </Text>
                      <Text size="xs" c="dimmed" class={MONO} data-testid={`admin-params-pattern-key-${patternKey}`}>
                        {patternKey}
                      </Text>
                    </Box>
                    <Box className="divide-y divide-fin-border/40">
                      {params.map(([paramKey, param]) => {
                        const eff = effectiveValue(patternKey, paramKey);
                        const overridden = isOverridden(patternKey, paramKey);
                        const def = defaultValue(patternKey, paramKey);
                        const isNum = param.type !== "bool" && typeof param.current === "number";
                        const minVal = isNum ? (param.min ?? 0) : undefined;
                        const maxVal = isNum ? (param.max ?? 100) : undefined;
                        const stepVal = isNum ? (param.step ?? 1) : undefined;
                        const curNum = typeof eff === "number" ? eff : undefined;
                        return (
                          <Box
                            key={paramKey}
                            className="flex items-center justify-between gap-2 px-2 py-[2px] shrink-0"
                            data-testid={`admin-params-param-${patternKey}-${paramKey}`}
                          >
                            <Box className="min-w-0 flex-1">
                              <Text size="xs" fw={600} title={param.label}>
                                {param.label}
                              </Text>
                              <Text size="xs" c="dimmed" className="text-ui-micro truncate" title={param.source_file}>
                                {param.source_file}
                              </Text>
                            </Box>
                            <Box className="flex items-center gap-2 min-w-0">
                              {param.type === "bool" ? (
                                <Box className="shrink-0">
                                  <label className="inline-flex items-center gap-1 cursor-pointer" title={param.label}>
                                    <input
                                      type="checkbox"
                                      checked={eff === true || eff === 1 || eff === "true" || eff === "1"}
                                      onChange={(e) => handleParamChange(patternKey, paramKey, e.currentTarget.checked)}
                                      className="rounded border-fin-border-control bg-fin-surface text-fin-primary focus:ring-fin-primary h-4 w-4 shrink-0"
                                    />
                                    <span className="text-ui-micro">{eff ? "On" : "Off"}</span>
                                  </label>
                                </Box>
                              ) : (
                                <>
                                  <NumberInput
                                    size="sm"
                                    min={minVal ?? 0}
                                    max={maxVal ?? 1e6}
                                    step={stepVal ?? 1}
                                    value={curNum ?? ""}
                                    onChange={(value) => {
                                      if (typeof value === "number") handleParamChange(patternKey, paramKey, value);
                                    }}
                                    placeholder="—"
                                    aria-label={`${param.label} value`}
                                    data-testid={`admin-params-param-input-${patternKey}-${paramKey}`}
                                    w={80}
                                  />
                                  <Box className="flex-1 min-w-0">
                                    <input
                                      type="range"
                                      aria-label={`${param.label} slider`}
                                      min={String(minVal ?? 0)}
                                      max={String(maxVal ?? 100)}
                                      step={String(stepVal ?? 1)}
                                      value={curNum != null ? String(curNum) : String(minVal ?? 0)}
                                      onInput={(e) => {
                                        const v = Number(e.currentTarget.value);
                                        if (Number.isFinite(v)) handleParamChange(patternKey, paramKey, v);
                                      }}
                                      className="w-full h-1.5 bg-fin-border/60 rounded-lg appearance-none cursor-pointer"
                                      style={{ "accent-color": "var(--color-fin-primary)" }}
                                      data-testid={`admin-params-param-slider-${patternKey}-${paramKey}`}
                                    />
                                  </Box>
                                  <Box className="shrink-0 flex flex-col items-end gap-0.5">
                                    <Text size="xs" c="dimmed" class={MONO} data-testid={`admin-params-param-value-${patternKey}-${paramKey}`}>
                                      {formatValue(eff)}
                                    </Text>
                                    <Badge
                                      size="xs"
                                      color={overridden ? "warning" : "secondary"}
                                      variant="light"
                                      data-testid={`admin-params-param-status-${patternKey}-${paramKey}`}
                                    >
                                      {overridden ? "Override" : "Default"}
                                    </Badge>
                                    <Text size="xs" c="dimmed" class={MONO}>
                                      default {formatValue(def)}
                                    </Text>
                                    {overridden && (
                                      <ActionIcon
                                        size="xs"
                                        variant="subtle"
                                        color="error"
                                        aria-label={`Reset ${param.label} to default`}
                                        onClick={() => void handleParamReset(patternKey, paramKey)}
                                        data-testid={`admin-params-param-reset-${patternKey}-${paramKey}`}
                                      >
                                        <Icon name="alert-circle" size={10} />
                                      </ActionIcon>
                                    )}
                                  </Box>
                                </>
                              )}
                            </Box>
                          </Box>
                        );
                      })}
                    </Box>
                  </Box>
                );
              })}
            </Stack>
          </Show>
        </Show>
      </Box>

      {/* Scroll affordance for the parameter list above the action row */}
      <Show when={paramsOverflow()}>
        <Text
          size="xs"
          c="dimmed"
          className="shrink-0 text-right px-2"
          data-testid="admin-params-scroll-cue"
        >
          Scroll parameter list for more ↓
        </Text>
      </Show>

      {/* Action buttons */}
      <ToolbarRow gap={4} wrap className="shrink-0 px-1 py-[2px]" data-testid="admin-params-actions">
        <Button
          size="sm"
          variant="filled"
          leftSection={<Icon name="player-play" size={12} />}
          onClick={() => {
            const keys = familyPatternKeys();
            if (keys.length > 0) void handlePreview(keys[0]);
          }}
          loading={previewing()}
          disabled={previewing() || patternParams().length === 0}
          data-testid="admin-params-preview"
        >
          Preview / Test
        </Button>
        <Button
          size="sm"
          variant="filled"
          color="positive"
          leftSection={<Icon name="check" size={12} />}
          onClick={handleSave}
          loading={saving()}
          disabled={!hasEdits() || saving()}
          data-testid="admin-params-save"
        >
          Save overrides
        </Button>
        <Button
          size="sm"
          variant="light"
          leftSection={<Icon name="refresh" size={12} />}
          onClick={handleReset}
          loading={resetting()}
          disabled={(savedOverridesCount() === 0 && !hasEdits()) || resetting()}
          title="Clear all saved overrides (DELETE) and local edits"
          data-testid="admin-params-reset"
        >
          Reset to defaults
        </Button>
        <CopyButton
          value={JSON.stringify(edits(), null, 2)}
          data-testid="admin-params-copy"
        >
          {({ copied: isCopied, copy }) => (
            <Button
              size="sm"
              variant="light"
              leftSection={<Icon name="copy" size={12} />}
              onClick={copy}
              disabled={saving()}
              data-testid="admin-params-copy-json"
            >
              {isCopied ? "Copied!" : "Copy tuned JSON"}
            </Button>
          )}
        </CopyButton>
      </ToolbarRow>

      {/* Action error */}
      <Show when={actionError()}>
        <Alert color="error" data-testid="admin-params-action-error">
          {actionError()}
        </Alert>
      </Show>

      {/* Preview error */}
      <Show when={previewError()}>
        <Alert color="error" data-testid="admin-params-preview-error">
          {previewError()}
        </Alert>
      </Show>

      {/* Preview results */}
      <Show when={previewResult() && !previewing()}>
        <Box className="shrink-0 max-h-[58%] min-h-0 flex flex-col border border-fin-border/50 rounded-[6px] bg-fin-surface/50 overflow-hidden">
          <Box className="flex items-center justify-between gap-2 px-2 py-[2px] bg-fin-surface-alt/50 border-b border-fin-border/40 shrink-0">
            <Text size="xs" fw={700}>Preview results</Text>
            <Text size="xs" c="dimmed" class={MONO}>
              Source: {previewResult()!.source}
            </Text>
          </Box>
          <Box className="p-2 min-h-0 overflow-y-auto">
            <ToolbarRow gap={8} justify="space-between" wrap={false} className="px-1 py-[2px]">
              <Text size="xs" fw={700} data-testid="admin-params-preview-count">
                Hits: {previewResult()!.count}
              </Text>
              <Box className="flex items-center gap-2">
                <Text size="xs" c="dimmed" class={MONO}>
                  Params used: {Object.keys(previewResult()!.params_used).length}
                </Text>
              </Box>
            </ToolbarRow>
            {/* Inline W/M chart — rendered when candles data is available from preview */}
            {(previewResult()!.candles?.length ?? 0) > 0 && (
              <AdminPatternChart
                candles={previewResult()!.candles ?? []}
                shape={previewResult()!.shape}
                levels={previewResult()!.levels}
                symbol={symbol()}
                tf={timeframe()}
                kind={previewChartMeta().kind}
                setupLabel={previewChartMeta().setupLabel}
                decisionTs={previewChartMeta().decisionTs}
              />
            )}
            <Show when={previewResult()!.hits.length > 0}>
              <Box className="max-h-48 overflow-y-auto border border-fin-border/40 rounded-[4px] bg-fin-surface-alt/40 p-1 mt-1">
                <Text size="xs" c="dimmed" fw={600} className="mb-1">
                  Hit list (IST)
                </Text>
                <Stack gap={0.5} className="px-1">
                  {previewResult()!.hits.slice(0, 20).map((hit, i) => (
                    <Box key={i} className="flex items-center justify-between gap-2 px-1 py-[1px]">
                      <Text size="xs" class={MONO} data-testid={`admin-params-hit-symbol-${i}`}>
                        {hit.symbol}
                      </Text>
                      <Text size="xs" c="dimmed" class={MONO} data-testid={`admin-params-hit-time-${i}`}>
                        {hit.time ? istTime(String(hit.time)) : "—"}
                      </Text>
                      <Show when={hit.price != null}>
                        <Text size="xs" c="dimmed" class={MONO} data-testid={`admin-params-hit-price-${i}`}>
                          {typeof hit.price === "number" && Number.isFinite(hit.price) ? hit.price.toFixed(2) : "—"}
                        </Text>
                      </Show>
                    </Box>
                  ))}
                  {previewResult()!.hits.length > 20 && (
                    <Text size="xs" c="dimmed" className="px-1 text-center">
                      … and {previewResult()!.hits.length - 20} more
                    </Text>
                  )}
                </Stack>
              </Box>
            </Show>
            <Show when={previewResult()!.hits.length === 0}>
              <Text size="xs" c="dimmed" className="px-1 py-1 text-center">
                No hits found for the current parameters.
              </Text>
            </Show>
          </Box>
        </Box>
      </Show>

    </Stack>
  );
}
